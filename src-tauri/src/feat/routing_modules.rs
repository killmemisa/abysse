use crate::{
    config::{
        Config, IProfiles,
        profiles::PROFILE_WRITE_LOCK,
        routing_modules::{
            RouteAction, RoutingSettings, browsers,
            catalog::{BUILTINS, BuiltinModule, RU_BROWSER},
            load_settings,
            reroute::{self, ConnectionFacts},
            save_settings, settings_path,
        },
        runtime::IRuntime,
        snapshot::{capture_files, restore_files},
    },
    constants::files::RUNTIME_CONFIG,
    core::{CoreManager, handle::Handle, validate::CoreConfigValidator},
    enhance::{
        preview_routing,
        routing::{RouteStatus, RoutingInventory},
    },
    utils::{dirs, help},
};
use anyhow::{Context as _, Result, ensure};
use clash_verge_draft::SharedDraft;
use clash_verge_logging::{Type, logging, logging_error};
use parking_lot::Mutex;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    fmt,
    future::Future,
    path::Path,
    sync::{Arc, Weak},
};

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RoutingModulesView {
    pub profile_uid: String,
    pub active: bool,
    pub catalog: &'static [BuiltinModule],
    pub settings: RoutingSettings,
    pub inventory: RoutingInventory,
    pub statuses: BTreeMap<String, RouteStatus>,
    pub inventory_error: Option<String>,
    pub apply_error: Option<String>,
}

struct SubscriptionApplyError {
    uid: String,
    runtime: Weak<Box<IRuntime>>,
    detail: String,
}

static SUBSCRIPTION_APPLY_ERROR: Mutex<Option<SubscriptionApplyError>> = Mutex::new(None);

impl SubscriptionApplyError {
    fn for_profile(&self, uid: &str, runtime: &SharedDraft<IRuntime>) -> Option<String> {
        (self.uid == uid && self.runtime.ptr_eq(&Arc::downgrade(runtime))).then(|| self.detail.clone())
    }
}

pub(super) async fn remember_subscription_apply_error(uid: &str, previous: &SharedDraft<IRuntime>, detail: String) {
    let current = Config::runtime().await.data_arc();
    if !Arc::ptr_eq(previous, &current) || Config::profiles().await.data_arc().current.as_deref() != Some(uid) {
        return;
    }
    *SUBSCRIPTION_APPLY_ERROR.lock() = Some(SubscriptionApplyError {
        uid: uid.to_owned(),
        runtime: Arc::downgrade(previous),
        detail,
    });
    Handle::notify_profile_changed(&uid.into());
}

#[derive(Debug)]
pub enum RoutingEditFailure {
    Stale,
    Invalid,
}

impl fmt::Display for RoutingEditFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Stale => f.write_str("Routing settings changed. Reload this profile before saving."),
            Self::Invalid => f.write_str("Invalid routing module settings"),
        }
    }
}

impl std::error::Error for RoutingEditFailure {}

fn selected_profile(all: &IProfiles, uid: &str) -> Result<(IProfiles, bool)> {
    let item = all.get_item(uid)?;
    ensure!(
        matches!(item.itype.as_deref(), Some("remote" | "local")),
        "Select a subscription or local profile"
    );
    let active = all.current.as_deref() == Some(uid);
    let mut profiles = all.clone();
    profiles.current = Some(uid.into());
    Ok((profiles, active))
}

fn view(
    uid: &str,
    active: bool,
    settings: RoutingSettings,
    inventory: RoutingInventory,
    error: Option<String>,
    apply_error: Option<String>,
) -> RoutingModulesView {
    let statuses = settings
        .modules
        .iter()
        .map(|module| (module.id.clone(), inventory.status(&module.action)))
        .collect();
    RoutingModulesView {
        profile_uid: uid.to_owned(),
        active,
        catalog: BUILTINS,
        settings,
        inventory,
        statuses,
        inventory_error: error,
        apply_error,
    }
}

async fn preview(
    profiles: &IProfiles,
    active: bool,
    settings: &RoutingSettings,
) -> Result<(IRuntime, RoutingInventory)> {
    let (mut candidate, mut inventory) = preview_routing(profiles, settings).await?;
    Config::finalize_runtime(&mut candidate)?;
    if active && !inventory.complete {
        let uid = profiles.current.as_deref().context("missing selected profile")?;
        add_live_members(uid, &candidate, &mut inventory).await;
    }
    Ok((candidate, inventory))
}

async fn add_live_members(uid: &str, candidate: &IRuntime, inventory: &mut RoutingInventory) {
    let runtime = Config::runtime().await;
    let committed = runtime.data_arc();
    if !committed
        .dns_override
        .as_ref()
        .is_some_and(|state| state.belongs_to(uid))
    {
        return;
    }
    let manager = CoreManager::global();
    let Some(generation) = manager.current_core_readiness_generation() else {
        return;
    };
    fn provider_map(runtime: &IRuntime) -> Option<&serde_yaml_ng::Mapping> {
        runtime.config.as_ref()?.get("proxy-providers")?.as_mapping()
    }
    let (Some(expected), Some(applied)) = (provider_map(candidate), provider_map(&committed)) else {
        return;
    };
    let Ok(Ok(response)) = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        Handle::mihomo().get_proxy_providers(),
    )
    .await
    else {
        return;
    };
    if !Arc::ptr_eq(&committed, &runtime.data_arc()) || manager.current_core_readiness_generation() != Some(generation)
    {
        return;
    }
    for (name, provider) in response.providers {
        let Some(definition) = expected.get(name.as_str()) else {
            continue;
        };
        if applied.get(name.as_str()) != Some(definition) {
            continue;
        }
        // An uninitialised provider can expose an empty list before its first successful load.
        if provider.proxies.is_empty()
            && provider
                .updated_at
                .as_ref()
                .is_none_or(|time| time.starts_with("0001-"))
        {
            continue;
        }
        inventory.note_provider_members(&name, provider.proxies.into_iter().map(|node| node.name));
    }
}

pub async fn read(uid: &str) -> Result<RoutingModulesView> {
    let _profile_write = PROFILE_WRITE_LOCK.lock().await;
    let profiles = Config::profiles().await.data_arc();
    let (profiles, active) = selected_profile(&profiles, uid)?;
    let settings = load_settings(&dirs::app_home_dir()?, uid).await?;
    let (inventory, error) = match preview(&profiles, active, &settings).await {
        Ok((_, inventory)) => (inventory, None),
        Err(err) => (
            RoutingInventory::unavailable(),
            Some(help::mask_err(&format!("{err:#}"))),
        ),
    };
    let apply_error = if active {
        let runtime = Config::runtime().await.data_arc();
        SUBSCRIPTION_APPLY_ERROR
            .lock()
            .as_ref()
            .and_then(|error| error.for_profile(uid, &runtime))
    } else {
        None
    };
    Ok(view(uid, active, settings, inventory, error, apply_error))
}

fn check_changed_targets(
    original: &RoutingSettings,
    proposed: &RoutingSettings,
    inventory: &RoutingInventory,
) -> Result<()> {
    for module in proposed.modules.iter().filter(|module| module.is_active()) {
        let RouteAction::Target { name, .. } = &module.action else {
            continue;
        };
        if original
            .modules
            .iter()
            .any(|previous| previous.id == module.id && previous.action == module.action)
        {
            continue;
        }
        ensure!(
            matches!(inventory.status(&module.action), RouteStatus::Ready),
            "Module {}: target {name} is missing or its source is unavailable",
            module.id
        );
    }
    Ok(())
}

async fn publish_active(
    home: &Path,
    uid: &str,
    proposed: &RoutingSettings,
    apply: impl Future<Output = Result<()>>,
    core_committed: impl Fn() -> bool,
) -> Result<()> {
    let snapshot = capture_files(&[settings_path(home, uid), home.join(RUNTIME_CONFIG)]).await?;
    save_settings(home, uid, proposed).await?;
    let Err(error) = apply.await else { return Ok(()) };
    // A replacement core can load the candidate before a later lifecycle effect fails.
    if core_committed() {
        return Err(error.context("Routing settings applied, but a subsequent runtime operation failed"));
    }
    if let Err(restore) = restore_files(&snapshot).await {
        return Err(error.context(format!("Failed to restore previous configuration: {restore:#}")));
    }
    Err(error)
}

pub async fn save(uid: &str, proposed: RoutingSettings) -> Result<RoutingModulesView> {
    let _profile_write = PROFILE_WRITE_LOCK.lock().await;
    let config_write = Config::lock_config_write().await;
    let profiles = Config::profiles().await.data_arc();
    let (profiles, active) = selected_profile(&profiles, uid)?;
    let app_home = dirs::app_home_dir()?;
    let original = load_settings(&app_home, uid).await?;
    ensure!(proposed.revision == original.revision, RoutingEditFailure::Stale);
    let proposed = original.next_revision(proposed).context(RoutingEditFailure::Invalid)?;

    let manager = CoreManager::global();
    let update = active.then(|| manager.claim_config_update(&config_write)).transpose()?;
    let (candidate, inventory) = preview(&profiles, active, &proposed).await?;
    check_changed_targets(&original, &proposed, &inventory).context(RoutingEditFailure::Invalid)?;
    let config = candidate.config.as_ref().context("missing generated configuration")?;
    let yaml = Config::mapping_yaml(config)?;
    let outcome = CoreConfigValidator::global()
        .validate_config_outcome_with(&yaml)
        .await?;
    ensure!(outcome.is_valid(), "{outcome}");

    if let Some(update) = update.as_ref() {
        let runtime = Config::runtime().await;
        let before = runtime.data_arc();
        let core_committed = || !Arc::ptr_eq(&before, &runtime.data_arc());
        if let Err(error) = publish_active(
            &app_home,
            uid,
            &proposed,
            Box::pin(manager.apply_routing_runtime(update, candidate, &yaml)),
            core_committed,
        )
        .await
        {
            if core_committed() {
                Handle::refresh_clash();
                Handle::notify_profile_changed(&uid.into());
            }
            return Err(error);
        }
    } else {
        save_settings(&app_home, uid, &proposed).await?;
    }
    drop(update);
    drop(config_write);
    if active {
        logging_error!(Type::Config, Config::sync_dns_override().await);
        Handle::refresh_clash();
        tokio::spawn(close_rerouted_connections(original, proposed.clone()));
    }
    Handle::notify_profile_changed(&uid.into());
    Ok(view(uid, active, proposed, inventory, None, None))
}

/// Saves module routes the active subscription chose the way an edit on the Modules page is
/// saved, without those to a group the subscription does not have. Returns the IDs saved.
pub(crate) async fn save_provider_routes(uid: &str, routes: Vec<(String, RouteAction)>) -> Result<Vec<String>> {
    let view = read(uid).await?;
    let mut settings = view.settings;
    let mut saved = Vec::new();
    for (id, action) in routes {
        if matches!(action, RouteAction::Target { .. }) && !matches!(view.inventory.status(&action), RouteStatus::Ready)
        {
            logging!(
                info,
                Type::Config,
                "subscription route of module {id} skipped: no such group"
            );
            continue;
        }
        if let Some(module) = settings
            .modules
            .iter_mut()
            .find(|module| module.id == id && module.custom.is_none())
        {
            module.action = action;
            saved.push(id);
        }
    }
    if !saved.is_empty() {
        save(uid, settings).await?;
    }
    Ok(saved)
}

/// Closes the open connections whose route the saved modules changed. The core keeps the route
/// a connection opened with, so a browser's kept-alive connections would otherwise go on
/// through the old one for minutes; the programs reconnect at once through the new rules.
async fn close_rerouted_connections(before: RoutingSettings, after: RoutingSettings) {
    let changed = reroute::changed_modules(&before, &after);
    if changed.is_empty() {
        return;
    }
    let names = reroute::geosite_names(&changed);
    let browser = Config::verge().await.latest_arc().ru_browser().to_owned();
    // Without the categories nothing tells which connections a module covers: all are closed.
    let matchers = dirs::app_home_dir()
        .ok()
        .and_then(|home| reroute::load_geosite(&home.join("geosite.dat"), &names).ok())
        .and_then(|geosite| reroute::matchers(&changed, &geosite, &browser));
    let Ok(snapshot) = Handle::mihomo().get_connections().await else {
        return;
    };
    let mut closed = 0_usize;
    for connection in snapshot.connections.unwrap_or_default() {
        let metadata = &connection.metadata;
        let facts = ConnectionFacts {
            host: &metadata.host,
            sniff_host: &metadata.sniff_host,
            process: &metadata.process,
            process_path: &metadata.process_path,
            destination_ip: &metadata.destination_ip,
        };
        let affected = matchers
            .as_ref()
            .is_none_or(|matchers| matchers.iter().any(|matcher| matcher.matches(&facts)));
        if affected && Handle::mihomo().close_connection(&connection.id).await.is_ok() {
            closed += 1;
        }
    }
    logging!(
        info,
        Type::Config,
        "Closed {closed} connections rerouted by the saved modules (matchers: {})",
        matchers.is_some()
    );
}

/// Closes the connections of the browser the «Browser for Russian sites» module covered and of the
/// one it covers now, when the active profile has the module on: their open connections would
/// keep the old route for minutes.
pub(crate) async fn close_browser_connections(before: &str, after: &str) {
    let Some(uid) = Config::profiles().await.latest_arc().current.clone() else {
        return;
    };
    let Ok(home) = dirs::app_home_dir() else {
        return;
    };
    let active = load_settings(&home, &uid).await.is_ok_and(|settings| {
        settings
            .modules
            .iter()
            .any(|module| module.id == RU_BROWSER && module.is_active())
    });
    if !active {
        return;
    }
    let mut patterns = browsers::module_patterns(before);
    patterns.extend(browsers::module_patterns(after));
    let Ok(snapshot) = Handle::mihomo().get_connections().await else {
        return;
    };
    for connection in snapshot.connections.unwrap_or_default() {
        let path = &connection.metadata.process_path;
        if !path.is_empty() && patterns.iter().any(|pattern| browsers::wildcard_match(pattern, path)) {
            let _ = Handle::mihomo().close_connection(&connection.id).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routing_modules_subscription_apply_error_expires_with_the_runtime() {
        let runtime = clash_verge_draft::Draft::new(IRuntime::default());
        let error = SubscriptionApplyError {
            uid: "A".into(),
            runtime: Arc::downgrade(&runtime.data_arc()),
            detail: "invalid first rule".into(),
        };
        assert_eq!(
            error.for_profile("A", &runtime.data_arc()).as_deref(),
            Some("invalid first rule")
        );
        assert_eq!(error.for_profile("B", &runtime.data_arc()), None);
        runtime.edit_draft(|draft| draft.config = Some(Default::default()));
        runtime.apply();
        assert_eq!(error.for_profile("A", &runtime.data_arc()), None);
    }

    #[tokio::test]
    async fn routing_modules_failed_apply_keeps_settings_and_runtime_in_step() -> Result<()> {
        for (already_saved, committed) in [(false, false), (true, false), (true, true)] {
            let temp = tempfile::tempdir()?;
            let home = temp.path();
            let uid = "synthetic";
            let original = RoutingSettings::default();
            let original_bytes = if already_saved {
                save_settings(home, uid, &original).await?;
                let bytes = format!(" {}\n", serde_json::to_string(&original)?).into_bytes();
                tokio::fs::write(settings_path(home, uid), &bytes).await?;
                Some(bytes)
            } else {
                None
            };
            let mut edited = original.clone();
            edited.modules[0].action = RouteAction::Block;
            let next = original.next_revision(edited)?;
            let runtime = home.join(RUNTIME_CONFIG);
            tokio::fs::write(&runtime, "rules: ['MATCH,DIRECT']").await?;
            let apply = async {
                assert_eq!(load_settings(home, uid).await?, next);
                tokio::fs::write(&runtime, "rules: ['MATCH,REJECT']").await?;
                anyhow::bail!("injected apply failure")
            };
            assert!(publish_active(home, uid, &next, apply, || committed).await.is_err());
            assert_eq!(load_settings(home, uid).await?, if committed { next } else { original });
            if !committed {
                assert_eq!(tokio::fs::read(settings_path(home, uid)).await.ok(), original_bytes);
            }
            assert_eq!(
                tokio::fs::read_to_string(runtime).await?,
                if committed {
                    "rules: ['MATCH,REJECT']"
                } else {
                    "rules: ['MATCH,DIRECT']"
                }
            );
        }
        Ok(())
    }
}
