//! Reality nodes and the post-quantum key exchange.
//!
//! Current Xray servers can require the hybrid X25519MLKEM768 key share that browsers and Xray
//! clients send by default; Mihomo offers it only on a node that says `support-x25519mlkem768`.

use serde_yaml_ng::{Mapping, Value};

const OPTION: &str = "support-x25519mlkem768";

/// Lets every Reality node without its own choice offer the hybrid key share. A choice the
/// subscription wrote, either way, stays. Nodes of proxy providers are fetched by the core
/// itself and are not reached here.
pub fn offer_mlkem(config: &mut Mapping, enabled: bool) {
    if !enabled {
        return;
    }
    let Some(Value::Sequence(proxies)) = config.get_mut("proxies") else {
        return;
    };
    for proxy in proxies {
        if let Some(Value::Mapping(reality)) = proxy.get_mut("reality-opts")
            && !reality.contains_key(OPTION)
        {
            reality.insert(OPTION.into(), Value::Bool(true));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn option(config: &Mapping, name: &str) -> Option<Value> {
        config["proxies"]
            .as_sequence()?
            .iter()
            .find(|proxy| proxy["name"].as_str() == Some(name))?
            .get("reality-opts")?
            .get(OPTION)
            .cloned()
    }

    #[test]
    fn reality_nodes_without_a_choice_offer_the_hybrid_key_share() -> anyhow::Result<()> {
        let source = "proxies:
  - {name: plain, type: vless, reality-opts: {public-key: k, short-id: ab}}
  - {name: off, type: vless, reality-opts: {public-key: k, support-x25519mlkem768: false}}
  - {name: tls, type: vless, tls: true}
";
        let mut config: Mapping = serde_yaml_ng::from_str(source)?;
        offer_mlkem(&mut config, true);
        assert_eq!(option(&config, "plain"), Some(Value::Bool(true)));
        assert_eq!(option(&config, "off"), Some(Value::Bool(false)));
        assert_eq!(config["proxies"][2].get("reality-opts"), None);

        let mut untouched: Mapping = serde_yaml_ng::from_str(source)?;
        offer_mlkem(&mut untouched, false);
        assert_eq!(option(&untouched, "plain"), None);
        Ok(())
    }
}
