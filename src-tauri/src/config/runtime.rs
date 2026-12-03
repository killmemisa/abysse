use serde_yaml_ng::{Mapping, Value};
use smartstring::alias::String;
use std::collections::{BTreeMap, HashMap, HashSet};

use crate::enhance::field::use_keys;

const PATCH_CONFIG_INNER: [&str; 5] = ["allow-lan", "ipv6", "log-level", "unified-delay", "tunnels"];

#[derive(Default, Clone)]
pub struct IRuntime {
    pub config: Option<Mapping>,
    pub(crate) dns_override: Option<super::dns::DnsOverrideState>,
    /// macOS: the network's DNS servers put where the config said `system`, if any.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub(crate) system_dns: Option<Vec<std::string::String>>,
    // Keys seen in the profile pipeline, including merge and script output.
    pub exists_keys: HashSet<String>,
    // TODO 或许可以用 FixMap 来存储以提升效率
    pub chain_logs: HashMap<String, Vec<(String, String)>>,
    /// What the person's server choices changed in this config.
    pub(crate) servers: crate::enhance::servers::ServerMarks,
}

impl IRuntime {
    #[inline]
    pub fn patch_config(&mut self, patch: &Mapping) {
        let config = if let Some(config) = self.config.as_mut() {
            config
        } else {
            return;
        };

        for key in PATCH_CONFIG_INNER.iter() {
            if let Some(value) = patch.get(key) {
                config.insert((*key).into(), value.clone());
            }
        }

        let Some(patch_tun) = patch.get("tun") else {
            return;
        };

        let tun_key = Value::from("tun");
        if !matches!(config.get(&tun_key), Some(Value::Mapping(_))) {
            config.insert(tun_key.clone(), Value::Mapping(Mapping::new()));
        }

        if let (Some(patch_tun_mapping), Some(Value::Mapping(tun))) = (patch_tun.as_mapping(), config.get_mut(&tun_key))
        {
            for key in use_keys(patch_tun_mapping) {
                if let Some(value) = patch_tun_mapping.get(key.as_str()) {
                    tun.insert(Value::from(key.as_str()), value.clone());
                }
            }
        }
    }

    /// Rebuilds `dialer-proxy` links from an ordered proxy chain, or removes them for `None`.
    #[inline]
    pub fn update_proxy_chain_config(&mut self, proxy_chain_config: Option<Value>) {
        let config = if let Some(config) = self.config.as_mut() {
            config
        } else {
            return;
        };

        if let Some(Value::Sequence(proxies)) = config.get_mut("proxies") {
            proxies.iter_mut().for_each(|proxy| {
                if let Some(proxy) = proxy.as_mapping_mut()
                    && proxy.get("dialer-proxy").is_some()
                {
                    proxy.remove("dialer-proxy");
                }
            });
        }

        if let Some(Value::Sequence(dialer_proxies)) = proxy_chain_config
            && let Some(Value::Sequence(proxies)) = config.get_mut("proxies")
        {
            for (i, dialer_proxy) in dialer_proxies.iter().enumerate() {
                if let Some(Value::Mapping(proxy)) =
                    proxies.iter_mut().find(|proxy| proxy.get("name") == Some(dialer_proxy))
                    && i != 0
                    && let Some(dialer_proxy) = dialer_proxies.get(i - 1)
                {
                    proxy.insert("dialer-proxy".into(), dialer_proxy.to_owned());
                }
            }
        }
    }

    /// The description the subscription gives each server, by server name. Remnawave sends a
    /// host's «Server description» as `serverDescription`, only to the clients it counts as
    /// extended.
    pub fn server_descriptions(&self) -> BTreeMap<std::string::String, std::string::String> {
        let Some(Value::Sequence(proxies)) = self.config.as_ref().and_then(|config| config.get("proxies")) else {
            return BTreeMap::new();
        };
        proxies
            .iter()
            .filter_map(|proxy| {
                let name = proxy.get("name")?.as_str()?;
                let description = proxy.get("serverDescription")?.as_str()?.trim();
                (!description.is_empty()).then(|| (name.to_owned(), description.to_owned()))
            })
            .collect()
    }

    /// A server of the config as the core runs it, and as the subscription gave it before the
    /// person's choices and Abysse's fixes. Servers of proxy providers are not in the config.
    pub(crate) fn server(&self, name: &str) -> Option<(Mapping, Mapping)> {
        let Some(Value::Sequence(proxies)) = self.config.as_ref().and_then(|config| config.get("proxies")) else {
            return None;
        };
        let current = proxies
            .iter()
            .find(|proxy| proxy.get("name").and_then(Value::as_str) == Some(name))?
            .as_mapping()?
            .clone();
        let base = self.servers.bases.get(name).cloned().unwrap_or_else(|| current.clone());
        Some((current, base))
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    #[test]
    fn server_descriptions_come_from_the_proxies_that_carry_one() {
        let config: Mapping = serde_yaml_ng::from_str(
            "proxies:
  - { name: '🇳🇱 Нидерланды', type: vless, serverDescription: ' Для YouTube и игр ' }
  - { name: '🇩🇪 Германия', type: vless }
  - { name: '🇫🇮 Финляндия', type: hysteria2, serverDescription: '  ' }
",
        )
        .expect("config");
        let runtime = IRuntime {
            config: Some(config),
            ..IRuntime::default()
        };
        assert_eq!(
            runtime.server_descriptions(),
            BTreeMap::from([("🇳🇱 Нидерланды".to_owned(), "Для YouTube и игр".to_owned())])
        );
        assert!(IRuntime::default().server_descriptions().is_empty());
    }
}
