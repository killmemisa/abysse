#[derive(Debug, Clone, Copy, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CoreInterruptionSource {
    Sidecar,
    Service,
}

/// A confirmed unexpected process exit observed during this client session.
/// Its id is monotonic within the client process; it does not describe traffic or WFP.
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct CoreInterruptionEvent {
    pub id: String,
    pub source: CoreInterruptionSource,
}

#[cfg(windows)]
pub(super) fn publish(source: CoreInterruptionSource) {
    use crate::core::notify::{
        handle::Handle,
        notification::{FrontendEvent, NotificationSystem},
    };
    static SEQUENCE: parking_lot::Mutex<u64> = parking_lot::Mutex::new(0);

    let Some(app) = crate::APP_HANDLE.get() else { return };
    if Handle::global().is_exiting() {
        return;
    }
    // Different observers must queue events in the same order in which ids are issued.
    let mut sequence = SEQUENCE.lock();
    *sequence += 1;
    let event = CoreInterruptionEvent {
        id: sequence.to_string(),
        source,
    };
    NotificationSystem::send_event(app.clone(), FrontendEvent::CoreInterrupted { event });
    // The main WebView may not exist; the desktop notice does not depend on it.
    crate::core::notify::core_alert_desktop::raise(*sequence);
}

#[cfg(any(windows, test))]
#[derive(Default)]
pub(super) struct ServiceInterruptions {
    baseline: Option<(u64, u32, Option<String>)>,
    announced_before_recovery: bool,
    settle_exit_reason: bool,
}

#[cfg(any(windows, test))]
impl ServiceInterruptions {
    pub(super) fn gap(&mut self) {
        // IPC evidence is discontinuous. A first sample after reconnect is historical.
        *self = Self::default();
    }

    /// A status PID can disappear during replacement. Only the watchdog records the
    /// child.wait() exit reason and increments restart_count after successful recovery.
    pub(super) fn observe(&mut self, status: &clash_verge_service_ipc::ServiceStatusSnapshot) -> u32 {
        let Some(generation) = status
            .active_generation
            .filter(|_| status.is_active && status.desired_core_should_be_running)
        else {
            *self = Self::default();
            return 0;
        };
        let count = status.restart_count;
        let previous = self
            .baseline
            .replace((generation, count, status.last_core_exit_reason.clone()));
        let Some((old_generation, old_count, old_reason)) = previous else {
            self.settle_exit_reason = count != 0;
            return 0;
        };
        if generation != old_generation || count < old_count {
            self.announced_before_recovery = false;
            self.settle_exit_reason = count != 0;
            return 0;
        }
        if count > old_count {
            // The later recovery sample must not report a known exit a second time.
            let already_announced = std::mem::take(&mut self.announced_before_recovery);
            // The service samples the reason before the count. This reply can still
            // contain the previous reason while already including the new recovery.
            self.settle_exit_reason = true;
            let delta = count - old_count;
            // Stable and Alpha watchdogs permit at most 10 restarts in a rolling 600s.
            // The owner monitor polls every 5s. Larger deltas are discontinuities (e.g.
            // sleep or an implausible reply), never a backlog of notifications.
            return if delta <= 10 {
                delta - u32::from(already_announced)
            } else {
                0
            };
        }
        if std::mem::take(&mut self.settle_exit_reason) {
            return 0;
        }
        if status.last_core_exit_reason.is_none() {
            self.announced_before_recovery = false;
            return 0;
        }
        if !self.announced_before_recovery && status.last_core_exit_reason != old_reason {
            self.announced_before_recovery = true;
            return 1;
        }
        0
    }

    pub(super) fn reported_current_outage(&self) -> bool {
        self.announced_before_recovery
    }
}

#[cfg(test)]
mod tests {
    use super::ServiceInterruptions;
    use clash_verge_service_ipc::{ServiceLifecycleState, ServiceStatusSnapshot};

    fn running() -> ServiceStatusSnapshot {
        ServiceStatusSnapshot {
            kill_switch_last_applied: None,
            is_active: true,
            active_generation: Some(7),
            service_state: ServiceLifecycleState::Running,
            core_pid: Some(42),
            core_started_at: Some(11),
            last_core_exit_reason: None,
            restart_count: 0,
            last_recovery_at: None,
            desired_core_should_be_running: true,
            desired_generation: 14,
            desired_updated_at: 10,
        }
    }

    #[test]
    fn fresh_exit_then_watchdog_recovery_reports_one_incident() {
        let mut watch = ServiceInterruptions::default();
        let mut status = running();
        assert_eq!(watch.observe(&status), 0);
        status.core_pid = None;
        status.service_state = ServiceLifecycleState::RecoveringCore;
        assert_eq!(watch.observe(&status), 0);
        status.last_core_exit_reason = Some("Abnormal exit (code: Some(1))".into());
        assert_eq!(watch.observe(&status), 1);
        assert!(watch.reported_current_outage());
        assert_eq!(watch.observe(&status), 0);
        status.service_state = ServiceLifecycleState::Fatal;
        assert_eq!(watch.observe(&status), 0);
        status.service_state = ServiceLifecycleState::Running;
        status.core_pid = Some(43);
        status.restart_count = 1;
        assert_eq!(watch.observe(&status), 0);
        assert!(!watch.reported_current_outage());
        // Another crash with the same exit reason between samples.
        status.restart_count = 2;
        assert_eq!(watch.observe(&status), 1);
        assert_eq!(watch.observe(&status), 0);
    }

    #[test]
    fn historical_failure_reconnect_and_planned_replacement_are_not_evidence() {
        let mut watch = ServiceInterruptions::default();
        let mut status = running();
        status.restart_count = 6;
        status.last_core_exit_reason = Some("old failure".into());
        assert_eq!(watch.observe(&status), 0); // first sample after attaching
        status.core_pid = None;
        status.service_state = ServiceLifecycleState::RecoveringIpc;
        assert_eq!(watch.observe(&status), 0);
        status.service_state = ServiceLifecycleState::Fatal;
        assert_eq!(watch.observe(&status), 0); // historical reason + no PID
        status.active_generation = Some(8);
        status.restart_count = 8;
        assert_eq!(watch.observe(&status), 0);
        status.desired_core_should_be_running = false;
        assert_eq!(watch.observe(&status), 0);
        status = running();
        assert_eq!(watch.observe(&status), 0);
        status.is_active = false;
        status.restart_count = 4;
        assert_eq!(watch.observe(&status), 0);
    }

    #[test]
    fn only_an_observed_new_exit_or_successful_watchdog_relaunch_confirms_interruption() {
        let mut watch = ServiceInterruptions::default();
        let mut status = running();
        assert_eq!(watch.observe(&status), 0);
        // Status fields are sampled separately; the fresh wait result can precede RecoveringCore.
        status.last_core_exit_reason = Some("Normal exit (code: Some(0))".into());
        assert_eq!(watch.observe(&status), 1);
        status.restart_count = 3;
        // Three successful watchdog replacements, one of their exits already announced.
        assert_eq!(watch.observe(&status), 2);
        assert_eq!(watch.observe(&status), 0);
        // The service process was replaced with the same durable owner generation.
        status.restart_count = 0;
        status.last_core_exit_reason = None;
        assert_eq!(watch.observe(&status), 0);
        status.core_pid = None;
        status.service_state = ServiceLifecycleState::RecoveringCore;
        assert_eq!(watch.observe(&status), 0);
    }

    #[test]
    fn mixed_status_followed_by_fresh_reason_cannot_announce_one_crash_twice() {
        let mut watch = ServiceInterruptions::default();
        let mut status = running();
        assert_eq!(watch.observe(&status), 0);
        // A crash and recovery happened between the service's separate field reads.
        status.restart_count = 1;
        assert_eq!(watch.observe(&status), 1);
        status.last_core_exit_reason = Some("new reason".into());
        assert_eq!(watch.observe(&status), 0);
        assert_eq!(watch.observe(&status), 0);
        status.last_core_exit_reason = Some("next crash".into());
        assert_eq!(watch.observe(&status), 1);
    }

    #[test]
    fn no_replay_after_ipc_gap_or_counter_jump_beyond_the_watchdog_budget() {
        let mut watch = ServiceInterruptions::default();
        let mut status = running();
        assert_eq!(watch.observe(&status), 0);
        watch.gap();
        status.restart_count = 4;
        status.last_core_exit_reason = Some("during IPC outage".into());
        assert_eq!(watch.observe(&status), 0);
        status.restart_count += 10;
        assert_eq!(watch.observe(&status), 10);
        status.restart_count += 11;
        assert_eq!(watch.observe(&status), 0);
        status.restart_count = u32::MAX - 1;
        assert_eq!(watch.observe(&status), 0);
        status.restart_count += 1;
        assert_eq!(watch.observe(&status), 1);
    }
}
