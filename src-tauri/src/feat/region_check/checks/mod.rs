//! The checks of a region run, ported from the ipregion scripts (vernette/ipregion and its
//! Davoyan fork): the same plain requests a browser or an app makes, without accounts or keys.
//! Each check is one or a few requests and reads what the answer itself establishes.

mod ai;
mod availability;
mod cdn;
mod geoip;
mod platforms;

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use regex::Regex;
use tokio::sync::OnceCell;

use super::{AddressFamily, RegionGroup, RegionReason, RegionRow, RegionVerdict};

pub(super) const CHROME: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
pub(super) const FIREFOX: &str = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

pub(super) const TRACE_V4: &str = "https://1.1.1.1/cdn-cgi/trace";
pub(super) const TRACE_V6: &str = "https://[2606:4700:4700::1111]/cdn-cgi/trace";
const IDENTITY_V4: [&str; 2] = ["https://api.ipify.org", "https://ipv4.icanhazip.com"];
const IDENTITY_V6: [&str; 2] = ["https://api6.ipify.org", "https://ipv6.icanhazip.com"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Method {
    Get,
    Post,
    Head,
}

#[derive(Clone, Debug)]
pub(super) struct Request {
    pub method: Method,
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    pub body: Option<String>,
    /// Follow redirects; otherwise a redirect is the answer, as with curl without `-L`.
    pub follow: bool,
}

impl Request {
    fn new(method: Method, url: impl Into<String>) -> Self {
        Self {
            method,
            url: url.into(),
            headers: vec![],
            body: None,
            follow: false,
        }
    }

    pub fn get(url: impl Into<String>) -> Self {
        Self::new(Method::Get, url)
    }

    pub fn head(url: impl Into<String>) -> Self {
        Self::new(Method::Head, url)
    }

    pub fn post(url: impl Into<String>) -> Self {
        Self::new(Method::Post, url)
    }

    pub fn header(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.headers.push((name, value.into()));
        self
    }

    pub fn agent(self, agent: &str) -> Self {
        self.header("user-agent", agent)
    }

    pub fn json(mut self, body: &str) -> Self {
        self.body = Some(body.to_owned());
        self.header("content-type", "application/json")
    }

    pub fn form(mut self, body: impl Into<String>) -> Self {
        self.body = Some(body.into());
        self.header("content-type", "application/x-www-form-urlencoded")
    }

    pub const fn follow(mut self) -> Self {
        self.follow = true;
        self
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct Response {
    pub status: u16,
    /// Header names in lower case, in the order they came.
    pub headers: Vec<(String, String)>,
    pub body: String,
}

impl Response {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(found, _)| found == name)
            .map(|(_, value)| value.as_str())
    }

    /// The headers as `name: value` lines, the form the script's patterns are written for.
    fn header_lines(&self) -> String {
        self.headers
            .iter()
            .map(|(name, value)| format!("{name}: {value}\n"))
            .collect()
    }

    /// The cookies the answer sets, as a `Cookie` header for the next request.
    fn cookies(&self) -> String {
        self.headers
            .iter()
            .filter(|(name, _)| name == "set-cookie")
            .filter_map(|(_, value)| value.split(';').next())
            .collect::<Vec<_>>()
            .join("; ")
    }

    pub(super) fn json(&self) -> Option<serde_json::Value> {
        serde_json::from_str(&self.body).ok()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ProbeError {
    Timeout,
    Connection,
    Tls,
}

pub(super) type Answer = Result<Response, ProbeError>;

/// The requests of a run. The one real implementation sends them only through the check's
/// inbound; nothing here can reach the network another way.
pub(super) trait Probe: Sync {
    fn send(&self, request: &Request) -> impl Future<Output = Answer> + Send;
}

/// A value at a path such as `data.location.country.alpha2` or `0.2.0.0.1`.
pub(super) fn at<'a>(value: &'a serde_json::Value, path: &str) -> Option<&'a serde_json::Value> {
    path.split('.')
        .filter(|part| !part.is_empty())
        .try_fold(value, |value, part| match part.parse::<usize>() {
            Ok(index) => value.get(index),
            Err(_) => value.get(part),
        })
}

fn text_at(answer: &Answer, path: &str) -> Option<String> {
    let json = answer.as_ref().ok()?.json()?;
    at(&json, path)?.as_str().map(str::to_owned)
}

fn captured(text: &str, pattern: &str) -> Option<String> {
    Regex::new(pattern)
        .ok()?
        .captures(text)?
        .get(1)
        .map(|found| found.as_str().to_owned())
}

/// Two letters: the codes services use for a country. Placeholders for "unknown" or
/// "worldwide" are not countries.
pub(super) fn country(text: &str) -> Option<String> {
    let code = text.trim().to_ascii_uppercase();
    (code.len() == 2 && code.bytes().all(|byte| byte.is_ascii_uppercase()) && !matches!(code.as_str(), "XX" | "ZZ" | "WW"))
        .then_some(code)
}

const fn reason_of(error: ProbeError) -> RegionReason {
    match error {
        ProbeError::Timeout => RegionReason::Timeout,
        ProbeError::Connection => RegionReason::Connection,
        ProbeError::Tls => RegionReason::Tls,
    }
}

/// What an HTTP status alone says; a status proves no block by country.
const fn http_failure(status: u16) -> Option<RegionReason> {
    match status {
        403 => Some(RegionReason::Forbidden),
        429 => Some(RegionReason::RateLimited),
        500..=599 => Some(RegionReason::ServerError),
        _ => None,
    }
}

/// Who a check is.
#[derive(Clone, Copy, Debug)]
pub(super) struct Meta {
    pub group: RegionGroup,
    pub id: &'static str,
    pub name: &'static str,
}

impl Meta {
    fn row(&self, verdict: RegionVerdict) -> RegionRow {
        RegionRow {
            group: self.group,
            service: self.id.to_owned(),
            name: self.name.to_owned(),
            family: None,
            country: None,
            value: None,
            verdict,
            reason: None,
            http_status: None,
        }
    }

    fn failed(&self, reason: RegionReason) -> RegionRow {
        RegionRow {
            reason: Some(reason),
            ..self.row(RegionVerdict::Unknown)
        }
    }

    /// The row of a check that reads a country from the answer.
    fn country_row(&self, answer: &Answer, found: Option<String>) -> RegionRow {
        let response = match answer {
            Err(error) => {
                return RegionRow {
                    reason: Some(reason_of(*error)),
                    ..self.row(RegionVerdict::NoAnswer)
                };
            }
            Ok(response) => response,
        };
        let status = Some(response.status);
        if let Some(reason) = http_failure(response.status) {
            return RegionRow {
                http_status: status,
                ..self.failed(reason)
            };
        }
        match found.as_deref().and_then(country) {
            Some(code) => RegionRow {
                country: Some(code),
                ..self.row(RegionVerdict::Established)
            },
            None => RegionRow {
                http_status: status,
                ..self.failed(RegionReason::Unexpected)
            },
        }
    }

    /// The row of a check that says whether a service works for this address.
    fn status_row(&self, answer: &Answer, status: Option<Status>) -> RegionRow {
        let response = match answer {
            Err(error) => {
                return RegionRow {
                    reason: Some(reason_of(*error)),
                    ..self.row(RegionVerdict::NoAnswer)
                };
            }
            Ok(response) => response,
        };
        let reason = http_failure(response.status);
        let verdict = match status {
            Some(Status::Yes) => RegionVerdict::Available,
            Some(Status::No) => RegionVerdict::RefusedByRegion,
            Some(Status::Blocked) => RegionVerdict::BlockedForAddress,
            None => {
                return RegionRow {
                    http_status: Some(response.status),
                    ..self.failed(reason.unwrap_or(RegionReason::Unexpected))
                };
            }
        };
        RegionRow {
            reason: if matches!(status, Some(Status::Blocked)) { reason } else { None },
            ..self.row(verdict)
        }
    }
}

/// What an availability or AI check found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Status {
    Yes,
    No,
    /// Refused for this address itself, not for its country.
    Blocked,
}

/// Answers several checks need: asked once per run.
pub(super) struct Context<'p, P> {
    pub probe: &'p P,
    /// Exit addresses the far ends saw, at most one per family.
    pub addresses: Vec<(AddressFamily, String)>,
    /// Cloudflare traces for IPv4 and IPv6.
    pub traces: Vec<(AddressFamily, Answer)>,
    cache: Mutex<HashMap<&'static str, Arc<OnceCell<Answer>>>>,
}

impl<'p, P: Probe> Context<'p, P> {
    pub fn new(probe: &'p P, addresses: Vec<(AddressFamily, String)>, traces: Vec<(AddressFamily, Answer)>) -> Self {
        Self {
            probe,
            addresses,
            traces,
            cache: Mutex::new(HashMap::new()),
        }
    }

    async fn send(&self, request: Request) -> Answer {
        self.probe.send(&request).await
    }

    /// One request shared by the checks that read the same answer.
    async fn shared(&self, key: &'static str, request: impl FnOnce() -> Request) -> Answer {
        let cell = {
            let Ok(mut cache) = self.cache.lock() else {
                return Err(ProbeError::Connection);
            };
            Arc::clone(cache.entry(key).or_default())
        };
        let request = request();
        cell.get_or_init(|| async move { self.probe.send(&request).await }).await.clone()
    }

    /// The country Google assigns to the exit address.
    async fn google(&self) -> Answer {
        self.shared("google", || {
            Request::get("https://accounts.google.com/v3/signin/identifier?flowName=GlifSetupAndroid").agent(FIREFOX)
        })
        .await
    }

    /// English names of every territory: code → names, alternative names included.
    async fn territories(&self) -> Option<HashMap<String, Vec<String>>> {
        let answer = self
            .shared("territories", || {
                Request::get("https://cdn.jsdelivr.net/npm/cldr-localenames-full/main/en/territories.json")
            })
            .await;
        let json = answer.ok()?.json()?;
        let names = at(&json, "main.en.localeDisplayNames.territories")?.as_object()?;
        let mut out: HashMap<String, Vec<String>> = HashMap::new();
        for (key, name) in names {
            let code = key.split('-').next().unwrap_or(key);
            if let Some(name) = name.as_str() {
                out.entry(code.to_owned()).or_default().push(name.to_owned());
            }
        }
        Some(out)
    }
}

/// Every check of a run in the order the screen lists them.
pub(super) fn all() -> Vec<Meta> {
    [geoip::CHECKS, platforms::CHECKS, cdn::CHECKS, availability::CHECKS, ai::CHECKS]
        .into_iter()
        .flatten()
        .copied()
        .collect()
}

/// The rows of one check: at least one, so every check is accounted for.
pub(super) async fn run<P: Probe>(context: &Context<'_, P>, meta: Meta) -> Vec<RegionRow> {
    let rows = match meta.group {
        RegionGroup::GeoIp => geoip::check(context, meta).await,
        RegionGroup::Platforms => vec![platforms::check(context, meta).await],
        RegionGroup::Cdn => vec![cdn::check(context, meta).await],
        RegionGroup::Availability => vec![availability::check(context, meta).await],
        RegionGroup::Ai => vec![ai::check(context, meta).await],
        RegionGroup::Exit => vec![],
    };
    if rows.is_empty() {
        // A lookup needs an exit address of a family it serves.
        return vec![RegionRow {
            reason: Some(RegionReason::NoAddress),
            ..meta.row(RegionVerdict::NoAnswer)
        }];
    }
    rows
}

/// The rows of a check that gave no answer in its time.
pub(super) fn unanswered(families: &[AddressFamily], meta: Meta) -> Vec<RegionRow> {
    let row = || RegionRow {
        reason: Some(RegionReason::Timeout),
        ..meta.row(RegionVerdict::NoAnswer)
    };
    if meta.group == RegionGroup::GeoIp && meta.id != geoip::CLOUDFLARE && !families.is_empty() {
        families
            .iter()
            .map(|family| RegionRow {
                family: Some(*family),
                ..row()
            })
            .collect()
    } else {
        vec![row()]
    }
}

pub(super) struct Trace {
    pub ip: std::net::IpAddr,
    pub loc: Option<String>,
}

pub(super) fn parse_trace(body: &str) -> Option<Trace> {
    let field = |name: &str| {
        body.lines()
            .find_map(|line| line.strip_prefix(name)?.strip_prefix('='))
            .map(str::trim)
            .filter(|value| !value.is_empty())
    };
    Some(Trace {
        ip: field("ip")?.parse().ok()?,
        loc: field("loc").and_then(country),
    })
}

const fn family_of(address: std::net::IpAddr) -> AddressFamily {
    match address {
        std::net::IpAddr::V4(_) => AddressFamily::V4,
        std::net::IpAddr::V6(_) => AddressFamily::V6,
    }
}

/// The exit addresses: from Cloudflare's traces over an IPv4 and an IPv6 literal, and from
/// plain identity services when a trace does not answer. The family is the one the far end saw.
/// Each family has `limit`: a node that swallows IPv6 does not cost the IPv4 address.
pub(super) async fn exit_addresses<P: Probe>(
    probe: &P,
    limit: std::time::Duration,
) -> (Vec<(AddressFamily, String)>, Vec<(AddressFamily, Answer)>) {
    let bounded = |family| async move {
        tokio::time::timeout(limit, family_exit(probe, family))
            .await
            .unwrap_or((None, Err(ProbeError::Timeout)))
    };
    let ((v4, v4_trace), (v6, v6_trace)) = tokio::join!(bounded(AddressFamily::V4), bounded(AddressFamily::V6));
    let addresses = [(AddressFamily::V4, v4), (AddressFamily::V6, v6)]
        .into_iter()
        .filter_map(|(family, address)| Some((family, address?)))
        .collect();
    (addresses, vec![(AddressFamily::V4, v4_trace), (AddressFamily::V6, v6_trace)])
}

async fn family_exit<P: Probe>(probe: &P, family: AddressFamily) -> (Option<String>, Answer) {
    let url = match family {
        AddressFamily::V4 => TRACE_V4,
        AddressFamily::V6 => TRACE_V6,
    };
    let trace = probe.send(&Request::get(url)).await;
    let traced = trace
        .as_ref()
        .ok()
        .filter(|response| response.status == 200)
        .and_then(|response| parse_trace(&response.body))
        .filter(|found| family_of(found.ip) == family);
    let address = match traced {
        Some(found) => Some(found.ip.to_string()),
        None => identity(probe, family).await,
    };
    (address, trace)
}

async fn identity<P: Probe>(probe: &P, family: AddressFamily) -> Option<String> {
    let urls = match family {
        AddressFamily::V4 => IDENTITY_V4,
        AddressFamily::V6 => IDENTITY_V6,
    };
    for url in urls {
        if let Ok(response) = probe.send(&Request::get(url)).await
            && response.status == 200
            && let Ok(address) = response.body.trim().parse::<std::net::IpAddr>()
            && family_of(address) == family
        {
            return Some(address.to_string());
        }
    }
    None
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "tests assert by panicking")]
pub(super) mod tests {
    use super::*;

    /// Answers by URL; anything else fails like an unreachable host.
    pub struct Recorded(pub HashMap<String, Response>);

    impl Recorded {
        pub fn new(answers: &[(&str, u16, &str)]) -> Self {
            Self(
                answers
                    .iter()
                    .map(|(url, status, body)| {
                        (
                            (*url).to_owned(),
                            Response {
                                status: *status,
                                headers: vec![],
                                body: (*body).to_owned(),
                            },
                        )
                    })
                    .collect(),
            )
        }

        pub fn with_header(mut self, url: &str, name: &str, value: &str) -> Self {
            if let Some(response) = self.0.get_mut(url) {
                response.headers.push((name.to_owned(), value.to_owned()));
            }
            self
        }
    }

    impl Probe for Recorded {
        async fn send(&self, request: &Request) -> Answer {
            self.0.get(&request.url).cloned().ok_or(ProbeError::Connection)
        }
    }

    pub fn context(probe: &Recorded) -> Context<'_, Recorded> {
        Context::new(probe, vec![(AddressFamily::V4, "203.0.113.24".into())], vec![])
    }

    #[test]
    fn paths_codes_and_cookies() {
        let json: serde_json::Value = serde_json::from_str(r#"[{"a":[0,{"b":"NL"}]}]"#).unwrap();
        assert_eq!(at(&json, "0.a.1.b").and_then(|value| value.as_str()), Some("NL"));
        assert_eq!(at(&json, "0.missing"), None);
        assert_eq!(country(" nl\n").as_deref(), Some("NL"));
        for text in ["XX", "WW", "E1", "NLD", ""] {
            assert_eq!(country(text), None, "{text}");
        }
        let response = Response {
            status: 200,
            headers: vec![
                ("set-cookie".into(), "VISITOR=abc; Path=/; Secure".into()),
                ("set-cookie".into(), "YSC=def; HttpOnly".into()),
            ],
            body: String::new(),
        };
        assert_eq!(response.cookies(), "VISITOR=abc; YSC=def");
    }

    #[tokio::test]
    async fn addresses_come_from_the_traces_and_identity_services() {
        let probe = Recorded::new(&[
            (TRACE_V4, 200, "fl=1\nip=203.0.113.24\nloc=DE\ncolo=FRA\n"),
            ("https://api6.ipify.org", 200, "2001:db8::24\n"),
        ]);
        let limit = std::time::Duration::from_secs(20);
        let (addresses, traces) = exit_addresses(&probe, limit).await;
        assert_eq!(
            addresses,
            [(AddressFamily::V4, "203.0.113.24".to_owned()), (AddressFamily::V6, "2001:db8::24".to_owned())]
        );
        assert_eq!(traces.len(), 2);
        // A trace whose address is of the other family proves nothing about the asked one.
        let probe = Recorded::new(&[(TRACE_V6, 200, "ip=203.0.113.24\nloc=DE\n")]);
        assert!(exit_addresses(&probe, limit).await.0.is_empty());
    }

    #[tokio::test]
    async fn a_check_without_an_address_to_look_up_still_has_a_row() {
        let probe = Recorded::new(&[]);
        let context = Context::new(&probe, vec![], vec![]);
        for meta in all().into_iter().filter(|meta| meta.group == RegionGroup::GeoIp) {
            let rows = run(&context, meta).await;
            assert_eq!(rows.len(), 1, "{}", meta.id);
            assert_eq!(rows[0].verdict, RegionVerdict::NoAnswer, "{}", meta.id);
        }
        let only_v6 = Context::new(&probe, vec![(AddressFamily::V6, "2001:db8::24".into())], vec![]);
        let two_ip = all().into_iter().find(|meta| meta.id == "geoip/2ip").unwrap();
        assert_eq!(run(&only_v6, two_ip).await[0].reason, Some(RegionReason::NoAddress));
        assert_eq!(unanswered(&[], two_ip).len(), 1);
    }
}
