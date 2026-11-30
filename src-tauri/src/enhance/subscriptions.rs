use serde_yaml_ng::{Mapping, Value};

pub fn apply_provider_interval(config: &mut Mapping, seconds: Option<u64>) {
    let Some(seconds) = seconds else {
        return;
    };
    let Some(providers) = config.get_mut("proxy-providers").and_then(Value::as_mapping_mut) else {
        return;
    };
    for provider in providers.values_mut().filter_map(Value::as_mapping_mut) {
        if provider.get("type").and_then(Value::as_str) == Some("http") {
            provider.insert("interval".into(), seconds.into());
        }
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    #[test]
    fn provider_refresh_does_not_enable_ping_or_modify_local_providers() {
        let mut config: Mapping = serde_yaml_ng::from_str(
            "proxy-providers:\n  remote: {type: http, interval: 3600, health-check: {enable: false}}\n  local: {type: file, interval: 42}\nrule-providers:\n  rules: {type: http, interval: 86400}",
        ).unwrap();
        apply_provider_interval(&mut config, None);
        assert_eq!(config["proxy-providers"]["remote"]["interval"].as_u64(), Some(3600));
        for seconds in [1800, 7200, 0] {
            apply_provider_interval(&mut config, Some(seconds));
            assert_eq!(config["proxy-providers"]["remote"]["interval"].as_u64(), Some(seconds));
            assert_eq!(
                config["proxy-providers"]["remote"]["health-check"]["enable"].as_bool(),
                Some(false)
            );
            assert_eq!(config["proxy-providers"]["local"]["interval"].as_u64(), Some(42));
            assert_eq!(config["rule-providers"]["rules"]["interval"].as_u64(), Some(86400));
        }
    }
}
