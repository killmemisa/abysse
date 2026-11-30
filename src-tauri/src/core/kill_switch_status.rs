use crate::{
    config::Config,
    core::{
        CoreManager, kill_switch, manager::RunningMode, owner_identity::existing_owner_credentials,
        service::active_service_session,
    },
};
use clash_verge_service_ipc::{ProtocolInfo, ServiceLifecycleState, ServiceStatusSnapshot};
use serde_yaml_ng::{Mapping, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio::time::{Duration, Instant, timeout_at};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum KillSwitchTun {
    Ready,
    Disabled,
    AutoRouteRequired,
    InterfaceRequired,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum KillSwitchService {
    Compatible,
    Incompatible,
    Unavailable,
    StatusUnavailable,
    UnsupportedPlatform,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum KillSwitchCore {
    ServiceRunning,
    ServiceStopped,
    SidecarRunning,
    NoOwnedServiceCore,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum KillSwitchLastOperation {
    Applied,
    Released,
    Unknown,
}

#[derive(Clone, Debug, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct KillSwitchState {
    /// Monotonic within this client process; slower IPC callbacks can arrive out of order.
    pub sequence: u64,
    pub selected: bool,
    pub tun_requested: bool,
    /// True when this client can submit an enable intent against the observed service session.
    pub can_enable: bool,
    /// Conditions in the last committed runtime configuration.
    pub tun: KillSwitchTun,
    pub service: KillSwitchService,
    /// Local child readiness or the service's current owner-scoped process report.
    pub core: KillSwitchCore,
    /// The responding service's last successful operation for this owner, never a live WFP inspection.
    pub last_operation: KillSwitchLastOperation,
    /// An expected protection or release still requires verification or an explicit retry.
    pub needs_recovery: bool,
}

pub(crate) fn assess_tun(config: Option<&Mapping>) -> (KillSwitchTun, Option<&str>) {
    let Some(config) = config else {
        return (KillSwitchTun::Unknown, None);
    };
    let Some(tun) = config.get("tun") else {
        return (KillSwitchTun::Disabled, None);
    };
    if tun.get("enable").and_then(Value::as_bool) != Some(true) {
        return (KillSwitchTun::Disabled, None);
    }
    if tun.get("auto-route").and_then(Value::as_bool) != Some(true) {
        return (KillSwitchTun::AutoRouteRequired, None);
    }
    let interface = tun
        .get("device")
        .and_then(Value::as_str)
        .filter(|name| !name.trim().is_empty() && name.len() <= 128 && !name.contains('\0'));
    match interface {
        Some(name) => (KillSwitchTun::Ready, Some(name)),
        None => (KillSwitchTun::InterfaceRequired, None),
    }
}

struct ServiceSample {
    service: KillSwitchService,
    status: Option<ServiceStatusSnapshot>,
}

impl ServiceSample {
    fn without_status(service: KillSwitchService) -> Self {
        Self { service, status: None }
    }

    fn from_replies(info: &ProtocolInfo, status: Option<ServiceStatusSnapshot>) -> Self {
        let service = if !info.supports_kill_switch() {
            KillSwitchService::Incompatible
        } else if status.is_some() {
            KillSwitchService::Compatible
        } else {
            KillSwitchService::StatusUnavailable
        };
        Self { service, status }
    }

    fn last_operation(&self) -> KillSwitchLastOperation {
        use KillSwitchLastOperation::{Applied, Released, Unknown};
        if self.service != KillSwitchService::Compatible {
            return Unknown;
        }
        match self.status.as_ref().and_then(|s| s.kill_switch_last_applied) {
            Some(true) => Applied,
            Some(false) => Released,
            None => Unknown,
        }
    }

    fn core(&self, ready_sidecar: bool) -> KillSwitchCore {
        if ready_sidecar {
            return KillSwitchCore::SidecarRunning;
        }
        let Some(status) = &self.status else {
            return KillSwitchCore::Unknown;
        };
        if !status.is_active {
            return KillSwitchCore::NoOwnedServiceCore;
        }
        match (status.service_state, status.core_pid) {
            (ServiceLifecycleState::Running, Some(pid)) if pid != 0 => KillSwitchCore::ServiceRunning,
            (_, None) => KillSwitchCore::ServiceStopped,
            // Failed startup/stop can leave a tracked PID without a usable Core.
            _ => KillSwitchCore::Unknown,
        }
    }

    fn can_enable(&self, tun_requested: bool, tun: KillSwitchTun, generation: Option<u64>) -> bool {
        tun_requested
            && tun == KillSwitchTun::Ready
            && self.service == KillSwitchService::Compatible
            && self
                .status
                .as_ref()
                .zip(generation)
                .is_some_and(|(status, generation)| kill_switch::check_running_status(status, generation).is_ok())
    }
}

async fn sample_service(
    supported: bool,
    version: impl Future<Output = Option<ProtocolInfo>>,
    owner_status: impl Future<Output = Option<ServiceStatusSnapshot>>,
) -> ServiceSample {
    if !supported {
        return ServiceSample::without_status(KillSwitchService::UnsupportedPlatform);
    }
    // Both read-only requests share one budget while we serialize against lifecycle/config writes.
    // A foreground snapshot must not hold up an ordinary exit through the service's long retries.
    let deadline = Instant::now() + Duration::from_secs(2);
    let Ok(Some(version)) = timeout_at(deadline, version).await else {
        return ServiceSample::without_status(KillSwitchService::Unavailable);
    };
    ServiceSample::from_replies(&version, timeout_at(deadline, owner_status).await.ok().flatten())
}

async fn read_service() -> ServiceSample {
    let version = async {
        clash_verge_service_ipc::get_version()
            .await
            .ok()
            .filter(|r| r.code == 0)?
            .data
    };
    let owner_status = async {
        // The roaming data directory can be redirected. Its read-only token lookup shares
        // the IPC deadline and must not block the async executor.
        let owner = tokio::task::spawn_blocking(existing_owner_credentials)
            .await
            .ok()?
            .ok()?;
        clash_verge_service_ipc::get_status(&owner)
            .await
            .ok()
            .filter(|r| r.code == 0)?
            .data
    };
    sample_service(kill_switch::SUPPORTED, version, owner_status).await
}

fn needs_recovery(selected: bool, tun_requested: bool, obligation: bool, last: KillSwitchLastOperation) -> bool {
    let wanted = selected && tun_requested;
    match last {
        KillSwitchLastOperation::Applied => !wanted,
        KillSwitchLastOperation::Released | KillSwitchLastOperation::Unknown => wanted || obligation,
    }
}

static SAMPLE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

pub(crate) async fn snapshot() -> KillSwitchState {
    // Match config transactions' lock order. Neither a stale GET nor the retained owner
    // obligation it discovers may overtake a later, confirmed release in this client.
    let _config = Config::lock_config_write().await;
    let manager = CoreManager::global();
    let _lifecycle = manager.lifecycle_lock.lock().await;
    let config = Config::verge().await.data_arc();
    let selected = config.abysse_kill_switch.unwrap_or(false);
    let tun_requested = config.enable_tun_mode.unwrap_or(false);
    let runtime = Config::runtime().await.data_arc();
    let (tun, _) = assess_tun(runtime.config.as_ref());
    let sample = read_service().await;
    let last_operation = sample.last_operation();
    let mode = *manager.get_running_mode();
    let generation = if mode == RunningMode::Service {
        active_service_session().ok().map(|s| s.generation)
    } else {
        None
    };
    let can_enable = sample.can_enable(tun_requested, tun, generation);
    let core = sample.core(
        mode == RunningMode::Sidecar
            && manager.get_running_sidecar_pid().is_some()
            && manager.current_core_readiness_generation().is_some(),
    );
    let mut recovery = false;
    if kill_switch::SUPPORTED {
        let obligation = if last_operation == KillSwitchLastOperation::Applied {
            kill_switch::remember_owner_protection()
        } else {
            Ok(())
        }
        .and_then(|()| kill_switch::recovery_pending());
        recovery = obligation.map_or(true, |pending| {
            needs_recovery(selected, tun_requested, pending, last_operation)
        });
    }
    KillSwitchState {
        sequence: SAMPLE_SEQUENCE.fetch_add(1, Ordering::Relaxed) + 1,
        selected,
        tun_requested,
        can_enable,
        tun,
        service: sample.service,
        core,
        last_operation,
        needs_recovery: recovery,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::ready;

    fn version(advertised: Option<bool>) -> ProtocolInfo {
        let mut wire = serde_json::json!({
            "build_version": "test", "protocol": {"epoch": 2, "revision": 6}, "min_client_revision": 5,
        });
        if let Some(supported) = advertised {
            wire["kill_switch_supported"] = supported.into();
        }
        serde_json::from_value(wire).unwrap()
    }

    fn running(last: Option<bool>) -> ServiceStatusSnapshot {
        ServiceStatusSnapshot {
            is_active: true,
            active_generation: Some(7),
            core_pid: Some(100),
            core_started_at: Some(1),
            service_state: ServiceLifecycleState::Running,
            desired_core_should_be_running: true,
            kill_switch_last_applied: last,
            last_core_exit_reason: None,
            restart_count: 0,
            last_recovery_at: None,
            desired_generation: 7,
            desired_updated_at: 1,
        }
    }

    #[tokio::test]
    async fn a_reconnect_replaces_the_last_operation_and_checks_capability_again() {
        use KillSwitchLastOperation::{Applied, Released, Unknown};
        let read = |advertised, status| sample_service(true, ready(Some(version(advertised))), ready(status));
        let armed = read(Some(true), Some(running(Some(true)))).await;
        assert_eq!(armed.last_operation(), Applied);
        let offline = sample_service(true, ready(None), async {
            panic!("no authenticated request without service")
        })
        .await;
        assert_eq!(offline.service, KillSwitchService::Unavailable);
        assert_eq!(offline.last_operation(), Unknown);
        assert_eq!(offline.core(false), KillSwitchCore::Unknown);
        assert!(needs_recovery(false, false, true, offline.last_operation()));

        let empty_response = read(Some(true), None).await;
        assert_eq!(empty_response.service, KillSwitchService::StatusUnavailable);
        assert_eq!(empty_response.last_operation(), Unknown);
        let new_process = read(Some(true), Some(running(None))).await;
        assert_eq!(new_process.service, KillSwitchService::Compatible);
        assert_eq!(new_process.last_operation(), Unknown);
        assert!(needs_recovery(true, true, true, new_process.last_operation()));

        let incompatible = read(Some(false), Some(running(Some(false)))).await;
        assert_eq!(incompatible.service, KillSwitchService::Incompatible);
        assert_eq!(incompatible.last_operation(), Unknown);
        let legacy = read(None, Some(running(None))).await;
        assert_eq!(
            legacy.service == KillSwitchService::Compatible,
            version(None).supports_kill_switch()
        );
        assert_eq!(legacy.last_operation(), Unknown);
        let confirmed = read(Some(true), Some(running(Some(false)))).await;
        assert_eq!(confirmed.last_operation(), Released);
    }

    #[test]
    fn a_stopped_or_foreign_core_does_not_change_the_owners_operation_record() {
        let info = version(Some(true));
        for (wire, expected) in [
            (Some(true), KillSwitchLastOperation::Applied),
            (Some(false), KillSwitchLastOperation::Released),
        ] {
            let mut status = running(wire);
            status.core_pid = None;
            let stopped = ServiceSample::from_replies(&info, Some(status.clone()));
            assert_eq!(stopped.core(false), KillSwitchCore::ServiceStopped);
            assert_eq!(stopped.last_operation(), expected);
            assert!(!stopped.can_enable(true, KillSwitchTun::Ready, Some(7)));
            status.is_active = false;
            status.core_pid = Some(200);
            let other_owner = ServiceSample::from_replies(&info, Some(status));
            assert_eq!(other_owner.core(false), KillSwitchCore::NoOwnedServiceCore);
            assert_eq!(other_owner.last_operation(), expected);
            assert!(!other_owner.can_enable(true, KillSwitchTun::Ready, Some(7)));
            assert_eq!(other_owner.core(true), KillSwitchCore::SidecarRunning);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn slow_read_only_ipc_does_not_hold_up_exit_through_service_retries() {
        let start = Instant::now();
        let offline = sample_service(true, std::future::pending(), ready(None)).await;
        assert_eq!(offline.service, KillSwitchService::Unavailable);
        assert_eq!(Instant::now() - start, Duration::from_secs(2));
        let slow_version = async {
            tokio::time::sleep(Duration::from_secs(1)).await;
            Some(version(Some(true)))
        };
        let start = Instant::now();
        let denied = sample_service(true, slow_version, std::future::pending()).await;
        assert_eq!(denied.service, KillSwitchService::StatusUnavailable);
        assert_eq!(denied.last_operation(), KillSwitchLastOperation::Unknown);
        assert_eq!(Instant::now() - start, Duration::from_secs(2));
    }

    #[test]
    fn only_the_current_controlling_session_with_a_requested_real_tun_can_enable() {
        let info = version(Some(true));
        let mut status = running(None);
        let owned = ServiceSample::from_replies(&info, Some(status.clone()));
        assert_eq!(owned.core(false), KillSwitchCore::ServiceRunning);
        assert!(owned.can_enable(true, KillSwitchTun::Ready, Some(7)));
        assert!(!owned.can_enable(true, KillSwitchTun::Ready, None));
        assert!(!owned.can_enable(true, KillSwitchTun::Ready, Some(1)));
        assert!(!owned.can_enable(false, KillSwitchTun::Ready, Some(7)));
        assert!(!owned.can_enable(true, KillSwitchTun::AutoRouteRequired, Some(7)));
        status.desired_core_should_be_running = false;
        assert!(!ServiceSample::from_replies(&info, Some(status.clone())).can_enable(
            true,
            KillSwitchTun::Ready,
            Some(7)
        ));
        status.service_state = ServiceLifecycleState::Fatal;
        assert_eq!(
            ServiceSample::from_replies(&info, Some(status)).core(false),
            KillSwitchCore::Unknown
        );
    }

    #[test]
    fn operation_and_preference_mismatches_survive_failed_apply_or_release() {
        use KillSwitchLastOperation::{Applied, Released, Unknown};
        assert!(!needs_recovery(false, false, false, Unknown));
        assert!(!needs_recovery(false, true, false, Unknown));
        assert!(needs_recovery(false, true, true, Applied)); // apply succeeded; preference save failed
        assert!(needs_recovery(true, true, false, Released)); // release succeeded; preference save failed
        assert!(needs_recovery(false, false, true, Released)); // explicit release reply or marker cleanup lost
        assert!(needs_recovery(false, false, true, Unknown));
        assert!(needs_recovery(true, false, true, Applied)); // TUN was disabled, still armed
        assert!(!needs_recovery(true, false, false, Released));
        assert!(!needs_recovery(true, true, true, Applied));
    }

    #[test]
    fn status_and_policy_use_the_same_effective_tun_conditions() {
        let mut config: Mapping =
            serde_yaml_ng::from_str("tun: {enable: true, auto-route: true, device: Abysse}").unwrap();
        assert_eq!(assess_tun(None), (KillSwitchTun::Unknown, None));
        assert_eq!(assess_tun(Some(&Mapping::new())), (KillSwitchTun::Disabled, None));
        assert_eq!(assess_tun(Some(&config)), (KillSwitchTun::Ready, Some("Abysse")));
        for interface in ["", "   ", "bad\0name", &"a".repeat(129)] {
            config["tun"]["device"] = interface.into();
            assert_eq!(assess_tun(Some(&config)), (KillSwitchTun::InterfaceRequired, None));
        }
        config["tun"]["auto-route"] = false.into();
        assert_eq!(assess_tun(Some(&config)), (KillSwitchTun::AutoRouteRequired, None));
        config["tun"]["enable"] = false.into();
        assert_eq!(assess_tun(Some(&config)), (KillSwitchTun::Disabled, None));
    }
}
