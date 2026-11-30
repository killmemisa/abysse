use std::{net::TcpListener, sync::LazyLock};

use anyhow::{Result, anyhow, bail};
use clash_verge_logging::{Type, logging};
use serde_yaml_ng::{Mapping, Value};

use crate::{
    config::{Config, SubscriptionRoute},
    core::handle::Handle,
    utils::network::ProxyType,
};

pub const GROUP: &str = "__ABYSSE_SUBSCRIPTION_PROXY__";
/// Under the «VPN first» route the core fetches providers through this group: the VPN or DIRECT.
pub const ROUTE: &str = "__ABYSSE_SUBSCRIPTION_ROUTE__";
/// The VPN side of [`ROUTE`]: the servers of [`GROUP`], but direct while there is none, because
/// the only servers may be the very providers that are still to be fetched.
pub const ROUTE_VPN: &str = "__ABYSSE_SUBSCRIPTION_ROUTE_VPN__";
/// A dead server answers nothing, so the wait for the VPN is cut and the request past it follows soon.
const VPN_FIRST_TIMEOUT: u64 = 10;
const EXCLUDED_TYPES: &str = "Direct|Compatible|Pass|Reject|RejectDrop|Dns|Selector|URLTest|Fallback|LoadBalance|Relay";

pub static REQUEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Endpoint {
    port: u16,
    direct_port: u16,
    password: String,
}

static ENDPOINT: LazyLock<std::result::Result<Endpoint, String>> = LazyLock::new(|| {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let direct_listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    Ok(Endpoint {
        port: listener.local_addr().map_err(|e| e.to_string())?.port(),
        direct_port: direct_listener.local_addr().map_err(|e| e.to_string())?.port(),
        password: nanoid::nanoid!(32),
    })
});

#[derive(Debug)]
pub struct SubscriptionProxyError;

impl std::fmt::Display for SubscriptionProxyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Subscription update through the VPN proxy failed; direct fallback is disabled")
    }
}

impl std::error::Error for SubscriptionProxyError {}

/// Every request of a fetch ended before the server answered: no connection, no TLS, a timeout
/// or a reset. Names the ways that were tried, which the text the person reads depends on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubscriptionUnreachable {
    Both,
    Vpn,
    Direct,
}

impl SubscriptionUnreachable {
    fn of(plan: &[Attempt]) -> Self {
        match (
            plan.iter().any(|attempt| attempt.through_vpn),
            plan.iter().any(|attempt| !attempt.through_vpn),
        ) {
            (true, true) => Self::Both,
            (true, false) => Self::Vpn,
            _ => Self::Direct,
        }
    }

    pub const fn code(self) -> &'static str {
        match self {
            Self::Both => "SUBSCRIPTION_UNREACHABLE",
            Self::Vpn => "SUBSCRIPTION_UNREACHABLE_VPN",
            Self::Direct => "SUBSCRIPTION_UNREACHABLE_DIRECT",
        }
    }
}

impl std::fmt::Display for SubscriptionUnreachable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Both => "The subscription server answered neither through the VPN nor directly",
            Self::Vpn => "The subscription server did not answer through the VPN",
            Self::Direct => "The subscription server did not answer directly",
        })
    }
}

impl std::error::Error for SubscriptionUnreachable {}

/// A request that ended before the server answered: no connection (name, TCP or TLS), a timeout
/// or a reset. A status, a refusal or a body that is no subscription is an answer.
pub fn unanswered(error: &anyhow::Error) -> bool {
    use std::io::ErrorKind;
    error.chain().any(|cause| {
        cause
            .downcast_ref::<reqwest::Error>()
            .is_some_and(|error| error.is_connect() || error.is_timeout())
            || cause.downcast_ref::<std::io::Error>().is_some_and(|error| {
                matches!(
                    error.kind(),
                    ErrorKind::ConnectionRefused
                        | ErrorKind::ConnectionReset
                        | ErrorKind::ConnectionAborted
                        | ErrorKind::NotConnected
                        | ErrorKind::BrokenPipe
                        | ErrorKind::TimedOut
                        | ErrorKind::UnexpectedEof
                        | ErrorKind::HostUnreachable
                        | ErrorKind::NetworkUnreachable
                )
            })
    })
}

pub async fn route() -> SubscriptionRoute {
    Config::verge().await.latest_arc().subscription_route()
}

/// What one fetch is asked about the request past the VPN, besides the route in force.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DirectRequest {
    /// Made where the route plans one.
    Planned,
    /// The user's own single request past the VPN.
    Once,
    /// Held back: a scheduled update has tries left, and right after startup or a reload the VPN
    /// may bring nothing only because the core is not ready yet.
    Withheld,
}

/// One request a subscription fetch may make.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Attempt {
    /// Asked through the VPN, which has to be made ready first.
    pub through_vpn: bool,
    /// Seconds the request may take.
    pub timeout: u64,
}

/// The requests of a fetch, in order, until one brings the subscription. Only the «VPN first»
/// route has a second one.
pub fn fetch_plan(route: SubscriptionRoute, direct: DirectRequest, timeout: u64) -> Vec<Attempt> {
    let vpn = |timeout| Attempt {
        through_vpn: true,
        timeout,
    };
    let past_vpn = Attempt {
        through_vpn: false,
        timeout,
    };
    match (route, direct) {
        (_, DirectRequest::Once) | (SubscriptionRoute::Direct, _) => vec![past_vpn],
        (SubscriptionRoute::VpnOnly, _) => vec![vpn(timeout)],
        (SubscriptionRoute::VpnFirst, DirectRequest::Withheld) => vec![vpn(timeout.min(VPN_FIRST_TIMEOUT))],
        (SubscriptionRoute::VpnFirst, DirectRequest::Planned) => {
            vec![vpn(timeout.min(VPN_FIRST_TIMEOUT)), past_vpn]
        }
    }
}

/// What a fetch that made no request past the VPN reports: the failure of the VPN, which a
/// scheduled update tries again, unless the server itself had the last word. The cause stays
/// beneath it for the log, with a mark of a server that did not answer.
pub fn vpn_failure(route: SubscriptionRoute, error: anyhow::Error) -> anyhow::Error {
    // Under «VPN only» a body that is no subscription is the server's word too. Under «VPN
    // first» the request past the VPN has yet to tell.
    if error.is::<crate::utils::subscription_device::HwidError>()
        || (route == SubscriptionRoute::VpnOnly && error.is::<crate::utils::subscription::ProfileFormatError>())
    {
        error
    } else {
        error.context(SubscriptionProxyError)
    }
}

/// Asks along `plan` until a request is answered, and says whether the answer came from the
/// second one, past the VPN that had failed.
///
/// A device the server refuses is final: past the VPN it would be refused again and counted
/// once more. A body that is no subscription is not, since a server may answer with a stub to
/// the address of a VPN server alone.
pub async fn first_answer<T, Asked>(plan: &[Attempt], mut ask: impl FnMut(Attempt) -> Asked) -> Result<(T, bool)>
where
    Asked: Future<Output = Result<T>>,
{
    let mut failure = anyhow!("no subscription request was planned");
    let mut unreachable = !plan.is_empty();
    for (index, attempt) in plan.iter().enumerate() {
        match ask(*attempt).await {
            Ok(answer) => return Ok((answer, index > 0)),
            Err(error) if error.is::<crate::utils::subscription_device::HwidError>() => return Err(error),
            Err(error) => {
                unreachable &= unanswered(&error);
                failure = error;
            }
        }
    }
    Err(if unreachable {
        failure.context(SubscriptionUnreachable::of(plan))
    } else {
        failure
    })
}

pub fn proxy_url(direct_once: bool) -> Result<String> {
    let endpoint = ENDPOINT.as_ref().map_err(|e| anyhow!(e.clone()))?;
    Ok(format!(
        "http://abysse:{}@127.0.0.1:{}",
        endpoint.password,
        if direct_once {
            endpoint.direct_port
        } else {
            endpoint.port
        }
    ))
}

pub fn apply_policy(config: &mut Mapping, route: SubscriptionRoute) -> Result<()> {
    let endpoint = ENDPOINT.as_ref().map_err(|e| anyhow!(e.clone()))?;
    apply_policy_with_endpoint(config, route, endpoint.port, endpoint.direct_port, &endpoint.password)
}

fn apply_policy_with_endpoint(
    config: &mut Mapping,
    route: SubscriptionRoute,
    port: u16,
    direct_port: u16,
    password: &str,
) -> Result<()> {
    for key in ["proxies", "proxy-groups", "listeners"] {
        if config.get(key).and_then(Value::as_sequence).is_some_and(|items| {
            items.iter().any(|item| {
                let name = item.get("name").and_then(Value::as_str);
                [GROUP, ROUTE, ROUTE_VPN].map(Some).contains(&name) || name == Some(&format!("{GROUP}_DIRECT"))
            })
        }) {
            bail!("Reserved subscription proxy name is already in use");
        }
    }
    if let Some(providers) = config.get_mut("proxy-providers").and_then(Value::as_mapping_mut) {
        if [GROUP, ROUTE, ROUTE_VPN].iter().any(|name| providers.contains_key(*name)) {
            bail!("Reserved subscription proxy name is already in use");
        }
        let outbound = match route {
            SubscriptionRoute::VpnFirst => ROUTE,
            SubscriptionRoute::VpnOnly => GROUP,
            SubscriptionRoute::Direct => "DIRECT",
        };
        for provider in providers.values_mut().filter_map(Value::as_mapping_mut) {
            if provider.get("type").and_then(Value::as_str) == Some("http") {
                provider.insert("proxy".into(), outbound.into());
            }
        }
    }
    let servers = |name, without_any| {
        serde_yaml_ng::to_value(serde_json::json!({
            "name": name, "type": "select", "hidden": true,
            "include-all-proxies": true, "include-all-providers": true,
            "exclude-type": EXCLUDED_TYPES, "empty-fallback": without_any, "interval": 0
        }))
    };
    // A selector does no health checks. Empty/removed providers must reject, never use COMPATIBLE.
    let group = servers(GROUP, "REJECT")?;
    let listener = serde_yaml_ng::to_value(serde_json::json!({
        "name": GROUP, "type": "http", "listen": "127.0.0.1", "port": port,
        "proxy": GROUP, "users": [{"username": "abysse", "password": password}]
    }))?;
    // Requests past the VPN have their own inbound, so TUN cannot route them back into a failed
    // node. Every route has it, and the app finds it by the group above.
    let direct_listener = serde_yaml_ng::to_value(serde_json::json!({
        "name": format!("{GROUP}_DIRECT"), "type": "http", "listen": "127.0.0.1", "port": direct_port,
        "proxy": "DIRECT", "users": [{"username": "abysse", "password": password}]
    }))?;
    let mut items = vec![
        ("proxy-groups", group),
        ("listeners", listener),
        ("listeners", direct_listener),
    ];
    if route == SubscriptionRoute::VpnFirst {
        // A selector switches only when told to: nothing probes the direct member, and the
        // requests of the app decide which member the providers follow.
        let route = serde_yaml_ng::to_value(serde_json::json!({
            "name": ROUTE, "type": "select", "hidden": true, "proxies": [ROUTE_VPN, "DIRECT"]
        }))?;
        items.extend([("proxy-groups", servers(ROUTE_VPN, "DIRECT")?), ("proxy-groups", route)]);
    }
    for (key, item) in items {
        config
            .entry(key.into())
            .or_insert_with(|| Value::Sequence(vec![]))
            .as_sequence_mut()
            .ok_or_else(|| anyhow!("Invalid {key}"))?
            .push(item);
    }
    Ok(())
}

pub async fn direct_route() -> ProxyType {
    if Handle::mihomo()
        .get_proxies()
        .await
        .is_ok_and(|proxies| proxies.proxies.contains_key(GROUP))
    {
        ProxyType::SubscriptionDirect
    } else {
        ProxyType::None
    }
}

/// Sends the core's own provider downloads through the VPN or past it; false when the running
/// configuration has no such choice (another route, or no core).
async fn point_providers(through_vpn: bool) -> bool {
    Handle::mihomo()
        .select_node_for_group(ROUTE, if through_vpn { ROUTE_VPN } else { "DIRECT" })
        .await
        .is_ok()
}

/// Follows a subscription request with what it learnt about the VPN.
///
/// The servers that stopped working may come from providers, which the core fetches by itself:
/// once the VPN is given up they are fetched again, past it.
pub async fn route_providers(through_vpn: bool) {
    if route().await != SubscriptionRoute::VpnFirst || !point_providers(through_vpn).await || through_vpn {
        return;
    }
    let Ok(providers) = Handle::mihomo().get_proxy_providers().await else {
        return;
    };
    for (name, provider) in providers.providers {
        if provider.vehicle_type == tauri_plugin_mihomo::models::VehicleType::HTTP
            && let Err(error) = Handle::mihomo().update_proxy_provider(&name).await
        {
            logging!(
                warn,
                Type::Config,
                "provider {name} was not fetched past the VPN either: {}",
                crate::utils::help::mask_err(&error.to_string())
            );
        }
    }
    crate::core::notify::announce(crate::core::notify::Refresh::Proxies);
}

/// Fetches one provider again under the «VPN first» route: through the VPN, then once past it.
/// True when it was the request past the VPN that brought the provider.
pub async fn update_provider_vpn_first(name: &str) -> Result<bool> {
    if prepare().await.is_ok()
        && point_providers(true).await
        && Handle::mihomo().update_proxy_provider(name).await.is_ok()
    {
        return Ok(false);
    }
    point_providers(false).await;
    let past_vpn = Handle::mihomo().update_proxy_provider(name).await;
    if past_vpn.is_err() {
        // The server of the provider did not answer: that says nothing against the VPN.
        point_providers(true).await;
    }
    past_vpn?;
    Ok(true)
}

pub async fn prepare() -> Result<()> {
    let proxies = Handle::mihomo().get_proxies().await?;
    let value = serde_json::to_value(proxies)?;
    let nodes = value
        .get("proxies")
        .and_then(serde_json::Value::as_object)
        .ok_or_else(|| anyhow!("Core proxy list unavailable"))?;
    let group = nodes
        .get(GROUP)
        .ok_or_else(|| anyhow!("Strict subscription route is not active"))?;
    let runtime = Config::runtime().await.latest_arc().config.clone();
    if let Some(config) = runtime.as_ref() {
        let order: Vec<&str> = config
            .get("proxy-groups")
            .and_then(Value::as_sequence)
            .into_iter()
            .flatten()
            .filter_map(|g| g.get("name").and_then(Value::as_str))
            .collect();
        if let Some(selected) = selected_vpn_node(nodes, &order, config.get("mode").and_then(Value::as_str))
            && group
                .get("all")
                .and_then(serde_json::Value::as_array)
                .is_some_and(|all| all.iter().any(|name| name.as_str() == Some(selected)))
        {
            Handle::mihomo().select_node_for_group(GROUP, selected).await?;
            if nodes.contains_key(ROUTE_VPN) {
                // Providers follow the request through the same server.
                let _ = Handle::mihomo().select_node_for_group(ROUTE_VPN, selected).await;
            }
            return Ok(());
        }
    }
    let current = group
        .get("now")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| anyhow!("No subscription VPN node"))?;
    if matches!(current, "DIRECT" | "REJECT" | "REJECT-DROP" | "PASS" | "COMPATIBLE") {
        bail!("No VPN node is available for subscription updates");
    }
    Ok(())
}

fn selected_vpn_node<'a>(
    nodes: &'a serde_json::Map<String, serde_json::Value>,
    order: &[&str],
    mode: Option<&str>,
) -> Option<&'a str> {
    let groups: Vec<_> = order
        .iter()
        .filter_map(|name| nodes.get_key_value(*name))
        .filter(|(name, group)| {
            name.as_str() != GROUP && group.get("hidden").and_then(serde_json::Value::as_bool) != Some(true)
        })
        .collect();
    let root = if mode == Some("global") {
        nodes.get_key_value("GLOBAL")
    } else {
        groups
            .iter()
            .copied()
            .find(|(name, group)| {
                group.get("type").and_then(serde_json::Value::as_str) == Some("Selector")
                    && !groups.iter().any(|(_, other)| {
                        other
                            .get("all")
                            .and_then(serde_json::Value::as_array)
                            .is_some_and(|all| all.iter().any(|member| member.as_str() == Some(name.as_str())))
                    })
            })
            .or_else(|| groups.first().copied())
    }?;
    let mut current = root.1;
    let mut visited = std::collections::HashSet::new();
    while let Some(now) = current.get("now").and_then(serde_json::Value::as_str) {
        if !visited.insert(now) {
            return None;
        }
        match nodes.get(now) {
            Some(next) if next.get("all").is_some() => current = next,
            _ => return Some(now),
        }
    }
    None
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    /// Runs a fetch and lists its requests: true for one through the VPN, false for one past it.
    async fn requests(
        route: SubscriptionRoute,
        direct: DirectRequest,
        through_vpn: impl Fn() -> Result<()>,
        past_vpn: bool,
    ) -> (Result<bool>, Vec<bool>) {
        let mut asked = Vec::new();
        let answer = first_answer(&fetch_plan(route, direct, 20), |attempt| {
            asked.push(attempt.through_vpn);
            std::future::ready(if attempt.through_vpn {
                through_vpn()
            } else if past_vpn {
                Ok(())
            } else {
                Err(anyhow!("no network"))
            })
        })
        .await;
        (answer.map(|((), second)| second), asked)
    }

    #[tokio::test]
    async fn a_request_goes_past_the_vpn_once_and_only_after_the_vpn_failed() {
        use DirectRequest::{Once, Planned, Withheld};
        use SubscriptionRoute::{Direct, VpnFirst, VpnOnly};
        use crate::utils::{subscription::ProfileFormatError, subscription_device::HwidError};
        let dead = || Err(anyhow!("dead server"));

        let (answer, asked) = requests(VpnFirst, Planned, || Ok(()), true).await;
        assert_eq!((answer.ok(), asked), (Some(false), vec![true]));
        let (answer, asked) = requests(VpnFirst, Planned, dead, true).await;
        assert_eq!((answer.ok(), asked), (Some(true), vec![true, false]));
        let (answer, asked) = requests(VpnFirst, Planned, dead, false).await;
        assert_eq!((answer.ok(), asked), (None, vec![true, false]));
        // The server answered through the VPN: its refusal of the device is not asked about again.
        let (answer, asked) = requests(VpnFirst, Planned, || Err(HwidError::DeviceLimit.into()), true).await;
        assert!(answer.is_err_and(|error| error.is::<HwidError>()));
        assert_eq!(asked, vec![true]);
        // A scheduled update with tries left: the dead VPN is all it asks, to be tried again.
        let (answer, asked) = requests(VpnFirst, Withheld, dead, true).await;
        assert_eq!(asked, vec![true]);
        assert!(vpn_failure(VpnFirst, answer.unwrap_err()).is::<SubscriptionProxyError>());
        // A stub instead of the subscription may be an answer to the VPN server alone.
        assert!(vpn_failure(VpnFirst, ProfileFormatError.into()).is::<SubscriptionProxyError>());
        assert!(vpn_failure(VpnOnly, ProfileFormatError.into()).is::<ProfileFormatError>());
        assert!(vpn_failure(VpnFirst, HwidError::DeviceLimit.into()).is::<HwidError>());

        let (answer, asked) = requests(VpnOnly, Planned, dead, true).await;
        assert_eq!((answer.ok(), asked), (None, vec![true]));
        let (answer, asked) = requests(Direct, Planned, dead, true).await;
        assert_eq!((answer.ok(), asked), (Some(false), vec![false]));
        // The single request past the VPN the user sends after the strict route has failed.
        let (answer, asked) = requests(VpnOnly, Once, dead, true).await;
        assert_eq!((answer.ok(), asked), (Some(false), vec![false]));

        // Only where a request past the VPN follows, now or on a later try, is the wait cut short.
        let seconds = |route, direct, timeout| {
            fetch_plan(route, direct, timeout)
                .iter()
                .map(|attempt| attempt.timeout)
                .collect::<Vec<_>>()
        };
        assert_eq!(seconds(VpnFirst, Planned, 20), [VPN_FIRST_TIMEOUT, 20]);
        assert_eq!(seconds(VpnFirst, Planned, 5), [5, 5]);
        assert_eq!(seconds(VpnFirst, Withheld, 20), [VPN_FIRST_TIMEOUT]);
        assert_eq!(seconds(VpnOnly, Planned, 20), [20]);
    }

    #[tokio::test]
    async fn a_server_that_answers_on_no_way_tried_is_unreachable_on_those_ways() {
        use SubscriptionRoute::{Direct, VpnFirst, VpnOnly};
        use std::io::{Error as IoError, ErrorKind};
        let reset =
            || anyhow::Error::new(IoError::new(ErrorKind::ConnectionReset, "os error 10054")).context("Request failed");
        let eof = || {
            anyhow::Error::new(IoError::new(ErrorKind::UnexpectedEof, "tls handshake eof")).context("Request failed")
        };
        let status = || anyhow!("request failed with status 404 Not Found");
        let fetch = |route, through_vpn: fn() -> anyhow::Error, past_vpn: fn() -> anyhow::Error| async move {
            let plan = fetch_plan(route, DirectRequest::Planned, 20);
            first_answer::<(), _>(&plan, |attempt| {
                std::future::ready(Err(if attempt.through_vpn { through_vpn() } else { past_vpn() }))
            })
            .await
            .unwrap_err()
        };
        let mark = |error: &anyhow::Error| error.downcast_ref::<SubscriptionUnreachable>().copied();

        assert_eq!(
            mark(&fetch(VpnFirst, eof, reset).await),
            Some(SubscriptionUnreachable::Both)
        );
        assert_eq!(
            mark(&fetch(Direct, eof, reset).await),
            Some(SubscriptionUnreachable::Direct)
        );
        // A status on either way is the server's answer: the raw failure stays as it was.
        assert_eq!(mark(&fetch(VpnFirst, eof, status).await), None);
        assert_eq!(mark(&fetch(VpnFirst, status, reset).await), None);
        // «VPN only» stays a failure of the VPN, retried and offered past it once, with the mark kept.
        let strict = vpn_failure(VpnOnly, fetch(VpnOnly, eof, reset).await);
        assert!(strict.is::<SubscriptionProxyError>());
        assert_eq!(mark(&strict), Some(SubscriptionUnreachable::Vpn));
        assert!(format!("{strict:#}").contains("tls handshake eof"));
        assert_eq!(SubscriptionUnreachable::Both.code(), "SUBSCRIPTION_UNREACHABLE");
    }

    #[test]
    fn strict_route_overrides_provider_direct_and_rejects_empty_groups() -> Result<()> {
        let mut config: Mapping = serde_yaml_ng::from_str(
            "mode: direct\nproxy-providers:\n  remote: {type: http, proxy: DIRECT, interval: 7200}\n  local: {type: file}\n",
        )?;
        apply_policy_with_endpoint(&mut config, SubscriptionRoute::VpnOnly, 20000, 20001, "test-secret")?;
        assert_eq!(config["proxy-providers"]["remote"]["proxy"].as_str(), Some(GROUP));
        assert_eq!(config["proxy-providers"]["remote"]["interval"].as_u64(), Some(7200));
        assert!(config["proxy-providers"]["local"].get("proxy").is_none());
        assert_eq!(config["mode"].as_str(), Some("direct"));
        assert_eq!(config["proxy-groups"].as_sequence().map(Vec::len), Some(1));
        let group = &config["proxy-groups"][0];
        assert_eq!(group["empty-fallback"].as_str(), Some("REJECT"));
        assert_eq!(group["type"].as_str(), Some("select"));
        assert_eq!(config["listeners"][0]["proxy"].as_str(), Some(GROUP));
        assert_eq!(config["listeners"][0]["listen"].as_str(), Some("127.0.0.1"));
        assert!(apply_policy_with_endpoint(&mut config, SubscriptionRoute::VpnOnly, 20000, 20001, "test-secret").is_err());
        Ok(())
    }

    #[test]
    fn direct_route_fetches_providers_direct_and_keeps_the_direct_inbound() -> Result<()> {
        let mut config: Mapping =
            serde_yaml_ng::from_str("proxy-providers:\n  remote: {type: http, proxy: some-group}\n")?;
        apply_policy_with_endpoint(&mut config, SubscriptionRoute::Direct, 20000, 20001, "test-secret")?;
        assert_eq!(config["proxy-providers"]["remote"]["proxy"].as_str(), Some("DIRECT"));
        assert_eq!(config["proxy-groups"].as_sequence().map(Vec::len), Some(1));
        assert_eq!(config["listeners"][1]["proxy"].as_str(), Some("DIRECT"));
        Ok(())
    }

    #[test]
    fn vpn_first_route_gives_providers_a_way_past_the_vpn() -> Result<()> {
        let mut config: Mapping =
            serde_yaml_ng::from_str("proxy-providers:\n  remote: {type: http, proxy: DIRECT}\n  local: {type: file}\n")?;
        apply_policy_with_endpoint(&mut config, SubscriptionRoute::VpnFirst, 20000, 20001, "test-secret")?;
        assert_eq!(config["proxy-providers"]["remote"]["proxy"].as_str(), Some(ROUTE));
        assert!(config["proxy-providers"]["local"].get("proxy").is_none());
        // The request of the app itself keeps the group that rejects when it has no server.
        assert_eq!(config["listeners"][0]["proxy"].as_str(), Some(GROUP));
        let groups = &config["proxy-groups"];
        assert_eq!(groups[0]["empty-fallback"].as_str(), Some("REJECT"));
        assert_eq!(groups[1]["name"].as_str(), Some(ROUTE_VPN));
        assert_eq!(groups[1]["empty-fallback"].as_str(), Some("DIRECT"));
        assert_eq!(groups[2]["name"].as_str(), Some(ROUTE));
        assert_eq!(groups[2]["type"].as_str(), Some("select"));
        assert_eq!(groups[2]["proxies"], serde_yaml_ng::to_value([ROUTE_VPN, "DIRECT"])?);
        Ok(())
    }

    #[cfg(target_os = "windows")]
    use std::{
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        time::Duration,
    };

    /// The subscription server and a VPN server in front of it. The VPN server answers by itself,
    /// so a request reaches the subscription server only when it went past the VPN.
    #[cfg(target_os = "windows")]
    struct Servers {
        origin_address: std::net::SocketAddr,
        upstream_port: u16,
        direct_hits: Arc<AtomicUsize>,
        vpn_hits: Arc<AtomicUsize>,
        /// What a provider request is answered with: the VPN server as the only server.
        provider_body: String,
        origin_task: tokio::task::JoinHandle<()>,
        upstream_task: tokio::task::JoinHandle<()>,
    }

    #[cfg(target_os = "windows")]
    impl Drop for Servers {
        fn drop(&mut self) {
            self.upstream_task.abort();
            self.origin_task.abort();
        }
    }

    #[cfg(target_os = "windows")]
    async fn start_servers() -> Result<Servers> {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

        let origin = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin_address = origin.local_addr()?;
        let upstream = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let upstream_port = upstream.local_addr()?.port();
        let provider_body = format!(
            "proxies:\n  - {{name: cached-node, type: http, server: 127.0.0.1, port: {upstream_port}}}\n  - {{name: unsafe-direct, type: direct}}\n"
        );
        let direct_hits = Arc::new(AtomicUsize::new(0));
        let hits = Arc::clone(&direct_hits);
        let direct_response = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{provider_body}",
            provider_body.len()
        );
        let origin_task = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = origin.accept().await else {
                    break;
                };
                let mut buffer = [0; 4096];
                let _ = stream.read(&mut buffer).await;
                hits.fetch_add(1, Ordering::SeqCst);
                let _ = stream.write_all(direct_response.as_bytes()).await;
            }
        });
        let vpn_hits = Arc::new(AtomicUsize::new(0));
        let hits = Arc::clone(&vpn_hits);
        let vpn_body = provider_body.clone();
        let upstream_task = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = upstream.accept().await else {
                    break;
                };
                let mut request = Vec::new();
                while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                    let mut buffer = [0; 4096];
                    let Ok(size) = stream.read(&mut buffer).await else {
                        break;
                    };
                    if size == 0 {
                        break;
                    }
                    request.extend_from_slice(&buffer[..size]);
                }
                if request.starts_with(b"CONNECT ") {
                    let _ = stream.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n").await;
                    request.clear();
                    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                        let mut buffer = [0; 4096];
                        let Ok(size) = stream.read(&mut buffer).await else {
                            break;
                        };
                        if size == 0 {
                            break;
                        }
                        request.extend_from_slice(&buffer[..size]);
                    }
                }
                hits.fetch_add(1, Ordering::SeqCst);
                let request = String::from_utf8_lossy(&request);
                let response = if request.contains("/redirect ") {
                    format!(
                        "HTTP/1.1 302 Found\r\nLocation: http://{origin_address}/final\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                } else {
                    let body = if request.contains("/subscription ") {
                        "dmxlc3M6Ly9ub2Rl"
                    } else {
                        &vpn_body
                    };
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                };
                let _ = stream.write_all(response.as_bytes()).await;
            }
        });
        Ok(Servers {
            origin_address,
            upstream_port,
            direct_hits,
            vpn_hits,
            provider_body,
            origin_task,
            upstream_task,
        })
    }

    #[cfg(target_os = "windows")]
    struct Core {
        process: std::process::Child,
        directory: std::path::PathBuf,
        path: std::path::PathBuf,
        base: String,
        api: reqwest::Client,
    }

    #[cfg(target_os = "windows")]
    impl Drop for Core {
        fn drop(&mut self) {
            let _ = self.process.kill();
            let _ = self.process.wait();
            let _ = std::fs::remove_dir_all(&self.directory);
        }
    }

    /// Starts an isolated core on `config`, which gets the address of its controller written in.
    #[cfg(target_os = "windows")]
    async fn start_core(config: &mut Mapping) -> Result<Core> {
        use std::{
            os::windows::process::CommandExt as _,
            process::{Command, Stdio},
        };

        let controller = TcpListener::bind("127.0.0.1:0")?;
        let controller_address = controller.local_addr()?;
        config.insert("external-controller".into(), controller_address.to_string().into());
        config.insert("secret".into(), "test-secret".into());
        let directory = std::env::temp_dir().join(format!("abysse-strict-test-{}", nanoid::nanoid!()));
        std::fs::create_dir(&directory)?;
        let path = directory.join("config.yaml");
        std::fs::write(&path, serde_yaml_ng::to_string(&config)?)?;
        drop(controller);
        let binary =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("sidecar/abysse-mihomo-x86_64-pc-windows-msvc.exe");
        let process = Command::new(binary)
            .args(["-d", directory.to_str().unwrap(), "-f", path.to_str().unwrap()])
            .creation_flags(0x08000000)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let core = Core {
            process,
            directory,
            path,
            base: format!("http://{controller_address}"),
            api: reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(10))
                .build()?,
        };
        // The controller answers before the core serves its inbounds: while it still loads the
        // providers it closes their connections, and a request comes back as 502. One that
        // reaches the controller through the direct inbound finds them open.
        for _ in 0..100 {
            if crate::utils::network::NetworkManager::new()
                .get(
                    &format!("{}/version", core.base),
                    ProxyType::SubscriptionDirect,
                    Some(1),
                    None,
                    false,
                )
                .await
                .is_ok_and(|response| response.status() != reqwest::StatusCode::BAD_GATEWAY)
            {
                return Ok(core);
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        bail!("Isolated Mihomo did not start")
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn strict_requests_and_providers_never_fall_back_to_direct() -> Result<()> {
        use crate::utils::{network::NetworkManager, subscription::fetch_profile};

        let _guard = REQUEST_LOCK.lock().await;
        let servers = start_servers().await?;
        let (origin_address, upstream_port) = (servers.origin_address, servers.upstream_port);
        let (direct_hits, vpn_hits, provider_body) = (&servers.direct_hits, &servers.vpn_hits, &servers.provider_body);
        let mut config: Mapping = serde_yaml_ng::from_str(&format!(
            "mode: direct\nlog-level: silent\nipv6: false\ndns: {{enable: false}}\ntun: {{enable: false}}\nproxies:\n  - {{name: vpn-node, type: http, server: 127.0.0.1, port: {upstream_port}}}\n  - {{name: inline-direct, type: direct}}\nproxy-providers:\n  remote:\n    type: http\n    url: http://{origin_address}/provider\n    path: ./provider.yaml\n    interval: 0\n    proxy: DIRECT\n    health-check: {{enable: false}}\nrules: [MATCH,DIRECT]\n"
        ))?;
        // Keep the rules syntactically valid while deliberately routing normal traffic DIRECT.
        config.insert("rules".into(), serde_yaml_ng::to_value(vec!["MATCH,DIRECT"])?);
        apply_policy(&mut config, SubscriptionRoute::VpnOnly)?;
        let core = start_core(&mut config).await?;
        let (api, base, directory, path) = (&core.api, &core.base, &core.directory, &core.path);
        let (response, _) = fetch_profile(
            &format!("http://{origin_address}/subscription"),
            ProxyType::Subscription,
            3,
            None,
            false,
            reqwest::header::HeaderMap::new(),
            None,
        )
        .await?;
        assert_eq!(response.text(), provider_body.as_str());
        let response = NetworkManager::new()
            .get(
                &format!("http://{origin_address}/redirect"),
                ProxyType::Subscription,
                Some(3),
                None,
                false,
            )
            .await?;
        assert_eq!(response.text(), provider_body.as_str());
        let update_url = format!("{base}/providers/proxies/remote");
        assert!(
            api.put(&update_url)
                .bearer_auth("test-secret")
                .send()
                .await?
                .status()
                .is_success()
        );
        assert_eq!(direct_hits.load(Ordering::SeqCst), 0);
        assert!(vpn_hits.load(Ordering::SeqCst) >= 5);
        let cached = std::fs::read(directory.join("provider.yaml"))?;
        servers.upstream_task.abort();
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(
            fetch_profile(
                &format!("http://{origin_address}/subscription"),
                ProxyType::Subscription,
                2,
                None,
                false,
                reqwest::header::HeaderMap::new(),
                None
            )
            .await
            .is_err()
        );
        assert!(
            !api.put(&update_url)
                .bearer_auth("test-secret")
                .send()
                .await?
                .status()
                .is_success()
        );
        assert_eq!(std::fs::read(directory.join("provider.yaml"))?, cached);
        assert_eq!(direct_hits.load(Ordering::SeqCst), 0);

        let groups: serde_json::Value = api
            .get(format!("{base}/proxies"))
            .bearer_auth("test-secret")
            .send()
            .await?
            .json()
            .await?;
        assert!(
            !groups["proxies"][GROUP]["all"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v == "unsafe-direct" || v == "inline-direct")
        );
        config.remove("proxies");
        config.remove("proxy-providers");
        std::fs::write(path, serde_yaml_ng::to_string(&config)?)?;
        assert!(
            api.put(format!("{base}/configs?force=true"))
                .bearer_auth("test-secret")
                .json(&serde_json::json!({"path": path}))
                .send()
                .await?
                .status()
                .is_success()
        );
        assert!(
            fetch_profile(
                &format!("http://{origin_address}/subscription"),
                ProxyType::Subscription,
                2,
                None,
                false,
                reqwest::header::HeaderMap::new(),
                None
            )
            .await
            .is_err()
        );
        assert_eq!(direct_hits.load(Ordering::SeqCst), 0);
        NetworkManager::new()
            .get(
                &format!("http://{origin_address}/direct-once"),
                ProxyType::SubscriptionDirect,
                Some(2),
                None,
                false,
            )
            .await?;
        assert_eq!(direct_hits.load(Ordering::SeqCst), 1);
        Ok(())
    }

    #[cfg(target_os = "windows")]
    #[tokio::test]
    async fn vpn_first_requests_and_providers_go_direct_only_without_a_working_vpn() -> Result<()> {
        use crate::utils::subscription::fetch_profile;

        let _guard = REQUEST_LOCK.lock().await;
        let servers = start_servers().await?;
        let origin_address = servers.origin_address;
        let direct_hits = || servers.direct_hits.load(Ordering::SeqCst);
        // Every server of this subscription comes from its provider.
        let mut config: Mapping = serde_yaml_ng::from_str(&format!(
            "mode: direct\nlog-level: silent\nipv6: false\ndns: {{enable: false}}\ntun: {{enable: false}}\nproxy-providers:\n  remote:\n    type: http\n    url: http://{origin_address}/provider\n    path: ./provider.yaml\n    interval: 0\n    health-check: {{enable: false}}\n"
        ))?;
        config.insert("rules".into(), serde_yaml_ng::to_value(vec!["MATCH,DIRECT"])?);
        apply_policy(&mut config, SubscriptionRoute::VpnFirst)?;
        let core = start_core(&mut config).await?;
        let (api, base) = (&core.api, &core.base);
        let provider_url = format!("{base}/providers/proxies/remote");
        let update_provider = || async {
            anyhow::Ok(
                api.put(&provider_url)
                    .bearer_auth("test-secret")
                    .send()
                    .await?
                    .status()
                    .is_success(),
            )
        };

        // With no server yet the core has nothing but the direct way to the provider.
        let mut loaded = false;
        for _ in 0..100 {
            let provider: serde_json::Value = api
                .get(&provider_url)
                .bearer_auth("test-secret")
                .send()
                .await?
                .json()
                .await?;
            if provider["proxies"]
                .as_array()
                .is_some_and(|proxies| proxies.iter().any(|proxy| proxy["name"] == "cached-node"))
            {
                loaded = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(loaded, "the provider was not fetched while the VPN had no server");
        let without_vpn = direct_hits();
        assert!(without_vpn >= 1);
        assert_eq!(servers.vpn_hits.load(Ordering::SeqCst), 0);

        let subscription = format!("http://{origin_address}/subscription");
        let plan = fetch_plan(SubscriptionRoute::VpnFirst, DirectRequest::Planned, 3);
        let fetch = || {
            first_answer(&plan, |attempt| {
                fetch_profile(
                    &subscription,
                    if attempt.through_vpn {
                        ProxyType::Subscription
                    } else {
                        ProxyType::SubscriptionDirect
                    },
                    attempt.timeout,
                    None,
                    false,
                    reqwest::header::HeaderMap::new(),
                    None,
                )
            })
        };
        // The provider brought a server: nothing goes past it while it answers.
        let (_, past_vpn) = fetch().await?;
        assert!(!past_vpn);
        assert!(update_provider().await?);
        assert_eq!(direct_hits(), without_vpn);
        assert!(servers.vpn_hits.load(Ordering::SeqCst) >= 3);

        servers.upstream_task.abort();
        tokio::time::sleep(Duration::from_millis(30)).await;
        let (_, past_vpn) = fetch().await?;
        assert!(past_vpn);
        assert_eq!(direct_hits(), without_vpn + 1);
        // A server that stopped answering is still a server: the core does not leave it by itself.
        assert!(!update_provider().await?);
        assert_eq!(direct_hits(), without_vpn + 1);
        // What `route_providers` does after a request went past the VPN.
        assert!(
            api.put(format!("{base}/proxies/{ROUTE}"))
                .bearer_auth("test-secret")
                .json(&serde_json::json!({"name": "DIRECT"}))
                .send()
                .await?
                .status()
                .is_success()
        );
        assert!(update_provider().await?);
        assert_eq!(direct_hits(), without_vpn + 2);
        Ok(())
    }
}
