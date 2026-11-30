//! The local proxy port as programs on this computer see it.
//!
//! Only a system proxy needs the port: TUN carries the traffic itself, and while disconnected
//! nothing should go through the core. An open port lets any local program ask through it for the
//! server's address, connected or not. Abysse's own requests go through a hidden inbound with a
//! per-session password instead.

use std::{net::TcpListener, sync::LazyLock};

use anyhow::{Result, anyhow};
use base64::Engine as _;
use serde_yaml_ng::{Mapping, Value};

use crate::config::IVerge;

/// The user-opened port: a mixed inbound with a password and without UDP.
pub const LOCAL_LISTENER: &str = "__ABYSSE_LOCAL_PORT__";
/// Abysse's own rule-following inbound for its requests through the core.
const CORE_LISTENER: &str = "__ABYSSE_CORE_INBOUND__";
pub const USERNAME: &str = "abysse";

struct Endpoint {
    port: u16,
    password: String,
}

static CORE_ENDPOINT: LazyLock<std::result::Result<Endpoint, String>> = LazyLock::new(|| {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|error| error.to_string())?;
    Ok(Endpoint {
        port: listener.local_addr().map_err(|error| error.to_string())?.port(),
        password: nanoid::nanoid!(32),
    })
});

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Mode {
    /// Open without a password to this computer only: the system proxy announces the port and
    /// cannot pass one.
    Open,
    /// Not listening at all.
    Closed,
    /// Opened by the user: a password, and no UDP relay, which Mihomo leaves unauthenticated.
    Password(String),
}

pub fn mode(verge: &IVerge) -> Mode {
    if verge.enable_system_proxy.unwrap_or(false) {
        return Mode::Open;
    }
    match (
        verge.abysse_local_port_open.unwrap_or(false),
        verge.abysse_local_port_password.as_deref(),
    ) {
        (true, Some(password)) if !password.is_empty() => Mode::Password(password.to_owned()),
        _ => Mode::Closed,
    }
}

fn core_endpoint() -> Result<&'static Endpoint> {
    CORE_ENDPOINT.as_ref().map_err(|error| anyhow!(error.clone()))
}

/// A proxy URL for Abysse's own requests that follow the rules of the running core.
pub fn core_proxy_url() -> Result<String> {
    let endpoint = core_endpoint()?;
    Ok(format!("http://{USERNAME}:{}@127.0.0.1:{}", endpoint.password, endpoint.port))
}

/// The inbound address and its `Proxy-Authorization` value, for hand-written proxy requests.
pub fn core_inbound() -> Result<(u16, String)> {
    let endpoint = core_endpoint()?;
    let credential = base64::engine::general_purpose::STANDARD.encode(format!("{USERNAME}:{}", endpoint.password));
    Ok((endpoint.port, format!("Basic {credential}")))
}

pub fn apply(config: &mut Mapping, mode: &Mode) -> Result<()> {
    let endpoint = core_endpoint()?;
    apply_with(config, mode, endpoint.port, &endpoint.password)
}

/// Whether anything accepts connections on the port now. The saved mode only says what the core
/// was asked to open; a probe that binds the port could itself keep the core from opening it.
pub async fn answers(port: u16) -> bool {
    let connect = tokio::net::TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port));
    tokio::time::timeout(std::time::Duration::from_millis(500), connect)
        .await
        .is_ok_and(|connected| connected.is_ok())
}

fn apply_with(config: &mut Mapping, mode: &Mode, core_port: u16, core_password: &str) -> Result<()> {
    let mut listeners = vec![serde_json::json!({
        "name": CORE_LISTENER, "type": "http", "listen": "127.0.0.1", "port": core_port,
        "users": [{"username": USERNAME, "password": core_password}]
    })];
    if *mode == Mode::Open {
        // Nothing can ask for a password on the port the system proxy announces, so it must not
        // be reachable from the network. `allow-lan` itself stays as saved: Settings show it from
        // this configuration.
        config.insert("bind-address".into(), "127.0.0.1".into());
    } else {
        let port = config.get("mixed-port").and_then(Value::as_u64).unwrap_or(0);
        for key in ["mixed-port", "port", "socks-port"] {
            if config.contains_key(key) {
                config.insert(key.into(), 0.into());
            }
        }
        if let Mode::Password(password) = mode
            && port != 0
        {
            let lan = config.get("allow-lan").and_then(Value::as_bool) == Some(true);
            listeners.push(serde_json::json!({
                "name": LOCAL_LISTENER, "type": "mixed", "listen": if lan { "0.0.0.0" } else { "127.0.0.1" },
                "port": port, "udp": false, "users": [{"username": USERNAME, "password": password}]
            }));
        }
    }
    let sequence = config
        .entry("listeners".into())
        .or_insert_with(|| Value::Sequence(vec![]))
        .as_sequence_mut()
        .ok_or_else(|| anyhow!("Invalid listeners"))?;
    sequence.retain(|item| {
        !matches!(item.get("name").and_then(Value::as_str), Some(CORE_LISTENER | LOCAL_LISTENER))
    });
    for listener in listeners {
        sequence.push(serde_yaml_ng::to_value(listener)?);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Context as _;

    fn config() -> Mapping {
        serde_yaml_ng::from_str("mixed-port: 17897\nsocks-port: 7891\nallow-lan: false\n").expect("config")
    }

    fn listener<'a>(config: &'a Mapping, name: &str) -> Option<&'a Value> {
        config["listeners"]
            .as_sequence()
            .and_then(|items| items.iter().find(|item| item["name"].as_str() == Some(name)))
    }

    #[test]
    fn the_port_closes_and_opens_only_with_a_password_and_without_udp() -> Result<()> {
        let mut open = config();
        apply_with(&mut open, &Mode::Open, 40000, "core")?;
        assert_eq!(open["mixed-port"].as_u64(), Some(17897));
        assert!(listener(&open, LOCAL_LISTENER).is_none());

        let mut closed = config();
        apply_with(&mut closed, &Mode::Closed, 40000, "core")?;
        assert_eq!(closed["mixed-port"].as_u64(), Some(0));
        assert_eq!(closed["socks-port"].as_u64(), Some(0));
        assert!(listener(&closed, LOCAL_LISTENER).is_none());

        let mut guarded = config();
        apply_with(&mut guarded, &Mode::Password("secret".into()), 40000, "core")?;
        assert_eq!(guarded["mixed-port"].as_u64(), Some(0));
        let local = listener(&guarded, LOCAL_LISTENER).context("local listener")?;
        assert_eq!(
            (local["port"].as_u64(), local["udp"].as_bool(), local["listen"].as_str()),
            (Some(17897), Some(false), Some("127.0.0.1"))
        );
        assert_eq!(local["users"][0]["password"].as_str(), Some("secret"));

        for config in [&open, &closed, &guarded] {
            let core = listener(config, CORE_LISTENER).context("core listener")?;
            assert_eq!((core["type"].as_str(), core["port"].as_u64()), (Some("http"), Some(40000)));
            assert!(core.get("proxy").is_none(), "Abysse's own requests follow the rules");
        }
        Ok(())
    }

    // With LAN access on, the system proxy port would answer the whole network without a password.
    #[test]
    fn lan_access_never_reaches_the_port_without_a_password() -> Result<()> {
        let lan = || -> Mapping {
            serde_yaml_ng::from_str("mixed-port: 17897\nallow-lan: true\nbind-address: '*'\n").expect("config")
        };
        let mut open = lan();
        apply_with(&mut open, &Mode::Open, 40000, "core")?;
        assert_eq!(open["bind-address"].as_str(), Some("127.0.0.1"));
        assert_eq!(open["mixed-port"].as_u64(), Some(17897));

        let mut guarded = lan();
        apply_with(&mut guarded, &Mode::Password("secret".into()), 40000, "core")?;
        let local = listener(&guarded, LOCAL_LISTENER).context("local listener")?;
        assert_eq!(local["listen"].as_str(), Some("0.0.0.0"));
        assert_eq!(local["users"][0]["password"].as_str(), Some("secret"));
        Ok(())
    }

    #[test]
    fn only_a_system_proxy_keeps_the_port_open_connected_or_not() {
        let verge = |tun, system, open: Option<bool>, password: Option<&str>| IVerge {
            enable_tun_mode: Some(tun),
            enable_system_proxy: Some(system),
            abysse_local_port_open: open,
            abysse_local_port_password: password.map(Into::into),
            ..IVerge::default()
        };
        for tun in [true, false] {
            assert_eq!(mode(&verge(tun, true, Some(true), Some("p"))), Mode::Open);
            assert_eq!(mode(&verge(tun, false, None, None)), Mode::Closed);
            assert_eq!(mode(&verge(tun, false, Some(true), None)), Mode::Closed);
            assert_eq!(mode(&verge(tun, false, Some(true), Some("p"))), Mode::Password("p".into()));
        }
    }
}
