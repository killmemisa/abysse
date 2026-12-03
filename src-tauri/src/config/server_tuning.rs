//! What the person changed about the servers of a subscription: one TLS fingerprint for all of
//! them, and edits of single servers. The subscription is kept as it came; the changes are put on
//! top of it every time the config is built, so its updates still reach every key nobody changed.

use std::collections::BTreeMap;

use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;
use serde_yaml_ng::{Mapping, Value};

/// One fingerprint for every node of a subscription; absent, each node keeps the subscription's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ProfileFingerprint {
    Firefox,
    Safari,
    /// TLS nodes without Reality open with a single packet and no ML-KEM key share
    /// (`firefox120`). Reality nodes keep theirs: current Reality servers require that key share.
    Compatible,
}

/// A change to one server. The core keeps the subscription's name, so the groups, rules, module
/// routes and remembered choices that name the server stay valid.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize, specta::Type)]
#[serde(default)]
pub struct ServerEdit {
    /// Shown in place of the name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<std::string::String>,
    /// Top-level keys of the server that replace the subscription's; null removes the key.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    #[specta(type = std::collections::HashMap<std::string::String, crate::ipc::JsonValue>)]
    pub fields: BTreeMap<std::string::String, Json>,
}

pub const FINGERPRINT_KEY: &str = "client-fingerprint";
pub const LABEL_LIMIT: usize = 64;
/// The fingerprints that reach current Reality servers: the ones carrying the ML-KEM key share.
pub const REALITY_FINGERPRINTS: [&str; 3] = ["chrome", "firefox", "safari"];
/// Every value Mihomo 1.19.34 knows.
const FINGERPRINTS: [&str; 13] = [
    "chrome",
    "firefox",
    "safari",
    "ios",
    "android",
    "edge",
    "360",
    "qq",
    "random",
    "chrome120",
    "firefox120",
    "safari16",
    "none",
];
const NETWORKS: [&str; 6] = ["tcp", "ws", "http", "h2", "grpc", "xhttp"];

/// A Reality node: one with Reality options.
pub fn is_reality(node: &Mapping) -> bool {
    matches!(node.get("reality-opts"), Some(Value::Mapping(_)))
}

impl ServerEdit {
    /// The edit as it is kept: a blank label and no fields mean no edit at all.
    pub fn normalized(mut self) -> Option<Self> {
        self.label = self
            .label
            .map(|label| label.trim().to_owned())
            .filter(|label| !label.is_empty());
        (self.label.is_some() || !self.fields.is_empty()).then_some(self)
    }

    /// Refuses a rename of the server, values the core cannot read, and a fingerprint a Reality
    /// node could never connect with. `base` is the server as the subscription gives it.
    pub fn validate(&self, base: &Mapping) -> Result<()> {
        if let Some(label) = &self.label {
            ensure!(
                label.chars().count() <= LABEL_LIMIT,
                "the name is longer than {LABEL_LIMIT} characters"
            );
        }
        for (key, value) in &self.fields {
            match key.as_str() {
                "name" => bail!("the server name cannot change; set a label instead"),
                "type" | "server" | "servername" | "sni" => {
                    if !value.is_null() {
                        // The core takes the value as written: a space at either end makes an
                        // address or a server name that never resolves.
                        let text = value.as_str().unwrap_or_default();
                        ensure!(!text.trim().is_empty(), "{key} must be text");
                        ensure!(!text.contains(char::is_whitespace), "{key} must not contain spaces");
                    }
                    ensure!(
                        !(value.is_null() && matches!(key.as_str(), "type" | "server")),
                        "{key} cannot be removed"
                    );
                }
                "port" => {
                    let port = value.as_u64().filter(|port| (1..=65535).contains(port));
                    ensure!(port.is_some(), "port must be a number from 1 to 65535");
                }
                "network" => {
                    if let Some(network) = value.as_str() {
                        ensure!(NETWORKS.contains(&network), "unknown network {network}");
                    } else {
                        ensure!(value.is_null(), "network must be text");
                    }
                }
                "tls" | "skip-cert-verify" | "udp" => {
                    ensure!(value.is_boolean() || value.is_null(), "{key} must be on or off");
                }
                "alpn" => {
                    let list = value.as_array().is_some_and(|items| items.iter().all(Json::is_string));
                    ensure!(list || value.is_null(), "alpn must be a list of names");
                }
                FINGERPRINT_KEY => {
                    if let Some(fingerprint) = value.as_str() {
                        ensure!(FINGERPRINTS.contains(&fingerprint), "unknown fingerprint {fingerprint}");
                    } else {
                        ensure!(value.is_null(), "{FINGERPRINT_KEY} must be text");
                    }
                }
                "reality-opts" => {
                    ensure!(value.is_object() || value.is_null(), "reality-opts must be a map");
                    // Without a key the core drops Reality silently and runs the server as plain TLS.
                    if value.is_object() {
                        let key = value.get("public-key").and_then(Json::as_str).unwrap_or_default();
                        ensure!(!key.trim().is_empty(), "a Reality server needs its public key");
                    }
                }
                _ => {}
            }
        }
        let reality = match self.fields.get("reality-opts") {
            Some(Json::Object(_)) => true,
            Some(_) => false,
            None => is_reality(base),
        };
        if reality && let Some(value) = self.fields.get(FINGERPRINT_KEY) {
            let fingerprint = value.as_str().unwrap_or_default();
            ensure!(
                REALITY_FINGERPRINTS.contains(&fingerprint),
                "a Reality server connects only with chrome, firefox or safari"
            );
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(fields: Json) -> ServerEdit {
        ServerEdit {
            label: None,
            fields: serde_json::from_value(fields).unwrap_or_default(),
        }
    }

    fn node(source: &str) -> Mapping {
        serde_yaml_ng::from_str(source).unwrap_or_default()
    }

    #[test]
    fn an_empty_edit_is_no_edit() {
        let blank = ServerEdit {
            label: Some("  ".into()),
            fields: BTreeMap::new(),
        };
        assert_eq!(blank.normalized(), None);
        let named = ServerEdit {
            label: Some(" Работа ".into()),
            fields: BTreeMap::new(),
        };
        assert_eq!(
            named.normalized().and_then(|edit| edit.label).as_deref(),
            Some("Работа")
        );
    }

    #[test]
    fn the_name_never_changes_and_values_must_be_readable() {
        let base = node("{name: a, type: vless, server: h, port: 443}");
        assert!(edit(serde_json::json!({"name": "b"})).validate(&base).is_err());
        assert!(edit(serde_json::json!({"port": 0})).validate(&base).is_err());
        assert!(edit(serde_json::json!({"port": "443"})).validate(&base).is_err());
        assert!(edit(serde_json::json!({"server": "a b"})).validate(&base).is_err());
        assert!(edit(serde_json::json!({"server": "h.example "})).validate(&base).is_err());
        assert!(edit(serde_json::json!({"servername": " h.example"})).validate(&base).is_err());
        assert!(edit(serde_json::json!({"server": null})).validate(&base).is_err());
        assert!(edit(serde_json::json!({"network": "quic"})).validate(&base).is_err());
        assert!(
            edit(serde_json::json!({"client-fingerprint": "opera"}))
                .validate(&base)
                .is_err()
        );
        assert!(
            edit(serde_json::json!({"server": "h2", "port": 8443, "network": "ws", "ws-opts": {"path": "/x"}}))
                .validate(&base)
                .is_ok()
        );
    }

    #[test]
    fn a_reality_server_takes_only_fingerprints_that_reach_current_servers() {
        let reality = node("{name: a, type: vless, tls: true, reality-opts: {public-key: k}}");
        assert!(
            edit(serde_json::json!({"client-fingerprint": "edge"}))
                .validate(&reality)
                .is_err()
        );
        assert!(
            edit(serde_json::json!({"client-fingerprint": "firefox"}))
                .validate(&reality)
                .is_ok()
        );
        // Removing Reality frees the choice; adding it narrows it.
        assert!(
            edit(serde_json::json!({"reality-opts": null, "client-fingerprint": "firefox120"}))
                .validate(&reality)
                .is_ok()
        );
        let tls = node("{name: b, type: vless, tls: true}");
        assert!(
            edit(serde_json::json!({"client-fingerprint": "firefox120"}))
                .validate(&tls)
                .is_ok()
        );
        assert!(edit(serde_json::json!({"reality-opts": {"public-key": " "}})).validate(&tls).is_err());
        assert!(edit(serde_json::json!({"reality-opts": {"short-id": "ab"}})).validate(&tls).is_err());
        assert!(
            edit(serde_json::json!({"reality-opts": {"public-key": "k"}, "client-fingerprint": "firefox120"}))
                .validate(&tls)
                .is_err()
        );
    }

    #[test]
    fn the_choices_are_kept_in_the_profile_file_as_written() -> anyhow::Result<()> {
        let saved = serde_yaml_ng::to_string(&ServerEdit {
            label: Some("Работа".into()),
            fields: serde_json::from_value(serde_json::json!({"port": 8443, "ws-opts": null}))?,
        })?;
        let read: ServerEdit = serde_yaml_ng::from_str(&saved)?;
        assert_eq!(read.fields.get("port"), Some(&serde_json::json!(8443)));
        assert_eq!(read.fields.get("ws-opts"), Some(&Json::Null));
        assert_eq!(
            serde_yaml_ng::from_str::<ProfileFingerprint>("compatible")?,
            ProfileFingerprint::Compatible
        );
        Ok(())
    }
}
