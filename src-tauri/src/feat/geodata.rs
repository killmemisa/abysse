use crate::{
    config::Config,
    core::handle::Handle,
    process::AsyncHandler,
    utils::{dirs, help},
};
use anyhow::{Context as _, Result};
use chrono::{DateTime, Utc};
use clash_verge_logging::{Type, logging};
use serde::{Deserialize, Serialize};
use std::{
    future::Future,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

static UPDATE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static LAST_ERROR: parking_lot::Mutex<Option<String>> = parking_lot::Mutex::new(None);
static SCHEDULE_STARTED: AtomicBool = AtomicBool::new(false);
static SCHEDULE_CHANGED: tokio::sync::Notify = tokio::sync::Notify::const_new();
const SCHEDULE_POLL: Duration = Duration::from_secs(60);
const CORE_PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const RECORD_FILE: &str = "geodata-updates.yaml";

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateRecord {
    last_success_at: Option<DateTime<Utc>>,
    last_attempt_at: Option<DateTime<Utc>>,
    #[serde(default)]
    last_error: Option<String>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GeoDataUpdateState {
    #[specta(type = Option<std::string::String>)]
    last_success_at: Option<DateTime<Utc>>,
    busy: bool,
    last_error: Option<String>,
}

async fn read_record(path: &Path) -> Result<UpdateRecord> {
    match tokio::fs::read_to_string(path).await {
        Ok(content) => serde_yaml_ng::from_str(&content).context("Failed to read GEO update history"),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(UpdateRecord::default()),
        Err(error) => Err(error).context("Failed to read GEO update history"),
    }
}

pub async fn geodata_update_state() -> Result<GeoDataUpdateState> {
    let record = read_record(&dirs::app_home_dir()?.join(RECORD_FILE)).await?;
    Ok(GeoDataUpdateState {
        last_success_at: record.last_success_at,
        busy: UPDATE_LOCK.try_lock().is_err(),
        last_error: LAST_ERROR.lock().clone().or(record.last_error),
    })
}

async fn update_and_record(path: &Path, update: impl Future<Output = Result<()>>) -> Result<GeoDataUpdateState> {
    let mut record = read_record(path).await?;
    // Persist attempts as well, so a failed download cannot loop on every app restart.
    record.last_attempt_at = Some(Utc::now());
    help::save_yaml_str(path, &serde_yaml_ng::to_string(&record)?)
        .await
        .context("Failed to save GEO update attempt")?;
    if let Err(error) = update.await {
        record.last_error = Some(format!("{error:#}"));
        help::save_yaml_str(path, &serde_yaml_ng::to_string(&record)?)
            .await
            .context("Failed to save GEO update error")?;
        return Err(error);
    }
    record.last_success_at = Some(Utc::now());
    record.last_error = None;
    // File timestamps also change when bundled databases are copied during installation.
    // Record only a completed core update, never a download attempt or an inferred file age.
    help::save_yaml_str(path, &serde_yaml_ng::to_string(&record)?)
        .await
        .context("GEO databases updated, but the update date could not be saved")?;
    Ok(GeoDataUpdateState {
        last_success_at: record.last_success_at,
        busy: false,
        last_error: None,
    })
}

pub async fn update_geodata() -> Result<GeoDataUpdateState> {
    let _guard = UPDATE_LOCK.try_lock().context("GEO update is already running")?;
    perform_update().await
}

async fn perform_update() -> Result<GeoDataUpdateState> {
    *LAST_ERROR.lock() = None;
    let result = update_and_record(&dirs::app_home_dir()?.join(RECORD_FILE), async {
        Handle::mihomo()
            .update_geo()
            .await
            .context("Failed to update GEO databases")
    })
    .await;
    if let Err(error) = &result {
        *LAST_ERROR.lock() = Some(format!("{error:#}"));
    }
    refresh_geodata_schedule();
    result
}

fn next_update_delay(record: &UpdateRecord, interval: Duration, now: DateTime<Utc>) -> Duration {
    let Some(last_update) = record.last_success_at.max(record.last_attempt_at) else {
        return Duration::ZERO;
    };
    let elapsed = now.signed_duration_since(last_update).to_std().unwrap_or_default();
    interval.saturating_sub(elapsed)
}

pub fn refresh_geodata_schedule() {
    SCHEDULE_CHANGED.notify_one();
}

async fn wait_for_schedule(delay: Duration) {
    tokio::select! {
        _ = tokio::time::sleep(delay) => {},
        _ = SCHEDULE_CHANGED.notified() => {},
    }
}

async fn update_geodata_if_due() -> Result<Option<GeoDataUpdateState>> {
    let Ok(_guard) = UPDATE_LOCK.try_lock() else {
        return Ok(None);
    };
    let config = Config::verge().await.data_arc();
    if !config.abysse_geodata_auto_update.unwrap_or(true) {
        return Ok(None);
    }
    let interval = Duration::from_secs(config.geodata_interval_minutes() * 60);
    // A manual update or settings change may have finished since the scheduler last checked.
    let record = read_record(&dirs::app_home_dir()?.join(RECORD_FILE)).await?;
    if !next_update_delay(&record, interval, Utc::now()).is_zero() {
        return Ok(None);
    }
    // A busy startup pipe is not a failed download and must not consume the daily interval.
    if !matches!(
        tokio::time::timeout(CORE_PROBE_TIMEOUT, Handle::mihomo().get_version()).await,
        Ok(Ok(_))
    ) {
        return Ok(None);
    }
    logging!(info, Type::Core, "Starting scheduled GEO update");
    perform_update().await.map(Some)
}

pub fn start_geodata_scheduler() {
    if SCHEDULE_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    AsyncHandler::spawn(|| async {
        loop {
            let config = Config::verge().await.data_arc();
            if !config.abysse_geodata_auto_update.unwrap_or(true) {
                wait_for_schedule(SCHEDULE_POLL).await;
                continue;
            }
            let interval = Duration::from_secs(config.geodata_interval_minutes() * 60);
            drop(config);
            let record = match dirs::app_home_dir() {
                Ok(dir) => read_record(&dir.join(RECORD_FILE)).await,
                Err(error) => Err(error),
            };
            let delay = match record {
                Ok(record) => next_update_delay(&record, interval, Utc::now()),
                Err(error) => {
                    logging!(warn, Type::Core, "Could not read GEO schedule: {error:#}");
                    SCHEDULE_POLL
                }
            };
            if !delay.is_zero() {
                // Recheck wall-clock deadlines after sleep/resume and config restoration.
                wait_for_schedule(delay.min(SCHEDULE_POLL)).await;
                continue;
            }
            match update_geodata_if_due().await {
                Ok(Some(_)) => logging!(info, Type::Core, "Scheduled GEO update completed"),
                Ok(None) => wait_for_schedule(SCHEDULE_POLL).await,
                Err(error) => {
                    logging!(
                        warn,
                        Type::Core,
                        "Scheduled GEO update failed; keeping the running core: {error:#}"
                    );
                    // Also back off if recording an attempt failed before the network request.
                    tokio::time::sleep(SCHEDULE_POLL).await;
                }
            }
        }
    });
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    #[tokio::test]
    async fn geodata_history_survives_failures_and_records_only_completed_updates() -> Result<()> {
        let path = std::env::temp_dir().join(format!("abysse-geo-test-{}.yaml", nanoid::nanoid!()));
        let _cleanup = scopeguard::guard(path.clone(), |path| {
            let _ = std::fs::remove_file(path);
        });
        assert!(read_record(&path).await?.last_success_at.is_none());
        assert!(
            update_and_record(&path, async { anyhow::bail!("download failed") })
                .await
                .is_err()
        );
        let failed = read_record(&path).await?;
        assert!(failed.last_success_at.is_none());
        assert!(failed.last_attempt_at.is_some());
        assert_eq!(failed.last_error.as_deref(), Some("download failed"));
        assert!(next_update_delay(&failed, Duration::from_secs(1800), Utc::now()) > Duration::from_secs(1700));

        let started = Utc::now();
        let saved = update_and_record(&path, async { Ok(()) }).await?;
        assert!(saved.last_success_at.unwrap() >= started);
        assert!(!saved.busy);
        assert_eq!(read_record(&path).await?.last_success_at, saved.last_success_at);
        assert!(read_record(&path).await?.last_error.is_none());

        assert!(
            update_and_record(&path, async { anyhow::bail!("core unavailable") })
                .await
                .is_err()
        );
        assert_eq!(read_record(&path).await?.last_success_at, saved.last_success_at);
        assert_eq!(
            read_record(&path).await?.last_error.as_deref(),
            Some("core unavailable")
        );
        Ok(())
    }

    #[test]
    fn geodata_schedule_counts_persisted_successes_and_failures_without_resetting_on_launch() {
        let now = DateTime::from_timestamp(1_800_000_000, 0).unwrap();
        let daily = Duration::from_secs(86400);
        assert_eq!(next_update_delay(&UpdateRecord::default(), daily, now), Duration::ZERO);
        let mut record = UpdateRecord {
            last_success_at: Some(now - chrono::Duration::hours(23)),
            last_attempt_at: None,
            last_error: None,
        };
        assert_eq!(next_update_delay(&record, daily, now), Duration::from_secs(3600));
        assert_eq!(
            next_update_delay(&record, Duration::from_secs(1800), now),
            Duration::ZERO
        );
        record.last_attempt_at = Some(now - chrono::Duration::minutes(10));
        assert_eq!(
            next_update_delay(&record, Duration::from_secs(1800), now),
            Duration::from_secs(1200)
        );
        record.last_success_at = Some(now);
        assert_eq!(next_update_delay(&record, daily, now), daily);
        assert_eq!(
            next_update_delay(&record, daily, now + chrono::Duration::days(2)),
            Duration::ZERO
        );
        assert_eq!(
            next_update_delay(&record, daily, now - chrono::Duration::hours(1)),
            daily
        );
    }
}
