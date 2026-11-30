//! Brings into force the settings the active subscription chose; what may be chosen and when
//! the person's own choice wins is in [`crate::config::provider_settings`].

use std::path::Path;

use anyhow::{Context as _, Result};
use clash_verge_logging::{Type, logging, logging_error};
use serde::Serialize;

use crate::{
    config::{
        Config, IVerge, SubscriptionRoute,
        provider_settings::{
            KILL_SWITCH, MAIN_SWITCH, MAIN_SWITCH_DEFAULT, ProviderOffer, ProviderState, SUBSCRIPTION_ROUTE, Setting,
            module_key, route_text,
        },
        routing_modules::{RouteAction, catalog::BUILTINS, load_settings},
    },
    utils::{dirs, help::mask_err},
};

static APPLY_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSettingsView {
    /// The person lets the subscription choose settings.
    pub allowed: bool,
    /// What the active subscription offers.
    pub offered: ProviderOffer,
    /// The values Abysse set for the subscription; a setting that holds another is the person's.
    pub managed: ProviderOffer,
}

fn module_default(id: &str) -> RouteAction {
    BUILTINS
        .iter()
        .find(|builtin| builtin.id == id)
        .map_or(RouteAction::Subscription, |builtin| builtin.default_route().0)
}

async fn active_offer() -> (Option<String>, ProviderOffer) {
    let profiles = Config::profiles().await.latest_arc();
    let uid = profiles.current.as_deref().map(str::to_owned);
    let offer = uid
        .as_deref()
        .and_then(|uid| profiles.get_item(uid).ok())
        .and_then(|item| item.provider.clone())
        .unwrap_or_default();
    (uid, offer)
}

/// Writes what the active subscription chose into the settings it may still set.
pub async fn apply() -> Result<()> {
    apply_with(None).await
}

/// [`apply`] for callers holding the profile or configuration locks it takes itself.
pub fn apply_later() {
    tokio::spawn(async { logging_error!(Type::Config, apply().await) });
}

async fn apply_with(reset: Option<&str>) -> Result<()> {
    let _apply = APPLY_LOCK.lock().await;
    let verge = Config::verge().await.latest_arc();
    let allowed = verge.abysse_provider_settings.unwrap_or(true);
    let (uid, offer) = active_offer().await;
    let home = dirs::app_home_dir()?;
    let mut state = ProviderState::load(&home).await;
    {
        let profiles = Config::profiles().await.latest_arc();
        state.retain_profiles(|uid| profiles.get_item(uid).is_ok());
    }

    let writes = state.plan(
        allowed,
        reset,
        &[
            Setting {
                key: MAIN_SWITCH,
                current: verge.abysse_main_switch.as_deref().unwrap_or(MAIN_SWITCH_DEFAULT),
                default: MAIN_SWITCH_DEFAULT,
                offered: offer.main_switch.as_deref(),
            },
            Setting {
                key: SUBSCRIPTION_ROUTE,
                current: verge.subscription_route().as_str(),
                default: SubscriptionRoute::DEFAULT.as_str(),
                offered: offer.subscription_route.as_deref(),
            },
        ],
    );
    if !writes.is_empty() {
        let mut patch = IVerge::default();
        for write in &writes {
            let value = Some(write.value.as_str().into());
            if write.key == MAIN_SWITCH {
                patch.abysse_main_switch = value;
            } else {
                patch.abysse_subscription_route = value;
            }
        }
        if let Err(error) = Box::pin(crate::feat::patch_verge(&patch, false)).await {
            logging!(
                warn,
                Type::Config,
                "subscription settings were not applied: {}",
                mask_err(&format!("{error:#}"))
            );
            for write in writes {
                state.restore(&write.key, write.before);
            }
        }
    }

    let kill_switch_failure = if crate::core::kill_switch::SUPPORTED {
        apply_kill_switch(&verge, &offer, allowed, reset, &mut state).await
    } else {
        None
    };

    if let Some(uid) = uid.as_deref() {
        apply_modules(uid, &offer, allowed, reset, &home, &mut state).await;
    }
    state.save(&home).await?;
    kill_switch_failure.map_or(Ok(()), Err)
}

const fn switch_text(on: bool) -> &'static str {
    if on { "on" } else { "off" }
}

/// The kill switch goes the way its own toggle goes, apart from the other settings: turning it on
/// has conditions of its own. A failure is returned only when the person asked for the value.
async fn apply_kill_switch(
    verge: &IVerge,
    offer: &ProviderOffer,
    allowed: bool,
    reset: Option<&str>,
    state: &mut ProviderState,
) -> Option<anyhow::Error> {
    let write = state
        .plan(
            allowed,
            reset,
            &[Setting {
                key: KILL_SWITCH,
                current: switch_text(verge.abysse_kill_switch.unwrap_or(false)),
                default: switch_text(false),
                offered: offer.kill_switch.map(switch_text),
            }],
        )
        .pop()?;
    let enable = write.value == switch_text(true);
    let asked = reset == Some(KILL_SWITCH);
    // In the background it is not tried before it can work, so it never restarts the core in vain;
    // it waits for a later update or for the person to ask.
    if enable && !asked && !crate::core::kill_switch_status::snapshot().await.can_enable {
        logging!(
            info,
            Type::Config,
            "the subscription's kill switch waits until it can be turned on"
        );
        state.restore(&write.key, write.before);
        return None;
    }
    let patch = IVerge {
        abysse_kill_switch: Some(enable),
        ..IVerge::default()
    };
    let error = Box::pin(crate::feat::patch_verge(&patch, false)).await.err()?;
    logging!(
        warn,
        Type::Config,
        "the subscription's kill switch was not applied: {}",
        mask_err(&format!("{error:#}"))
    );
    state.restore(&write.key, write.before);
    asked.then_some(error)
}

async fn apply_modules(
    uid: &str,
    offer: &ProviderOffer,
    allowed: bool,
    reset: Option<&str>,
    home: &Path,
    state: &mut ProviderState,
) {
    let settings = match load_settings(home, uid).await {
        Ok(settings) => settings,
        Err(error) => {
            logging!(warn, Type::Config, "subscription module routes skipped: {error:#}");
            return;
        }
    };
    let values: Vec<_> = settings
        .modules
        .iter()
        .filter(|module| module.custom.is_none())
        .map(|module| {
            (
                module_key(uid, &module.id),
                route_text(&module.action),
                route_text(&module_default(&module.id)),
                offer.modules.get(&module.id).map(route_text),
            )
        })
        .collect();
    let settings: Vec<_> = values
        .iter()
        .map(|(key, current, default, offered)| Setting {
            key,
            current,
            default,
            offered: offered.as_deref(),
        })
        .collect();
    let writes = state.plan(allowed, reset, &settings);
    if writes.is_empty() {
        return;
    }
    let prefix = module_key(uid, "");
    let routes = writes
        .iter()
        .filter_map(|write| {
            let id = write.key.strip_prefix(&prefix)?;
            Some((id.to_owned(), serde_json::from_str::<RouteAction>(&write.value).ok()?))
        })
        .collect();
    let saved = super::routing_modules::save_provider_routes(uid, routes)
        .await
        .unwrap_or_else(|error| {
            logging!(
                warn,
                Type::Config,
                "subscription module routes were not applied: {}",
                mask_err(&format!("{error:#}"))
            );
            Vec::new()
        });
    for write in writes {
        if !write
            .key
            .strip_prefix(&prefix)
            .is_some_and(|id| saved.iter().any(|saved| saved == id))
        {
            state.restore(&write.key, write.before);
        }
    }
}

pub async fn view() -> Result<ProviderSettingsView> {
    let allowed = Config::verge()
        .await
        .latest_arc()
        .abysse_provider_settings
        .unwrap_or(true);
    let (uid, offered) = active_offer().await;
    let state = ProviderState::load(&dirs::app_home_dir()?).await;
    let mut managed = ProviderOffer {
        main_switch: state.managed.get(MAIN_SWITCH).cloned(),
        subscription_route: state.managed.get(SUBSCRIPTION_ROUTE).cloned(),
        kill_switch: state.managed.get(KILL_SWITCH).map(|value| value == switch_text(true)),
        ..ProviderOffer::default()
    };
    if let Some(uid) = uid.as_deref() {
        let prefix = module_key(uid, "");
        for (key, value) in &state.managed {
            if let Some(id) = key.strip_prefix(&prefix)
                && let Ok(action) = serde_json::from_str(value)
            {
                managed.modules.insert(id.to_owned(), action);
            }
        }
    }
    Ok(ProviderSettingsView {
        allowed,
        offered,
        managed,
    })
}

/// The person asks for the subscription's value of a setting back: `main_switch`,
/// `subscription_route`, `kill_switch` or `module:<id>` of the active profile.
pub async fn reset(key: &str) -> Result<ProviderSettingsView> {
    let key = match key.strip_prefix("module:") {
        Some(id) => {
            let (uid, _) = active_offer().await;
            module_key(&uid.context("no active subscription")?, id)
        }
        None => key.to_owned(),
    };
    apply_with(Some(&key)).await?;
    view().await
}

pub async fn set_allowed(enabled: bool) -> Result<ProviderSettingsView> {
    let patch = IVerge {
        abysse_provider_settings: Some(enabled),
        ..IVerge::default()
    };
    Box::pin(crate::feat::patch_verge(&patch, false)).await?;
    if enabled {
        apply().await?;
    }
    view().await
}
