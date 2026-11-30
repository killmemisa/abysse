//! When the connection came up: the core running with the tunnel or the system proxy on.
//!
//! Home counts its session timer from this moment, so the count is right however late the
//! window first opens: a silent start keeps it closed while the connection already runs.

use crate::{
    config::Config,
    core::{manager::RunningMode, runstate::RUN_STATE},
};
use chrono::{DateTime, Utc};
use parking_lot::Mutex;

static SINCE: Mutex<Option<DateTime<Utc>>> = Mutex::new(None);

/// The moment the connection came up, while it is up.
pub fn since() -> Option<DateTime<Utc>> {
    *SINCE.lock()
}

/// Re-reads whether the connection is up and starts or ends the clock on a change.
///
/// Runs on every Run State transition and after a patch that switches the tunnel or the
/// system proxy, so the start is taken when it happens rather than when Home first asks.
pub async fn refresh() {
    let state = RUN_STATE.state();
    let running = !matches!(state.mode, RunningMode::NotRunning);
    let verge = Config::verge().await.latest_arc();
    // As the tray reads it: a tunnel the service cannot carry carries nothing.
    let tunnel = verge.enable_tun_mode.unwrap_or(false) && state.tun_capable();
    let up = running && (tunnel || verge.enable_system_proxy.unwrap_or(false));
    observe(&SINCE, up, Utc::now());
}

fn observe(clock: &Mutex<Option<DateTime<Utc>>>, up: bool, now: DateTime<Utc>) {
    let mut since = clock.lock();
    match (up, *since) {
        (true, None) => *since = Some(now),
        (false, Some(_)) => *since = None,
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone as _;

    #[test]
    fn the_clock_keeps_the_start_while_up_and_starts_anew_after_a_drop() {
        let clock = Mutex::new(None);
        let at = |minute: u32| Utc.with_ymd_and_hms(2026, 11, 19, 10, minute, 0).unwrap();
        observe(&clock, false, at(0));
        assert_eq!(*clock.lock(), None);
        observe(&clock, true, at(1));
        observe(&clock, true, at(30));
        assert_eq!(*clock.lock(), Some(at(1)), "a later look keeps the start");
        observe(&clock, false, at(31));
        assert_eq!(*clock.lock(), None);
        observe(&clock, true, at(32));
        assert_eq!(*clock.lock(), Some(at(32)), "after a drop the connection starts anew");
    }
}
