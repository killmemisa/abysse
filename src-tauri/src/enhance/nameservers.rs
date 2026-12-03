//! Name servers for a subscription that brings none.
//!
//! With DNS on and no `nameserver` the core uses its built-in list: Chinese public resolvers it
//! asks directly, from the home address, for every name that leaves directly, for the names of
//! the proxy servers and for every rule that needs an address.

use serde_yaml_ng::{Mapping, Value};

/// Asked over HTTPS through the routing rules, so in the usual subscription through the server.
/// Literal addresses: a host name here would need a resolver of its own first.
pub(crate) const REMOTE: [&str; 2] = ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"];
/// The resolvers the system itself uses. As a list entry this never falls back to another server.
pub(crate) const SYSTEM: &str = "system";

/// Names that leave directly and the names of the proxy servers go to the system resolver, as
/// they would without the VPN; all other names go to an encrypted resolver along the rules.
/// A subscription with its own `nameserver` keeps its whole DNS section as it is.
pub fn fill_missing(config: &mut Mapping) {
    let Some(dns) = config.get_mut("dns").and_then(Value::as_mapping_mut) else {
        return;
    };
    let listed = |dns: &Mapping, key: &str| {
        dns.get(key)
            .and_then(Value::as_sequence)
            .is_some_and(|list| !list.is_empty())
    };
    if dns.get("enable").and_then(Value::as_bool) != Some(true) || listed(dns, "nameserver") {
        return;
    }
    dns.insert(
        "nameserver".into(),
        Value::Sequence(REMOTE.into_iter().map(Value::from).collect()),
    );
    // The core refuses `respect-rules` without `proxy-server-nameserver`.
    dns.insert("respect-rules".into(), true.into());
    for key in ["proxy-server-nameserver", "direct-nameserver", "default-nameserver"] {
        if !listed(dns, key) {
            dns.insert(key.into(), Value::Sequence(vec![SYSTEM.into()]));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filled(yaml: &str) -> Mapping {
        let mut config: Mapping = serde_yaml_ng::from_str(yaml).expect("config");
        fill_missing(&mut config);
        config
    }

    // Without a DNS section, Mihomo would send a subscription's names to its built-in Alibaba and Tencent servers.
    #[test]
    fn a_subscription_without_name_servers_never_reaches_the_built_in_ones() {
        let config = filled("dns: {enable: true, enhanced-mode: fake-ip, proxy-server-nameserver: [9.9.9.9]}");
        let dns = &config["dns"];
        assert_eq!(dns["nameserver"].as_sequence().map(Vec::len), Some(2));
        assert_eq!(dns["respect-rules"], Value::Bool(true));
        assert_eq!(dns["direct-nameserver"][0], Value::from("system"));
        assert_eq!(dns["default-nameserver"][0], Value::from("system"));
        assert_eq!(dns["proxy-server-nameserver"][0], Value::from("9.9.9.9"));
        assert_eq!(dns["enhanced-mode"], Value::from("fake-ip"));

        for untouched in [
            "dns: {enable: true, nameserver: [77.88.8.8]}",
            "dns: {enable: false}",
            "mode: rule",
        ] {
            let original: Mapping = serde_yaml_ng::from_str(untouched).expect("config");
            assert_eq!(filled(untouched), original);
        }
    }
}
