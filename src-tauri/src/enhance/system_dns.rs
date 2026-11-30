//! macOS: the core's `system` name servers become the DNS servers of the primary network service.
//!
//! The core reads `system` from /etc/resolv.conf. Under TUN that file names what was put in front
//! of the network: the tunnel's resolver in DNS mode hijack, which the core skips, leaving it no
//! server, or Abysse's placeholder in Auto, which the core would query from the home address. The
//! generated config therefore names the network's own servers, as the core finds them on Windows.

use std::net::IpAddr;

use serde_yaml_ng::{Mapping, Value};

const SERVER_LISTS: [&str; 5] = [
    "nameserver",
    "default-nameserver",
    "proxy-server-nameserver",
    "direct-nameserver",
    "fallback",
];
const SERVER_POLICIES: [&str; 2] = ["nameserver-policy", "proxy-server-nameserver-policy"];

fn is_system(entry: &Value) -> bool {
    entry
        .as_str()
        .is_some_and(|text| matches!(text.trim(), "system" | "system://" | "dhcp://system"))
}

fn server_values(servers: &[String]) -> impl Iterator<Item = Value> + '_ {
    servers.iter().map(|server| Value::from(server.as_str()))
}

/// Replaces each `system` entry with `servers` in place; reports whether there was one.
fn expand(entries: &mut Vec<Value>, servers: &[String]) -> bool {
    if !entries.iter().any(is_system) {
        return false;
    }
    let mut expanded = Vec::with_capacity(entries.len() + servers.len());
    for entry in std::mem::take(entries) {
        if is_system(&entry) {
            expanded.extend(server_values(servers));
        } else {
            expanded.push(entry);
        }
    }
    *entries = expanded;
    true
}

/// Replaces every `system` server in the DNS server lists and policies with `servers`.
pub(crate) fn substitute(config: &mut Mapping, servers: &[String]) -> bool {
    let Some(dns) = config.get_mut("dns").and_then(Value::as_mapping_mut) else {
        return false;
    };
    let mut replaced = false;
    for key in SERVER_LISTS {
        if let Some(Value::Sequence(entries)) = dns.get_mut(key) {
            replaced |= expand(entries, servers);
        }
    }
    for key in SERVER_POLICIES {
        let Some(Value::Mapping(policy)) = dns.get_mut(key) else {
            continue;
        };
        for value in policy.values_mut() {
            if let Value::Sequence(entries) = value {
                replaced |= expand(entries, servers);
            } else if is_system(value) {
                *value = Value::Sequence(server_values(servers).collect());
                replaced = true;
            }
        }
    }
    replaced
}

/// The value of a `key : value` line in `scutil` output.
fn scalar<'a>(output: &'a str, key: &str) -> Option<&'a str> {
    output
        .lines()
        .find_map(|line| line.trim().strip_prefix(key)?.trim_start().strip_prefix(':'))
        .map(str::trim)
        .filter(|value| !value.is_empty() && !value.starts_with('<'))
}

/// The `ServerAddresses` entries in `scutil` output for a DNS entity.
fn server_addresses(output: &str) -> Vec<String> {
    let mut lines = output.lines().map(str::trim);
    if !lines.any(|line| line == "ServerAddresses : <array> {") {
        return Vec::new();
    }
    lines
        .take_while(|line| *line != "}")
        .filter_map(|line| line.split_once(" : ").map(|(_, server)| server.trim().to_owned()))
        .collect()
}

/// A server the core can ask over plain UDP. Link-local IPv6 needs a zone, which the core's server
/// syntax cannot carry.
fn usable(server: &str) -> bool {
    match server.parse::<IpAddr>() {
        Ok(IpAddr::V4(address)) => !address.is_unspecified(),
        Ok(IpAddr::V6(address)) => !address.is_unspecified() && !address.is_unicast_link_local(),
        Err(_) => false,
    }
}

/// The servers the network service uses: those set by hand, else those from DHCP. A hand setting
/// that is an Abysse placeholder stands for what unset_dns.sh would restore from `saved`; the
/// earlier placeholder with nothing saved is the user's own choice.
fn network_servers(
    manual: Vec<String>,
    dhcp: Vec<String>,
    saved: Option<&str>,
    placeholder: &str,
    legacy: &str,
) -> Vec<String> {
    let only = |servers: &[String], value: &str| matches!(servers, [server] if server == value);
    let manual = match saved {
        Some(saved) if only(&manual, placeholder) || only(&manual, legacy) => {
            let restored: Vec<String> = saved
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(str::to_owned)
                .collect();
            // Older releases could back up the placeholder itself.
            if restored == manual || only(&restored, placeholder) || only(&restored, "empty") {
                Vec::new()
            } else {
                restored
            }
        }
        _ if only(&manual, placeholder) => Vec::new(),
        _ => manual,
    };
    let mut servers: Vec<String> = Vec::new();
    for server in if manual.is_empty() { dhcp } else { manual } {
        if usable(&server) && server != placeholder && !servers.contains(&server) {
            servers.push(server);
        }
    }
    servers
}

#[cfg(target_os = "macos")]
mod network {
    use std::{process::Stdio, time::Duration};

    use clash_verge_logging::{Type, logging};
    use serde_yaml_ng::{Mapping, Value};
    use tokio::io::AsyncWriteExt as _;

    use super::{SERVER_LISTS, SERVER_POLICIES, is_system, network_servers, scalar, server_addresses, substitute};
    use crate::utils::resolve::dns::{DNS_BACKUP_DIR, LEGACY_PLACEHOLDER_DNS, PLACEHOLDER_DNS};

    /// Stands in while the network's servers cannot be read: encrypted, so not spoofed on the way,
    /// and replaced by the network's servers at the next generation, such as after a network change.
    const FALLBACK: [&str; 2] = ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"];

    /// Reads one key of the dynamic store; `scutil` only reads here.
    async fn scutil(key: &str) -> Option<String> {
        let mut child = tokio::process::Command::new("/usr/sbin/scutil")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        let mut stdin = child.stdin.take()?;
        stdin.write_all(format!("show {key}\nquit\n").as_bytes()).await.ok()?;
        drop(stdin);
        let output = tokio::time::timeout(Duration::from_secs(2), child.wait_with_output())
            .await
            .ok()?
            .ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    }

    /// The DNS servers of the primary network service, not those of the system resolver, which
    /// TUN puts in front of them.
    pub(crate) async fn current() -> Option<Vec<String>> {
        let global = scutil("State:/Network/Global/IPv4").await?;
        let service = scalar(&global, "PrimaryService")
            .filter(|id| id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'))?
            .to_owned();
        let manual = server_addresses(
            &scutil(&format!("Setup:/Network/Service/{service}/DNS"))
                .await
                .unwrap_or_default(),
        );
        let dhcp = server_addresses(
            &scutil(&format!("State:/Network/Service/{service}/DNS"))
                .await
                .unwrap_or_default(),
        );
        let saved = match crate::utils::dirs::app_home_dir() {
            Ok(home) => tokio::fs::read_to_string(home.join(DNS_BACKUP_DIR).join(&service))
                .await
                .ok(),
            Err(_) => None,
        };
        let servers = network_servers(manual, dhcp, saved.as_deref(), PLACEHOLDER_DNS, LEGACY_PLACEHOLDER_DNS);
        (!servers.is_empty()).then_some(servers)
    }

    fn tun_enabled(config: &Mapping) -> bool {
        config
            .get("tun")
            .and_then(|tun| tun.get("enable"))
            .and_then(Value::as_bool)
            == Some(true)
    }

    fn names_system(config: &Mapping) -> bool {
        let Some(dns) = config.get("dns").and_then(Value::as_mapping) else {
            return false;
        };
        let listed = |value: &Value| match value {
            Value::Sequence(entries) => entries.iter().any(is_system),
            other => is_system(other),
        };
        SERVER_LISTS.iter().filter_map(|key| dns.get(*key)).any(listed)
            || SERVER_POLICIES
                .iter()
                .filter_map(|key| dns.get(*key).and_then(Value::as_mapping))
                .any(|policy| policy.values().any(listed))
    }

    /// Puts the network's servers where the config says `system` while TUN is on, and returns
    /// them; the network monitor compares them with the network's servers after a change.
    pub(crate) async fn apply(config: &mut Mapping) -> Option<Vec<String>> {
        if !tun_enabled(config) || !names_system(config) {
            return None;
        }
        let servers = match current().await {
            Some(servers) => servers,
            None => {
                logging!(
                    warn,
                    Type::Core,
                    "the network's DNS servers cannot be read; `system` uses encrypted public resolvers until the next network change"
                );
                Vec::from(FALLBACK.map(str::to_owned))
            }
        };
        substitute(config, &servers);
        Some(servers)
    }
}

#[cfg(target_os = "macos")]
pub(crate) use network::{apply, current};

#[cfg(test)]
mod tests {
    use super::*;

    fn dns_of(config: &Mapping, key: &str) -> Value {
        config["dns"][key].clone()
    }

    #[test]
    #[allow(clippy::expect_used)]
    fn every_system_server_becomes_the_network_servers_in_place() {
        let mut config: Mapping = serde_yaml_ng::from_str(
            "dns:\n  default-nameserver: [77.88.8.8, system]\n  proxy-server-nameserver: [system://]\n  direct-nameserver: [dhcp://system]\n  nameserver: ['1.1.1.1#Proxy', 'https://8.8.8.8/dns-query']\n  fallback: [system, 9.9.9.9]\n  nameserver-policy:\n    'rule-set:geosite-private': system\n    'rule-set:geosite-ru': [77.88.8.8, system]\n    '+.example.org': 1.1.1.1\n",
        )
        .expect("config");
        let network = vec!["192.168.1.1".to_owned(), "2001:db8::53".to_owned()];
        assert!(substitute(&mut config, &network));
        let list = |items: &[&str]| Value::Sequence(items.iter().map(|item| Value::from(*item)).collect());
        assert_eq!(
            dns_of(&config, "default-nameserver"),
            list(&["77.88.8.8", "192.168.1.1", "2001:db8::53"])
        );
        assert_eq!(
            dns_of(&config, "proxy-server-nameserver"),
            list(&["192.168.1.1", "2001:db8::53"])
        );
        assert_eq!(
            dns_of(&config, "direct-nameserver"),
            list(&["192.168.1.1", "2001:db8::53"])
        );
        assert_eq!(
            dns_of(&config, "fallback"),
            list(&["192.168.1.1", "2001:db8::53", "9.9.9.9"])
        );
        assert_eq!(
            dns_of(&config, "nameserver"),
            list(&["1.1.1.1#Proxy", "https://8.8.8.8/dns-query"])
        );
        let policy = &config["dns"]["nameserver-policy"];
        assert_eq!(
            policy["rule-set:geosite-private"],
            list(&["192.168.1.1", "2001:db8::53"])
        );
        assert_eq!(
            policy["rule-set:geosite-ru"],
            list(&["77.88.8.8", "192.168.1.1", "2001:db8::53"])
        );
        assert_eq!(policy["+.example.org"], Value::from("1.1.1.1"));

        let mut untouched: Mapping =
            serde_yaml_ng::from_str("dns: {nameserver: [1.1.1.1], nameserver-policy: {a.test: 8.8.8.8}}")
                .expect("config");
        let before = untouched.clone();
        assert!(!substitute(&mut untouched, &network));
        assert_eq!(untouched, before);
    }

    #[test]
    fn scutil_dns_entities_are_read() {
        let global = "<dictionary> {\n  PrimaryInterface : en0\n  PrimaryService : 0E8F4B5F-1A2B-4C3D-8E9F-0123456789AB\n  Router : 192.168.1.1\n}\n";
        assert_eq!(
            scalar(global, "PrimaryService"),
            Some("0E8F4B5F-1A2B-4C3D-8E9F-0123456789AB")
        );
        assert_eq!(scalar(global, "Primary"), None);
        let dns = "<dictionary> {\n  DomainName : lan\n  ServerAddresses : <array> {\n    0 : 192.168.1.1\n    1 : fe80::1%en0\n  }\n  SearchDomains : <array> {\n    0 : lan\n  }\n}\n";
        assert_eq!(server_addresses(dns), ["192.168.1.1", "fe80::1%en0"]);
        assert_eq!(scalar(dns, "ServerAddresses"), None);
        assert!(server_addresses("  No such key\n").is_empty());
    }

    #[test]
    fn the_network_servers_are_those_unset_dns_would_restore() {
        let (placeholder, legacy) = ("198.18.0.2", "114.114.114.114");
        let servers = |items: &[&str]| items.iter().map(|item| (*item).to_owned()).collect::<Vec<_>>();
        let dhcp = servers(&["192.168.1.1", "fe80::1%en0", "fe80::1", "192.168.1.1"]);
        let network = |manual: &[&str], saved: Option<&str>| {
            network_servers(servers(manual), dhcp.clone(), saved, placeholder, legacy)
        };
        // Nothing set by hand: the DHCP servers the core can reach.
        assert_eq!(network(&[], None), ["192.168.1.1"]);
        // A hand setting stands, the earlier placeholder too when nothing was saved for it.
        assert_eq!(network(&["9.9.9.9", "2001:db8::53"], None), ["9.9.9.9", "2001:db8::53"]);
        assert_eq!(network(&[legacy], None), [legacy]);
        // The current placeholder is never the user's.
        assert_eq!(network(&[placeholder], None), ["192.168.1.1"]);
        // A placeholder stands for what was saved before it went on.
        for current in [placeholder, legacy] {
            assert_eq!(network(&[current], Some("8.8.4.4\n1.0.0.1\n")), ["8.8.4.4", "1.0.0.1"]);
            assert_eq!(network(&[current], Some("empty\n")), ["192.168.1.1"]);
            assert_eq!(
                network(&[current], Some(format!("{current}\n").as_str())),
                ["192.168.1.1"]
            );
        }
        // The user's own earlier placeholder, saved when the current one went on.
        assert_eq!(network(&[placeholder], Some("114.114.114.114\n")), [legacy]);
        assert!(network_servers(vec![], servers(&["fe80::1%en0"]), None, placeholder, legacy).is_empty());
    }
}
