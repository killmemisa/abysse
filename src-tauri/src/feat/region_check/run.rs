//! One run: confirm the route, find the exit addresses, ask every check through the route,
//! confirm the route again.

use std::{collections::HashMap, time::Duration};

use futures::StreamExt as _;
use tokio_util::sync::CancellationToken;

use super::{
    AddressFamily, RegionGroup, RegionReason, RegionReport, RegionRequest, RegionRow, RegionStop, RegionSummary,
    RegionVerdict, RouteEvidence,
    checks::{self, Probe},
};

const CONCURRENT_CHECKS: usize = 8;
/// Per address family: a trace and, when it fails, up to two identity services.
const ADDRESS_TIMEOUT: Duration = Duration::from_secs(20);
const CHECK_TIMEOUT: Duration = Duration::from_secs(45);
const SAMPLE_EVERY: Duration = Duration::from_millis(250);

pub(super) struct Group {
    pub nodes: Vec<String>,
    pub now: Option<String>,
}

/// What a run needs to know from the application and the core.
pub(super) trait Core: Sync {
    fn active_profile(&self) -> impl Future<Output = Option<String>> + Send;
    /// `Err` when the core does not answer, `None` when it runs without the check route.
    fn group(&self) -> impl Future<Output = Result<Option<Group>, ()>> + Send;
    fn select(&self, node: &str) -> impl Future<Output = bool> + Send;
    /// Chains of the open connections that entered through the check's inbound.
    fn inbound_chains(&self) -> impl Future<Output = Vec<Vec<String>>> + Send;
}

fn now() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

pub(super) fn refused(request: &RegionRequest, stop: RegionStop) -> RegionReport {
    RegionReport {
        profile_uid: request.profile_uid.clone(),
        node: request.node.clone(),
        finished_at: now(),
        rows: vec![],
        stopped: Some(stop),
        evidence: None,
        summary: None,
    }
}

pub(super) async fn selected<C: Core>(core: &C, node: &str) -> bool {
    matches!(core.group().await, Ok(Some(group)) if group.now.as_deref() == Some(node))
}

/// Points the check route at the node. Nothing is asked through it before this succeeds.
pub(super) async fn prepare<C: Core>(core: &C, request: &RegionRequest) -> Option<RegionStop> {
    if core.active_profile().await.as_deref() != Some(request.profile_uid.as_str()) {
        return Some(RegionStop::NotActiveProfile);
    }
    let group = match core.group().await {
        Err(()) => return Some(RegionStop::CoreUnavailable),
        Ok(None) => return Some(RegionStop::RouteUnavailable),
        Ok(Some(group)) => group,
    };
    if !group.nodes.iter().any(|name| name == &request.node) {
        return Some(RegionStop::NodeUnavailable);
    }
    if !core.select(&request.node).await || !selected(core, &request.node).await {
        return Some(RegionStop::RouteNotConfirmed);
    }
    None
}

fn address_row(family: AddressFamily, address: Option<&String>, reached: bool) -> RegionRow {
    RegionRow {
        group: RegionGroup::Exit,
        service: "exit/address".into(),
        name: match family {
            AddressFamily::V4 => "IPv4".into(),
            AddressFamily::V6 => "IPv6".into(),
        },
        family: Some(family),
        country: None,
        value: address.cloned(),
        verdict: if address.is_some() {
            RegionVerdict::Established
        } else {
            RegionVerdict::NoAnswer
        },
        reason: match (address, family) {
            (Some(_), _) => None,
            // Silence over IPv4 as well says nothing about the server's IPv6.
            (None, AddressFamily::V6) if reached => Some(RegionReason::NoIpv6),
            (None, _) => Some(RegionReason::Connection),
        },
        http_status: None,
    }
}

/// The country most GeoIP databases and platforms name. A group's rows share one weight, so
/// eighteen databases do not outvote nineteen platforms or the other way round.
pub(super) fn summary(rows: &[RegionRow]) -> Option<RegionSummary> {
    let mut weights: HashMap<&str, f64> = HashMap::new();
    let mut agreeing: HashMap<&str, u32> = HashMap::new();
    let mut total = 0_u32;
    for group in [RegionGroup::GeoIp, RegionGroup::Platforms] {
        let named: Vec<&str> = rows
            .iter()
            .filter(|row| row.group == group && row.verdict == RegionVerdict::Established)
            .filter_map(|row| row.country.as_deref())
            .collect();
        let Ok(count) = u32::try_from(named.len()) else {
            continue;
        };
        if count == 0 {
            continue;
        }
        for country in named {
            *weights.entry(country).or_default() += 1.0 / f64::from(count);
            *agreeing.entry(country).or_default() += 1;
            total += 1;
        }
    }
    let (country, _) = weights
        .into_iter()
        .max_by(|a, b| a.1.total_cmp(&b.1).then_with(|| b.0.cmp(a.0)))?;
    Some(RegionSummary {
        country: country.to_owned(),
        agreeing: agreeing.get(country).copied().unwrap_or_default(),
        total,
    })
}

pub(super) async fn run<C: Core, P: Probe>(
    core: &C,
    probe: &P,
    request: &RegionRequest,
    cancel: &CancellationToken,
    mut on_row: impl FnMut(&RegionRow) + Send,
) -> RegionReport {
    if let Some(stop) = prepare(core, request).await {
        return refused(request, stop);
    }
    let mut report = refused(request, RegionStop::Cancelled);
    report.stopped = None;

    let found = tokio::select! {
        biased;
        () = cancel.cancelled() => None,
        found = checks::exit_addresses(probe, ADDRESS_TIMEOUT) => Some(found),
    };
    let Some((addresses, traces)) = found else {
        report.stopped = Some(RegionStop::Cancelled);
        report.finished_at = now();
        return report;
    };
    let reached = !addresses.is_empty();
    for family in [AddressFamily::V4, AddressFamily::V6] {
        let address = addresses.iter().find(|(known, _)| *known == family).map(|(_, address)| address);
        let row = address_row(family, address, reached);
        on_row(&row);
        report.rows.push(row);
    }
    let families: Vec<AddressFamily> = addresses.iter().map(|(family, _)| *family).collect();
    let context = checks::Context::new(probe, addresses, traces);

    let context = &context;
    let families = &families;
    let mut answers = futures::stream::iter(checks::all().into_iter().map(|meta| async move {
        tokio::time::timeout(CHECK_TIMEOUT, checks::run(context, meta))
            .await
            .unwrap_or_else(|_| checks::unanswered(families, meta))
    }))
    .buffer_unordered(CONCURRENT_CHECKS);
    let mut sampler = tokio::time::interval(SAMPLE_EVERY);
    let mut observed = false;
    loop {
        tokio::select! {
            biased;
            () = cancel.cancelled() => {
                report.stopped = Some(RegionStop::Cancelled);
                break;
            }
            answer = answers.next() => {
                let Some(rows) = answer else { break };
                for row in rows {
                    on_row(&row);
                    report.rows.push(row);
                }
            }
            _ = sampler.tick() => {
                let chains = core.inbound_chains().await;
                if chains.iter().any(|chain| chain.first() != Some(&request.node)) {
                    report.stopped = Some(RegionStop::RouteChanged);
                    break;
                }
                observed |= !chains.is_empty();
            }
        }
    }
    drop(answers);

    if report.stopped.is_none() {
        if core.active_profile().await.as_deref() != Some(request.profile_uid.as_str()) {
            report.stopped = Some(RegionStop::ProfileChanged);
        } else if !selected(core, &request.node).await {
            report.stopped = Some(RegionStop::RouteChanged);
        }
    }
    if report.stopped.is_none() {
        report.evidence = Some(if observed {
            RouteEvidence::ConnectionObserved
        } else {
            RouteEvidence::SelectionOnly
        });
        report.summary = summary(&report.rows);
    }
    report.finished_at = now();
    report
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use std::sync::{
        Mutex,
        atomic::{AtomicUsize, Ordering},
    };

    use super::{
        checks::{Answer, ProbeError, Request, Response},
        *,
    };

    const NODE: &str = "US New York";

    /// An artificial core: a profile, the check group and the connections it lists.
    struct FakeCore {
        profile: Mutex<Option<String>>,
        nodes: Vec<String>,
        now: Mutex<Option<String>>,
        /// The node the group reports after a selection, when it is not the one asked for.
        selects_instead: Option<String>,
        chains: Mutex<Vec<Vec<String>>>,
        answers: bool,
    }

    impl FakeCore {
        fn new() -> Self {
            Self {
                profile: Mutex::new(Some("A".into())),
                nodes: vec!["LV Riga".into(), NODE.into()],
                now: Mutex::new(Some("LV Riga".into())),
                selects_instead: None,
                chains: Mutex::new(vec![vec![NODE.into(), super::super::route::GROUP.into()]]),
                answers: true,
            }
        }
    }

    impl Core for FakeCore {
        async fn active_profile(&self) -> Option<String> {
            self.profile.lock().unwrap().clone()
        }

        async fn group(&self) -> Result<Option<Group>, ()> {
            if !self.answers {
                return Err(());
            }
            Ok(Some(Group {
                nodes: self.nodes.clone(),
                now: self.now.lock().unwrap().clone(),
            }))
        }

        async fn select(&self, node: &str) -> bool {
            *self.now.lock().unwrap() = Some(self.selects_instead.clone().unwrap_or_else(|| node.into()));
            true
        }

        async fn inbound_chains(&self) -> Vec<Vec<String>> {
            self.chains.lock().unwrap().clone()
        }
    }

    /// Answers like a node in the United States without IPv6, and counts what was asked.
    struct FakeProbe<'a> {
        asked: AtomicUsize,
        slow: bool,
        /// Runs while the first request is in flight.
        during: Option<&'a (dyn Fn() + Sync)>,
    }

    impl FakeProbe<'_> {
        const fn new() -> Self {
            Self {
                asked: AtomicUsize::new(0),
                slow: false,
                during: None,
            }
        }
    }

    impl checks::Probe for FakeProbe<'_> {
        async fn send(&self, request: &Request) -> Answer {
            if self.asked.fetch_add(1, Ordering::SeqCst) == 0
                && let Some(during) = self.during
            {
                during();
            }
            if self.slow {
                tokio::time::sleep(Duration::from_secs(3600)).await;
            }
            // Leave room for the route sampler, as a real answer does.
            tokio::time::sleep(Duration::from_millis(300)).await;
            let body = match request.url.as_str() {
                checks::TRACE_V4 => "ip=203.0.113.24\ncolo=EWR\nloc=US\n",
                url if url.starts_with("https://ipwho.is/") => r#"{"country_code":"US"}"#,
                url if url.starts_with("https://api.country.is/") => r#"{"country":"CA"}"#,
                "https://data.services.jetbrains.com/geo" => r#"{"code":"US"}"#,
                "https://api.openai.com/v1/models" => {
                    return Ok(Response {
                        status: 401,
                        ..Response::default()
                    });
                }
                _ => return Err(ProbeError::Connection),
            };
            Ok(Response {
                status: 200,
                headers: vec![],
                body: body.into(),
            })
        }
    }

    fn request() -> RegionRequest {
        RegionRequest {
            profile_uid: "A".into(),
            node: NODE.into(),
        }
    }

    async fn finished(core: &FakeCore, probe: &FakeProbe<'_>) -> RegionReport {
        run(core, probe, &request(), &CancellationToken::new(), |_| {}).await
    }

    fn find<'a>(report: &'a RegionReport, service: &str) -> Vec<&'a RegionRow> {
        report.rows.iter().filter(|row| row.service == service).collect()
    }

    #[tokio::test(start_paused = true)]
    async fn a_confirmed_run_asks_every_check_and_names_the_majority() {
        let (core, probe) = (FakeCore::new(), FakeProbe::new());
        let mut streamed = 0;
        let report = run(&core, &probe, &request(), &CancellationToken::new(), |_| streamed += 1).await;
        assert_eq!(report.stopped, None);
        assert_eq!(report.evidence, Some(RouteEvidence::ConnectionObserved));
        assert_eq!(core.now.lock().unwrap().as_deref(), Some(NODE));
        assert_eq!(streamed, report.rows.len());
        let addresses = find(&report, "exit/address");
        assert_eq!(addresses[0].value.as_deref(), Some("203.0.113.24"));
        assert_eq!((addresses[1].verdict, addresses[1].reason), (RegionVerdict::NoAnswer, Some(RegionReason::NoIpv6)));
        // Every check answered with at least one row; lookups run once per known address.
        for meta in checks::all() {
            assert!(!find(&report, meta.id).is_empty(), "{}", meta.id);
        }
        assert_eq!(find(&report, "geoip/ipwho")[0].country.as_deref(), Some("US"));
        assert_eq!(find(&report, "geoip/cloudflare")[0].country.as_deref(), Some("US"));
        assert_eq!(find(&report, "ai/openai")[0].verdict, RegionVerdict::Available);
        assert_eq!(find(&report, "platforms/twitch")[0].verdict, RegionVerdict::NoAnswer);
        let summary = report.summary.unwrap();
        assert_eq!(summary.country, "US");
        assert_eq!((summary.agreeing, summary.total), (3, 4));
    }

    /// The stop, the rows and the requests of a run against a core changed by `arrange`.
    async fn refused_when(arrange: impl FnOnce(&mut FakeCore)) -> (Option<RegionStop>, usize, usize) {
        let (mut core, probe) = (FakeCore::new(), FakeProbe::new());
        arrange(&mut core);
        let report = finished(&core, &probe).await;
        (report.stopped, report.rows.len(), probe.asked.load(Ordering::SeqCst))
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_is_asked_when_the_route_cannot_be_pointed_at_the_node() {
        let not_active = refused_when(|core| *core.profile.lock().unwrap() = Some("B".into())).await;
        assert_eq!(not_active, (Some(RegionStop::NotActiveProfile), 0, 0));
        let silent = refused_when(|core| core.answers = false).await;
        assert_eq!(silent, (Some(RegionStop::CoreUnavailable), 0, 0));
        let missing = refused_when(|core| core.nodes = vec!["LV Riga".into()]).await;
        assert_eq!(missing, (Some(RegionStop::NodeUnavailable), 0, 0));
        let elsewhere = refused_when(|core| core.selects_instead = Some("LV Riga".into())).await;
        assert_eq!(elsewhere, (Some(RegionStop::RouteNotConfirmed), 0, 0));
    }

    #[tokio::test(start_paused = true)]
    async fn a_profile_switch_during_the_run_takes_the_rows_from_the_node() {
        let core = FakeCore::new();
        let switch = || *core.profile.lock().unwrap() = Some("B".into());
        let probe = FakeProbe {
            during: Some(&switch),
            ..FakeProbe::new()
        };
        let report = finished(&core, &probe).await;
        assert_eq!(report.stopped, Some(RegionStop::ProfileChanged));
        assert_eq!((report.evidence, report.summary), (None, None));
    }

    #[tokio::test(start_paused = true)]
    async fn a_connection_leaving_through_another_node_stops_the_run() {
        let core = FakeCore::new();
        *core.chains.lock().unwrap() = vec![vec!["LV Riga".into()]];
        let report = finished(&core, &FakeProbe::new()).await;
        assert_eq!(report.stopped, Some(RegionStop::RouteChanged));
        assert_eq!(report.evidence, None);
    }

    #[tokio::test(start_paused = true)]
    async fn the_group_moving_away_is_found_after_the_last_answer() {
        let core = FakeCore::new();
        let moved = || *core.now.lock().unwrap() = Some("LV Riga".into());
        let probe = FakeProbe {
            during: Some(&moved),
            ..FakeProbe::new()
        };
        core.chains.lock().unwrap().clear();
        let report = finished(&core, &probe).await;
        assert_eq!(report.stopped, Some(RegionStop::RouteChanged));
    }

    #[tokio::test(start_paused = true)]
    async fn without_a_sampled_connection_the_evidence_is_the_selection_only() {
        let core = FakeCore::new();
        core.chains.lock().unwrap().clear();
        let report = finished(&core, &FakeProbe::new()).await;
        assert_eq!(report.stopped, None);
        assert_eq!(report.evidence, Some(RouteEvidence::SelectionOnly));
    }

    #[tokio::test(start_paused = true)]
    async fn cancelling_ends_a_run_that_waits_for_answers() {
        let probe = FakeProbe {
            slow: true,
            ..FakeProbe::new()
        };
        let cancel = CancellationToken::new();
        let core = FakeCore::new();
        let stop = cancel.clone();
        let request = request();
        let (report, ()) = tokio::join!(run(&core, &probe, &request, &cancel, |_| {}), async move {
            tokio::time::sleep(Duration::from_secs(2)).await;
            stop.cancel();
        });
        assert_eq!(report.stopped, Some(RegionStop::Cancelled));
        assert!(report.rows.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_server_that_answers_nothing_is_not_said_to_lack_ipv6() {
        struct Unreachable;
        impl checks::Probe for Unreachable {
            async fn send(&self, _: &Request) -> Answer {
                Err(ProbeError::Connection)
            }
        }
        let report = run(&FakeCore::new(), &Unreachable, &request(), &CancellationToken::new(), |_| {}).await;
        let reasons: Vec<_> = find(&report, "exit/address").iter().map(|row| row.reason).collect();
        assert_eq!(reasons, [Some(RegionReason::Connection); 2]);
    }

    #[tokio::test(start_paused = true)]
    async fn checks_that_never_answer_end_with_their_time_limit() {
        // The addresses come quickly; every check after them hangs.
        struct Hanging;
        impl checks::Probe for Hanging {
            async fn send(&self, request: &Request) -> Answer {
                if request.url == checks::TRACE_V4 {
                    return Ok(Response {
                        status: 200,
                        headers: vec![],
                        body: "ip=203.0.113.24\nloc=US\n".into(),
                    });
                }
                tokio::time::sleep(Duration::from_secs(3600)).await;
                Err(ProbeError::Timeout)
            }
        }
        let core = FakeCore::new();
        core.chains.lock().unwrap().clear();
        let report = run(&core, &Hanging, &request(), &CancellationToken::new(), |_| {}).await;
        assert_eq!(report.stopped, None);
        let row = find(&report, "platforms/apple")[0];
        assert_eq!((row.verdict, row.reason), (RegionVerdict::NoAnswer, Some(RegionReason::Timeout)));
        assert_eq!(find(&report, "geoip/ipwho")[0].family, Some(AddressFamily::V4));
    }

    #[test]
    fn the_majority_weighs_both_groups_alike() {
        let named = |group, country: &str| RegionRow {
            group,
            service: String::new(),
            name: String::new(),
            family: None,
            country: Some(country.into()),
            value: None,
            verdict: RegionVerdict::Established,
            reason: None,
            http_status: None,
        };
        // Three databases say DE, one platform says US: each group weighs one.
        let rows = [
            named(RegionGroup::GeoIp, "DE"),
            named(RegionGroup::GeoIp, "DE"),
            named(RegionGroup::GeoIp, "US"),
            named(RegionGroup::Platforms, "US"),
            named(RegionGroup::Cdn, "NL"),
        ];
        let found = summary(&rows).unwrap();
        assert_eq!((found.country.as_str(), found.agreeing, found.total), ("US", 2, 4));
        assert_eq!(summary(&[]), None);
    }
}
