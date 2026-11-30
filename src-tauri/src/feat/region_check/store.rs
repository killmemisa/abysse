//! Exit countries measured by finished runs, kept per profile and node so the interface can show
//! them later without asking the network again.

use std::{collections::BTreeMap, path::PathBuf};

use tokio::sync::Mutex;

use super::RegionReport;

const FILE: &str = "region-exits.json";

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RegionExit {
    /// Empty in the stored file; filled when a profile's exits are listed.
    #[serde(default, skip_serializing_if = "std::string::String::is_empty")]
    pub node: std::string::String,
    /// ISO 3166-1 alpha-2: the country most GeoIP databases and platforms named.
    pub country: std::string::String,
    /// RFC 3339, local time.
    pub measured_at: std::string::String,
    /// Of the rows that named a country, how many named this one.
    #[serde(default)]
    pub agreeing: u32,
    #[serde(default)]
    pub total: u32,
}

type Exits = BTreeMap<std::string::String, BTreeMap<std::string::String, RegionExit>>;

static LOCK: Mutex<()> = Mutex::const_new(());

/// The exit country a confirmed run established.
pub(super) fn measured(report: &RegionReport) -> Option<RegionExit> {
    if report.stopped.is_some() {
        return None;
    }
    let summary = report.summary.as_ref()?;
    Some(RegionExit {
        node: std::string::String::new(),
        country: summary.country.clone(),
        measured_at: report.finished_at.clone(),
        agreeing: summary.agreeing,
        total: summary.total,
    })
}

fn path() -> Option<PathBuf> {
    crate::utils::dirs::app_home_dir().ok().map(|dir| dir.join(FILE))
}

async fn read(path: &std::path::Path) -> Exits {
    match tokio::fs::read(path).await {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => Exits::new(),
    }
}

pub(super) async fn record(profile_uid: &str, node: &str, exit: RegionExit) {
    let Some(path) = path() else { return };
    record_at(&path, profile_uid, node, exit).await;
}

async fn record_at(path: &std::path::Path, profile_uid: &str, node: &str, exit: RegionExit) {
    let _guard = LOCK.lock().await;
    let mut exits = read(path).await;
    exits
        .entry(profile_uid.to_owned())
        .or_default()
        .insert(node.to_owned(), exit);
    if let Ok(bytes) = serde_json::to_vec_pretty(&exits) {
        let _ = tokio::fs::write(path, bytes).await;
    }
}

pub(super) async fn exits(profile_uid: &str) -> Vec<RegionExit> {
    match path() {
        Some(path) => exits_at(&path, profile_uid).await,
        None => vec![],
    }
}

async fn exits_at(path: &std::path::Path, profile_uid: &str) -> Vec<RegionExit> {
    let _guard = LOCK.lock().await;
    read(path)
        .await
        .remove(profile_uid)
        .unwrap_or_default()
        .into_iter()
        .map(|(node, exit)| RegionExit { node, ..exit })
        .collect()
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::{
        super::{RegionStop, RegionSummary},
        *,
    };

    fn report(summary: Option<RegionSummary>) -> RegionReport {
        RegionReport {
            profile_uid: "A".into(),
            node: "US New York".into(),
            finished_at: "2026-11-14T01:00:00+03:00".into(),
            rows: vec![],
            stopped: None,
            evidence: None,
            summary,
        }
    }

    #[test]
    fn only_a_confirmed_run_with_a_majority_yields_a_measured_country() {
        let majority = RegionSummary {
            country: "US".into(),
            agreeing: 30,
            total: 33,
        };
        let exit = measured(&report(Some(majority.clone()))).unwrap();
        assert_eq!((exit.country.as_str(), exit.agreeing, exit.total), ("US", 30, 33));
        assert!(measured(&report(None)).is_none());
        let mut stopped = report(Some(majority));
        stopped.stopped = Some(RegionStop::RouteChanged);
        assert!(measured(&stopped).is_none());
    }

    #[tokio::test]
    async fn exits_are_kept_per_profile_and_node() {
        let dir = std::env::temp_dir().join(format!("abysse-region-exits-{}", nanoid::nanoid!(8)));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        let path = dir.join(FILE);
        let exit = |country: &str| RegionExit {
            node: std::string::String::new(),
            country: country.into(),
            measured_at: "2026-11-14T01:00:00+03:00".into(),
            agreeing: 1,
            total: 1,
        };
        record_at(&path, "A", "US New York", exit("US")).await;
        record_at(&path, "A", "DE Berlin", exit("DE")).await;
        record_at(&path, "A", "US New York", exit("CA")).await;
        record_at(&path, "B", "US New York", exit("US")).await;
        let listed = exits_at(&path, "A").await;
        let countries: Vec<_> = listed.iter().map(|exit| (exit.node.as_str(), exit.country.as_str())).collect();
        assert_eq!(countries, [("DE Berlin", "DE"), ("US New York", "CA")]);
        assert!(exits_at(&path, "C").await.is_empty());
        // Entries written by the first version of the check are still read.
        tokio::fs::write(
            &path,
            br#"{"A":{"NL node":{"country":"NL","source":"ipSb","family":"v4","measuredAt":"2026-11-13T23:27:18+03:00"}}}"#,
        )
        .await
        .unwrap();
        let old = exits_at(&path, "A").await;
        assert_eq!((old[0].node.as_str(), old[0].country.as_str(), old[0].total), ("NL node", "NL", 0));
        tokio::fs::write(&path, b"not json").await.unwrap();
        assert!(exits_at(&path, "A").await.is_empty());
        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
