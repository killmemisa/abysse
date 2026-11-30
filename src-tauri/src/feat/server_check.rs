//! Whether the selected server carries traffic. The home screen calls the VPN connected only
//! after this succeeds: a running tunnel alone proves nothing.

use std::time::Duration;

use anyhow::{Context as _, Result, ensure};
use parking_lot::Mutex;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};

use crate::core::{CoreManager, handle::Handle};

#[derive(Debug, Serialize, PartialEq, Eq, specta::Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum ServerCheck {
    Reachable { delay: u16 },
    /// The core has no network to send through: this computer is not connected to one.
    Offline,
    /// No answer before the timeout: the server is off, blocked, or its path is frozen.
    Timeout,
    /// The connection failed before the timeout. `rejected`: the core logged that the server
    /// refused the credentials, such as a Reality key.
    Failed { rejected: bool },
}

pub async fn check_server(
    proxy_name: &str,
    provider_name: Option<&str>,
    group_name: Option<&str>,
    url: &str,
) -> Result<ServerCheck> {
    let parsed = Url::parse(url)?;
    ensure!(
        matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some(),
        "Invalid test URL"
    );
    let name = utf8_percent_encode(proxy_name, NON_ALPHANUMERIC);
    let path = match provider_name {
        Some(provider) => format!(
            "/providers/proxies/{}/{name}/healthcheck",
            utf8_percent_encode(provider, NON_ALPHANUMERIC)
        ),
        None => format!("/proxies/{name}/delay"),
    };
    let core = CoreManager::global();
    let reported = lost_network_report(&core.get_clash_logs().await.unwrap_or_default()).cloned();
    let response = Handle::mihomo()
        .load_ctx()
        .build_request(Method::GET, &path)?
        .query(&[("url", url), ("timeout", "8000")])
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .context("The core controller does not answer")?;
    let timed_out = response.status() == StatusCode::GATEWAY_TIMEOUT;
    if response.status().is_success() {
        #[derive(Deserialize)]
        struct Measurement {
            delay: u16,
        }
        let delay = response.json::<Measurement>().await?.delay;
        if delay > 0 {
            *OUTLIVED_REPORT.lock() = reported;
            return Ok(ServerCheck::Reachable { delay });
        }
    }
    // Mihomo's answer names no cause; its log does.
    let logs = core.get_clash_logs().await.unwrap_or_default();
    Ok(if network_lost_in(&logs, OUTLIVED_REPORT.lock().as_deref()) {
        ServerCheck::Offline
    } else if timed_out {
        ServerCheck::Timeout
    } else {
        ServerCheck::Failed {
            rejected: rejected_in(&logs, proxy_name, group_name),
        }
    })
}

/// The report of a lost network that the server's last answer came after. The core logs the
/// return of a network only at some log levels, so a report can outlive its truth; an answer
/// from the server is the proof.
static OUTLIVED_REPORT: Mutex<Option<String>> = Mutex::new(None);

/// Whether the core reports that this computer has no network. Cheap enough to poll: it reads
/// the core's last log lines and asks the server nothing.
pub async fn network_lost() -> bool {
    let logs = CoreManager::global().get_clash_logs().await.unwrap_or_default();
    network_lost_in(&logs, OUTLIVED_REPORT.lock().as_deref())
}

fn network_lost_in(logs: &[String], outlived: Option<&str>) -> bool {
    lost_network_report(logs).is_some_and(|report| Some(report.as_str()) != outlived)
}

/// The newest line in which the core has no network to send through. Its TUN monitor reports
/// the loss once, and after that no connection attempt finds an interface for any address
/// family; the monitor's line about a new default interface ends the report.
fn lost_network_report(logs: &[String]) -> Option<&String> {
    const FOUND: &str = "default interface changed by monitor";
    logs.iter()
        .rev()
        .find(|line| {
            line.contains(FOUND)
                || line.contains("default interface lost by monitor")
                || line.contains("return '<invalid>' to avoid lookback")
        })
        .filter(|line| !line.contains(FOUND))
}

/// The newest dial error through this server or its group reports a refused authentication.
/// Mihomo names the rule's target in the line, which is usually the group, not the server.
fn rejected_in(logs: &[String], proxy: &str, group: Option<&str>) -> bool {
    let routes: Vec<String> = std::iter::once(proxy)
        .chain(group)
        .map(|name| format!("dial {name} "))
        .collect();
    logs.iter()
        .rev()
        .take(200)
        .filter(|line| routes.iter().any(|route| line.contains(route.as_str())))
        .find_map(|line| line.rsplit_once("error: "))
        .is_some_and(|(_, error)| error.to_ascii_lowercase().contains("authentication failed"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_newest_dial_error_of_this_route_counts() {
        let line = |route: &str, error: &str| {
            format!(r#"time="t" level=warning msg="[TCP] dial {route} (match Match/) 10.0.0.2:5000 --> example.com:443 error: {error}""#)
        };
        let reality = line("Proxy", "REALITY authentication failed");
        let timeout = line("Proxy", "st1.example:443 connect error: dial tcp 192.0.2.1:443: i/o timeout");
        let other = line("Other", "REALITY authentication failed");

        assert!(rejected_in(&[timeout.clone(), reality.clone()], "Steal", Some("Proxy")));
        assert!(!rejected_in(&[reality.clone(), timeout], "Steal", Some("Proxy")));
        assert!(!rejected_in(&[other], "Steal", Some("Proxy")));
        assert!(rejected_in(&[reality], "Proxy", None));
    }

    #[test]
    fn the_newest_word_about_the_interface_decides() {
        let line = |level: &str, message: &str| format!(r#"time="t" level={level} msg="{message}""#);
        let lost = line("error", "[TUN] default interface lost by monitor");
        let found = line("warning", "[TUN] default interface changed by monitor, => Ethernet");
        let unbound = line(
            "warning",
            "[TUN] Auto detect interface for 192.0.2.1 failed, return '<invalid>' to avoid lookback",
        );
        // One address family without a route is not a lost network, and one server's dial
        // error may come from its own settings.
        let one_family = line("warning", "[TUN] Auto detect interface for 2001:db8::1 get empty name.");
        let dial = line(
            "warning",
            "[TCP] dial Proxy (match Match/) 10.0.0.2:5000 --> example.com:443 error: st1.example:443 connect error: interface not found",
        );

        assert!(network_lost_in(&[found.clone(), lost.clone(), dial.clone()], None));
        assert!(network_lost_in(&[lost.clone(), unbound.clone()], Some(lost.as_str())));
        assert!(!network_lost_in(&[lost.clone(), unbound, found], None));
        assert!(!network_lost_in(&[one_family, dial], None));
        // The server answered after this report: without a newer one the network is there.
        assert!(!network_lost_in(&[lost.clone()], Some(lost.as_str())));
    }
}
