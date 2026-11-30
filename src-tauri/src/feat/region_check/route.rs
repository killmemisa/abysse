//! The routes of the region check: a local inbound whose traffic goes to one hidden group, so a
//! node can be addressed without switching any group the user sees or the rules, and a second
//! one that leaves directly, so the user's own address can be looked up while the VPN is on.

use std::{net::TcpListener, sync::LazyLock};

use anyhow::{Result, anyhow};
use serde_yaml_ng::{Mapping, Value};

pub const GROUP: &str = "__ABYSSE_REGION_CHECK__";
const DIRECT_INBOUND: &str = "__ABYSSE_DIRECT_LOOKUP__";
const EXCLUDED_TYPES: &str = "Direct|Compatible|Pass|Reject|RejectDrop|Dns|Selector|URLTest|Fallback|LoadBalance|Relay";

struct Endpoint {
    port: u16,
    direct_port: u16,
    password: String,
}

static ENDPOINT: LazyLock<std::result::Result<Endpoint, String>> = LazyLock::new(|| {
    // Both are bound at once so the two ports differ.
    let group = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let direct = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    Ok(Endpoint {
        port: group.local_addr().map_err(|e| e.to_string())?.port(),
        direct_port: direct.local_addr().map_err(|e| e.to_string())?.port(),
        password: nanoid::nanoid!(32),
    })
});

/// The only route the check's requests may take.
pub(super) fn proxy_url() -> Result<String> {
    let endpoint = ENDPOINT.as_ref().map_err(|e| anyhow!(e.clone()))?;
    Ok(format!("http://abysse:{}@127.0.0.1:{}", endpoint.password, endpoint.port))
}

/// The core's direct exit: under TUN and the kill switch only the core may leave without the VPN.
pub(super) fn direct_url() -> Result<String> {
    let endpoint = ENDPOINT.as_ref().map_err(|e| anyhow!(e.clone()))?;
    Ok(format!("http://abysse:{}@127.0.0.1:{}", endpoint.password, endpoint.direct_port))
}

/// Adds the inbounds and the group to a runtime configuration. A configuration that cannot take
/// them is left as it is: the check then reports that its route is unavailable, and the VPN is
/// never held back by a diagnostic.
pub fn apply(config: &mut Mapping) {
    if let Ok(endpoint) = ENDPOINT.as_ref() {
        apply_with_endpoint(config, endpoint.port, endpoint.direct_port, &endpoint.password);
    }
}

fn apply_with_endpoint(config: &mut Mapping, port: u16, direct_port: u16, password: &str) -> bool {
    let named = |item: &Value| {
        item.get("name")
            .and_then(Value::as_str)
            .is_some_and(|name| name == GROUP || name == DIRECT_INBOUND)
    };
    for key in ["proxies", "proxy-groups", "listeners"] {
        match config.get(key) {
            None => {}
            Some(Value::Sequence(items)) if !items.iter().any(named) => {}
            Some(_) => return false,
        }
    }
    if config
        .get("proxy-providers")
        .and_then(Value::as_mapping)
        .is_some_and(|providers| providers.contains_key(GROUP))
    {
        return false;
    }
    // A selector does no health checks and never picks a node by itself; without nodes it rejects.
    let group = serde_json::json!({
        "name": GROUP, "type": "select", "hidden": true,
        "include-all-proxies": true, "include-all-providers": true,
        "exclude-type": EXCLUDED_TYPES, "empty-fallback": "REJECT", "interval": 0
    });
    let listener = serde_json::json!({
        "name": GROUP, "type": "http", "listen": "127.0.0.1", "port": port,
        "proxy": GROUP, "users": [{"username": "abysse", "password": password}]
    });
    let direct = serde_json::json!({
        "name": DIRECT_INBOUND, "type": "http", "listen": "127.0.0.1", "port": direct_port,
        "proxy": "DIRECT", "users": [{"username": "abysse", "password": password}]
    });
    for (key, item) in [("proxy-groups", group), ("listeners", listener), ("listeners", direct)] {
        let Ok(item) = serde_yaml_ng::to_value(item) else {
            return false;
        };
        if let Some(items) = config
            .entry(key.into())
            .or_insert_with(|| Value::Sequence(vec![]))
            .as_sequence_mut()
        {
            items.push(item);
        }
    }
    true
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    fn applied(yaml: &str) -> (Mapping, bool) {
        let mut config: Mapping = serde_yaml_ng::from_str(yaml).unwrap();
        let installed = apply_with_endpoint(&mut config, 20100, 20101, "test-secret");
        (config, installed)
    }

    #[test]
    fn every_kind_of_profile_gains_the_inbound_and_its_group() {
        for yaml in [
            "proxies:\n  - {name: A, type: ss}\nproxy-groups:\n  - {name: Main, type: select, proxies: [A]}\n",
            "proxy-providers:\n  remote: {type: http, url: 'https://example.test/sub'}\n",
            "mode: rule\n",
        ] {
            let (config, installed) = applied(yaml);
            assert!(installed);
            let group = config["proxy-groups"].as_sequence().unwrap().last().unwrap();
            assert_eq!(group["name"].as_str(), Some(GROUP));
            assert_eq!(group["type"].as_str(), Some("select"));
            assert_eq!(group["hidden"].as_bool(), Some(true));
            assert_eq!(group["empty-fallback"].as_str(), Some("REJECT"));
            let listener = &config["listeners"][0];
            assert_eq!(listener["proxy"].as_str(), Some(GROUP));
            assert_eq!(listener["listen"].as_str(), Some("127.0.0.1"));
            assert_eq!(listener["port"].as_u64(), Some(20100));
            assert_eq!(listener["users"][0]["password"].as_str(), Some("test-secret"));
            let direct = &config["listeners"][1];
            assert_eq!(direct["proxy"].as_str(), Some("DIRECT"));
            assert_eq!(direct["listen"].as_str(), Some("127.0.0.1"));
            assert_eq!(direct["port"].as_u64(), Some(20101));
            assert_eq!(direct["users"][0]["password"].as_str(), Some("test-secret"));
        }
    }

    #[test]
    fn user_groups_and_rules_are_left_as_they_were() {
        let yaml = "proxies:\n  - {name: A, type: ss}\nproxy-groups:\n  - {name: Main, type: select, proxies: [A]}\nrules:\n  - MATCH,Main\n";
        let before: Mapping = serde_yaml_ng::from_str(yaml).unwrap();
        let (config, _) = applied(yaml);
        assert_eq!(config["proxy-groups"][0], before["proxy-groups"][0]);
        assert_eq!(config["proxies"], before["proxies"]);
        assert_eq!(config["rules"], before["rules"]);
    }

    #[test]
    fn a_taken_name_or_a_malformed_section_leaves_the_configuration_alone() {
        for yaml in [
            "proxy-groups:\n  - {name: __ABYSSE_REGION_CHECK__, type: select, proxies: [DIRECT]}\n",
            "proxies:\n  - {name: __ABYSSE_REGION_CHECK__, type: ss}\n",
            "proxy-providers:\n  __ABYSSE_REGION_CHECK__: {type: file}\n",
            "listeners:\n  - {name: __ABYSSE_DIRECT_LOOKUP__, type: http, port: 7899}\n",
            "listeners: broken\n",
        ] {
            let before: Mapping = serde_yaml_ng::from_str(yaml).unwrap();
            let (config, installed) = applied(yaml);
            assert!(!installed);
            assert_eq!(config, before);
        }
    }

    #[test]
    fn applying_twice_adds_nothing_more() {
        let (mut config, _) = applied("mode: rule\n");
        assert!(!apply_with_endpoint(&mut config, 20100, 20101, "test-secret"));
        assert_eq!(config["proxy-groups"].as_sequence().unwrap().len(), 1);
        assert_eq!(config["listeners"].as_sequence().unwrap().len(), 2);
    }
}
