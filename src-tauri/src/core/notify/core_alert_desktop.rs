//! Windows side of the core interruption notice: the card window, the system notification, and the
//! checks that keep the card from overriding the user's notification settings.

use super::core_alert::{Board, CoreNow, Desktop, Effect, Protection, assess};
use crate::{
    config::Config,
    core::{handle::Handle, kill_switch_status, lightweight},
    process::AsyncHandler,
    utils::{
        resolve::window as main_window,
        window_manager::{WindowManager, WindowOperationResult, WindowState},
    },
};
use clash_verge_logging::{Type, logging};
use std::{
    collections::VecDeque,
    sync::{
        LazyLock,
        atomic::{AtomicI32, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Manager as _, WebviewUrl, WebviewWindow, WebviewWindowBuilder, utils::config::Color};
use tauri_plugin_notification::NotificationExt as _;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

const CARD_LABEL: &str = "core-alert";
const CARD_PAGE: &str = "alert.html";
const CARD_WIDTH: f64 = 372.0;
/// Until the page reports the height of its text.
const CARD_HEIGHT: f64 = 108.0;
const CARD_MAX_HEIGHT: f64 = 260.0;
const CARD_MARGIN: f64 = 16.0;
const CARD_BACKGROUND: Color = Color(13, 11, 20, 255);
const VPN_STATUS_PAGE: &str = "/";
/// The service read has its own two-second budget; the locks before it have none.
const ASSESSMENT_TIMEOUT: Duration = Duration::from_secs(4);
const ASSESSMENT_INTERVAL: Duration = Duration::from_secs(3);
const DESTROY_RETRY: Duration = Duration::from_millis(500);
const SHOW_RETRY: Duration = Duration::from_millis(700);
/// Never zero, so an incident toast cannot be confused with "none shown yet".
const SYSTEM_ID_BASE: i32 = 0x4142_0000;

/// The plugin reports taps on every notification of the application; only this one opens the VPN state.
static LAST_SYSTEM_ID: AtomicI32 = AtomicI32::new(0);

enum Signal {
    Raised(u64),
    CardReady {
        incident: u64,
        height: f64,
    },
    CardClosed {
        incident: u64,
        open: bool,
    },
    CardLost(u64),
    MainWebviewGone,
    Assessed {
        incident: u64,
        protection: Protection,
        core: CoreNow,
    },
    SystemTapped,
}

static SIGNALS: LazyLock<UnboundedSender<Signal>> = LazyLock::new(|| {
    let (sender, receiver) = unbounded_channel();
    AsyncHandler::spawn(move || Presenter::default().run(receiver));
    sender
});

fn send(signal: Signal) {
    // The receiver lives as long as the process.
    let _ = SIGNALS.send(signal);
}

/// Callers may hold the core lifecycle lock; nothing here waits.
pub(crate) fn raise(incident: u64) {
    send(Signal::Raised(incident));
}

pub(crate) fn main_webview_gone() {
    send(Signal::MainWebviewGone);
}

pub(crate) fn card_ready(window: &WebviewWindow, incident: &str, height: f64) {
    if let Some(incident) = card_incident(window, incident) {
        send(Signal::CardReady { incident, height });
    }
}

pub(crate) fn card_closed(window: &WebviewWindow, incident: &str, open: bool) {
    if let Some(incident) = card_incident(window, incident) {
        send(Signal::CardClosed { incident, open });
    }
}

fn card_incident(window: &WebviewWindow, incident: &str) -> Option<u64> {
    (window.label() == CARD_LABEL).then(|| incident.parse().ok()).flatten()
}

/// What the presenter remembers about the card the board decided on.
struct Card {
    incident: u64,
    at_ms: i64,
    repeats: u32,
    protection: Protection,
    core: CoreNow,
    height: f64,
    shown: bool,
    assessing: bool,
    next_assessment: Option<Instant>,
}

impl Card {
    fn new(incident: u64) -> Self {
        Self {
            incident,
            at_ms: chrono::Utc::now().timestamp_millis(),
            repeats: 1,
            protection: Protection::Unknown,
            core: CoreNow::Unknown,
            height: CARD_HEIGHT,
            shown: false,
            assessing: false,
            next_assessment: None,
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct CardView {
    incident: String,
    title: String,
    lines: Vec<String>,
    repeats: u32,
    at: i64,
    language: Option<String>,
    hue: Option<f64>,
    lightness: Option<f64>,
    open: String,
    close: String,
}

fn lines(protection: Protection, core: CoreNow) -> Vec<String> {
    let protection = match protection {
        Protection::Applied => "notifications.coreInterrupted.protectionApplied",
        Protection::Off => "notifications.coreInterrupted.protectionOff",
        Protection::Unknown => "notifications.coreInterrupted.protectionUnknown",
    };
    let core = match core {
        CoreNow::Running => Some("notifications.coreInterrupted.coreRunning"),
        CoreNow::Stopped => Some("notifications.coreInterrupted.coreStopped"),
        CoreNow::Unknown => None,
    };
    std::iter::once(protection)
        .chain(core)
        .map(|key| clash_verge_i18n::t!(key).into_owned())
        .collect()
}

async fn card_view(card: &Card) -> Option<String> {
    let verge = Config::verge().await.data_arc();
    let view = CardView {
        incident: card.incident.to_string(),
        title: clash_verge_i18n::t!("notifications.coreInterrupted.title").into_owned(),
        lines: lines(card.protection, card.core),
        repeats: card.repeats,
        at: card.at_ms,
        language: verge.language.as_ref().map(ToString::to_string),
        hue: verge.abysse_theme_hue,
        lightness: verge.abysse_theme_lightness,
        open: clash_verge_i18n::t!("notifications.coreInterrupted.open").into_owned(),
        close: clash_verge_i18n::t!("notifications.coreInterrupted.close").into_owned(),
    };
    serde_json::to_string(&view).ok()
}

/// Owns the board. Every signal passes through one task, in the order incidents were issued.
#[derive(Default)]
struct Presenter {
    board: Board,
    card: Option<Card>,
    destroy_retry: Option<Instant>,
}

impl Presenter {
    async fn run(mut self, mut signals: UnboundedReceiver<Signal>) {
        listen_for_taps();
        loop {
            let effects = match self.next_wake() {
                Some(at) => tokio::select! {
                    signal = signals.recv() => match signal {
                        Some(signal) => self.on_signal(signal).await,
                        None => return,
                    },
                    () = tokio::time::sleep_until(at.into()) => self.on_timer(),
                },
                None => match signals.recv().await {
                    Some(signal) => self.on_signal(signal).await,
                    None => return,
                },
            };
            self.perform(effects).await;
            self.keep_assessing();
        }
    }

    fn next_wake(&self) -> Option<Instant> {
        [
            self.board.next_deadline(),
            self.card.as_ref().and_then(|card| card.next_assessment),
            self.destroy_retry,
        ]
        .into_iter()
        .flatten()
        .min()
    }

    fn on_timer(&mut self) -> Vec<Effect> {
        let now = Instant::now();
        let mut effects = if Handle::global().is_exiting() {
            self.board.dismiss()
        } else {
            self.board.tick(now)
        };
        if self.destroy_retry.is_some_and(|at| now >= at) {
            self.destroy_retry = None;
            effects.push(Effect::DestroyCard);
        }
        effects
    }

    async fn on_signal(&mut self, signal: Signal) -> Vec<Effect> {
        if Handle::global().is_exiting() {
            return self.board.dismiss();
        }
        let now = Instant::now();
        match signal {
            Signal::Raised(incident) => self.board.raise(incident, observe_desktop(), now),
            Signal::CardReady { incident, height } => {
                if let Some(card) = self.card.as_mut().filter(|card| card.incident == incident) {
                    card.height = height.clamp(CARD_HEIGHT, CARD_MAX_HEIGHT);
                    if card.shown {
                        place_card(card.height);
                    }
                }
                self.board.card_ready(incident, now)
            }
            Signal::CardClosed { incident, open } => self.board.card_closed(incident, open),
            Signal::CardLost(incident) => self.board.card_lost(incident, now),
            Signal::MainWebviewGone => self.board.main_webview_gone(now),
            Signal::Assessed {
                incident,
                protection,
                core,
            } => {
                self.assessed(incident, protection, core).await;
                Vec::new()
            }
            Signal::SystemTapped => vec![Effect::OpenVpnStatus],
        }
    }

    async fn assessed(&mut self, incident: u64, protection: Protection, core: CoreNow) {
        let Some(card) = self.card.as_mut().filter(|card| card.incident == incident) else {
            return;
        };
        card.assessing = false;
        if (card.protection, card.core) != (protection, core) {
            (card.protection, card.core) = (protection, core);
            if card.shown {
                update_card(card).await;
            }
        }
    }

    async fn perform(&mut self, effects: Vec<Effect>) {
        let mut effects = VecDeque::from(effects);
        while let Some(effect) = effects.pop_front() {
            match effect {
                Effect::CreateCard { incident } => {
                    let mut card = Card::new(incident);
                    if let Err(error) = create_card(&card).await {
                        logging!(warn, Type::Window, "Core interruption card unavailable: {error}");
                        effects.extend(self.board.card_lost(incident, Instant::now()));
                    } else {
                        card.assessing = true;
                        assess_later(incident);
                    }
                    self.card = Some(card);
                }
                Effect::RevealCard { incident, repeats } => self.reveal(incident, repeats).await,
                Effect::UpdateCard { incident, repeats } => {
                    if let Some(card) = self.card.as_mut().filter(|card| card.incident == incident) {
                        card.repeats = repeats;
                        update_card(card).await;
                    }
                }
                Effect::DestroyCard => {
                    self.card = None;
                    self.destroy_retry = (!destroy_card()).then(|| Instant::now() + DESTROY_RETRY);
                }
                Effect::SystemNotification { incident, repeats } => notify_system(incident, repeats),
                Effect::OpenVpnStatus => open_vpn_status().await,
            }
        }
    }

    async fn reveal(&mut self, incident: u64, repeats: u32) {
        let Some(card) = self.card.as_mut().filter(|card| card.incident == incident) else {
            return;
        };
        card.repeats = repeats;
        card.shown = true;
        card.next_assessment = Some(Instant::now() + ASSESSMENT_INTERVAL);
        // The page may have loaded before the first assessment arrived.
        update_card(card).await;
        place_card(card.height);
        reveal_card();
    }

    /// The card stays truthful while it is on screen: the core may come back, the service may answer.
    fn keep_assessing(&mut self) {
        let now = Instant::now();
        if let Some(card) = self.card.as_mut()
            && card.shown
            && !card.assessing
            && card.next_assessment.is_some_and(|at| now >= at)
        {
            card.assessing = true;
            card.next_assessment = Some(now + ASSESSMENT_INTERVAL);
            assess_later(card.incident);
        }
    }
}

fn observe_desktop() -> Desktop {
    let app = Handle::app_handle();
    Desktop {
        main_webview: app.get_webview_window("main").is_some(),
        accepts_cards: windows_state::accepts_cards(&app.config().identifier),
    }
}

async fn read_assessment() -> (Protection, CoreNow) {
    let state = tokio::time::timeout(ASSESSMENT_TIMEOUT, kill_switch_status::snapshot())
        .await
        .ok();
    assess(state.as_ref())
}

fn assess_later(incident: u64) {
    AsyncHandler::spawn(move || async move {
        let (protection, core) = read_assessment().await;
        send(Signal::Assessed {
            incident,
            protection,
            core,
        });
    });
}

async fn create_card(card: &Card) -> Result<(), String> {
    let app = Handle::app_handle();
    if let Some(stale) = app.get_webview_window(CARD_LABEL) {
        let _ = stale.destroy();
        for _ in 0..10 {
            if app.get_webview_window(CARD_LABEL).is_none() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    let view = card_view(card).await.ok_or("the card content could not be encoded")?;
    let incident = card.incident;
    let window = WebviewWindowBuilder::new(app, CARD_LABEL, WebviewUrl::App(CARD_PAGE.into()))
        .title("Abysse")
        .inner_size(CARD_WIDTH, CARD_HEIGHT)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .background_color(CARD_BACKGROUND)
        .general_autofill_enabled(false)
        .initialization_script(format!("window.__ABYSSE_CORE_ALERT__={view};"))
        .build()
        .map_err(|error| error.to_string())?;
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            send(Signal::CardLost(incident));
        }
    });
    Ok(())
}

async fn update_card(card: &Card) {
    let Some(window) = Handle::app_handle().get_webview_window(CARD_LABEL) else {
        return;
    };
    if let Some(view) = card_view(card).await {
        let _ = window.eval(format!(
            "window.__abysseCoreAlert&&window.__abysseCoreAlert.update({view})"
        ));
    }
}

/// Bottom right of the primary work area; a taller card grows upwards.
fn place_card(height: f64) {
    let Some(window) = Handle::app_handle().get_webview_window(CARD_LABEL) else {
        return;
    };
    let Ok(Some(monitor)) = window.primary_monitor() else {
        return;
    };
    let (scale, area) = (monitor.scale_factor(), monitor.work_area());
    let size = tauri::PhysicalSize::new((CARD_WIDTH * scale).round() as u32, (height * scale).round() as u32);
    let margin = (CARD_MARGIN * scale).round() as i32;
    let position = tauri::PhysicalPosition::new(
        area.position.x + area.size.width as i32 - size.width as i32 - margin,
        area.position.y + area.size.height as i32 - size.height as i32 - margin,
    );
    let _ = window.set_size(size);
    let _ = window.set_position(position);
}

fn reveal_card() {
    let Some(window) = Handle::app_handle().get_webview_window(CARD_LABEL) else {
        return;
    };
    // `WebviewWindow::show` activates the window; the card must leave the foreground alone.
    let shown = window.hwnd().and_then(|hwnd| {
        let hwnd = hwnd.0 as usize;
        window.run_on_main_thread(move || windows_state::show_without_activating(hwnd))
    });
    if let Err(error) = shown {
        logging!(warn, Type::Window, "Core interruption card could not be shown: {error}");
    }
}

/// False while destroying the card would leave no window during the main window's creation,
/// which the application treats as a request to quit.
fn destroy_card() -> bool {
    let Some(window) = Handle::app_handle().get_webview_window(CARD_LABEL) else {
        return true;
    };
    if WindowManager::get_main_window().is_some()
        || lightweight::is_in_lightweight_mode()
        || Handle::global().is_exiting()
    {
        let _ = window.destroy();
        true
    } else {
        let _ = window.hide();
        false
    }
}

fn listen_for_taps() {
    let listening = Handle::app_handle().notification().on_action(|performed| {
        let ours = performed
            .notification()
            .is_some_and(|notification| notification.id() == LAST_SYSTEM_ID.load(Ordering::Acquire));
        if ours && performed.action_id() == "tap" {
            send(Signal::SystemTapped);
        }
    });
    if let Err(error) = listening {
        logging!(warn, Type::System, "Notification clicks are not reported: {error}");
    }
}

/// Windows applies the user's rules to it: quiet hours, the notification centre, per-app switches.
fn notify_system(incident: u64, repeats: u32) {
    AsyncHandler::spawn(move || async move {
        let (protection, core) = read_assessment().await;
        if Handle::global().is_exiting() {
            return;
        }
        let mut title = clash_verge_i18n::t!("notifications.coreInterrupted.title").into_owned();
        if repeats > 1 {
            title = format!("{title} (\u{d7}{repeats})");
        }
        let id = SYSTEM_ID_BASE | (incident & 0xFFFF) as i32;
        LAST_SYSTEM_ID.store(id, Ordering::Release);
        let shown = Handle::app_handle()
            .notification()
            .builder()
            .id(id)
            .title(title)
            .body(lines(protection, core).join(" "))
            .show();
        if let Err(error) = shown {
            logging!(warn, Type::System, "Core interruption notification failed: {error}");
        }
    });
}

async fn open_vpn_status() {
    main_window::open_next_window_at(VPN_STATUS_PAGE);
    if !lightweight::exit_lightweight_mode().await
        && WindowManager::show_main_window().await == WindowOperationResult::NoAction
        && WindowManager::get_main_window_state() != WindowState::VisibleFocused
    {
        // Window operations are rate limited; a click on the notice must still open the window.
        tokio::time::sleep(SHOW_RETRY).await;
        let _ = WindowManager::show_main_window().await;
    }
    // A window that already had a page kept its route.
    if main_window::take_next_start_page().is_some() {
        Handle::show_vpn_status();
    }
}

mod windows_state {
    use std::ffi::c_void;
    use windows::{
        UI::Notifications::{NotificationSetting, ToastNotificationManager},
        Win32::{
            Foundation::HWND,
            UI::{
                Shell::{QUNS_ACCEPTS_NOTIFICATIONS, QUNS_APP, SHQueryUserNotificationState},
                WindowsAndMessaging::{SW_SHOWNOACTIVATE, ShowWindow},
            },
        },
        core::HSTRING,
    };

    /// "Do not disturb" has no documented query; Windows publishes its profile under this state name.
    const QUIET_HOURS_PROFILE: u64 = 0x0D83_063E_A3BF_1C75;

    #[link(name = "ntdll", kind = "raw-dylib")]
    unsafe extern "system" {
        fn NtQueryWnfStateData(
            state_name: *const u64,
            type_id: *const c_void,
            explicit_scope: *const c_void,
            change_stamp: *mut u32,
            buffer: *mut c_void,
            buffer_size: *mut u32,
        ) -> i32;
    }

    /// Whether Windows would put a notification of this application on screen right now.
    /// A state that cannot be read is not a request for quiet.
    pub(super) fn accepts_cards(app_id: &str) -> bool {
        shell_accepts() && !do_not_disturb() && !toasts_disabled(app_id)
    }

    /// False in presentation mode, behind a full-screen application, on a locked session, in quiet time.
    fn shell_accepts() -> bool {
        // SAFETY: the call takes no arguments and only reads the session state.
        unsafe { SHQueryUserNotificationState() }
            .map_or(true, |state| state == QUNS_ACCEPTS_NOTIFICATIONS || state == QUNS_APP)
    }

    fn do_not_disturb() -> bool {
        let (mut stamp, mut profile, mut size) = (0_u32, 0_u32, size_of::<u32>() as u32);
        // SAFETY: every pointer refers to a live local, and `size` is the size of `profile`.
        let status = unsafe {
            NtQueryWnfStateData(
                &QUIET_HOURS_PROFILE,
                std::ptr::null(),
                std::ptr::null(),
                &mut stamp,
                (&raw mut profile).cast(),
                &mut size,
            )
        };
        status >= 0 && profile != 0
    }

    /// Notifications switched off for the user, for this application, or by policy.
    fn toasts_disabled(app_id: &str) -> bool {
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))
            .and_then(|notifier| notifier.Setting())
            .is_ok_and(|setting| setting != NotificationSetting::Enabled)
    }

    pub(super) fn show_without_activating(hwnd: usize) {
        // SAFETY: called on the thread that owns the window, with the handle Tauri just returned.
        let _ = unsafe { ShowWindow(HWND(hwnd as *mut c_void), SW_SHOWNOACTIVATE) };
    }

    #[cfg(test)]
    mod tests {
        // An access violation in the undocumented call would take the application down at the
        // moment it has to report a failure, so its binding is exercised once here.
        #[test]
        fn the_notification_state_can_be_read_on_this_windows() {
            let _ = super::do_not_disturb();
            let _ = super::shell_accepts();
            let _ = super::toasts_disabled("local.abysse.desktop.test");
        }
    }
}
