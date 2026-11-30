use std::{collections::HashMap, time::Duration};

use anyhow::{Context as _, Result, ensure};
use chrono::{DateTime, Utc};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::{Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

use crate::core::handle::Handle;

static PING_LOCK: Mutex<()> = Mutex::const_new(());

#[derive(Debug, Serialize, PartialEq, Eq, specta::Type)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum AbyssePingResult {
    Passed { delay: u16 },
    Failed,
    Unverified,
    Timeout,
}

#[derive(Deserialize)]
struct History {
    time: DateTime<Utc>,
    delay: u16,
}

#[derive(Deserialize)]
struct UrlState {
    alive: bool,
    history: Vec<History>,
}

#[derive(Deserialize)]
struct NodeState {
    #[serde(rename = "type")]
    kind: String,
    all: Option<Vec<String>>,
    #[serde(default)]
    history: Vec<History>,
    #[serde(default)]
    extra: HashMap<String, UrlState>,
}

impl NodeState {
    fn is_node(&self) -> bool {
        self.all.is_none()
            && !matches!(
                self.kind.to_ascii_lowercase().replace(['-', '_'], "").as_str(),
                "direct"
                    | "reject"
                    | "rejectdrop"
                    | "pass"
                    | "compatible"
                    | "selector"
                    | "urltest"
                    | "fallback"
                    | "loadbalance"
                    | "relay"
            )
    }
}

fn checked_result(
    delay: u16,
    url: &str,
    started: DateTime<Utc>,
    before: &NodeState,
    after: &NodeState,
) -> AbyssePingResult {
    let Some(state) = after.extra.get(url) else {
        return AbyssePingResult::Unverified;
    };
    let Some(last) = state.history.last() else {
        return AbyssePingResult::Unverified;
    };
    let previous = before.extra.get(url).and_then(|state| state.history.last());
    if last.time < started
        || previous.is_some_and(|previous| previous.time == last.time)
        || !after
            .history
            .last()
            .is_some_and(|global| global.time == last.time && global.delay == delay)
    {
        return AbyssePingResult::Unverified;
    }
    // Mihomo 1.19.34 returns a positive delay even when expected-status fails.
    // Only extra[url] records that failure; the global history remains successful.
    if !state.alive && last.delay == 0 {
        return AbyssePingResult::Failed;
    }
    if state.alive && last.delay == delay && delay > 0 {
        AbyssePingResult::Passed { delay }
    } else {
        AbyssePingResult::Unverified
    }
}

pub async fn abysse_ping(
    proxy_name: &str,
    provider_name: Option<&str>,
    url: &str,
    expected_status: u16,
) -> Result<AbyssePingResult> {
    let _guard = PING_LOCK.try_lock().context("An Abysse Ping test is already running")?;
    let parsed = Url::parse(url)?;
    ensure!(
        matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some(),
        "Invalid test URL"
    );
    ensure!(
        (200..=599).contains(&expected_status),
        "Expected status must be between 200 and 599"
    );
    let name = utf8_percent_encode(proxy_name, NON_ALPHANUMERIC);
    let (path, test_path) = if let Some(provider) = provider_name {
        let provider = utf8_percent_encode(provider, NON_ALPHANUMERIC);
        let path = format!("/providers/proxies/{provider}/{name}");
        let test = format!("{path}/healthcheck");
        (path, test)
    } else {
        let path = format!("/proxies/{name}");
        let test = format!("{path}/delay");
        (path, test)
    };
    let ctx = Handle::mihomo().load_ctx();
    let before: NodeState = ctx
        .build_request(Method::GET, &path)?
        .timeout(Duration::from_secs(2))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    ensure!(before.is_node(), "Abysse Ping requires a concrete proxy node");
    let started = Utc::now();
    let response = ctx
        .build_request(Method::GET, &test_path)?
        .query(&[
            ("url", url),
            ("timeout", "8000"),
            ("expected", &expected_status.to_string()),
        ])
        .timeout(Duration::from_secs(10))
        .send()
        .await?;
    if response.status() == StatusCode::GATEWAY_TIMEOUT {
        return Ok(AbyssePingResult::Timeout);
    }
    #[derive(Deserialize)]
    struct Measurement {
        delay: u16,
    }
    let measurement: Measurement = response.error_for_status()?.json().await?;
    // These local controller reads do not trigger another request through the proxy.
    let after = ctx
        .build_request(Method::GET, &path)?
        .timeout(Duration::from_secs(2))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await;
    Ok(match after {
        Ok(after) => checked_result(measurement.delay, url, started, &before, &after),
        Err(_) => AbyssePingResult::Unverified,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(time: DateTime<Utc>, alive: bool, url: &str) -> NodeState {
        NodeState {
            kind: "Mieru".into(),
            all: None,
            history: vec![History { time, delay: 42 }],
            extra: HashMap::from([(
                url.into(),
                UrlState {
                    alive,
                    history: vec![History {
                        time,
                        delay: if alive { 42 } else { 0 },
                    }],
                },
            )]),
        }
    }

    #[test]
    fn rejects_numeric_delay_when_the_same_http_response_failed_validation() {
        let now = Utc::now();
        let url = "https://test/generate_204";
        let before = state(now - chrono::Duration::seconds(1), true, url);
        assert_eq!(
            checked_result(42, url, now, &before, &state(now, false, url)),
            AbyssePingResult::Failed
        );
        assert_eq!(
            checked_result(42, url, now, &before, &state(now, true, url)),
            AbyssePingResult::Passed { delay: 42 }
        );
    }

    #[test]
    fn never_accepts_stale_missing_or_unrelated_history() {
        let now = Utc::now();
        let url = "https://test/generate_204";
        let before = state(now - chrono::Duration::seconds(1), true, url);
        assert_eq!(
            checked_result(42, url, now, &before, &before),
            AbyssePingResult::Unverified
        );
        assert_eq!(
            checked_result(42, url, now, &before, &state(now, true, "https://other")),
            AbyssePingResult::Unverified
        );
        let mut after = state(now, true, url);
        after.history[0].time += chrono::Duration::seconds(1);
        assert_eq!(
            checked_result(42, url, now, &before, &after),
            AbyssePingResult::Unverified
        );
    }
}
