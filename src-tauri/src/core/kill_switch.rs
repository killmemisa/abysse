use anyhow::{Context as _, Result, ensure};
use clash_verge_service_ipc::{KillSwitchPolicy, OwnerCredentials, ServiceLifecycleState, ServiceStatusSnapshot};
use serde_yaml_ng::Mapping;
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
};

static REMEMBERED: AtomicBool = AtomicBool::new(false);
// Owner monitor polls are read outside the lifecycle lock; retire reads predating a confirmed release.
static RELEASE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub(super) fn release_sequence() -> u64 {
    RELEASE_SEQUENCE.load(Ordering::Acquire)
}

use crate::{
    config::{Config, IVerge},
    core::{
        CoreManager, manager::RunningMode, owner_identity::current_owner_credentials, service::active_service_session,
    },
    utils::dirs,
};

pub(crate) const SUPPORTED: bool = cfg!(all(windows, not(feature = "verge-dev")));

pub(crate) fn selected(config: &IVerge) -> bool {
    SUPPORTED && config.abysse_kill_switch.unwrap_or(false) && config.enable_tun_mode.unwrap_or(false)
}

pub(crate) fn allows_local_network(config: &IVerge) -> bool {
    config.abysse_kill_switch_lan.unwrap_or(true)
}

// The service may commit before the caller gets a reply or persists a preference.
// This local, per-channel obligation has no authority to arm or disarm another owner.
fn marker_path() -> Result<PathBuf> {
    Ok(::dirs::data_local_dir()
        .context("Cannot locate the local Windows user profile")?
        .join(dirs::APP_ID)
        .join("kill-switch-recovery.pending"))
}

fn marker_exists(path: &Path) -> Result<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error).context("Cannot determine whether a previous Kill switch request completed"),
    }
}

pub(crate) fn recovery_pending() -> Result<bool> {
    if !SUPPORTED {
        return Ok(false);
    }
    Ok(REMEMBERED.load(Ordering::Acquire) || marker_exists(&marker_path()?)?)
}

pub(crate) fn remember_owner_protection() -> Result<()> {
    if !SUPPORTED {
        return Ok(());
    }
    REMEMBERED.store(true, Ordering::Release);
    ensure_marker(&marker_path()?)
}

fn ensure_marker(path: &Path) -> Result<()> {
    if !marker_exists(path)? {
        std::fs::create_dir_all(path.parent().context("Missing recovery marker directory")?)?;
        #[cfg(windows)]
        match crate::core::owner_identity::create_private_current_user_file(path) {
            Ok(file) => file.sync_all()?,
            Err(error) => {
                // Concurrent observers can both record the same obligation.
                if !marker_exists(path)? {
                    return Err(error);
                }
            }
        }
    }
    Ok(())
}

fn forget_marker(path: &Path) -> Result<()> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => {
            Err(error).context("Kill switch was released, but its local recovery marker could not be cleared")
        }
    }
}

pub(crate) async fn required() -> bool {
    SUPPORTED && service_required(selected(&Config::verge().await.latest_arc()), recovery_pending())
}

fn service_required(selected: bool, obligation: Result<bool>) -> bool {
    selected || obligation.unwrap_or(true)
}

/// Commit recovery information before an IPC send can change the owner's policy.
pub(super) async fn send_start<T>(
    protected: bool,
    compatible: bool,
    remember: impl FnOnce() -> Result<()>,
    send: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    if protected {
        ensure!(compatible, "The channel service did not confirm Kill switch support");
        remember()?;
    }
    send.await
}

pub(crate) fn check_request(selected: bool) -> Result<()> {
    ensure!(
        selected || !recovery_pending()?,
        "Release the outstanding Kill switch policy or enable protected TUN first"
    );
    Ok(())
}

pub(crate) fn policy(enabled: bool, local_network: bool, yaml: &str) -> Result<Option<KillSwitchPolicy>> {
    if !enabled {
        return Ok(None);
    }
    ensure!(SUPPORTED, "Kill switch requires Abysse for Windows");
    let config: Mapping = serde_yaml_ng::from_str(yaml)?;
    let (condition, interface) = super::kill_switch_status::assess_tun(Some(&config));
    let interface = interface.with_context(|| {
        format!("Kill switch requires an enabled TUN with auto-route and a named interface ({condition:?})")
    })?;
    Ok(Some(KillSwitchPolicy {
        interface: interface.into(),
        allow_local_network: local_network,
    }))
}

pub(crate) async fn check_service() -> Result<()> {
    ensure!(SUPPORTED, "Kill switch requires Abysse for Windows");
    let response = clash_verge_service_ipc::get_version()
        .await
        .context("Cannot contact the channel service")?;
    ensure!(
        response.code == 0 && response.data.is_some_and(|info| info.supports_kill_switch()),
        "The channel service did not confirm Kill switch support"
    );
    Ok(())
}

pub(crate) fn check_running_status(status: &ServiceStatusSnapshot, generation: u64) -> Result<()> {
    ensure!(
        status.is_active
            && status.active_generation == Some(generation)
            && status.desired_core_should_be_running
            && status.core_pid.is_some_and(|pid| pid != 0)
            && status.service_state == ServiceLifecycleState::Running,
        "Kill switch requires a running core in the current owner's service session"
    );
    Ok(())
}

async fn owned_status(credentials: &OwnerCredentials, generation: u64) -> Result<ServiceStatusSnapshot> {
    let response = clash_verge_service_ipc::get_status(credentials).await?;
    ensure!(
        response.code == 0,
        "Service rejected the owner status query: {}",
        response.message
    );
    let status = response.data.context("Empty owner status from service")?;
    check_running_status(&status, generation)?;
    Ok(status)
}

pub(super) async fn confirm_started(credentials: &OwnerCredentials, generation: u64) -> Result<()> {
    let status = owned_status(credentials, generation).await?;
    require_applied(&status)
}

fn require_applied(status: &ServiceStatusSnapshot) -> Result<()> {
    ensure!(
        status.kill_switch_last_applied == Some(true),
        "Service did not confirm Kill switch activation"
    );
    Ok(())
}

async fn current_status() -> Result<ServiceStatusSnapshot> {
    ensure!(
        matches!(*CoreManager::global().get_running_mode(), RunningMode::Service),
        "An active service core is required"
    );
    check_service().await?;
    let session = active_service_session()?;
    let status = owned_status(&current_owner_credentials()?, session.generation).await?;
    let current = active_service_session()?;
    ensure!(
        session.generation == current.generation && session.token == current.token,
        "Service owner session changed"
    );
    Ok(status)
}

pub(crate) async fn check_enable_prerequisites() -> Result<()> {
    current_status().await.map(|_| ())
}

pub(crate) async fn confirm_enabled() -> Result<()> {
    require_applied(&current_status().await?)
}

async fn clear_confirmed_marker(
    path: &Path,
    confirmation: impl std::future::Future<Output = Result<()>>,
) -> Result<()> {
    confirmation
        .await
        .context("Kill switch release could not be confirmed for this owner")?;
    forget_marker(path)
}

pub(crate) async fn release_explicit() -> Result<()> {
    ensure!(SUPPORTED, "Kill switch requires Abysse for Windows");
    let credentials = current_owner_credentials()?;
    clear_confirmed_marker(
        &marker_path()?,
        clash_verge_service_ipc::release_kill_switch_confirmed(&credentials),
    )
    .await?;
    RELEASE_SEQUENCE.fetch_add(1, Ordering::AcqRel);
    REMEMBERED.store(false, Ordering::Release);
    Ok(())
}

async fn release_needed() -> Result<bool> {
    Ok(SUPPORTED && (selected(&Config::verge().await.data_arc()) || recovery_pending()?))
}

/// Whether quitting now would lift protection. An obligation that cannot be read counts as one.
pub(crate) async fn releases_on_quit() -> bool {
    release_needed().await.unwrap_or(true)
}

pub(crate) async fn release_after_stop() -> Result<()> {
    if release_needed().await? {
        // A lost start reply can leave a service core running without a usable local proof.
        let response = clash_verge_service_ipc::get_status(&current_owner_credentials()?).await?;
        ensure!(
            response.code == 0,
            "Service did not confirm core stop: {}",
            response.message
        );
        let status = response.data.context("Missing owner status before quit")?;
        ensure!(
            !status.is_active || (status.core_pid.is_none() && !status.desired_core_should_be_running),
            "Service still reports a running or desired core for this owner"
        );
        release_explicit().await?;
    }
    Ok(())
}

pub(crate) async fn release() -> Result<()> {
    if release_needed().await? {
        release_explicit().await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[tokio::test]
    async fn kill_switch_start_timeout_blocks_sidecar_with_the_old_off_preference() -> Result<()> {
        use std::cell::RefCell;
        let directory = tempfile::tempdir()?;
        let marker = directory.path().join("owner-channel.pending");
        let calls = RefCell::new(Vec::new());
        // An ordinary start is available even on a legacy service.
        send_start(false, false, || anyhow::bail!("unexpected marker"), async { Ok(()) }).await?;
        assert!(!service_required(false, marker_exists(&marker)));
        // Incompatible protection fails before either the marker or an unprotected request.
        assert!(
            send_start::<()>(true, false, || anyhow::bail!("unexpected marker"), async {
                panic!("unsupported service must not receive a protected start")
            })
            .await
            .is_err()
        );
        assert!(!marker_exists(&marker)?);
        let partial: Result<()> = send_start(
            true,
            true,
            || {
                ensure_marker(&marker)?;
                calls.borrow_mut().push("marker");
                Ok(())
            },
            async {
                assert!(marker_exists(&marker)?);
                calls.borrow_mut().extend(["arm", "old-stop", "new-start"]);
                anyhow::bail!("lost start reply")
            },
        )
        .await;
        assert!(partial.is_err());
        assert_eq!(calls.into_inner(), ["marker", "arm", "old-stop", "new-start"]);
        assert!(service_required(false, marker_exists(&marker)));
        assert!(service_required(false, Err(anyhow::anyhow!("unreadable marker"))));
        Ok(())
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn kill_switch_uncertain_release_survives_reconnect_and_retry() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let marker = directory.path().join("owner-channel.pending");
        assert!(!marker_exists(&marker)?);
        ensure_marker(&marker)?;
        ensure_marker(&marker)?;
        assert!(
            clear_confirmed_marker(&marker, async { anyhow::bail!("lost owner reply") })
                .await
                .is_err()
        );
        assert!(marker_exists(&marker)?);
        clear_confirmed_marker(&marker, async { Ok(()) }).await?;
        assert!(!marker_exists(&marker)?);
        Ok(())
    }

    #[test]
    fn kill_switch_requires_valid_effective_tun_only_when_selected() -> Result<()> {
        assert_eq!(policy(false, true, "not even: [valid yaml")?, None);
        for tun in [
            "{}",
            "tun: {enable: false}",
            "tun: {enable: true, auto-route: false, device: A}",
            "tun: {enable: true, auto-route: true}",
            "tun: {enable: true, auto-route: true, device: ' '}",
        ] {
            assert!(policy(true, true, tun).is_err());
        }
        for local_network in [false, true] {
            let valid = policy(true, local_network, "tun: {enable: true, auto-route: true, device: TestTun}");
            if SUPPORTED {
                let valid = valid?.context("policy missing")?;
                assert_eq!(valid.interface, "TestTun");
                assert_eq!(valid.allow_local_network, local_network);
            } else {
                assert!(valid.is_err());
            }
        }
        assert!(allows_local_network(&IVerge::default()));
        Ok(())
    }
}
