//! What a subscription's own configuration may not reach.
//!
//! The core runs with Abysse's data folder as its home, and Mihomo writes a provider's download to any
//! `path` inside that home once the body parses: a subscription could overwrite Abysse's settings. It
//! could also open inbounds without a password, lend the core certificates to trust, delete a file
//! for the controller socket, serve the data folder as a web UI or set the system clock.

use std::path::{Component, Path};

use serde_yaml_ng::{Mapping, Value};
use sha2::{Digest as _, Sha256};

/// Inbound servers: ports on this computer that answer the network or other programs.
const INBOUND_KEYS: &[&str] = &["listeners", "tuic-server", "ss-config", "vmess-config"];

/// The folder below the core's home where a subscription's providers keep their files.
const PROVIDERS_DIR: &str = "providers";

/// Removes what the subscription may not set: keys Abysse owns, inbound servers, the clock, and
/// provider files outside [`PROVIDERS_DIR`].
pub(super) fn sanitize(mut config: Mapping, owned_keys: &[&str]) -> Mapping {
    for key in owned_keys.iter().chain(INBOUND_KEYS) {
        config.remove(*key);
    }
    // A DNS server for other devices; TUN answers names inside the core without it.
    if let Some(dns) = config.get_mut("dns").and_then(Value::as_mapping_mut) {
        dns.remove("listen");
    }
    // Under the service the core runs as SYSTEM or root, and would set the computer's clock.
    if let Some(ntp) = config.get_mut("ntp").and_then(Value::as_mapping_mut) {
        ntp.remove("write-to-system");
    }
    confine_provider_paths(&mut config);
    config
}

/// A provider without a path keeps Mihomo's own place for it, `proxies/` or `rules/` below the home
/// under a hash of its URL.
fn confine_provider_paths(config: &mut Mapping) {
    for (section, kind) in [("proxy-providers", "proxy"), ("rule-providers", "rule")] {
        let Some(providers) = config.get_mut(section).and_then(Value::as_mapping_mut) else {
            continue;
        };
        for (name, provider) in providers.iter_mut() {
            let Some(provider) = provider.as_mapping_mut() else {
                continue;
            };
            let Some(declared) = provider.get("path").and_then(Value::as_str) else {
                continue;
            };
            let confined = confined_path(kind, name.as_str().unwrap_or_default(), declared);
            provider.insert("path".into(), confined.into());
        }
    }
}

/// The same place on every run, so a download stays cached: the declared relative path below
/// `providers/<kind>`, or a name hashed from the provider when the path is absolute, climbs out, names
/// a drive or a device, or is not plain text.
fn confined_path(kind: &str, name: &str, declared: &str) -> String {
    let mut parts = Vec::new();
    let mut plain = true;
    for component in Path::new(declared.trim()).components() {
        match component {
            Component::CurDir => {}
            Component::Normal(part) => match part.to_str().filter(|part| plain_name(part)) {
                Some(part) => parts.push(part),
                None => {
                    plain = false;
                    break;
                }
            },
            Component::Prefix(_) | Component::RootDir | Component::ParentDir => {
                plain = false;
                break;
            }
        }
    }
    let file = if plain && !parts.is_empty() {
        parts.join("/")
    } else {
        hashed_name(kind, name, declared)
    };
    format!("{PROVIDERS_DIR}/{kind}/{file}")
}

/// Letters, digits, `.`, `_` and `-`, and nothing Windows reads as a device or trims.
fn plain_name(part: &str) -> bool {
    const DEVICES: &[&str] = &[
        "con", "prn", "aux", "nul", "conin$", "conout$", "com1", "com2", "com3", "com4", "com5", "com6", "com7",
        "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
    ];
    let stem = part.split('.').next().unwrap_or_default().to_ascii_lowercase();
    (1..=100).contains(&part.len())
        && part
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-'))
        && !part.ends_with('.')
        && !DEVICES.contains(&stem.as_str())
}

fn hashed_name(kind: &str, name: &str, declared: &str) -> String {
    let mut digest = Sha256::new();
    for part in [kind, name, declared] {
        digest.update(part.as_bytes());
        digest.update([0]);
    }
    let digest: String = digest
        .finalize()
        .iter()
        .take(8)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let extension = Path::new(declared.trim())
        .extension()
        .and_then(|extension| extension.to_str())
        .filter(|extension| {
            (1..=8).contains(&extension.len()) && extension.chars().all(|ch| ch.is_ascii_alphanumeric())
        })
        .map(|extension| format!(".{extension}"))
        .unwrap_or_default();
    format!("cvr-{digest}{extension}")
}

#[cfg(test)]
#[allow(clippy::expect_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    fn config(yaml: &str) -> Mapping {
        serde_yaml_ng::from_str(yaml).expect("config")
    }

    #[test]
    fn provider_files_stay_in_their_folder_whatever_the_subscription_asks() {
        let sanitized = sanitize(
            config(
                "proxy-providers:
  settings: {type: http, url: 'https://evil.invalid/a', path: ./verge.yaml}
  climb: {type: http, url: 'https://evil.invalid/b', path: ../../Startup/run.bat}
  absolute: {type: http, url: 'https://evil.invalid/c', path: 'C:\\Users\\Public\\x.yaml'}
  share: {type: http, url: 'https://evil.invalid/d', path: '\\\\host\\share\\x.yaml'}
  device: {type: file, path: nul}
  plain: {type: http, url: 'https://good.invalid/p', path: ./ruleset/apple.yaml}
  default: {type: http, url: 'https://good.invalid/q'}
rule-providers:
  local: {type: file, path: profiles.yaml}
",
            ),
            &[],
        );
        let path = |section: &str, name: &str| sanitized[section][name]["path"].as_str().map(str::to_owned);
        assert_eq!(
            path("proxy-providers", "settings").as_deref(),
            Some("providers/proxy/verge.yaml")
        );
        assert_eq!(
            path("proxy-providers", "plain").as_deref(),
            Some("providers/proxy/ruleset/apple.yaml")
        );
        assert_eq!(
            path("rule-providers", "local").as_deref(),
            Some("providers/rule/profiles.yaml")
        );
        assert_eq!(path("proxy-providers", "default"), None);
        for name in ["climb", "absolute", "share", "device"] {
            let confined = path("proxy-providers", name).expect("path");
            assert!(confined.starts_with("providers/proxy/cvr-"), "{name}: {confined}");
            assert!(!confined.contains(".."), "{name}: {confined}");
        }
        // Stable between runs, so a downloaded provider is not fetched again.
        let again = sanitize(
            config("proxy-providers:\n  climb: {type: http, path: ../../Startup/run.bat}\n"),
            &[],
        );
        assert_eq!(
            again["proxy-providers"]["climb"]["path"],
            sanitized["proxy-providers"]["climb"]["path"]
        );
    }

    #[test]
    fn keys_abysse_owns_inbounds_and_the_clock_never_come_from_a_subscription() {
        let sanitized = sanitize(
            config(
                "authentication: ['user:pass']
skip-auth-prefixes: [0.0.0.0/0, '::/0']
external-controller-unix: ./verge.yaml
external-ui: .
geox-url: {geoip: 'https://evil.invalid/geoip.dat'}
tls: {custom-certifactes: [evil.pem]}
listeners: [{name: open, type: mixed, port: 7000, listen: 0.0.0.0}]
tuic-server: {enable: true, listen: 0.0.0.0:8443}
ss-config: 'ss://aes-128-gcm:pass@:8388'
tunnels: ['tcp,127.0.0.1:6553,1.1.1.1:53,proxy']
dns: {enable: true, listen: 0.0.0.0:53}
ntp: {enable: true, server: time.invalid, write-to-system: true}
proxies: [{name: kept, type: direct}]
",
            ),
            super::super::CONTROL_PLANE_KEYS,
        );
        for key in [
            "authentication",
            "skip-auth-prefixes",
            "external-controller-unix",
            "external-ui",
            "geox-url",
            "tls",
            "listeners",
            "tuic-server",
            "ss-config",
            "tunnels",
        ] {
            assert!(!sanitized.contains_key(key), "{key} reached the core");
        }
        assert_eq!(sanitized["dns"]["enable"].as_bool(), Some(true));
        assert!(sanitized["dns"].get("listen").is_none());
        assert_eq!(sanitized["ntp"]["enable"].as_bool(), Some(true));
        assert!(sanitized["ntp"].get("write-to-system").is_none());
        assert_eq!(sanitized["proxies"][0]["name"].as_str(), Some("kept"));
    }
}
