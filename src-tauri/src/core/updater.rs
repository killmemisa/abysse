//! Abysse updates.
//!
//! `latest.json` in the releases of the public repository names a signed package per platform. Abysse reads
//! it after the core has started and every six hours, offers a newer version, downloads it when the
//! person asks, through the VPN first and directly after that, and installs it when they ask: on
//! Windows the NSIS installer replaces the files and starts Abysse again, elsewhere the application
//! is replaced in place and Abysse restarts.

use std::{
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

use anyhow::{Context as _, Result, ensure};
use clash_verge_logging::{Type, logging};
use parking_lot::Mutex;
use serde::Serialize;
use tauri::Url;
use tauri_plugin_updater::{Update, UpdaterExt as _};
use tokio_util::sync::CancellationToken;

use crate::{
    config::Config,
    core::{CoreManager, handle::Handle, kill_switch, manager::RunningMode},
    process::AsyncHandler,
    singleton,
    utils::{dirs, network::ProxyType, subscription_proxy},
};

/// `tauri.conf.json` keeps these until the account of the public repository and the signing key are
/// known; a build that carries them checks nothing.
const ACCOUNT_PLACEHOLDER: &str = "ABYSSE_RELEASES_ACCOUNT";
const PUBKEY_PLACEHOLDER: &str = "ABYSSE_UPDATER_PUBKEY";

const CHECK_PERIOD: Duration = Duration::from_secs(6 * 60 * 60);
/// The first check waits this long for the core, then goes without it.
const CORE_WAIT: Duration = Duration::from_secs(90);
/// A core that has just started may not carry traffic yet.
const CORE_SETTLE: Duration = Duration::from_secs(15);
/// A dead server answers nothing, so the manifest through the VPN is given up soon.
const VPN_TIMEOUT: Duration = Duration::from_secs(10);
const DIRECT_TIMEOUT: Duration = Duration::from_secs(20);
/// A download that brings less than this per window goes on the next way; a slow way that keeps
/// moving still finishes.
const STALL_WINDOW: Duration = Duration::from_secs(30);
const STALL_FLOOR: u64 = 32 * 1024;
const PROGRESS_PERIOD: Duration = Duration::from_millis(250);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AppUpdatePhase {
    /// Nothing offered: up to date, or not checked yet.
    #[default]
    Idle,
    Checking,
    Available,
    Downloading,
    /// Downloaded and verified; installs when the person asks.
    Ready,
    Installing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AppUpdateFailure {
    /// This build has no releases address or key.
    NotConfigured,
    /// The kill switch keeps all traffic inside the VPN, and the VPN is not running.
    VpnRequired,
    /// The releases server answered on no way tried.
    Unreachable,
    /// The release information could not be read.
    Check,
    Download,
    /// The package does not match its signature.
    Signature,
    /// The core did not stop, so the installer was not started.
    CoreStop,
    #[cfg_attr(
        target_os = "windows",
        expect(
            dead_code,
            reason = "a Windows installer that does not start restarts Abysse instead"
        )
    )]
    Install,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateState {
    /// Grows with every change, so a reply cannot replace a newer event.
    pub revision: u64,
    pub configured: bool,
    pub current: String,
    pub phase: AppUpdatePhase,
    pub version: Option<String>,
    pub notes: Option<String>,
    /// Unix seconds the release was published.
    pub date: Option<i64>,
    pub received: u64,
    pub total: Option<u64>,
    /// Unix seconds of the last check that got the release information.
    pub checked_at: Option<i64>,
    pub failure: Option<AppUpdateFailure>,
}

/// One way a request can take.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Way {
    Vpn,
    Direct,
}

/// Through the VPN while the core runs one, then past it; never past it while the kill switch keeps
/// all traffic inside the VPN.
fn ways(vpn_ready: bool, kill_switch: bool) -> Vec<Way> {
    let mut ways = Vec::with_capacity(2);
    if vpn_ready {
        ways.push(Way::Vpn);
    }
    if !kill_switch {
        ways.push(Way::Direct);
    }
    ways
}

async fn plan() -> Vec<Way> {
    ways(
        subscription_proxy::prepare().await.is_ok(),
        kill_switch::required().await,
    )
}

/// The proxy of a way: the core's own inbounds while it runs, so TUN cannot send a request past
/// the VPN back into it, nor one through the VPN into a node that has failed.
async fn proxy(way: Way) -> Result<Option<Url>> {
    let url = match way {
        Way::Vpn => Some(subscription_proxy::proxy_url(false)?),
        Way::Direct => match subscription_proxy::direct_route().await {
            ProxyType::SubscriptionDirect => Some(subscription_proxy::proxy_url(true)?),
            _ => None,
        },
    };
    Ok(url.map(|url| Url::parse(&url)).transpose()?)
}

/// A newer release, and a pre-release only for a build that is one itself.
fn offered<V: PartialOrd>(current: &V, release: &V, prerelease: impl Fn(&V) -> bool) -> bool {
    release > current && (!prerelease(release) || prerelease(current))
}

/// The request ended before the server answered: no connection or a timeout.
fn unanswered(error: &anyhow::Error) -> bool {
    match error.downcast_ref::<tauri_plugin_updater::Error>() {
        Some(tauri_plugin_updater::Error::Reqwest(error)) => error.is_connect() || error.is_timeout(),
        Some(_) => false,
        None => subscription_proxy::unanswered(error),
    }
}

fn bad_signature(error: &anyhow::Error) -> bool {
    matches!(
        error.downcast_ref::<tauri_plugin_updater::Error>(),
        Some(
            tauri_plugin_updater::Error::Minisign(_)
                | tauri_plugin_updater::Error::Base64(_)
                | tauri_plugin_updater::Error::SignatureUtf8(_)
        )
    )
}

/// Alpha, development and debug builds have installers of their own and are never offered a
/// Stable release.
fn configured(app: &tauri::AppHandle) -> bool {
    if cfg!(any(debug_assertions, feature = "abysse-alpha", feature = "verge-dev")) {
        return false;
    }
    let Some(updater) = app.config().plugins.0.get("updater") else {
        return false;
    };
    let endpoints = updater.get("endpoints").and_then(serde_json::Value::as_array);
    let key = updater.get("pubkey").and_then(serde_json::Value::as_str);
    endpoints.is_some_and(|endpoints| {
        !endpoints.is_empty()
            && endpoints
                .iter()
                .all(|endpoint| endpoint.as_str().is_some_and(|url| !url.contains(ACCOUNT_PLACEHOLDER)))
    }) && key.is_some_and(|key| !key.is_empty() && key != PUBKEY_PLACEHOLDER)
}

async fn checks_on() -> bool {
    Config::verge().await.latest_arc().abysse_update_check.unwrap_or(true)
}

/// Maps the interface language to one of the installer's three, so it asks for none.
#[cfg(target_os = "windows")]
fn nsis_language_id(app_language: &str) -> &'static str {
    match app_language {
        "zh" | "zhtw" => "2052",
        "ru" => "1049",
        _ => "1033",
    }
}

fn package_dir() -> Result<PathBuf> {
    Ok(dirs::app_home_dir()?.join("updates"))
}

/// Keeps one package: a package of another version is gone with it.
async fn save_package(version: &str, bytes: &[u8]) -> Result<PathBuf> {
    let dir = package_dir()?;
    let _ = tokio::fs::remove_dir_all(&dir).await;
    tokio::fs::create_dir_all(&dir).await?;
    let path = dir.join(format!("abysse-{version}.package"));
    tokio::fs::write(&path, bytes)
        .await
        .with_context(|| format!("failed to write {}", path.display()))?;
    Ok(path)
}

async fn remove_packages() {
    if let Ok(dir) = package_dir() {
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
}

/// Downloads with the settings `update` carries; `update.download` checks the signature at the end.
async fn fetch_package(update: &Update, on_progress: impl Fn(u64, Option<u64>) + Send + Sync) -> Result<Vec<u8>> {
    let received = AtomicU64::new(0);
    let fetch = update.download(
        |chunk, total| {
            let now = received.fetch_add(chunk as u64, Ordering::Relaxed) + chunk as u64;
            on_progress(now, total);
        },
        || {},
    );
    tokio::pin!(fetch);
    let mut seen = 0;
    loop {
        tokio::select! {
            result = &mut fetch => return Ok(result?),
            () = tokio::time::sleep(STALL_WINDOW) => {
                let now = received.load(Ordering::Relaxed);
                ensure!(now - seen >= STALL_FLOOR, "the download brought {} bytes in {STALL_WINDOW:?}", now - seen);
                seen = now;
            }
        }
    }
}

pub struct AppUpdater {
    state: Mutex<AppUpdateState>,
    offer: Mutex<Option<Update>>,
    package: Mutex<Option<PathBuf>>,
    cancel: Mutex<Option<CancellationToken>>,
    last_progress: Mutex<Option<Instant>>,
    /// Checks, downloads and installation run one at a time.
    work: tokio::sync::Mutex<()>,
}

singleton!(AppUpdater, APP_UPDATER);

impl AppUpdater {
    fn new() -> Self {
        Self {
            state: Mutex::new(AppUpdateState::default()),
            offer: Mutex::new(None),
            package: Mutex::new(None),
            cancel: Mutex::new(None),
            last_progress: Mutex::new(None),
            work: tokio::sync::Mutex::const_new(()),
        }
    }

    pub fn state(&self) -> AppUpdateState {
        let app = Handle::app_handle();
        let mut state = self.state.lock().clone();
        state.configured = configured(app);
        state.current = app.package_info().version.to_string();
        state
    }

    fn publish(&self, edit: impl FnOnce(&mut AppUpdateState)) {
        {
            let mut state = self.state.lock();
            let revision = state.revision + 1;
            edit(&mut state);
            state.revision = revision;
        }
        Handle::notify_app_update(&self.state());
    }

    fn progress(&self, received: u64, total: Option<u64>) {
        {
            let mut state = self.state.lock();
            state.revision += 1;
            state.received = received;
            state.total = total;
        }
        let due = {
            let mut last = self.last_progress.lock();
            let due = last.is_none_or(|last| last.elapsed() >= PROGRESS_PERIOD);
            if due {
                *last = Some(Instant::now());
            }
            due
        };
        if due {
            Handle::notify_app_update(&self.state());
        }
    }

    /// `manual` is the person's own check: it runs while automatic checks are off and reports a
    /// build that cannot check.
    pub async fn check(&self, manual: bool) -> AppUpdateState {
        let app = Handle::app_handle();
        if !configured(app) {
            if manual {
                self.publish(|state| state.failure = Some(AppUpdateFailure::NotConfigured));
            }
            return self.state();
        }
        // A download or an installation keeps its offer.
        let Ok(_work) = self.work.try_lock() else {
            return self.state();
        };
        let before = self.state.lock().clone();
        self.publish(|state| state.phase = AppUpdatePhase::Checking);
        match Self::read_release(app).await {
            Ok(Some(update)) => {
                let ready = before.phase == AppUpdatePhase::Ready
                    && before.version.as_deref() == Some(update.version.as_str())
                    && self.package.lock().is_some();
                if !ready {
                    self.drop_package().await;
                }
                logging!(info, Type::System, "Abysse {} is offered", update.version);
                self.publish(|state| {
                    state.phase = if ready {
                        AppUpdatePhase::Ready
                    } else {
                        AppUpdatePhase::Available
                    };
                    state.version = Some(update.version.clone());
                    state.notes = update.body.clone().filter(|notes| !notes.trim().is_empty());
                    state.date = update.date.map(|date| date.unix_timestamp());
                    state.checked_at = Some(chrono::Utc::now().timestamp());
                    state.failure = None;
                });
                *self.offer.lock() = Some(update);
            }
            Ok(None) => {
                self.drop_package().await;
                *self.offer.lock() = None;
                self.publish(|state| {
                    *state = AppUpdateState {
                        checked_at: Some(chrono::Utc::now().timestamp()),
                        ..AppUpdateState::default()
                    };
                });
            }
            Err(failure) => self.publish(|state| {
                state.phase = match before.phase {
                    AppUpdatePhase::Available | AppUpdatePhase::Ready => before.phase,
                    _ => AppUpdatePhase::Idle,
                };
                state.failure = Some(failure);
            }),
        }
        self.state()
    }

    async fn read_release(app: &tauri::AppHandle) -> Result<Option<Update>, AppUpdateFailure> {
        let plan = plan().await;
        if plan.is_empty() {
            return Err(AppUpdateFailure::VpnRequired);
        }
        let mut all_unanswered = true;
        for way in plan {
            match Self::read_release_by(app, way).await {
                Ok(update) => return Ok(update),
                Err(error) => {
                    logging!(warn, Type::System, "Update check {way:?} failed: {error:#}");
                    all_unanswered &= unanswered(&error);
                }
            }
        }
        Err(if all_unanswered {
            AppUpdateFailure::Unreachable
        } else {
            AppUpdateFailure::Check
        })
    }

    async fn read_release_by(app: &tauri::AppHandle, way: Way) -> Result<Option<Update>> {
        let mut builder = app
            .updater_builder()
            .version_comparator(|current, release| {
                offered(&current, &release.version, |version| !version.pre.is_empty())
            })
            .timeout(match way {
                Way::Vpn => VPN_TIMEOUT,
                Way::Direct => DIRECT_TIMEOUT,
            });
        builder = match proxy(way).await? {
            Some(url) => builder.proxy(url),
            None => builder.no_proxy(),
        };
        #[cfg(target_os = "windows")]
        {
            let language = Config::verge().await.latest_arc().language.clone();
            let language = clash_verge_i18n::current_language(language.as_deref());
            builder = builder.installer_arg(format!("/LANG={}", nsis_language_id(&language)));
        }
        Ok(builder.build()?.check().await?)
    }

    pub async fn download(&self) -> AppUpdateState {
        let Ok(_work) = self.work.try_lock() else {
            return self.state();
        };
        let Some(update) = self.offer.lock().clone() else {
            return self.state();
        };
        if self.state.lock().phase != AppUpdatePhase::Available {
            return self.state();
        }
        let token = CancellationToken::new();
        *self.cancel.lock() = Some(token.clone());
        self.publish(|state| {
            state.phase = AppUpdatePhase::Downloading;
            state.received = 0;
            state.total = None;
            state.failure = None;
        });
        let result = tokio::select! {
            result = self.fetch(&update) => Some(result),
            () = token.cancelled() => None,
        };
        self.cancel.lock().take();
        match result {
            Some(Ok(path)) => {
                logging!(info, Type::System, "Abysse {} is downloaded", update.version);
                *self.package.lock() = Some(path);
                self.publish(|state| state.phase = AppUpdatePhase::Ready);
            }
            outcome => {
                let failure = outcome.and_then(Result::err);
                self.publish(|state| {
                    state.phase = AppUpdatePhase::Available;
                    state.received = 0;
                    state.total = None;
                    state.failure = failure;
                });
            }
        }
        self.state()
    }

    async fn fetch(&self, update: &Update) -> Result<PathBuf, AppUpdateFailure> {
        let plan = plan().await;
        if plan.is_empty() {
            return Err(AppUpdateFailure::VpnRequired);
        }
        let (mut all_unanswered, mut signature) = (true, false);
        for way in plan {
            let mut source = update.clone();
            source.proxy = match proxy(way).await {
                Ok(proxy) => proxy,
                Err(error) => {
                    logging!(warn, Type::System, "Update download {way:?} has no route: {error:#}");
                    continue;
                }
            };
            source.no_proxy = source.proxy.is_none();
            source.timeout = None;
            self.progress(0, None);
            match fetch_package(&source, |received, total| self.progress(received, total)).await {
                Ok(bytes) => {
                    return save_package(&update.version, &bytes).await.map_err(|error| {
                        logging!(warn, Type::System, "Update package was not saved: {error:#}");
                        AppUpdateFailure::Download
                    });
                }
                Err(error) => {
                    logging!(warn, Type::System, "Update download {way:?} failed: {error:#}");
                    signature |= bad_signature(&error);
                    all_unanswered &= unanswered(&error);
                }
            }
        }
        Err(if signature {
            AppUpdateFailure::Signature
        } else if all_unanswered {
            AppUpdateFailure::Unreachable
        } else {
            AppUpdateFailure::Download
        })
    }

    pub fn cancel(&self) {
        let token = self.cancel.lock().take();
        if let Some(token) = token {
            token.cancel();
        }
    }

    async fn drop_package(&self) {
        self.package.lock().take();
        remove_packages().await;
    }

    /// Returns only when the update was not installed: on success Abysse is already leaving.
    pub async fn install(&self) -> AppUpdateState {
        let Ok(_work) = self.work.try_lock() else {
            return self.state();
        };
        let offer = self.offer.lock().clone();
        let package = self.package.lock().clone();
        let (Some(update), Some(path)) = (offer, package) else {
            return self.state();
        };
        if self.state.lock().phase != AppUpdatePhase::Ready {
            return self.state();
        }
        // The package sits in a folder the person can write to, and the installer runs elevated.
        let checked = tokio::fs::read(&path)
            .await
            .map_err(anyhow::Error::from)
            .and_then(|bytes| update.verify(&bytes).map(|()| bytes).map_err(anyhow::Error::from));
        let bytes = match checked {
            Ok(bytes) => bytes,
            Err(error) => {
                logging!(warn, Type::System, "Update package is unusable: {error:#}");
                self.drop_package().await;
                self.publish(|state| {
                    state.phase = AppUpdatePhase::Available;
                    state.failure = Some(AppUpdateFailure::Signature);
                });
                return self.state();
            }
        };
        logging!(info, Type::System, "Installing Abysse {}", update.version);
        self.publish(|state| {
            state.phase = AppUpdatePhase::Installing;
            state.failure = None;
        });
        let failure = hand_over(update, bytes).await;
        self.publish(|state| {
            state.phase = AppUpdatePhase::Ready;
            state.failure = Some(failure);
        });
        self.state()
    }

    /// Checks after the core has started, then every six hours while automatic checks are on.
    pub fn start_schedule() {
        if !configured(Handle::app_handle()) {
            logging!(info, Type::Setup, "This build does not check for Abysse updates");
            return;
        }
        AsyncHandler::spawn(|| async {
            wait_for_core().await;
            loop {
                if checks_on().await {
                    Self::global().check(false).await;
                }
                tokio::time::sleep(CHECK_PERIOD).await;
            }
        });
    }
}

async fn wait_for_core() {
    let started = Instant::now();
    while started.elapsed() < CORE_WAIT {
        if !matches!(*CoreManager::global().get_running_mode(), RunningMode::NotRunning) {
            tokio::time::sleep(CORE_SETTLE).await;
            return;
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

/// The installer replaces the files and starts Abysse again; this returns only when it did not run.
#[cfg(target_os = "windows")]
async fn hand_over(update: Update, bytes: Vec<u8>) -> AppUpdateFailure {
    let error = crate::feat::leave_for_installer(move || Ok(update.install(bytes)?)).await;
    logging!(warn, Type::System, "Update was not installed: {error:#}");
    AppUpdateFailure::CoreStop
}

/// The application is replaced in place and restarted; this returns only when that failed.
#[cfg(not(target_os = "windows"))]
async fn hand_over(update: Update, bytes: Vec<u8>) -> AppUpdateFailure {
    match tokio::task::spawn_blocking(move || update.install(bytes)).await {
        Ok(Ok(())) => {
            crate::feat::restart_app().await;
            // A restart that returns left the core running; the new version starts next time.
            AppUpdateFailure::CoreStop
        }
        Ok(Err(error)) => {
            logging!(warn, Type::System, "Update was not installed: {error:#}");
            AppUpdateFailure::Install
        }
        Err(error) => {
            logging!(warn, Type::System, "Update was not installed: {error}");
            AppUpdateFailure::Install
        }
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;
    use tauri_plugin_updater::RemoteRelease;

    /// What `tools/release-publish.mjs` writes.
    fn manifest(version: &str) -> RemoteRelease {
        let base = format!("https://github.com/account/abysse/releases/download/v{version}");
        serde_json::from_value(serde_json::json!({
            "version": version,
            "notes": "Что нового",
            "pub_date": "2026-11-26T12:00:00Z",
            "platforms": {
                "windows-x86_64": {"url": format!("{base}/Abysse_{version}_x64-setup.exe"), "signature": "d2luZG93cw=="},
                "darwin-aarch64": {"url": format!("{base}/Abysse_{version}_aarch64.app.tar.gz"), "signature": "bWFjb3M="}
            }
        }))
        .expect("the published manifest parses")
    }

    fn offers(current: &str, release: &str) -> bool {
        offered(&manifest(current).version, &manifest(release).version, |version| {
            !version.pre.is_empty()
        })
    }

    #[test]
    fn the_published_manifest_gives_each_platform_its_package() -> Result<()> {
        let release = manifest("1.0.21");
        assert_eq!(
            release.download_url("windows-x86_64")?.as_str(),
            "https://github.com/account/abysse/releases/download/v1.0.21/Abysse_1.0.21_x64-setup.exe"
        );
        assert_eq!(release.signature("darwin-aarch64")?, "bWFjb3M=");
        assert_eq!(release.notes.as_deref(), Some("Что нового"));
        assert!(release.pub_date.is_some());
        assert!(release.download_url("linux-x86_64").is_err());
        Ok(())
    }

    #[test]
    fn only_a_newer_release_is_offered_and_a_prerelease_only_to_a_prerelease() {
        assert!(offers("1.0.20", "1.0.21"));
        assert!(offers("1.0.9", "1.0.10"));
        assert!(!offers("1.0.20", "1.0.20"));
        assert!(!offers("1.0.21", "1.0.20"));
        assert!(!offers("1.0.20", "1.0.21-beta.1"));
        assert!(offers("1.0.21-beta.1", "1.0.21"));
        assert!(offers("1.0.21-beta.1", "1.0.21-beta.2"));
    }

    #[test]
    fn the_vpn_goes_first_and_the_kill_switch_keeps_requests_inside_it() {
        assert_eq!(ways(true, false), [Way::Vpn, Way::Direct]);
        assert_eq!(ways(true, true), [Way::Vpn]);
        assert_eq!(ways(false, false), [Way::Direct]);
        assert!(ways(false, true).is_empty());
    }
}
