//! Settings a subscription's provider chooses for Abysse in the response headers of the
//! subscription, which a panel such as Remnawave can vary by request (its response rules match
//! the client's headers, `x-hwid` included).
//!
//! Only the keys read here exist: anything else is ignored, so a provider can never reach the
//! core's own options, open the computer to others or run code.

use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

use anyhow::{Context as _, Result};
use base64::{
    Engine as _, alphabet,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig},
};
use clash_verge_logging::{Type, logging};
use reqwest::header::{HeaderMap, HeaderValue};
use serde::{Deserialize, Serialize};
use tauri::Url;

use super::{
    SubscriptionRoute,
    routing_modules::{RouteAction, TargetKind, catalog::BUILTINS, is_valid_target_name},
};

pub const MAIN_SWITCH: &str = "main_switch";
pub const SUBSCRIPTION_ROUTE: &str = "subscription_route";
pub const KILL_SWITCH: &str = "kill_switch";
pub const MAIN_SWITCH_DEFAULT: &str = "tun_mode";
const STATE_FILE: &str = "provider-settings.json";
const ANNOUNCE_LIMIT: usize = 500;
const URL_LIMIT: usize = 2048;

/// What a subscription's last response asked for, checked and ready to apply.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(default)]
pub struct ProviderOffer {
    /// What the Home button turns on: `tun_mode` or `system_proxy`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub main_switch: Option<String>,
    /// `vpn_first`, `vpn_only` or `direct`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subscription_route: Option<String>,
    /// Read only where Abysse has a kill switch: Windows, through the service.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kill_switch: Option<bool>,
    /// Routes of built-in modules by module ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub modules: BTreeMap<String, RouteAction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub announce: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub support_url: Option<String>,
}

/// Matches a header by its name or after a storage service's metadata prefix such as `x-amz-meta-`.
fn named(name: &str, key: &str) -> bool {
    name.strip_suffix(key)
        .is_some_and(|prefix| prefix.is_empty() || prefix.ends_with('-'))
}

fn abysse_key(name: &str) -> Option<&str> {
    if name.starts_with("abysse-") {
        return Some(name);
    }
    name.find("-abysse-").map(|at| &name[at + 1..])
}

/// A header's text; `base64:` before it carries any characters, as Remnawave sends `announce`.
fn header_text(value: &HeaderValue) -> Option<String> {
    let raw = std::str::from_utf8(value.as_bytes()).ok()?.trim();
    let text = match raw.strip_prefix("base64:") {
        Some(encoded) => {
            let lenient = GeneralPurpose::new(
                &alphabet::STANDARD,
                GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
            );
            String::from_utf8(lenient.decode(encoded.trim()).ok()?).ok()?
        }
        None => raw.to_owned(),
    };
    Some(text.trim().to_owned())
}

fn main_switch(value: &str) -> Option<&'static str> {
    match value.to_ascii_lowercase().replace('_', "-").as_str() {
        "tun" | "tun-mode" => Some("tun_mode"),
        "proxy" | "system-proxy" => Some("system_proxy"),
        _ => None,
    }
}

fn subscription_route(value: &str) -> Option<&'static str> {
    let value = value.to_ascii_lowercase().replace('-', "_");
    [
        SubscriptionRoute::VpnFirst,
        SubscriptionRoute::VpnOnly,
        SubscriptionRoute::Direct,
    ]
    .into_iter()
    .map(SubscriptionRoute::as_str)
    .find(|route| *route == value)
}

fn switch(value: &str) -> Option<bool> {
    match value.to_ascii_lowercase().as_str() {
        "on" | "true" => Some(true),
        "off" | "false" => Some(false),
        _ => None,
    }
}

fn module_route(value: &str) -> Option<RouteAction> {
    if let Some(name) = value.strip_prefix("group:") {
        let name = name.trim();
        return is_valid_target_name(name).then(|| RouteAction::Target {
            name: name.to_owned(),
            target_kind: TargetKind::Group,
            provider: None,
        });
    }
    match value.to_ascii_lowercase().as_str() {
        "subscription" => Some(RouteAction::Subscription),
        "direct" => Some(RouteAction::Direct),
        "block" => Some(RouteAction::Block),
        _ => None,
    }
}

fn announce(text: &str) -> Option<String> {
    let text: String = text
        .replace("\\n", "\n")
        .chars()
        .filter(|c| *c == '\n' || !c.is_control())
        .take(ANNOUNCE_LIMIT)
        .collect();
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

/// Only a web page: another scheme could start any program registered for it.
fn support_url(text: &str) -> Option<String> {
    let url = Url::parse(text).ok()?;
    (url.scheme() == "https" && url.host_str().is_some() && url.as_str().len() <= URL_LIMIT)
        .then(|| url.as_str().to_owned())
}

impl ProviderOffer {
    pub fn from_headers(headers: &HeaderMap) -> Option<Self> {
        Self::parse(headers, crate::core::kill_switch::SUPPORTED)
    }

    fn parse(headers: &HeaderMap, kill_switch: bool) -> Option<Self> {
        let mut offer = Self::default();
        for (name, value) in headers {
            let name = name.as_str();
            let text = header_text(value);
            if named(name, "announce") {
                offer.announce = text.as_deref().and_then(announce);
            } else if named(name, "support-url") {
                offer.support_url = text.as_deref().and_then(support_url);
                if offer.support_url.is_none() {
                    logging!(
                        info,
                        Type::Config,
                        "subscription setting support-url ignored: not an https link"
                    );
                }
            } else if let Some(key) = abysse_key(name) {
                if key == "abysse-kill-switch" && !kill_switch {
                    logging!(
                        info,
                        Type::Config,
                        "subscription setting {key} ignored: no kill switch on this system"
                    );
                } else if !text.is_some_and(|text| offer.accept(key, &text)) {
                    logging!(
                        info,
                        Type::Config,
                        "subscription setting {key} ignored: unknown key or value"
                    );
                }
            }
        }
        (offer != Self::default()).then_some(offer)
    }

    fn accept(&mut self, key: &str, value: &str) -> bool {
        let accepted = match key {
            "abysse-main-button" => main_switch(value).map(|value| self.main_switch = Some(value.into())),
            "abysse-subscription-route" => {
                subscription_route(value).map(|value| self.subscription_route = Some(value.into()))
            }
            "abysse-kill-switch" => switch(value).map(|on| self.kill_switch = Some(on)),
            _ => key
                .strip_prefix("abysse-module-")
                .filter(|id| BUILTINS.iter().any(|builtin| builtin.id == *id))
                .zip(module_route(value))
                .map(|(id, route)| {
                    self.modules.insert(id.to_owned(), route);
                }),
        };
        accepted.is_some()
    }
}

/// A module route as the state file keeps it; equal routes give equal text.
pub fn route_text(route: &RouteAction) -> String {
    serde_json::to_string(route).unwrap_or_default()
}

pub fn module_key(uid: &str, id: &str) -> String {
    format!("module:{uid}:{id}")
}

/// What Abysse remembers of each setting a subscription offered.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(default)]
pub struct ProviderState {
    /// The value Abysse last set for the subscription, by setting.
    pub managed: BTreeMap<String, String>,
    /// Settings the person chose; the subscription no longer sets them.
    pub owned: BTreeSet<String>,
}

/// One setting's entry, to put back when the value could not be written.
pub type Entry = (Option<String>, bool);

/// A setting the subscription may choose, with the value in force and Abysse's default.
pub struct Setting<'a> {
    pub key: &'a str,
    pub current: &'a str,
    pub default: &'a str,
    pub offered: Option<&'a str>,
}

/// A value to write, with the setting's entry to put back if writing fails.
#[derive(Debug)]
pub struct Write {
    pub key: String,
    pub value: String,
    pub before: Entry,
}

impl ProviderState {
    pub async fn load(home: &Path) -> Self {
        let Ok(bytes) = tokio::fs::read(home.join(STATE_FILE)).await else {
            return Self::default();
        };
        serde_json::from_slice(&bytes).unwrap_or_else(|_| {
            logging!(
                warn,
                Type::Config,
                "{STATE_FILE} is unreadable; subscription settings start anew"
            );
            Self::default()
        })
    }

    pub async fn save(&self, home: &Path) -> Result<()> {
        tokio::fs::write(home.join(STATE_FILE), serde_json::to_vec_pretty(self)?)
            .await
            .with_context(|| format!("failed to write {STATE_FILE}"))
    }

    /// The values to write. Without the person's permission nothing is written or remembered;
    /// `reset` names the setting whose subscription value the person asked back.
    pub fn plan(&mut self, allowed: bool, reset: Option<&str>, settings: &[Setting<'_>]) -> Vec<Write> {
        if !allowed {
            return Vec::new();
        }
        settings
            .iter()
            .filter_map(|setting| {
                if reset == Some(setting.key) {
                    self.reset(setting.key, setting.current);
                }
                let before = self.entry(setting.key);
                let value = self.decide(setting.key, setting.current, setting.default, setting.offered)?;
                Some(Write {
                    key: setting.key.to_owned(),
                    value,
                    before,
                })
            })
            .collect()
    }

    pub fn entry(&self, key: &str) -> Entry {
        (self.managed.get(key).cloned(), self.owned.contains(key))
    }

    pub fn restore(&mut self, key: &str, (managed, owned): Entry) {
        match managed {
            Some(value) => self.managed.insert(key.to_owned(), value),
            None => self.managed.remove(key),
        };
        if owned {
            self.owned.insert(key.to_owned());
        } else {
            self.owned.remove(key);
        }
    }

    /// The value to write for one setting, if any.
    ///
    /// The subscription's value applies while the setting holds what Abysse last set for it; a
    /// setting the person changed stays theirs. One already changed from Abysse's default before
    /// the subscription offered anything counts as the person's too. When the subscription stops
    /// offering a value, the setting returns to the default.
    pub fn decide(&mut self, key: &str, current: &str, default: &str, offered: Option<&str>) -> Option<String> {
        if self.owned.contains(key) {
            return None;
        }
        let target = match self.managed.get(key) {
            Some(written) if written != current => {
                self.managed.remove(key);
                self.owned.insert(key.to_owned());
                return None;
            }
            Some(_) => offered.unwrap_or(default),
            None => {
                let offered = offered?;
                if current != default && current != offered {
                    self.owned.insert(key.to_owned());
                    return None;
                }
                offered
            }
        };
        match offered {
            Some(offered) => self.managed.insert(key.to_owned(), offered.to_owned()),
            None => self.managed.remove(key),
        };
        (target != current).then(|| target.to_owned())
    }

    /// The person asked for the subscription's value back: the next decision writes it.
    pub fn reset(&mut self, key: &str, current: &str) {
        self.owned.remove(key);
        self.managed.insert(key.to_owned(), current.to_owned());
    }

    /// Forgets module settings of profiles that no longer exist.
    pub fn retain_profiles(&mut self, exists: impl Fn(&str) -> bool) {
        let keep = |key: &String| {
            key.strip_prefix("module:")
                .and_then(|rest| rest.split_once(':'))
                .is_none_or(|(uid, _)| exists(uid))
        };
        self.managed.retain(|key, _| keep(key));
        self.owned.retain(keep);
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    fn offer_on(kill_switch: bool, pairs: &[(&str, &str)]) -> Option<ProviderOffer> {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            headers.insert(
                reqwest::header::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                HeaderValue::from_str(value).unwrap(),
            );
        }
        ProviderOffer::parse(&headers, kill_switch)
    }

    fn offer(pairs: &[(&str, &str)]) -> Option<ProviderOffer> {
        offer_on(true, pairs)
    }

    #[test]
    fn reads_the_allowed_keys_in_plain_and_base64_form() {
        let encoded = |text: &str| format!("base64:{}", base64::engine::general_purpose::STANDARD.encode(text));
        let offer = offer(&[
            ("abysse-main-button", "proxy"),
            ("x-amz-meta-abysse-subscription-route", "VPN-ONLY"),
            ("abysse-module-youtube", &encoded("group:🇳🇱 Нидерланды")),
            ("abysse-module-russia-apps", "direct"),
            ("announce", &encoded("Сервер переехал")),
            ("support-url", "https://t.me/support"),
            ("profile-update-interval", "12"),
        ])
        .unwrap();
        assert_eq!(offer.main_switch.as_deref(), Some("system_proxy"));
        assert_eq!(offer.subscription_route.as_deref(), Some("vpn_only"));
        assert_eq!(
            offer.modules["youtube"],
            RouteAction::Target {
                name: "🇳🇱 Нидерланды".into(),
                target_kind: TargetKind::Group,
                provider: None
            }
        );
        assert_eq!(offer.modules["russia-apps"], RouteAction::Direct);
        assert_eq!(offer.announce.as_deref(), Some("Сервер переехал"));
        assert_eq!(offer.support_url.as_deref(), Some("https://t.me/support"));
    }

    #[test]
    fn ignores_unknown_and_forbidden_keys_and_invalid_values() {
        assert_eq!(
            offer(&[
                ("abysse-merge", "proxies: []"),
                ("abysse-script", "function main(config) { return config }"),
                ("abysse-local-port-open", "true"),
                ("abysse-local-port-password", "secret"),
                ("abysse-external-controller", "0.0.0.0:9090"),
                ("abysse-allow-lan", "true"),
                ("abysse-kill-switch-lan", "off"),
                ("abysse-kill-switch", "maybe"),
                ("abysse-main-button", "global"),
                ("abysse-module-unknown", "direct"),
                ("abysse-module-youtube", "proxy"),
                ("support-url", "file:///C:/Windows/System32/calc.exe"),
                ("allow-lan", "true"),
            ]),
            None
        );
    }

    #[test]
    fn the_kill_switch_is_read_only_where_abysse_has_one() {
        for (value, on) in [("on", true), ("OFF", false), ("true", true), ("false", false)] {
            let offer = offer(&[("abysse-kill-switch", value)]).unwrap();
            assert_eq!(offer.kill_switch, Some(on), "{value}");
        }
        // macOS has no kill switch: the key is left out, so nothing is marked there.
        assert_eq!(offer_on(false, &[("abysse-kill-switch", "on")]), None);
        let offer = offer_on(false, &[("abysse-kill-switch", "on"), ("abysse-main-button", "tun")]).unwrap();
        assert_eq!(offer.kill_switch, None);
        assert_eq!(offer.main_switch.as_deref(), Some("tun_mode"));
    }

    #[test]
    fn the_subscription_turns_the_kill_switch_on_and_off_but_never_against_the_person() {
        let kill_switch = |current, offered| Setting {
            key: KILL_SWITCH,
            current,
            default: "off",
            offered,
        };
        let mut state = ProviderState::default();
        let on = state.plan(true, None, &[kill_switch("off", Some("on"))]);
        assert_eq!(on[0].value, "on");
        let off = state.plan(true, None, &[kill_switch("on", Some("off"))]);
        assert_eq!(off[0].value, "off");
        // The subscription turned it on again, and the person turned it off: it stays off.
        state.plan(true, None, &[kill_switch("off", Some("on"))]);
        assert!(state.plan(true, None, &[kill_switch("off", Some("on"))]).is_empty());
        assert!(state.owned.contains(KILL_SWITCH));
        // Turned on by the person before the subscription offered «off»: it stays on.
        let mut state = ProviderState::default();
        assert!(state.plan(true, None, &[kill_switch("on", Some("off"))]).is_empty());
    }

    #[test]
    fn the_subscription_sets_a_setting_until_the_person_changes_it() {
        let mut state = ProviderState::default();
        // Untouched: the subscription's value is written.
        assert_eq!(
            state
                .decide(MAIN_SWITCH, "tun_mode", "tun_mode", Some("system_proxy"))
                .as_deref(),
            Some("system_proxy")
        );
        // A new value from the subscription follows while the setting is still its.
        assert_eq!(
            state
                .decide(MAIN_SWITCH, "system_proxy", "tun_mode", Some("tun_mode"))
                .as_deref(),
            Some("tun_mode")
        );
        // The person chose another value: it stays, whatever the subscription says later.
        assert_eq!(
            state.decide(MAIN_SWITCH, "system_proxy", "tun_mode", Some("tun_mode")),
            None
        );
        assert_eq!(state.decide(MAIN_SWITCH, "system_proxy", "tun_mode", None), None);
        assert!(state.owned.contains(MAIN_SWITCH));
        // Until they ask for the subscription's value back.
        state.reset(MAIN_SWITCH, "system_proxy");
        assert_eq!(
            state
                .decide(MAIN_SWITCH, "system_proxy", "tun_mode", Some("tun_mode"))
                .as_deref(),
            Some("tun_mode")
        );
        assert_eq!(state.managed[MAIN_SWITCH], "tun_mode");
    }

    #[test]
    fn a_choice_made_before_the_offer_stays_and_a_withdrawn_offer_restores_the_default() {
        let mut state = ProviderState::default();
        assert_eq!(
            state.decide(SUBSCRIPTION_ROUTE, "direct", "vpn_first", Some("vpn_only")),
            None
        );
        assert!(state.owned.contains(SUBSCRIPTION_ROUTE));

        let key = module_key("R1", "youtube");
        let direct = route_text(&RouteAction::Direct);
        let subscription = route_text(&RouteAction::Subscription);
        assert_eq!(
            state.decide(&key, &subscription, &subscription, Some(&direct)),
            Some(direct.clone())
        );
        assert_eq!(
            state.decide(&key, &direct, &subscription, None),
            Some(subscription.clone())
        );
        assert!(!state.managed.contains_key(&key) && !state.owned.contains(&key));
        // Nothing offered and nothing set: nothing happens.
        assert_eq!(state.decide(&key, &subscription, &subscription, None), None);
    }

    #[test]
    fn without_permission_nothing_is_written_or_remembered() {
        let mut state = ProviderState::default();
        let settings = [Setting {
            key: MAIN_SWITCH,
            current: "tun_mode",
            default: "tun_mode",
            offered: Some("system_proxy"),
        }];
        assert!(state.plan(false, Some(MAIN_SWITCH), &settings).is_empty());
        assert_eq!(state, ProviderState::default());
        let writes = state.plan(true, None, &settings);
        assert_eq!(writes.len(), 1);
        assert_eq!(writes[0].value, "system_proxy");
    }

    #[test]
    fn module_settings_of_deleted_profiles_are_forgotten() {
        let mut state = ProviderState::default();
        state.managed.insert(MAIN_SWITCH.into(), "tun_mode".into());
        state.managed.insert(module_key("R1", "youtube"), "x".into());
        state.owned.insert(module_key("R2", "discord"));
        state.retain_profiles(|uid| uid == "R1");
        assert_eq!(state.managed.len(), 2);
        assert!(state.owned.is_empty());
    }
}
