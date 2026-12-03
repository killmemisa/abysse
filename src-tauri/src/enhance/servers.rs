//! Puts the person's server choices on the subscription's servers while the config is built: the
//! edits of single servers, then one fingerprint for the whole subscription, then the fingerprint a
//! Reality node cannot do without. Nodes of proxy providers are fetched by the core itself and are
//! not reached here.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde_yaml_ng::{Mapping, Value};

use crate::config::{
    ProfileFingerprint, ServerEdit,
    server_tuning::{FINGERPRINT_KEY, is_reality},
};

/// What the build changed, for the screens.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ServerMarks {
    /// Names shown in place of the server names.
    pub labels: BTreeMap<std::string::String, std::string::String>,
    /// Servers with edited keys.
    pub edited: BTreeSet<std::string::String>,
    /// Every server as the subscription gave it, before the person's choices and Abysse's fixes.
    pub bases: HashMap<std::string::String, Mapping>,
}

pub fn apply(
    config: &mut Mapping,
    fingerprint: Option<ProfileFingerprint>,
    edits: &BTreeMap<std::string::String, ServerEdit>,
) -> ServerMarks {
    let mut marks = ServerMarks::default();
    let Some(Value::Sequence(proxies)) = config.get_mut("proxies") else {
        return marks;
    };
    for proxy in proxies {
        let Value::Mapping(node) = proxy else {
            continue;
        };
        let Some(name) = node.get("name").and_then(Value::as_str).map(str::to_owned) else {
            continue;
        };
        marks.bases.insert(name.clone(), node.clone());
        let edit = edits.get(&name);
        if let Some(edit) = edit {
            if let Some(label) = &edit.label {
                marks.labels.insert(name.clone(), label.clone());
            }
            if !edit.fields.is_empty() {
                put(node, &edit.fields);
                marks.edited.insert(name);
            }
        }
        if !edit.is_some_and(|edit| edit.fields.contains_key(FINGERPRINT_KEY)) {
            shape(node, fingerprint);
        }
    }
    marks
}

fn put(node: &mut Mapping, fields: &BTreeMap<std::string::String, serde_json::Value>) {
    for (key, value) in fields {
        if key == "name" {
            continue;
        }
        if value.is_null() {
            node.remove(key.as_str());
        } else if let Ok(value) = serde_yaml_ng::to_value(value) {
            node.insert(key.as_str().into(), value);
        }
    }
}

/// The nodes whose TLS hello Mihomo shapes after a browser.
fn shaped_by_fingerprint(node: &Mapping) -> bool {
    let kind = node
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    match kind.as_str() {
        "trojan" | "anytls" => true,
        "vless" | "vmess" => node.get("tls").and_then(Value::as_bool).unwrap_or(false) || is_reality(node),
        _ => false,
    }
}

fn shape(node: &mut Mapping, fingerprint: Option<ProfileFingerprint>) {
    if !shaped_by_fingerprint(node) {
        return;
    }
    let reality = is_reality(node);
    let chosen = match fingerprint {
        Some(ProfileFingerprint::Firefox) => Some("firefox"),
        Some(ProfileFingerprint::Safari) => Some("safari"),
        Some(ProfileFingerprint::Compatible) if !reality => Some("firefox120"),
        _ => None,
    };
    if let Some(chosen) = chosen {
        node.insert(FINGERPRINT_KEY.into(), chosen.into());
    }
    // Without a fingerprint Mihomo refuses a Reality node outright, and `random` picks iOS 14,
    // which current Reality servers turn away, in one run of six for the whole session.
    let unusable = match node.get(FINGERPRINT_KEY) {
        None | Some(Value::Null) => true,
        Some(Value::String(value)) => {
            let value = value.trim();
            value.is_empty() || value.eq_ignore_ascii_case("none") || value.eq_ignore_ascii_case("random")
        }
        Some(_) => false,
    };
    if reality && unusable {
        node.insert(FINGERPRINT_KEY.into(), "firefox".into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "proxies:
  - {name: reality, type: vless, server: r, port: 443, tls: true, reality-opts: {public-key: k}}
  - {name: random, type: vless, server: r, port: 443, tls: true, client-fingerprint: random, reality-opts: {public-key: k}}
  - {name: edge, type: vless, server: r, port: 443, tls: true, client-fingerprint: edge, reality-opts: {public-key: k}}
  - {name: tls, type: vless, server: t, port: 443, tls: true, client-fingerprint: chrome}
  - {name: plain, type: vless, server: p, port: 80}
  - {name: trojan, type: trojan, server: j, port: 443, password: x}
  - {name: hy2, type: hysteria2, server: h, port: 443, password: x}
";

    fn config() -> Mapping {
        serde_yaml_ng::from_str(SOURCE).unwrap_or_default()
    }

    fn node<'a>(config: &'a Mapping, name: &str) -> &'a Mapping {
        static EMPTY: std::sync::LazyLock<Mapping> = std::sync::LazyLock::new(Mapping::new);
        config["proxies"]
            .as_sequence()
            .and_then(|proxies| proxies.iter().find(|proxy| proxy["name"].as_str() == Some(name)))
            .and_then(Value::as_mapping)
            .unwrap_or(&EMPTY)
    }

    fn fingerprint(config: &Mapping, name: &str) -> Option<std::string::String> {
        node(config, name).get(FINGERPRINT_KEY)?.as_str().map(str::to_owned)
    }

    fn edit(label: Option<&str>, fields: serde_json::Value) -> ServerEdit {
        ServerEdit {
            label: label.map(str::to_owned),
            fields: serde_json::from_value(fields).unwrap_or_default(),
        }
    }

    #[test]
    fn reality_gets_a_fingerprint_it_can_connect_with_and_keeps_a_chosen_one() {
        let mut config = config();
        let marks = apply(&mut config, None, &BTreeMap::new());
        assert_eq!(fingerprint(&config, "reality").as_deref(), Some("firefox"));
        assert_eq!(fingerprint(&config, "random").as_deref(), Some("firefox"));
        // An explicit fingerprint still reaches older Reality servers; it is the subscription's call.
        assert_eq!(fingerprint(&config, "edge").as_deref(), Some("edge"));
        assert_eq!(fingerprint(&config, "tls").as_deref(), Some("chrome"));
        assert_eq!(fingerprint(&config, "plain"), None);
        assert_eq!(fingerprint(&config, "hy2"), None);
        assert!(marks.labels.is_empty() && marks.edited.is_empty());
        // The screens compare with the subscription's own servers, which never carry these fixes.
        assert_eq!(marks.bases.len(), 7);
        assert_eq!(
            marks.bases.get("reality").map(|base| base.get(FINGERPRINT_KEY)),
            Some(None)
        );
    }

    #[test]
    fn the_subscription_wide_choice_reaches_every_tls_node() {
        let mut config = config();
        let marks = apply(&mut config, Some(ProfileFingerprint::Safari), &BTreeMap::new());
        for name in ["reality", "random", "edge", "tls", "trojan"] {
            assert_eq!(fingerprint(&config, name).as_deref(), Some("safari"), "{name}");
        }
        assert_eq!(fingerprint(&config, "plain"), None);
        assert_eq!(fingerprint(&config, "hy2"), None);
        assert_eq!(
            marks
                .bases
                .get("tls")
                .and_then(|base| base.get(FINGERPRINT_KEY)?.as_str()),
            Some("chrome")
        );
    }

    #[test]
    fn the_compatible_start_leaves_reality_nodes_their_key_share() {
        let mut config = config();
        apply(&mut config, Some(ProfileFingerprint::Compatible), &BTreeMap::new());
        assert_eq!(fingerprint(&config, "tls").as_deref(), Some("firefox120"));
        assert_eq!(fingerprint(&config, "trojan").as_deref(), Some("firefox120"));
        assert_eq!(fingerprint(&config, "reality").as_deref(), Some("firefox"));
        assert_eq!(fingerprint(&config, "edge").as_deref(), Some("edge"));
    }

    #[test]
    fn an_edit_replaces_and_removes_keys_and_keeps_the_name() {
        let mut config = config();
        let edits = BTreeMap::from([
            (
                "tls".to_owned(),
                edit(
                    Some("Работа"),
                    serde_json::json!({
                        "name": "renamed",
                        "port": 8443,
                        "network": "ws",
                        "ws-opts": {"path": "/x"},
                        "client-fingerprint": "firefox",
                    }),
                ),
            ),
            (
                "reality".to_owned(),
                edit(None, serde_json::json!({"reality-opts": null})),
            ),
            ("plain".to_owned(), edit(Some("Дом"), serde_json::json!({}))),
        ]);
        let marks = apply(&mut config, Some(ProfileFingerprint::Safari), &edits);

        let tls = node(&config, "tls");
        assert_eq!(tls.get("port").and_then(Value::as_u64), Some(8443));
        assert_eq!(tls.get("network").and_then(Value::as_str), Some("ws"));
        assert_eq!(tls["ws-opts"]["path"].as_str(), Some("/x"));
        // The person's fingerprint wins over the subscription-wide one.
        assert_eq!(fingerprint(&config, "tls").as_deref(), Some("firefox"));
        assert!(node(&config, "renamed").is_empty());
        // Reality removed by the edit: a plain TLS node now, shaped by the subscription-wide choice.
        assert!(node(&config, "reality").get("reality-opts").is_none());
        assert_eq!(fingerprint(&config, "reality").as_deref(), Some("safari"));

        assert_eq!(marks.labels.get("tls").map(std::string::String::as_str), Some("Работа"));
        assert_eq!(marks.labels.get("plain").map(std::string::String::as_str), Some("Дом"));
        assert_eq!(
            marks.edited.iter().map(std::string::String::as_str).collect::<Vec<_>>(),
            ["reality", "tls"]
        );
        let base = marks.bases.get("tls");
        assert_eq!(base.and_then(|base| base.get("port")?.as_u64()), Some(443));
        assert_eq!(
            base.and_then(|base| base.get(FINGERPRINT_KEY)?.as_str()),
            Some("chrome")
        );
        assert!(base.is_some_and(|base| base.get("ws-opts").is_none()));
        assert!(marks.bases.contains_key("plain"));
    }

    #[test]
    fn an_edit_for_a_server_the_subscription_dropped_waits_unused() {
        let mut config = config();
        let edits = BTreeMap::from([("gone".to_owned(), edit(Some("Старый"), serde_json::json!({"port": 1})))]);
        let marks = apply(&mut config, None, &edits);
        assert!(marks.labels.is_empty() && marks.edited.is_empty());
    }
}
