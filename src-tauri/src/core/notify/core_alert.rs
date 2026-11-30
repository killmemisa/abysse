//! One presentation per confirmed core interruption: the Abysse card on the desktop, or the system
//! notification when the card cannot be shown. The board only decides; the desktop module acts.

use crate::core::kill_switch_status::{KillSwitchCore, KillSwitchLastOperation, KillSwitchState};
use std::time::{Duration, Instant};

/// A card that has not painted by then gives its incident to the system notification.
pub(crate) const CARD_DEADLINE: Duration = Duration::from_millis(2500);
pub(crate) const CARD_VISIBLE: Duration = Duration::from_secs(25);
/// Windows keeps a toast on screen for about this long; repeats within it join that toast.
pub(crate) const SYSTEM_MERGE: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Desktop {
    /// Lightweight mode has no main WebView, and the card must not start a browser process for itself.
    pub main_webview: bool,
    /// Windows currently lets an application put a notification on screen.
    pub accepts_cards: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Effect {
    CreateCard { incident: u64 },
    RevealCard { incident: u64, repeats: u32 },
    UpdateCard { incident: u64, repeats: u32 },
    DestroyCard,
    SystemNotification { incident: u64, repeats: u32 },
    OpenVpnStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    CardLoading {
        incident: u64,
        repeats: u32,
        deadline: Instant,
    },
    CardShown {
        incident: u64,
        repeats: u32,
        closes_at: Instant,
    },
    SystemSent {
        merge_until: Instant,
    },
}

#[derive(Debug)]
pub(crate) struct Board {
    phase: Phase,
    last_incident: u64,
}

impl Default for Board {
    fn default() -> Self {
        Self {
            phase: Phase::Idle,
            last_incident: 0,
        }
    }
}

impl Board {
    /// Incident ids are issued in order, so an id seen before is a repeated signal of the same exit.
    pub(crate) fn raise(&mut self, incident: u64, desktop: Desktop, now: Instant) -> Vec<Effect> {
        if incident <= self.last_incident {
            return Vec::new();
        }
        self.last_incident = incident;
        let mut effects = self.tick(now);
        match &mut self.phase {
            Phase::CardLoading { repeats, .. } => *repeats += 1,
            Phase::CardShown {
                incident,
                repeats,
                closes_at,
            } => {
                *repeats += 1;
                *closes_at = now + CARD_VISIBLE;
                effects.push(Effect::UpdateCard {
                    incident: *incident,
                    repeats: *repeats,
                });
            }
            Phase::SystemSent { .. } => {}
            Phase::Idle if desktop.main_webview && desktop.accepts_cards => {
                self.phase = Phase::CardLoading {
                    incident,
                    repeats: 1,
                    deadline: now + CARD_DEADLINE,
                };
                effects.push(Effect::CreateCard { incident });
            }
            Phase::Idle => effects.extend(self.hand_to_system(incident, 1, now)),
        }
        effects
    }

    /// Timers can fire late or twice; only a phase whose time has passed changes.
    pub(crate) fn tick(&mut self, now: Instant) -> Vec<Effect> {
        match self.phase {
            Phase::CardLoading {
                incident,
                repeats,
                deadline,
            } if now >= deadline => {
                let mut effects = vec![Effect::DestroyCard];
                effects.extend(self.hand_to_system(incident, repeats, now));
                effects
            }
            Phase::CardShown { closes_at, .. } if now >= closes_at => {
                self.phase = Phase::Idle;
                vec![Effect::DestroyCard]
            }
            Phase::SystemSent { merge_until } if now >= merge_until => {
                self.phase = Phase::Idle;
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    pub(crate) const fn next_deadline(&self) -> Option<Instant> {
        match self.phase {
            Phase::Idle => None,
            Phase::CardLoading { deadline, .. } => Some(deadline),
            Phase::CardShown { closes_at, .. } => Some(closes_at),
            Phase::SystemSent { merge_until } => Some(merge_until),
        }
    }

    /// The card page reports each layout; only the first one of a loading card reveals it.
    pub(crate) fn card_ready(&mut self, incident: u64, now: Instant) -> Vec<Effect> {
        match self.phase {
            Phase::CardLoading {
                incident: loading,
                repeats,
                ..
            } if loading == incident => {
                self.phase = Phase::CardShown {
                    incident,
                    repeats,
                    closes_at: now + CARD_VISIBLE,
                };
                vec![Effect::RevealCard { incident, repeats }]
            }
            // A page that painted after its incident went to the system must not be seen as well.
            Phase::Idle | Phase::SystemSent { .. } => vec![Effect::DestroyCard],
            Phase::CardLoading { .. } | Phase::CardShown { .. } => Vec::new(),
        }
    }

    /// The card window could not be built, or went away without being asked to.
    pub(crate) fn card_lost(&mut self, incident: u64, now: Instant) -> Vec<Effect> {
        match self.phase {
            Phase::CardLoading {
                incident: loading,
                repeats,
                ..
            } if loading == incident => {
                let mut effects = vec![Effect::DestroyCard];
                effects.extend(self.hand_to_system(incident, repeats, now));
                effects
            }
            Phase::CardShown { incident: shown, .. } if shown == incident => {
                self.phase = Phase::Idle;
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    /// A card that is already on screen stays; it has been the one presentation.
    pub(crate) fn main_webview_gone(&mut self, now: Instant) -> Vec<Effect> {
        match self.phase {
            Phase::CardLoading { incident, repeats, .. } => {
                let mut effects = vec![Effect::DestroyCard];
                effects.extend(self.hand_to_system(incident, repeats, now));
                effects
            }
            _ => Vec::new(),
        }
    }

    pub(crate) fn card_closed(&mut self, incident: u64, open: bool) -> Vec<Effect> {
        match self.phase {
            Phase::CardShown { incident: shown, .. } if shown == incident => {
                self.phase = Phase::Idle;
                // The main window comes first: destroying the last window would look like an exit request.
                if open {
                    vec![Effect::OpenVpnStatus, Effect::DestroyCard]
                } else {
                    vec![Effect::DestroyCard]
                }
            }
            _ => Vec::new(),
        }
    }

    /// The application is leaving; an exit that is cancelled later starts from a clean board.
    pub(crate) fn dismiss(&mut self) -> Vec<Effect> {
        match std::mem::replace(&mut self.phase, Phase::Idle) {
            Phase::CardLoading { .. } | Phase::CardShown { .. } => vec![Effect::DestroyCard],
            Phase::Idle | Phase::SystemSent { .. } => Vec::new(),
        }
    }

    fn hand_to_system(&mut self, incident: u64, repeats: u32, now: Instant) -> Vec<Effect> {
        self.phase = Phase::SystemSent {
            merge_until: now + SYSTEM_MERGE,
        };
        vec![Effect::SystemNotification { incident, repeats }]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Protection {
    /// The service acknowledged applying the filters for this owner. Packets are not measured.
    Applied,
    Off,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CoreNow {
    Running,
    Stopped,
    Unknown,
}

/// What a notification may say. Nothing is inferred from a state that could not be read.
pub(crate) const fn assess(state: Option<&KillSwitchState>) -> (Protection, CoreNow) {
    let Some(state) = state else {
        return (Protection::Unknown, CoreNow::Unknown);
    };
    let protection = match state.last_operation {
        KillSwitchLastOperation::Applied => Protection::Applied,
        KillSwitchLastOperation::Released => Protection::Off,
        // Without a saved choice or a recovery marker this owner never asked for protection.
        KillSwitchLastOperation::Unknown if !state.selected && !state.needs_recovery => Protection::Off,
        KillSwitchLastOperation::Unknown => Protection::Unknown,
    };
    let core = match state.core {
        KillSwitchCore::ServiceRunning | KillSwitchCore::SidecarRunning => CoreNow::Running,
        KillSwitchCore::ServiceStopped => CoreNow::Stopped,
        KillSwitchCore::NoOwnedServiceCore | KillSwitchCore::Unknown => CoreNow::Unknown,
    };
    (protection, core)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::interruption::ServiceInterruptions;
    use crate::core::kill_switch_status::{KillSwitchService, KillSwitchTun};
    use clash_verge_service_ipc::{ServiceLifecycleState, ServiceStatusSnapshot};

    const OPEN: Desktop = Desktop {
        main_webview: true,
        accepts_cards: true,
    };
    const LIGHTWEIGHT: Desktop = Desktop {
        main_webview: false,
        accepts_cards: true,
    };
    const QUIET: Desktop = Desktop {
        main_webview: true,
        accepts_cards: false,
    };

    /// A desktop that performs effects the way the real one does and records what a user would see.
    #[derive(Default)]
    struct Screen {
        card_window: Option<u64>,
        card_visible: Option<(u64, u32)>,
        cards_seen: Vec<u64>,
        system_seen: Vec<(u64, u32)>,
        opened: u32,
    }

    impl Screen {
        fn apply(&mut self, effects: Vec<Effect>) {
            for effect in effects {
                match effect {
                    Effect::CreateCard { incident } => self.card_window = Some(incident),
                    Effect::RevealCard { incident, repeats } => {
                        assert_eq!(self.card_window, Some(incident));
                        self.card_visible = Some((incident, repeats));
                        self.cards_seen.push(incident);
                    }
                    Effect::UpdateCard { incident, repeats } => {
                        assert_eq!(self.card_visible.map(|card| card.0), Some(incident));
                        self.card_visible = Some((incident, repeats));
                    }
                    Effect::DestroyCard => {
                        self.card_window = None;
                        self.card_visible = None;
                    }
                    Effect::SystemNotification { incident, repeats } => self.system_seen.push((incident, repeats)),
                    Effect::OpenVpnStatus => self.opened += 1,
                }
            }
        }

        fn presentations(&self) -> usize {
            self.cards_seen.len() + self.system_seen.len()
        }
    }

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

    /// The owner monitor: a service sample becomes zero or more incidents with fresh ids.
    struct Monitor {
        watch: ServiceInterruptions,
        next: u64,
    }

    impl Monitor {
        fn new() -> Self {
            Self {
                watch: ServiceInterruptions::default(),
                next: 0,
            }
        }

        fn sample(&mut self, status: &ServiceStatusSnapshot) -> Vec<u64> {
            (0..self.watch.observe(status))
                .map(|_| {
                    self.next += 1;
                    self.next
                })
                .collect()
        }
    }

    #[test]
    fn a_crash_with_the_window_open_hidden_or_minimized_shows_one_card_that_opens_the_vpn_state() {
        let start = Instant::now();
        let (mut board, mut screen, mut monitor) = (Board::default(), Screen::default(), Monitor::new());
        let mut status = running();
        assert!(monitor.sample(&status).is_empty());
        status.core_pid = None;
        status.service_state = ServiceLifecycleState::RecoveringCore;
        status.last_core_exit_reason = Some("Abnormal exit (code: Some(1))".into());
        let incidents = monitor.sample(&status);
        assert_eq!(incidents, [1]);
        screen.apply(board.raise(1, OPEN, start));
        assert_eq!(screen.presentations(), 0, "nothing is seen before the card has painted");
        screen.apply(board.card_ready(1, start + Duration::from_millis(300)));
        assert_eq!(screen.card_visible, Some((1, 1)));
        // The page reports later layouts, and the bus can deliver the same id again.
        screen.apply(board.card_ready(1, start + Duration::from_millis(900)));
        screen.apply(board.raise(1, OPEN, start + Duration::from_secs(1)));
        // The watchdog relaunch belongs to the exit that was already announced.
        status.core_pid = Some(43);
        status.service_state = ServiceLifecycleState::Running;
        status.restart_count = 1;
        assert!(monitor.sample(&status).is_empty());
        assert_eq!((screen.cards_seen.as_slice(), screen.system_seen.len()), (&[1][..], 0));

        screen.apply(board.card_closed(1, true));
        assert_eq!((screen.opened, screen.card_window), (1, None));
        screen.apply(board.card_closed(1, true));
        assert_eq!(screen.opened, 1);
    }

    #[test]
    fn without_a_main_webview_or_when_windows_asks_for_quiet_the_incident_goes_to_the_system_once() {
        for desktop in [LIGHTWEIGHT, QUIET] {
            let start = Instant::now();
            let (mut board, mut screen) = (Board::default(), Screen::default());
            screen.apply(board.raise(1, desktop, start));
            assert_eq!(screen.system_seen, [(1, 1)]);
            assert_eq!(screen.card_window, None);
            // The main window appears while Windows still shows the toast.
            screen.apply(board.raise(1, OPEN, start + Duration::from_secs(1)));
            screen.apply(board.card_ready(1, start + Duration::from_secs(1)));
            assert_eq!(screen.presentations(), 1);
            assert_eq!(screen.card_visible, None);
        }
    }

    #[test]
    fn a_window_that_disappears_or_a_card_that_never_paints_falls_back_without_a_second_presentation() {
        let start = Instant::now();
        // Lightweight mode destroys the main window while the card is still loading.
        let (mut board, mut screen) = (Board::default(), Screen::default());
        screen.apply(board.raise(1, OPEN, start));
        screen.apply(board.main_webview_gone(start + Duration::from_millis(100)));
        assert_eq!(
            (screen.system_seen.as_slice(), screen.card_window),
            (&[(1, 1)][..], None)
        );
        screen.apply(board.card_ready(1, start + Duration::from_millis(200)));
        screen.apply(board.tick(start + CARD_DEADLINE));
        assert_eq!(screen.presentations(), 1);

        // The page never reports; a late report after the deadline is not shown.
        let (mut board, mut screen) = (Board::default(), Screen::default());
        screen.apply(board.raise(1, OPEN, start));
        assert_eq!(board.next_deadline(), Some(start + CARD_DEADLINE));
        screen.apply(board.tick(start + CARD_DEADLINE - Duration::from_millis(1)));
        assert_eq!(screen.presentations(), 0);
        screen.apply(board.tick(start + CARD_DEADLINE));
        screen.apply(board.tick(start + CARD_DEADLINE));
        screen.apply(board.card_ready(1, start + CARD_DEADLINE + Duration::from_millis(50)));
        assert_eq!(
            (screen.system_seen.as_slice(), screen.card_visible),
            (&[(1, 1)][..], None)
        );

        // The window cannot be built at all.
        let (mut board, mut screen) = (Board::default(), Screen::default());
        screen.apply(board.raise(1, OPEN, start));
        screen.apply(board.card_lost(1, start));
        screen.apply(board.card_lost(1, start));
        assert_eq!(screen.system_seen, [(1, 1)]);

        // A card that is already on screen survives the main window and stays the only presentation.
        let (mut board, mut screen) = (Board::default(), Screen::default());
        screen.apply(board.raise(1, OPEN, start));
        screen.apply(board.card_ready(1, start));
        screen.apply(board.main_webview_gone(start + Duration::from_secs(1)));
        assert_eq!((screen.card_visible, screen.system_seen.len()), (Some((1, 1)), 0));
        screen.apply(board.tick(start + CARD_VISIBLE));
        assert_eq!((screen.card_window, screen.presentations()), (None, 1));
    }

    #[test]
    fn repeated_exits_join_the_presentation_that_is_still_on_screen() {
        let start = Instant::now();
        let (mut board, mut screen, mut monitor) = (Board::default(), Screen::default(), Monitor::new());
        let mut status = running();
        assert!(monitor.sample(&status).is_empty());
        // Three watchdog relaunches between two samples.
        status.restart_count = 3;
        let incidents = monitor.sample(&status);
        assert_eq!(incidents, [1, 2, 3]);
        for incident in incidents {
            screen.apply(board.raise(incident, OPEN, start));
        }
        screen.apply(board.card_ready(1, start + Duration::from_millis(200)));
        assert_eq!(
            (screen.card_visible, screen.cards_seen.as_slice()),
            (Some((1, 3)), &[1][..])
        );
        // A later exit updates the same card and keeps it for a full period.
        let later = start + Duration::from_secs(20);
        screen.apply(board.raise(4, OPEN, later));
        assert_eq!(screen.card_visible, Some((1, 4)));
        screen.apply(board.tick(start + CARD_VISIBLE + Duration::from_secs(1)));
        assert_eq!(screen.card_visible, Some((1, 4)));
        screen.apply(board.tick(later + CARD_VISIBLE));
        assert_eq!(screen.card_window, None);
        // After the card closed, the next exit is a presentation of its own.
        screen.apply(board.raise(5, LIGHTWEIGHT, later + CARD_VISIBLE + Duration::from_secs(5)));
        assert_eq!(screen.system_seen, [(5, 1)]);
        screen.apply(board.raise(6, LIGHTWEIGHT, later + CARD_VISIBLE + Duration::from_secs(6)));
        assert_eq!(screen.system_seen, [(5, 1)]);
        screen.apply(board.raise(
            7,
            LIGHTWEIGHT,
            later + CARD_VISIBLE + Duration::from_secs(5) + SYSTEM_MERGE,
        ));
        assert_eq!(screen.system_seen, [(5, 1), (7, 1)]);
        assert_eq!(screen.presentations(), 3);
    }

    #[test]
    fn a_planned_restart_a_server_change_or_one_lost_ipc_sample_raises_nothing() {
        let (mut board, mut screen, mut monitor) = (Board::default(), Screen::default(), Monitor::new());
        let now = Instant::now();
        let mut feed = |monitor: &mut Monitor, status: &ServiceStatusSnapshot| {
            for incident in monitor.sample(status) {
                screen.apply(board.raise(incident, OPEN, now));
            }
        };
        let mut status = running();
        feed(&mut monitor, &status);
        // The user restarts the core or changes the profile: a new owner generation.
        status.core_pid = None;
        status.service_state = ServiceLifecycleState::RecoveringCore;
        status.desired_core_should_be_running = false;
        feed(&mut monitor, &status);
        status = running();
        status.active_generation = Some(8);
        status.core_pid = Some(77);
        status.last_core_exit_reason = Some("Normal exit (code: Some(0))".into());
        feed(&mut monitor, &status);
        // Changing the server inside a group does not touch the process at all.
        feed(&mut monitor, &status);
        // One sample is lost; the first reply after it is history, whatever it says.
        monitor.watch.gap();
        status.restart_count = 2;
        status.last_core_exit_reason = Some("exit while the client could not see it".into());
        feed(&mut monitor, &status);
        feed(&mut monitor, &status);
        assert_eq!(screen.presentations(), 0);
        assert_eq!(screen.card_window, None);
    }

    #[test]
    fn a_closing_application_removes_its_card_and_a_cancelled_exit_starts_clean() {
        let start = Instant::now();
        let (mut board, mut screen) = (Board::default(), Screen::default());
        screen.apply(board.raise(1, OPEN, start));
        screen.apply(board.card_ready(1, start));
        screen.apply(board.dismiss());
        assert_eq!(screen.card_window, None);
        assert!(board.dismiss().is_empty());
        screen.apply(board.card_closed(1, true));
        assert_eq!(screen.opened, 0);
        screen.apply(board.raise(2, LIGHTWEIGHT, start + Duration::from_secs(1)));
        assert_eq!(
            (screen.cards_seen.as_slice(), screen.system_seen.as_slice()),
            (&[1][..], &[(2, 1)][..])
        );
    }

    fn state(last: KillSwitchLastOperation, selected: bool, recovery: bool, core: KillSwitchCore) -> KillSwitchState {
        KillSwitchState {
            sequence: 1,
            selected,
            tun_requested: selected,
            can_enable: false,
            tun: KillSwitchTun::Unknown,
            service: KillSwitchService::Compatible,
            core,
            last_operation: last,
            needs_recovery: recovery,
        }
    }

    #[test]
    fn a_notification_only_claims_what_the_service_acknowledged() {
        use KillSwitchCore::{NoOwnedServiceCore, ServiceRunning, ServiceStopped, SidecarRunning};
        use KillSwitchLastOperation::{Applied, Released, Unknown};
        assert_eq!(assess(None), (Protection::Unknown, CoreNow::Unknown));
        assert_eq!(
            assess(Some(&state(Applied, true, false, ServiceStopped))),
            (Protection::Applied, CoreNow::Stopped)
        );
        // Still armed although the preference could not be saved.
        assert_eq!(
            assess(Some(&state(Applied, false, true, ServiceRunning))),
            (Protection::Applied, CoreNow::Running)
        );
        assert_eq!(
            assess(Some(&state(Released, true, true, SidecarRunning))),
            (Protection::Off, CoreNow::Running)
        );
        // Never chosen and nothing outstanding: protection is off even when the service is silent.
        assert_eq!(
            assess(Some(&state(Unknown, false, false, KillSwitchCore::Unknown))),
            (Protection::Off, CoreNow::Unknown)
        );
        // Chosen, or an unresolved obligation, with no acknowledgement to rely on.
        assert_eq!(
            assess(Some(&state(Unknown, true, true, NoOwnedServiceCore))),
            (Protection::Unknown, CoreNow::Unknown)
        );
        assert_eq!(
            assess(Some(&state(Unknown, false, true, ServiceStopped))),
            (Protection::Unknown, CoreNow::Stopped)
        );
    }
}
