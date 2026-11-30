use serde_yaml_ng::{Mapping, Value};

macro_rules! revise {
    ($map: expr, $key: expr, $val: expr) => {
        let ret_key = Value::String($key.into());
        $map.insert(ret_key, Value::from($val));
    };
}

pub fn use_tun(mut config: Mapping, enable: bool) -> Mapping {
    let tun_key = Value::from("tun");
    let tun_val = config.get(&tun_key);
    let mut tun_val = tun_val.map_or_else(Mapping::new, |val| {
        val.as_mapping().cloned().unwrap_or_else(Mapping::new)
    });

    if enable {
        let dns_key = Value::from("dns");
        let dns_val = config.get(&dns_key);
        let mut dns_val = dns_val.map_or_else(Mapping::new, |val| {
            val.as_mapping().cloned().unwrap_or_else(Mapping::new)
        });
        let ipv6_key = Value::from("ipv6");
        let ipv6_val = config.get(&ipv6_key).and_then(|v| v.as_bool()).unwrap_or(false);

        let current_mode = dns_val
            .get(Value::from("enhanced-mode"))
            .and_then(|v| v.as_str())
            .unwrap_or("fake-ip");

        if current_mode == "fake-ip" || !dns_val.contains_key(Value::from("enhanced-mode")) {
            revise!(dns_val, "enable", true);
            revise!(dns_val, "ipv6", ipv6_val);

            if !dns_val.contains_key(Value::from("enhanced-mode")) {
                revise!(dns_val, "enhanced-mode", "fake-ip");
            }

            if !dns_val.contains_key(Value::from("fake-ip-range")) {
                revise!(dns_val, "fake-ip-range", "198.18.0.1/16");
            }

            if ipv6_val && !dns_val.contains_key(Value::from("fake-ip-range6")) {
                revise!(dns_val, "fake-ip-range6", "2001:2::0/64");
            }
        }

        revise!(config, "dns", dns_val);
    }

    revise!(tun_val, "enable", enable);
    revise!(config, "tun", tun_val);

    config
}

/// The kill switch already blocks DNS and IPv6 outside the tunnel but permits loopback, so strict
/// route would only add a block of `::1`. The saved choice applies again once protection is off.
pub fn yield_strict_route(mut config: Mapping, kill_switch: bool) -> Mapping {
    if kill_switch && let Some(tun) = config.get_mut("tun").and_then(Value::as_mapping_mut) {
        tun.insert(Value::from("strict-route"), Value::Bool(false));
    }
    config
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_route_yields_to_the_kill_switch_without_touching_other_tun_keys() -> anyhow::Result<()> {
        let config: Mapping = serde_yaml_ng::from_str("tun: {enable: true, strict-route: true, dns-mode: hijack}")?;
        let tun = |config: &Mapping, key: &str| config["tun"][key].clone();
        let kept = yield_strict_route(config.clone(), false);
        assert_eq!(tun(&kept, "strict-route"), Value::Bool(true));
        let held = yield_strict_route(config, true);
        assert_eq!(tun(&held, "strict-route"), Value::Bool(false));
        assert_eq!(tun(&held, "dns-mode"), Value::from("hijack"));
        assert!(yield_strict_route(Mapping::new(), true).is_empty());
        Ok(())
    }
}
