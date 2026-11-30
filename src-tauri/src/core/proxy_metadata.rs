use super::proxy_view::{ProxyNodeSource, ProxyViewV1};
use serde_yaml_ng::{Mapping, Value};
use std::{collections::BTreeMap, io::Read as _, path::Path};

#[derive(Clone, Debug, PartialEq, Eq)]
struct Metadata {
    protocol: String,
    transport: Option<String>,
    security: Option<String>,
}

fn metadata(node: &Value, overrides: Option<&Mapping>) -> Option<Metadata> {
    let field = |name: &str| {
        overrides
            .and_then(|options| options.get(name))
            .or_else(|| node.get(name))
    };
    let protocol = node.get("type")?.as_str()?.to_ascii_lowercase();
    let transport = field("network")
        .or_else(|| field("transport"))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_ascii_uppercase)
        .or_else(|| {
            matches!(
                protocol.as_str(),
                "vless" | "vmess" | "trojan" | "anytls" | "http" | "socks5" | "ssh"
            )
            .then(|| "TCP".into())
        });
    let tls = field("tls").and_then(Value::as_bool).unwrap_or(false)
        || matches!(
            protocol.as_str(),
            "trojan" | "anytls" | "hysteria" | "hysteria2" | "tuic"
        );
    let reality = field("reality-opts")
        .and_then(|options| options.get("public-key"))
        .and_then(Value::as_str)
        .is_some_and(|key| !key.is_empty());
    let security = tls.then(|| if reality { "REALITY" } else { "TLS" }.to_owned());
    Some(Metadata {
        protocol,
        transport,
        security,
    })
}

fn collect(nodes: Option<&Value>, overrides: Option<&Mapping>) -> BTreeMap<String, Metadata> {
    let mut result = BTreeMap::new();
    let prefix = overrides
        .and_then(|options| options.get("additional-prefix"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let suffix = overrides
        .and_then(|options| options.get("additional-suffix"))
        .and_then(Value::as_str)
        .unwrap_or("");
    for node in nodes.and_then(Value::as_sequence).into_iter().flatten() {
        if let Some(name) = node.get("name").and_then(Value::as_str)
            && let Some(details) = metadata(node, overrides)
        {
            result.insert(format!("{prefix}{name}{suffix}"), details);
        }
    }
    result
}

pub(crate) fn cached_nodes(provider: &Value, home: &Path) -> Option<Value> {
    let path = provider.get("path")?.as_str()?;
    let candidate = home.join(path);
    if !candidate.starts_with(home) {
        return None;
    }
    let path = candidate.canonicalize().ok()?;
    let home = home.canonicalize().ok()?;
    if !path.starts_with(home) {
        return None;
    }
    // Only inspect an existing local cache. Metadata must never download a subscription.
    const LIMIT: u64 = 8 * 1024 * 1024;
    let file = std::fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > LIMIT {
        return None;
    }
    serde_yaml_ng::from_slice(&bytes).ok()
}

pub fn enrich(view: &mut ProxyViewV1, config: &Mapping, home: &Path) {
    let core = collect(config.get("proxies"), None);
    let mut providers = BTreeMap::new();
    if let Some(configs) = config.get("proxy-providers").and_then(Value::as_mapping) {
        for (name, provider) in configs {
            let Some(name) = name.as_str() else { continue };
            let overrides = provider.get("override").and_then(Value::as_mapping);
            let cached = cached_nodes(provider, home);
            let nodes = cached
                .as_ref()
                .and_then(|value| value.get("proxies"))
                .or_else(|| provider.get("payload"));
            providers.insert(name.to_owned(), collect(nodes, overrides));
        }
    }
    for node in view.records.values_mut() {
        let details = match &node.source {
            ProxyNodeSource::Core { proxy_name } => core.get(proxy_name),
            ProxyNodeSource::Provider {
                provider_name,
                proxy_name,
            } => providers.get(provider_name).and_then(|nodes| nodes.get(proxy_name)),
        };
        if let Some(details) = details {
            let actual = node.proxy_type.as_str().to_ascii_lowercase();
            let protocol = match details.protocol.as_str() {
                "ss" => "shadowsocks",
                "ssr" => "shadowsocksr",
                value => value,
            };
            if protocol == actual {
                node.transport.clone_from(&details.transport);
                node.security.clone_from(&details.security);
            }
        }
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;
    use crate::core::proxy_view::{ProxyViewBuilder, ProxyViewInput};
    use std::collections::HashMap;
    use tauri_plugin_mihomo::models::{Proxies, Proxy, ProxyProvider, ProxyProviders, ProxyType, VehicleType};

    #[test]
    fn transport_metadata_preserves_provider_identity_and_never_exposes_credentials() {
        let node = || Proxy {
            name: "same".into(),
            proxy_type: ProxyType::Vless,
            ..Proxy::default()
        };
        let mut view = ProxyViewBuilder::build(ProxyViewInput {
            runtime_group_order: vec![],
            group_scopes: Default::default(),
            proxies: Proxies {
                proxies: HashMap::from([("same".into(), node())]),
            },
            providers: Some(ProxyProviders {
                providers: HashMap::from([(
                    "other".into(),
                    ProxyProvider {
                        vehicle_type: VehicleType::Inline,
                        proxies: vec![node()],
                        ..ProxyProvider::default()
                    },
                )]),
            }),
        });
        let config: Mapping = serde_yaml_ng::from_str("proxies:\n  - {name: same, type: vless, tls: true, uuid: secret-credential, reality-opts: {public-key: secret-key}}\nproxy-providers:\n  other:\n    type: inline\n    payload:\n      - {name: same, type: vless, network: ws, tls: true}\n").unwrap();
        enrich(&mut view, &config, Path::new("unused"));
        let core = &view.records["c:0"];
        let provider = &view.records["p:0:0"];
        assert_eq!(core.transport.as_deref(), Some("TCP"));
        assert_eq!(core.security.as_deref(), Some("REALITY"));
        assert_eq!(provider.transport.as_deref(), Some("WS"));
        assert_eq!(provider.security.as_deref(), Some("TLS"));
        assert!(!serde_json::to_string(&view).unwrap().contains("secret-"));
    }

    #[test]
    fn transport_uses_configuration_not_udp_support_or_server_name() {
        let node: Value =
            serde_yaml_ng::from_str("name: 'TLS reality xhttp'\ntype: vless\nudp: true\ntls: true\nnetwork: xhttp")
                .unwrap();
        let details = metadata(&node, None).unwrap();
        assert_eq!(details.transport.as_deref(), Some("XHTTP"));
        assert_eq!(details.security.as_deref(), Some("TLS"));
        let node: Value =
            serde_yaml_ng::from_str("type: vless\ntls: true\nreality-opts: {public-key: example}").unwrap();
        let details = metadata(&node, None).unwrap();
        assert_eq!(details.transport.as_deref(), Some("TCP"));
        assert_eq!(details.security.as_deref(), Some("REALITY"));
        let node: Value = serde_yaml_ng::from_str("type: mieru\ntransport: UDP").unwrap();
        assert_eq!(metadata(&node, None).unwrap().transport.as_deref(), Some("UDP"));
        let node: Value = serde_yaml_ng::from_str("type: ss\nudp: true").unwrap();
        assert_eq!(metadata(&node, None).unwrap().transport, None);
    }
}
