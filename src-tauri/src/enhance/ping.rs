use serde_yaml_ng::{Mapping, Value};

/// Only the generated configuration is changed; disabling the mode restores the subscription.
pub(super) fn apply_ping_policy(mut config: Mapping, enabled: bool) -> Mapping {
    if !enabled {
        return config;
    }
    if let Some(groups) = config.get_mut("proxy-groups").and_then(Value::as_sequence_mut) {
        for group in groups.iter_mut().filter_map(Value::as_mapping_mut) {
            if matches!(
                group.get("type").and_then(Value::as_str),
                Some("url-test" | "fallback" | "load-balance")
            ) {
                group.insert("type".into(), "select".into());
            }
            // A group URL registers another provider health-check, even when that provider disables it.
            group.remove("url");
            group.insert("interval".into(), 0.into());
        }
    }
    if let Some(providers) = config.get_mut("proxy-providers").and_then(Value::as_mapping_mut) {
        for provider in providers.values_mut().filter_map(Value::as_mapping_mut) {
            let health_check = provider
                .entry(Value::from("health-check"))
                .or_insert_with(|| Value::Mapping(Mapping::new()));
            *health_check = Value::Mapping(Mapping::from_iter([
                (Value::from("enable"), Value::Bool(false)),
                (Value::from("interval"), Value::from(0)),
            ]));
        }
    }
    config
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn disables_all_scheduled_checks_without_editing_the_subscription() {
        let original: Mapping = serde_yaml_ng::from_str(
            r"
unified-delay: true
tun: {enable: true}
rules: ['MATCH,Fastest']
proxy-groups:
  - {name: Fastest, type: url-test, proxies: [node], url: 'https://test', interval: 60}
  - {name: Reserve, type: fallback, use: [sub], url: 'https://test'}
  - {name: Balance, type: load-balance, use: [sub]}
  - {name: Manual, type: select, use: [sub], url: 'https://test', interval: 60}
proxy-providers:
  sub:
    type: http
    url: 'https://subscription'
    interval: 3600
    health-check: {enable: true, interval: 60, url: 'https://test'}
",
        )
        .unwrap();
        let result = apply_ping_policy(original.clone(), true);
        for group in result["proxy-groups"].as_sequence().unwrap() {
            assert_eq!(group["type"], Value::from("select"));
            assert_eq!(group["interval"], Value::from(0));
            assert!(group.get("url").is_none());
        }
        let provider = &result["proxy-providers"]["sub"];
        assert_eq!(provider["health-check"]["enable"], Value::Bool(false));
        assert_eq!(provider["health-check"]["interval"], Value::from(0));
        assert_eq!(provider["url"], original["proxy-providers"]["sub"]["url"]);
        assert_eq!(provider["interval"], Value::from(3600));
        for key in ["tun", "unified-delay", "rules"] {
            assert_eq!(result[key], original[key]);
        }
        assert_eq!(apply_ping_policy(original.clone(), false), original);
    }
}
