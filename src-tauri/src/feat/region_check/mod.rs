//! Region check: what the world sees when traffic leaves through one chosen node.
//!
//! Every request of a run goes through a dedicated local inbound of the core (`route`), so the
//! node is addressed without switching the user's groups, the rules or the protection, and name
//! resolution happens through the node as well. The checks are those of the ipregion scripts;
//! a run reports only what an answer establishes.

mod checks;
mod deep;
mod network;
pub mod route;
mod run;
mod store;

use std::{sync::Mutex, time::Duration};

use tokio_util::sync::CancellationToken;

use crate::{
    config::Config,
    core::{CoreManager, handle::Handle, manager::RunningMode},
};

pub use deep::DeepCheck;
pub use network::{LocalLookup, LookupFailure, NetworkLookup};
pub use store::RegionExit;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum RegionGroup {
    /// The exit addresses of the node.
    Exit,
    /// What GeoIP databases say about the exit address.
    GeoIp,
    /// The country services themselves assign to the address.
    Platforms,
    /// Where content delivery networks serve the address from.
    Cdn,
    /// Whether services work for the address.
    Availability,
    /// Whether AI services serve the region of the address.
    Ai,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AddressFamily {
    V4,
    V6,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum RegionVerdict {
    /// The answer names the country.
    Established,
    /// The service works for this address.
    Available,
    /// The service refuses the country of this address.
    RefusedByRegion,
    /// The service refuses this address itself: a datacenter or VPN range, a captcha.
    BlockedForAddress,
    /// No answer came through the node.
    NoAnswer,
    /// An answer came that establishes nothing. An HTTP status alone proves no block.
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum RegionReason {
    Timeout,
    Connection,
    Tls,
    Forbidden,
    RateLimited,
    ServerError,
    Unexpected,
    /// MaxMind's demo allows a few lookups a day per address.
    DailyLimit,
    /// MaxMind's demo gave no key.
    NoToken,
    Captcha,
    /// YouTube plays ads in videos for this address.
    VideoAds,
    /// The node has no IPv6 exit.
    NoIpv6,
    /// No exit address of a family the lookup serves is known.
    NoAddress,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RegionRow {
    pub group: RegionGroup,
    /// Stable identifier of the check, such as `geoip/ipinfo`.
    pub service: std::string::String,
    /// The name the service goes by.
    pub name: std::string::String,
    /// Set where the address family is known: exit addresses and GeoIP lookups.
    pub family: Option<AddressFamily>,
    /// ISO 3166-1 alpha-2.
    pub country: Option<std::string::String>,
    /// The exit address, or the place of a CDN edge.
    pub value: Option<std::string::String>,
    pub verdict: RegionVerdict,
    pub reason: Option<RegionReason>,
    pub http_status: Option<u16>,
}

/// Why a run did not start or its rows cannot be attributed to the node.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum RegionStop {
    /// Only the nodes of the running subscription exist in the core.
    NotActiveProfile,
    CoreUnavailable,
    /// The running configuration has no check route (the core has not taken it yet).
    RouteUnavailable,
    NodeUnavailable,
    /// The core did not report the node as the one the check route uses.
    RouteNotConfirmed,
    ProfileChanged,
    /// The check route moved to another node while the run was going.
    RouteChanged,
    Cancelled,
    AlreadyRunning,
}

/// How far the route of a finished run was confirmed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum RouteEvidence {
    /// The core listed a connection of the check entering its inbound and leaving through the node.
    ConnectionObserved,
    /// The core reported the node as selected before and after; no open connection was sampled.
    SelectionOnly,
}

#[derive(Debug, Clone, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RegionRequest {
    pub profile_uid: std::string::String,
    pub node: std::string::String,
}

/// The country most GeoIP databases and platforms see; each of the two groups weighs the same.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RegionSummary {
    pub country: std::string::String,
    /// Rows of the two groups that name this country.
    pub agreeing: u32,
    /// Rows of the two groups that name a country.
    pub total: u32,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RegionReport {
    pub profile_uid: std::string::String,
    pub node: std::string::String,
    /// RFC 3339, local time.
    pub finished_at: std::string::String,
    pub rows: Vec<RegionRow>,
    /// When set, the rows are not attributed to the node.
    pub stopped: Option<RegionStop>,
    pub evidence: Option<RouteEvidence>,
    pub summary: Option<RegionSummary>,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RegionCheck {
    pub group: RegionGroup,
    /// The `service` of the rows the check gives.
    pub service: std::string::String,
    pub name: std::string::String,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RegionTargets {
    pub profile_uid: Option<std::string::String>,
    /// Nodes the check route can address now.
    pub nodes: Vec<std::string::String>,
    pub unavailable: Option<RegionStop>,
    /// Every check a run makes, the exit addresses aside, in the order the screen lists them.
    pub checks: Vec<RegionCheck>,
}

const REQUEST_TIMEOUT: Duration = Duration::from_secs(12);
/// A lookup asks up to four services in turn; the card should not wait for all of them to time out.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(20);
// The biggest answers (Google's sign-in page, the Gemini region page, ChatGPT's flags) are a few MB.
const BODY_LIMIT: usize = 8 * 1024 * 1024;
const REDIRECT_LIMIT: usize = 6;

struct LiveCore;

impl run::Core for LiveCore {
    async fn active_profile(&self) -> Option<std::string::String> {
        Config::profiles()
            .await
            .latest_arc()
            .current
            .as_ref()
            .map(std::string::ToString::to_string)
    }

    async fn group(&self) -> Result<Option<run::Group>, ()> {
        let proxies = Handle::mihomo().get_proxies().await.map_err(|_| ())?;
        Ok(proxies.proxies.get(route::GROUP).map(|group| run::Group {
            nodes: group.all.clone().unwrap_or_default(),
            now: group.now.clone(),
        }))
    }

    async fn select(&self, node: &str) -> bool {
        Handle::mihomo().select_node_for_group(route::GROUP, node).await.is_ok()
    }

    async fn inbound_chains(&self) -> Vec<Vec<std::string::String>> {
        Handle::mihomo()
            .get_connections()
            .await
            .ok()
            .and_then(|snapshot| snapshot.connections)
            .unwrap_or_default()
            .into_iter()
            .filter(|connection| connection.metadata.inbound_name == route::GROUP)
            .map(|connection| connection.chains)
            .collect()
    }
}

struct LiveProbe(reqwest::Client);

impl LiveProbe {
    fn builder() -> reqwest::ClientBuilder {
        // Redirects are followed by hand, through this same client, where a check asks for it.
        reqwest::Client::builder()
            .use_rustls_tls()
            .http1_only()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(REQUEST_TIMEOUT)
            .user_agent(checks::CHROME)
    }

    /// The inbound is the only route: no system proxy and no direct connection.
    fn through(inbound: &str) -> anyhow::Result<Self> {
        Ok(Self(Self::builder().proxy(reqwest::Proxy::all(inbound)?).build()?))
    }

    /// Straight from the application: only while the core is not running, so nothing else
    /// carries its traffic.
    fn direct() -> anyhow::Result<Self> {
        Ok(Self(Self::builder().build()?))
    }
}

fn classify(error: &reqwest::Error) -> checks::ProbeError {
    if error.is_timeout() {
        return checks::ProbeError::Timeout;
    }
    let mut source: Option<&dyn std::error::Error> = Some(error);
    while let Some(current) = source {
        let text = current.to_string().to_ascii_lowercase();
        if text.contains("certificate") || text.contains("tls") || text.contains("handshake") {
            return checks::ProbeError::Tls;
        }
        source = current.source();
    }
    checks::ProbeError::Connection
}

impl checks::Probe for LiveProbe {
    async fn send(&self, request: &checks::Request) -> checks::Answer {
        let mut url = request.url.clone();
        let mut method = request.method;
        let mut body = request.body.clone();
        for _ in 0..=REDIRECT_LIMIT {
            let verb = match method {
                checks::Method::Get => reqwest::Method::GET,
                checks::Method::Post => reqwest::Method::POST,
                checks::Method::Head => reqwest::Method::HEAD,
            };
            let mut builder = self.0.request(verb, &url);
            for (name, value) in &request.headers {
                builder = builder.header(*name, value);
            }
            match (&body, method) {
                (Some(body), _) => builder = builder.body(body.clone()),
                // A POST without a body still says so, as curl does.
                (None, checks::Method::Post) => builder = builder.body(""),
                (None, _) => {}
            }
            let mut response = builder.send().await.map_err(|error| classify(&error))?;
            let status = response.status().as_u16();
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .map(str::to_owned);
            if request.follow
                && response.status().is_redirection()
                && let Some(location) = location
            {
                url = reqwest::Url::parse(&url)
                    .and_then(|base| base.join(&location))
                    .map_err(|_| checks::ProbeError::Connection)?
                    .to_string();
                if !matches!(status, 307 | 308) {
                    method = checks::Method::Get;
                    body = None;
                }
                continue;
            }
            let headers = response
                .headers()
                .iter()
                .map(|(name, value)| (name.as_str().to_owned(), value.to_str().unwrap_or_default().to_owned()))
                .collect();
            let mut bytes = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|error| classify(&error))? {
                if bytes.len() < BODY_LIMIT {
                    bytes.extend_from_slice(&chunk);
                }
            }
            bytes.truncate(BODY_LIMIT);
            return Ok(checks::Response {
                status,
                headers,
                body: std::string::String::from_utf8_lossy(&bytes).into_owned(),
            });
        }
        Err(checks::ProbeError::Connection)
    }
}

static ACTIVE: Mutex<Option<CancellationToken>> = Mutex::new(None);

struct ActiveRun(CancellationToken);

impl ActiveRun {
    fn claim() -> Option<Self> {
        let token = CancellationToken::new();
        let mut active = ACTIVE.lock().ok()?;
        if active.is_some() {
            return None;
        }
        *active = Some(token.clone());
        drop(active);
        Some(Self(token))
    }
}

impl Drop for ActiveRun {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            *active = None;
        }
    }
}

pub async fn targets() -> RegionTargets {
    let core = LiveCore;
    let profile_uid = run::Core::active_profile(&core).await;
    let (nodes, unavailable) = match run::Core::group(&core).await {
        Err(()) => (vec![], Some(RegionStop::CoreUnavailable)),
        Ok(None) => (vec![], Some(RegionStop::RouteUnavailable)),
        Ok(Some(group)) => (group.nodes, None),
    };
    RegionTargets {
        profile_uid,
        nodes,
        unavailable,
        checks: checks::all()
            .into_iter()
            .map(|meta| RegionCheck {
                group: meta.group,
                service: meta.id.to_owned(),
                name: meta.name.to_owned(),
            })
            .collect(),
    }
}

/// One run at a time; `on_row` gets each row as soon as its check has an answer.
pub async fn check(request: RegionRequest, on_row: impl FnMut(&RegionRow) + Send) -> RegionReport {
    let Some(active) = ActiveRun::claim() else {
        return run::refused(&request, RegionStop::AlreadyRunning);
    };
    let Ok(probe) = route::proxy_url().and_then(|inbound| LiveProbe::through(&inbound)) else {
        return run::refused(&request, RegionStop::RouteUnavailable);
    };
    let report = run::run(&LiveCore, &probe, &request, &active.0, on_row).await;
    if let Some(exit) = store::measured(&report) {
        store::record(&report.profile_uid, &report.node, exit).await;
    }
    report
}

pub fn cancel() {
    if let Ok(active) = ACTIVE.lock()
        && let Some(token) = active.as_ref()
    {
        token.cancel();
    }
}

pub async fn exits(profile_uid: &str) -> Vec<RegionExit> {
    store::exits(profile_uid).await
}

static ASKING_LOCAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The user's own address. An answer is kept, so by default it is asked once: when the first
/// subscription is added, or later while nothing was found yet.
pub async fn local_info(language: &str, how: LocalLookup) -> NetworkLookup {
    if how == LocalLookup::Saved {
        return network::saved().await.unwrap_or_else(NetworkLookup::empty);
    }
    let _turn = ASKING_LOCAL.lock().await;
    if how == LocalLookup::Once
        && let Some(saved) = network::saved().await
    {
        return saved;
    }
    let lookup = ask_local(language).await;
    network::save(&lookup).await;
    lookup
}

/// A subscription was added: the user's own address is asked if it never was. The wait lets
/// the core take the new subscription first.
pub fn after_subscription_added() {
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_secs(5)).await;
        let language = Config::verge().await.latest_arc().language.clone();
        local_info(language.as_deref().unwrap_or("en"), LocalLookup::Once).await;
    });
}

/// Through the core's direct exit while the core runs (TUN and the kill switch let only the
/// core leave without the VPN), straight from the app otherwise.
async fn ask_local(language: &str) -> NetworkLookup {
    let running = !matches!(*CoreManager::global().get_running_mode(), RunningMode::NotRunning);
    let probe = if running {
        route::direct_url().and_then(|inbound| LiveProbe::through(&inbound))
    } else {
        LiveProbe::direct()
    };
    let Ok(probe) = probe else {
        return NetworkLookup::failed(LookupFailure::RouteUnavailable);
    };
    let info = tokio::time::timeout(LOOKUP_TIMEOUT, network::lookup(&probe, language)).await;
    NetworkLookup::answered(info.ok().flatten())
}

/// The exit address of a node, through the check route pointed at it.
pub async fn exit_info(request: RegionRequest, language: &str) -> NetworkLookup {
    let Some(_active) = ActiveRun::claim() else {
        return NetworkLookup::failed(LookupFailure::Busy);
    };
    let Ok(probe) = route::proxy_url().and_then(|inbound| LiveProbe::through(&inbound)) else {
        return NetworkLookup::failed(LookupFailure::RouteUnavailable);
    };
    if let Some(stop) = run::prepare(&LiveCore, &request).await {
        return NetworkLookup::failed(lookup_failure(stop));
    }
    let info = tokio::time::timeout(LOOKUP_TIMEOUT, network::lookup(&probe, language)).await;
    // An answer counts only while the route still points at the node.
    if !run::selected(&LiveCore, &request.node).await {
        return NetworkLookup::failed(LookupFailure::RouteNotConfirmed);
    }
    NetworkLookup::answered(info.ok().flatten())
}

/// A fixed download through the check route pointed at the node; it shares the route, and so the
/// turn, with the region check.
pub async fn deep_check(request: RegionRequest) -> DeepCheck {
    let Some(active) = ActiveRun::claim() else {
        return DeepCheck::failed(LookupFailure::Busy);
    };
    let Ok(client) = route::proxy_url().and_then(|inbound| deep::client(&inbound)) else {
        return DeepCheck::failed(LookupFailure::RouteUnavailable);
    };
    let stopped = || DeepCheck::failed(LookupFailure::Cancelled);
    let prepared = tokio::select! {
        stop = run::prepare(&LiveCore, &request) => stop,
        () = active.0.cancelled() => return stopped(),
    };
    if let Some(stop) = prepared {
        return DeepCheck::failed(lookup_failure(stop));
    }
    let check = tokio::select! {
        check = deep::download(&client, deep::URL, deep::STALL) => check,
        () = active.0.cancelled() => return stopped(),
    };
    if !run::selected(&LiveCore, &request.node).await {
        return DeepCheck::failed(LookupFailure::RouteNotConfirmed);
    }
    check
}

const fn lookup_failure(stop: RegionStop) -> LookupFailure {
    match stop {
        RegionStop::NotActiveProfile => LookupFailure::NotActiveProfile,
        RegionStop::CoreUnavailable => LookupFailure::CoreUnavailable,
        RegionStop::RouteUnavailable => LookupFailure::RouteUnavailable,
        RegionStop::NodeUnavailable => LookupFailure::NodeUnavailable,
        _ => LookupFailure::RouteNotConfirmed,
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    use tokio::{io::AsyncWriteExt as _, net::TcpListener};

    use super::*;

    #[test]
    fn a_second_run_is_refused_until_the_first_ends() {
        let first = ActiveRun::claim().expect("first run");
        assert!(ActiveRun::claim().is_none());
        cancel();
        assert!(first.0.is_cancelled());
        drop(first);
        assert!(ActiveRun::claim().is_some());
    }

    // The request must fail with its route, never reach the target another way.
    #[tokio::test]
    async fn a_dead_route_is_never_bypassed() {
        let target = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_port = target.local_addr().unwrap().port();
        let hits = Arc::new(AtomicUsize::new(0));
        let counted = Arc::clone(&hits);
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = target.accept().await {
                counted.fetch_add(1, Ordering::SeqCst);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok").await;
            }
        });
        // A route that accepts and hangs up, as a stopped inbound or a failing node would.
        let route = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let route_port = route.local_addr().unwrap().port();
        let asked = Arc::new(AtomicUsize::new(0));
        let seen = Arc::clone(&asked);
        tokio::spawn(async move {
            while let Ok((stream, _)) = route.accept().await {
                seen.fetch_add(1, Ordering::SeqCst);
                drop(stream);
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .proxy(reqwest::Proxy::all(format!("http://abysse:secret@127.0.0.1:{route_port}")).unwrap())
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let probe = LiveProbe(client);
        let request = checks::Request::get(format!("http://127.0.0.1:{target_port}/"));
        let result = checks::Probe::send(&probe, &request).await;
        assert!(result.is_err());
        assert!(asked.load(Ordering::SeqCst) >= 1);
        assert_eq!(hits.load(Ordering::SeqCst), 0);
    }
}
