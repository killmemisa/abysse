//! What the window shows, as a function of its state and the clock. The layout is in logical pixels of a
//! 960 x 600 window, laid out like the app's home screen: the content stands in a column on the left and
//! the app's planet fills the right (see `planet.rs`).

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use crate::anim::{bounce, clamp01, ease_in, ease_in_out, lerp, ramp, smoothstep, tween, Follow};
use crate::gfx::{self, Cmd, Color, IRect, Item, Rect};
use crate::i18n::{fill, product, tr};
use crate::text::{Assets, Font, Icon, Style, Wrap};

pub const WINDOW_W: f32 = 960.0;
pub const WINDOW_H: f32 = 600.0;
const NOT_YET: f64 = f64::INFINITY;
/// The share of the line an update gives to everything before its service step.
const UPDATE_FILES_SHARE: f32 = 0.5;
/// The service step reports nothing: the line creeps toward this point, slowing with this time constant (s).
const SERVICE_END: f32 = 0.97;
const SERVICE_TAU: f64 = 10.0;

/// What NSIS reads with its query message.
pub const NSIS_IDLE: u32 = 1;
pub const NSIS_SUBMIT: u32 = 2;
pub const NSIS_CLOSED: u32 = 3;
pub const NSIS_OPEN: u32 = 4;
pub const NSIS_FINISHED: u32 = 5;

/// Whether closing the window can still stop the installation. Both sides change it atomically: the user's
/// "stop" and NSIS's "the files are being replaced" cannot both win.
pub const GATE_OPEN: u32 = 0;
pub const GATE_REQUESTED: u32 = 1;
pub const GATE_SHUT: u32 = 2;

/// Steps NSIS reports.
pub const STAGE_WEBVIEW_PRESENT: u32 = 1;
pub const STAGE_WEBVIEW_INSTALLING: u32 = 2;
pub const STAGE_WEBVIEW_INSTALLED: u32 = 3;
pub const STAGE_EXTRACT: u32 = 4;
pub const STAGE_PREWARM: u32 = 5;
pub const STAGE_CANCELLING: u32 = 6;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
#[repr(u32)]
pub enum Elem {
    None = 0,
    Primary = 1,
    Folder = 2,
    Toggle = 3,
    Minimize = 4,
    Close = 5,
    Secondary = 6,
    Link = 7,
    DialogStay = 8,
    DialogLeave = 9,
}

const ELEM_COUNT: usize = 10;

impl Elem {
    pub const ALL: [Elem; 9] =
        [Elem::Primary, Elem::Folder, Elem::Toggle, Elem::Secondary, Elem::Link, Elem::DialogStay, Elem::DialogLeave, Elem::Minimize, Elem::Close];
    pub fn from_u32(v: u32) -> Elem {
        match v {
            1 => Elem::Primary,
            2 => Elem::Folder,
            3 => Elem::Toggle,
            4 => Elem::Minimize,
            5 => Elem::Close,
            6 => Elem::Secondary,
            7 => Elem::Link,
            8 => Elem::DialogStay,
            9 => Elem::DialogLeave,
            _ => Elem::None,
        }
    }
    /// Whether the cursor turns into a hand over it. The window's own buttons stay an arrow.
    pub fn is_action(self) -> bool {
        !matches!(self, Elem::None | Elem::Minimize | Elem::Close)
    }
}

/// An element the mouse, the keyboard and the screen reader can reach.
#[derive(Clone, PartialEq, Debug)]
pub struct Control {
    pub elem: Elem,
    /// Device pixels.
    pub rect: IRect,
    pub name: String,
    pub checked: Option<bool>,
    pub default: bool,
}

/// Requests to the window's thread, which alone may touch windows.
#[derive(Clone, Debug, PartialEq)]
pub enum Effect {
    PickFolder(String),
    Minimize,
    Hide,
    OpenUrl(String),
    SyncControls,
    Status(String, i32),
    Attention,
    Quit,
}

/// State shared with the window's thread and with NSIS's messages.
pub struct Shared {
    pub nsis_state: AtomicU32,
    pub gate: AtomicU32,
    pub desktop: AtomicBool,
    pub folder: Mutex<String>,
    pub controls: Mutex<Vec<Control>>,
    pub effects: Mutex<Vec<Effect>>,
}

impl Shared {
    pub fn new(folder: &str, desktop: bool) -> Self {
        Shared {
            nsis_state: AtomicU32::new(NSIS_IDLE),
            gate: AtomicU32::new(GATE_OPEN),
            desktop: AtomicBool::new(desktop),
            folder: Mutex::new(folder.to_string()),
            controls: Mutex::new(Vec::new()),
            effects: Mutex::new(Vec::new()),
        }
    }

    /// The user's "stop". False when it is too late for that.
    fn request_stop(&self) -> bool {
        self.gate.compare_exchange(GATE_OPEN, GATE_REQUESTED, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }

    /// NSIS's "from here on this has to run through". A request made before still stands.
    pub fn shut_gate(&self) {
        let _ = self.gate.compare_exchange(GATE_OPEN, GATE_SHUT, Ordering::SeqCst, Ordering::SeqCst);
    }

    pub fn stop_requested(&self) -> bool {
        self.gate.load(Ordering::SeqCst) == GATE_REQUESTED
    }
}

#[derive(Clone, Debug)]
pub enum Event {
    Hot(Elem),
    Down(Elem),
    Up,
    Click(Elem),
    Enter,
    Escape,
    CloseRequest,
    Focus(Elem),
    KeyboardMode(bool),
    FolderPicked(String),
    FolderDialog(bool),
    Scale(f32),
    Minimized(bool),
    Reduced(bool),
    Fresh(bool),
    Begin,
    FolderError(String),
    Stage(u32, u32),
    Progress(u32),
    Done(String),
    Failed { text: String, link: bool },
    Exit,
}

pub struct Params {
    /// Windows 11 draws a hairline around the window and rounds it; on Windows 10 the hairline is ours.
    pub own_border: bool,
    pub uninstall: bool,
    pub version: String,
    pub dir: String,
    pub size_mb: u32,
    pub desktop: bool,
    pub hue: f32,
    pub reduced: bool,
    pub fresh: bool,
    /// Uninstall: 1 offers the choice to delete personal data, 2 says where it stays instead.
    pub data: u8,
    /// Where personal data stays when it cannot be deleted from here.
    pub data_folder: String,
    /// The folder of an existing installation cannot be changed.
    pub dir_fixed: bool,
    /// The app's own update started setup: no questions, and no buttons at the end, where setup closes the window
    /// once the new version has started.
    pub auto: bool,
    /// The app's own update starts the new version once done (/R).
    pub restart: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Screen {
    Start,
    Working,
    Done,
    Failed,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum StepState {
    Pending,
    Active,
    Done,
}

#[derive(Clone)]
struct Step {
    state: StepState,
    /// The state before the last change, for its cross-fade.
    prev: StepState,
    text: String,
    since: f64,
    /// The previous text during its crossfade.
    was: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Dialog {
    Closed,
    Open,
    Closing,
}

const fn style(font: Font, size: f32, tracking: f32) -> Style {
    Style { dark: false, font, size, tracking, tabular: false }
}

const WM: Style = style(Font::Text650, 62.0, -0.016);
const HEADING: Style = style(Font::Text650, 40.0, -0.012);
const FAIL_HEADING: Style = style(Font::Text650, 30.0, -0.01);
const SUB: Style = style(Font::Text400, 15.0, 0.0);
const BODY: Style = style(Font::Text400, 14.0, 0.0);
const LABEL: Style = style(Font::Text650, 14.5, 0.0);
const SMALL: Style = style(Font::Text400, 13.0, 0.0);
const GHOST: Style = style(Font::Text650, 13.5, 0.0);
const BUTTON: Style = style(Font::Text650, 16.0, 0.0);
const BUTTON_DARK: Style = Style { dark: true, ..BUTTON };
const LINK: Style = style(Font::Text400, 14.0, 0.0);
const PERCENT: Style = Style { tabular: true, ..style(Font::Text400, 14.0, 0.0) };
const DIALOG_TITLE: Style = style(Font::Text650, 17.0, 0.0);
const DIALOG_BODY: Style = style(Font::Text400, 14.0, 0.0);
const DIALOG_BUTTON: Style = style(Font::Text650, 14.0, 0.0);
const DIALOG_BUTTON_DARK: Style = Style { dark: true, ..DIALOG_BUTTON };

const INK: Color = Color::rgb(0x1b, 0x10, 0x20);
const TEXT: Color = Color::rgb(0xf5, 0xf3, 0xf7);
const MUTED: Color = Color::rgb(0xaa, 0xa3, 0xb4);
const DIM: Color = Color::rgb(0x8a, 0x83, 0x94);
const BAR_TEXT: Color = Color::rgb(0xb9, 0xb2, 0xc3);
const CARD_TEXT: Color = Color::rgb(0xd6, 0xd0, 0xde);
const CARD_ICON: Color = Color::rgb(0xc4, 0xb2, 0xd6);
/// The app's glass: rgba(34,28,50,.5) over rgba(13,11,21,.58), without its blur.
const CARD_BG: Color = Color::rgb(0x18, 0x14, 0x24);
const WHITE: Color = Color::rgb(255, 255, 255);
const BLACK: Color = Color::rgb(0, 0, 0);
const GREEN: Color = Color::rgb(0x86, 0xd9, 0xab);
const ROSE: Color = Color::rgb(0xff, 0x9d, 0xad);
const SKY: Color = Color::rgb(7, 6, 10);
const DOT: Color = Color::rgb(0xff, 0xf3, 0xff);
const DOT_GLOW: Color = Color::rgb(0xec, 0x8f, 0xff);
const SWITCH_OFF: Color = Color::rgb(0x3a, 0x35, 0x42);

const BAR_H: f32 = 44.0;
/// The column of the content, left of the planet.
const COL_X: f32 = 56.0;
const COL_W: f32 = 440.0;
const COL_C: f32 = COL_X + COL_W / 2.0;
const WORD_Y: f32 = 176.0;
const SUB_Y: f32 = 210.0;
const CARD_Y: f32 = 246.0;
const ROW_H: f32 = 58.0;
const BUTTON_H: f32 = 52.0;
const START_BUTTON_Y: f32 = 444.0;
/// Where the start button turns into the line, the name of the step above it and the steps below.
const TRACK: Rect = Rect::new(COL_X, 352.0, COL_W, 4.0);
const LABEL_Y: f32 = 338.0;
const STEPS_Y: f32 = 376.0;
/// The width of the hint next to the uninstall data switch.
const HINT_W: f32 = COL_W - 50.0 - 72.0;
const STEP_H: f32 = 28.0;
const CIRCLE_R: f32 = 32.0;
/// The drop the line gathers into on its way up to the circle.
const DROP_R: f32 = 9.0;

/// Where the invisible status text and progress bar lie, for whoever follows the reader's focus on screen.
pub const STATUS_BOX: Rect = Rect::new(COL_X, LABEL_Y - 16.0, COL_W, 20.0);
pub const PROGRESS_BOX: Rect = Rect::new(COL_X, TRACK.y - 3.0, COL_W, 10.0);

pub struct Scene {
    p: Params,
    shared: Arc<Shared>,
    pub assets: Assets,
    s: f32,
    now: f64,
    last: f64,
    reduced: bool,
    pub screen: Screen,
    folder: String,
    desktop: bool,
    done_text: String,
    update: bool,
    t_show: f64,
    t_work: f64,
    t_done: f64,
    t_fail: f64,
    t_cancel: f64,
    finish_pending: bool,
    // The line.
    target: f32,
    shown: f32,
    /// How fast the line moves, in fractions of the track a second.
    speed: f32,
    percent_on: bool,
    indeterminate: bool,
    /// The files stage has begun and has not yet reported progress.
    files_waiting: bool,
    t_indeterminate: f64,
    /// When real progress took over from the running segment.
    t_determinate: f64,
    t_percent: f64,
    t_percent_off: f64,
    t_prewarm: f64,
    /// Where the line was headed when the service step began.
    prewarm_from: f32,
    steps: [Step; 3],
    label: String,
    label_was: String,
    t_label: f64,
    // Start errors.
    error: String,
    t_error: f64,
    /// When the error was taken back, for its fade.
    t_error_off: f64,
    submitted: bool,
    // Failure.
    fail_text: String,
    fail_link: bool,
    // Interaction.
    hot: Elem,
    down: Elem,
    focus: Elem,
    keyboard: bool,
    hover: [Follow; ELEM_COUNT],
    press: [Follow; ELEM_COUNT],
    pulse_until: [f64; ELEM_COUNT],
    ring: [Follow; ELEM_COUNT],
    toggle: Follow,
    error_flash: Follow,
    // Confirmation.
    dialog: Dialog,
    t_dialog: f64,
    /// How far the confirmation had come up when it last turned, so that a turn halfway does not jump.
    dialog_from: f32,
    folder_dialog: bool,
    hidden: bool,
    pub minimized: bool,
    published: Vec<Control>,
    status: (String, i32),
    pub pointer: (f32, f32),
    pointer_target: (f32, f32),
}

/// Writes drawing steps in logical pixels.
struct Painter<'a> {
    list: &'a mut Vec<Item>,
    assets: &'a mut Assets,
    s: f32,
}

#[derive(Clone, Copy)]
enum Align {
    Left,
    Center,
    Right,
}

impl Painter<'_> {
    fn push(&mut self, cmd: Cmd) {
        let bbox = gfx::bounds(&cmd, &self.assets.masks, &self.assets.sprites);
        self.list.push(Item { bbox, cmd });
    }

    /// Text at a baseline. It rests on whole pixels; `shift` (logical pixels, downward) moves it from that resting
    /// place, so a motion that ends lands on it without a jump.
    #[allow(clippy::too_many_arguments)]
    fn text(&mut self, text: &str, style: &Style, x: f32, baseline: f32, align: Align, color: Color, alpha: f32, shift: f32) -> f32 {
        if text.is_empty() {
            return 0.0;
        }
        let id = self.assets.text(text, style, Wrap::No);
        let advance = self.assets.masks[id as usize].advance / self.s;
        if alpha <= 0.0 {
            return advance;
        }
        let m = &self.assets.masks[id as usize];
        let (left, m_baseline) = (m.left, m.baseline);
        let dx = match align {
            Align::Left => x * self.s,
            Align::Center => x * self.s - m.advance / 2.0,
            Align::Right => x * self.s - m.advance,
        };
        let (px, py) = ((dx - left).round(), (baseline * self.s - m_baseline).round() + shift * self.s);
        self.push(Cmd::Mask { id, x: px, y: py, color, alpha });
        advance
    }

    /// Wrapped text whose first line box starts at `top`: centered on `x` or flush left from it.
    #[allow(clippy::too_many_arguments)]
    fn wrapped(&mut self, text: &str, style: &Style, wrap: Wrap, x: f32, top: f32, color: Color, alpha: f32, shift: f32) {
        if text.is_empty() || alpha <= 0.0 {
            return;
        }
        let id = self.assets.text(text, style, wrap);
        let m = &self.assets.masks[id as usize];
        let px = match wrap {
            Wrap::Left(_) => x * self.s - m.left,
            _ => x * self.s - m.w as f32 / 2.0,
        };
        let py = (top * self.s - m.pad_top).round() + shift * self.s;
        self.push(Cmd::Mask { id, x: px.round(), y: py, color, alpha });
    }

    #[allow(clippy::too_many_arguments)]
    fn icon(&mut self, icon: Icon, size: f32, stroke: f32, cx: f32, cy: f32, color: Color, alpha: f32, shift: f32) {
        if alpha <= 0.0 {
            return;
        }
        let id = self.assets.icon(icon, size, stroke);
        let w = self.assets.masks[id as usize].w as f32;
        let (px, py) = ((cx * self.s - w / 2.0).round(), (cy * self.s - w / 2.0).round() + shift * self.s);
        self.push(Cmd::Mask { id, x: px, y: py, color, alpha });
    }

    fn fill(&mut self, rect: Rect, radius: f32, color: Color, alpha: f32) {
        if alpha <= 0.0 {
            return;
        }
        self.push(Cmd::Fill { rect: rect.scaled(self.s), radius: radius * self.s, color, alpha, border: BLACK, border_alpha: 0.0, border_w: 0.0 });
    }

    #[allow(clippy::too_many_arguments)]
    fn fill_bordered(&mut self, rect: Rect, radius: f32, color: Color, alpha: f32, border: Color, border_alpha: f32, border_w: f32) {
        if alpha <= 0.0 && border_alpha <= 0.0 {
            return;
        }
        self.push(Cmd::Fill { rect: rect.scaled(self.s), radius: radius * self.s, color, alpha, border, border_alpha, border_w: border_w * self.s });
    }

    fn glow(&mut self, rect: Rect, radius: f32, blur: f32, color: Color, alpha: f32) {
        if alpha <= 0.002 {
            return;
        }
        // CSS blur radius: sigma is half of it.
        self.push(Cmd::Glow { rect: rect.scaled(self.s), radius: radius * self.s, sigma: blur * 0.5 * self.s, color, alpha });
    }

    fn radial(&mut self, cx: f32, cy: f32, radius: f32, color: Color, alpha: f32) {
        if alpha <= 0.002 {
            return;
        }
        self.push(Cmd::Radial { cx: cx * self.s, cy: cy * self.s, radius: radius * self.s, color, alpha });
    }

    /// The app's glass card.
    fn card(&mut self, rect: Rect, alpha: f32, border: Color, border_alpha: f32) {
        if alpha <= 0.0 {
            return;
        }
        self.glow(rect.offset(0.0, 12.0), 18.0, 36.0, BLACK, 0.30 * alpha);
        self.fill_bordered(rect, 18.0, CARD_BG, 0.72 * alpha, border, border_alpha * alpha, 1.0);
        self.fill(Rect::new(rect.x + 18.0, rect.y + 1.0, rect.w - 36.0, 1.0), 0.0, WHITE, 0.05 * alpha);
    }

    /// The app's switch: a track that takes the accent when on, and its knob.
    fn switch(&mut self, rect: Rect, on: f32, accent: Color, glow: Color, alpha: f32) {
        if alpha <= 0.0 {
            return;
        }
        let track = SWITCH_OFF.mix(accent, on);
        self.glow(rect, rect.h / 2.0, 14.0, glow, 0.45 * on * alpha);
        self.fill(rect, rect.h / 2.0, track, alpha);
        let knob = rect.h - 6.0;
        let x = lerp(rect.x + 3.0, rect.x + rect.w - 3.0 - knob, on);
        self.fill(Rect::new(x, rect.y + 3.0, knob, knob), knob / 2.0, Color::rgb(0xe9, 0xe4, 0xef).mix(WHITE, on), alpha);
    }
}

/// The install start screen: the card with the folder, the shortcut and the size.
struct StartLayout {
    card: Rect,
    path: String,
    change: Rect,
    toggle_row: Rect,
    switch: Rect,
    size_text: String,
}

/// The uninstall start screen.
struct UninstallLayout {
    sub_top: f32,
    card: Rect,
    title_y: f32,
    hint_top: f32,
    switch: Rect,
    folder_y: f32,
    folder: String,
    button: Rect,
    cancel: Rect,
}

/// The end screen, stacked and centered whatever the length of its text.
struct DoneLayout {
    circle_y: f32,
    heading: f32,
    text_top: f32,
    button: Rect,
    link: Rect,
}

struct FailureLayout {
    icon_y: f32,
    heading: f32,
    text_top: f32,
    button: Rect,
    link: Rect,
}

struct DialogLayout {
    card: Rect,
    body_top: f32,
    stay: Rect,
    leave: Rect,
}

struct EnterValues {
    word: (f32, f32),
    sub: (f32, f32),
    button: (f32, f32),
    chips: [(f32, f32); 3],
    bar: (f32, f32),
}

impl Scene {
    pub fn new(p: Params, shared: Arc<Shared>, scale: f32) -> windows::core::Result<Self> {
        let assets = Assets::new(scale)?;
        let reduced = p.reduced;
        let desktop = p.desktop;
        let p_fresh = p.fresh;
        let folder = p.dir.clone();
        let uninstall = p.uninstall;
        let step = |text: &str| Step { state: StepState::Pending, prev: StepState::Pending, text: text.to_string(), since: NOT_YET, was: String::new() };
        let steps = if uninstall {
            [step(""), step(tr().un_files), step("")]
        } else {
            [step(tr().step_check), step(tr().step_files), step(tr().step_service)]
        };
        let mut scene = Scene {
            p,
            shared,
            assets,
            s: scale,
            now: 0.0,
            last: 0.0,
            reduced,
            screen: Screen::Start,
            folder,
            desktop,
            done_text: String::new(),
            update: !p_fresh,
            t_show: 0.0,
            t_work: NOT_YET,
            t_done: NOT_YET,
            t_fail: NOT_YET,
            t_cancel: NOT_YET,
            finish_pending: false,
            target: 0.0,
            shown: 0.0,
            speed: 0.0,
            percent_on: false,
            indeterminate: true,
            files_waiting: false,
            t_indeterminate: NOT_YET,
            t_determinate: NOT_YET,
            t_percent: NOT_YET,
            t_percent_off: NOT_YET,
            t_prewarm: NOT_YET,
            prewarm_from: 0.0,
            steps,
            label: String::new(),
            label_was: String::new(),
            t_label: NOT_YET,
            error: String::new(),
            t_error: NOT_YET,
            t_error_off: NOT_YET,
            submitted: false,
            fail_text: String::new(),
            fail_link: false,
            hot: Elem::None,
            down: Elem::None,
            focus: Elem::None,
            keyboard: false,
            hover: [Follow::default(); ELEM_COUNT],
            press: [Follow::default(); ELEM_COUNT],
            pulse_until: [0.0; ELEM_COUNT],
            ring: [Follow::default(); ELEM_COUNT],
            toggle: Follow { value: if desktop { 1.0 } else { 0.0 }, target: if desktop { 1.0 } else { 0.0 } },
            error_flash: Follow::default(),
            dialog: Dialog::Closed,
            t_dialog: NOT_YET,
            dialog_from: 0.0,
            folder_dialog: false,
            hidden: false,
            minimized: false,
            published: Vec::new(),
            status: (String::new(), -1),
            pointer: (0.0, 0.0),
            pointer_target: (0.0, 0.0),
        };
        if scene.p.auto {
            scene.begin();
        }
        scene.publish_controls();
        scene.effect(Effect::SyncControls);
        Ok(scene)
    }

    pub fn scale(&self) -> f32 {
        self.s
    }

    pub fn device_size(&self) -> (i32, i32) {
        ((WINDOW_W * self.s).round() as i32, (WINDOW_H * self.s).round() as i32)
    }

    pub fn reduced(&self) -> bool {
        self.reduced
    }

    pub fn start_clock(&mut self, now: f64) {
        self.t_show = now;
        self.now = now;
        self.last = now;
    }

    fn effect(&self, effect: Effect) {
        self.shared.effects.lock().unwrap().push(effect);
    }

    fn set_nsis(&self, state: u32) {
        self.shared.nsis_state.store(state, Ordering::SeqCst);
    }

    fn hide(&mut self) {
        if !self.hidden {
            self.hidden = true;
            self.effect(Effect::Hide);
        }
    }

    fn set_step(&mut self, i: usize, state: StepState, text: Option<&str>) {
        let now = self.now;
        let step = &mut self.steps[i];
        if step.state != state {
            step.prev = step.state;
            step.state = state;
            step.since = now;
        }
        if let Some(text) = text {
            if step.text != text {
                step.was = std::mem::replace(&mut step.text, text.to_string());
            }
        }
    }

    /// The segment runs, from where it is if it already does.
    fn sweep(&mut self) {
        if !self.indeterminate {
            self.indeterminate = true;
            self.t_indeterminate = self.now;
        }
    }

    /// Real progress takes over from the segment.
    fn determinate(&mut self) {
        if self.indeterminate {
            self.t_determinate = self.now;
        }
        self.indeterminate = false;
    }

    fn percent_off(&mut self) {
        if self.percent_on {
            self.percent_on = false;
            self.t_percent_off = self.now;
        }
    }

    fn set_label(&mut self, text: &str) {
        if self.label != text {
            self.label_was = std::mem::replace(&mut self.label, text.to_string());
            self.t_label = self.now;
        }
    }

    fn close_request(&mut self) {
        match self.screen {
            Screen::Start => {
                self.set_nsis(NSIS_CLOSED);
                self.hide();
            }
            Screen::Working => {
                if self.t_cancel.is_finite() {
                    return;
                }
                match self.dialog {
                    Dialog::Open => self.close_dialog(),
                    _ => {
                        self.dialog_from = self.dialog_alpha();
                        self.dialog = Dialog::Open;
                        self.t_dialog = self.now;
                        self.publish_controls();
                        self.effect(Effect::SyncControls);
                    }
                }
            }
            Screen::Done => {
                self.set_nsis(NSIS_FINISHED);
                self.hide();
            }
            Screen::Failed => {
                self.set_nsis(NSIS_CLOSED);
                self.hide();
            }
        }
    }

    fn close_dialog(&mut self) {
        if self.dialog == Dialog::Open {
            self.dialog_from = self.dialog_alpha();
            self.dialog = Dialog::Closing;
            self.t_dialog = self.now;
            self.publish_controls();
            self.effect(Effect::SyncControls);
        }
    }

    fn primary(&mut self) {
        match self.screen {
            Screen::Start => {
                if !self.submitted {
                    self.submitted = true;
                    self.error_off();
                    *self.shared.folder.lock().unwrap() = self.folder.clone();
                    self.shared.desktop.store(self.desktop, Ordering::SeqCst);
                    self.set_nsis(NSIS_SUBMIT);
                }
            }
            Screen::Done => {
                if self.p.uninstall {
                    self.set_nsis(NSIS_FINISHED);
                } else {
                    self.set_nsis(NSIS_OPEN);
                }
                self.hide();
            }
            Screen::Failed => {
                self.set_nsis(NSIS_CLOSED);
                self.hide();
            }
            Screen::Working => {}
        }
    }

    fn begin(&mut self) {
        self.screen = Screen::Working;
        self.submitted = false;
        self.t_work = self.now;
        self.error_off();
        self.set_nsis(NSIS_IDLE);
        self.indeterminate = true;
        self.t_indeterminate = self.now;
        self.t_label = self.now - 1.0;
        if self.p.uninstall {
            self.label = tr().un_service.to_string();
        } else {
            self.label = tr().step_check.to_string();
            self.set_step(0, StepState::Active, None);
        }
        self.publish_controls();
        self.effect(Effect::SyncControls);
    }

    fn files_started(&self) -> bool {
        self.steps[1].since.is_finite()
    }

    /// The files of a working version are being changed: stopping now would leave one that does not work.
    fn must_run_through(&self) -> bool {
        !self.t_prewarm.is_finite() && (self.p.uninstall || (!self.p.fresh && self.files_started()))
    }

    fn leave_during_work(&mut self) {
        if self.t_prewarm.is_finite() {
            // Everything is in place; only the first start's warm-up remains. NSIS finishes it on its own.
            self.close_dialog();
            self.set_nsis(NSIS_FINISHED);
            self.hide();
            return;
        }
        // NSIS may have just begun replacing files: then the question has become a notice, and this changes nothing.
        if self.must_run_through() || !self.shared.request_stop() {
            return;
        }
        self.close_dialog();
        if !self.files_started() {
            // Nothing has been written yet: WebView2 is at work, and its installer cannot be stopped midway.
            self.set_nsis(NSIS_CLOSED);
            self.hide();
        } else {
            self.t_cancel = self.now;
            self.files_waiting = false;
            self.sweep();
            self.percent_off();
            self.set_label(tr().cancelling);
        }
    }

    pub fn event(&mut self, event: Event) {
        match event {
            Event::Hot(elem) => self.hot = elem,
            Event::Down(elem) => self.down = elem,
            Event::Up => self.down = Elem::None,
            Event::Click(elem) => {
                self.press_pulse(elem);
                self.click(elem);
            }
            Event::Enter => match self.dialog {
                Dialog::Open => self.close_dialog(),
                _ => {
                    self.press_pulse(Elem::Primary);
                    self.primary();
                }
            },
            Event::Escape | Event::CloseRequest => self.close_request(),
            Event::Focus(elem) => self.focus = elem,
            Event::KeyboardMode(on) => self.keyboard = on,
            Event::FolderPicked(path) => {
                self.folder = path;
                self.error_off();
                self.error_flash.target = 0.0;
                self.publish_controls();
                self.effect(Effect::SyncControls);
            }
            Event::FolderDialog(open) => self.folder_dialog = open,
            Event::Scale(s) => {
                self.s = s;
                self.assets.rescale(s);
                self.publish_controls();
                self.effect(Effect::SyncControls);
            }
            Event::Minimized(on) => self.minimized = on,
            Event::Reduced(on) => self.reduced = on,
            Event::Fresh(fresh) => self.p.fresh = fresh,
            Event::Begin => {
                if self.screen != Screen::Working {
                    self.begin();
                }
            }
            Event::FolderError(text) => {
                self.submitted = false;
                self.error = text;
                self.t_error = self.now;
                self.t_error_off = NOT_YET;
                self.error_flash.target = 1.0;
                self.set_nsis(NSIS_IDLE);
            }
            Event::Stage(stage, param) => self.stage(stage, param),
            Event::Progress(value) => {
                let mut value = value as f32 / 10000.0;
                // An update spends most of its time replacing the running service after the last file (25.6 s
                // against 5.9 s for everything before it, in the test VM).
                if self.update && !self.p.uninstall && !self.t_prewarm.is_finite() {
                    value *= UPDATE_FILES_SHARE;
                }
                self.target = self.target.max(value).min(1.0);
                if self.files_waiting {
                    self.files_waiting = false;
                    self.determinate();
                    self.percent_on = true;
                    self.t_percent = self.now;
                    self.t_percent_off = NOT_YET;
                }
            }
            Event::Done(text) => {
                self.done_text = text;
                self.finish()
            }
            Event::Failed { text, link } => {
                self.fail_text = text;
                self.fail_link = link;
                self.screen = Screen::Failed;
                self.t_fail = self.now;
                self.effect(Effect::Attention);
                self.close_dialog();
                self.publish_controls();
                self.effect(Effect::SyncControls);
            }
            Event::Exit => {
                self.hide();
                self.effect(Effect::Quit);
            }
        }
    }

    fn stage(&mut self, stage: u32, param: u32) {
        match stage {
            STAGE_WEBVIEW_PRESENT => {
                self.set_step(0, StepState::Done, Some(tr().check_present));
            }
            STAGE_WEBVIEW_INSTALLING => {
                self.set_step(0, StepState::Active, Some(tr().check_installing));
                self.set_label(tr().check_installing);
                self.sweep();
            }
            STAGE_WEBVIEW_INSTALLED => {
                self.set_step(0, StepState::Done, Some(tr().check_installed));
            }
            STAGE_EXTRACT => {
                self.p.fresh = param != 0;
                self.set_step(1, StepState::Active, None);
                let text = if self.p.uninstall { tr().un_files } else { tr().step_files };
                self.set_label(text);
                // Before its first file NSIS unpacks its whole archive, seconds with no progress to report: the
                // segment keeps running until the files report some.
                self.files_waiting = true;
            }
            STAGE_PREWARM => {
                if self.files_waiting {
                    self.files_waiting = false;
                    self.determinate();
                }
                self.set_step(1, StepState::Done, None);
                self.set_step(2, StepState::Active, None);
                self.set_label(tr().step_service);
                self.prewarm_from = self.target;
                self.percent_off();
                self.t_prewarm = self.now;
            }
            STAGE_CANCELLING => {
                if !self.t_cancel.is_finite() {
                    self.t_cancel = self.now;
                }
            }
            _ => {}
        }
    }

    /// NSIS has finished. The line first arrives at its end and the button has become a line.
    fn finish(&mut self) {
        self.files_waiting = false;
        // Finished without a percent ever shown: the line still runs to its end, in place of the segment.
        if self.indeterminate && !self.t_cancel.is_finite() && !self.t_determinate.is_finite() {
            self.t_determinate = self.now;
        }
        self.target = 1.0;
        self.finish_pending = true;
    }

    fn finish_now(&mut self) {
        self.finish_pending = false;
        if self.screen == Screen::Done {
            return;
        }
        if !self.p.uninstall {
            self.set_step(2, StepState::Done, None);
        }
        self.screen = Screen::Done;
        self.t_done = self.now;
        self.effect(Effect::Attention);
        self.close_dialog();
        self.publish_controls();
        self.effect(Effect::SyncControls);
    }

    fn click(&mut self, elem: Elem) {
        match elem {
            Elem::Primary => self.primary(),
            Elem::Secondary => self.close_request(),
            Elem::Folder => {
                if self.screen == Screen::Start && !self.p.uninstall && !self.submitted {
                    self.effect(Effect::PickFolder(self.folder.clone()));
                }
            }
            Elem::Toggle => {
                if self.screen == Screen::Start && !self.submitted {
                    self.desktop = !self.desktop;
                    self.toggle.target = if self.desktop { 1.0 } else { 0.0 };
                    self.publish_controls();
                    self.effect(Effect::SyncControls);
                }
            }
            Elem::Minimize => self.effect(Effect::Minimize),
            Elem::Close => self.close_request(),
            Elem::Link => self.effect(Effect::OpenUrl("https://go.microsoft.com/fwlink/p/?LinkId=2124703".to_string())),
            Elem::DialogStay => self.close_dialog(),
            Elem::DialogLeave => self.leave_during_work(),
            Elem::None => {}
        }
    }

    /// A press the mouse did not make (Enter, Space): the element goes down and comes back up like under a click.
    fn press_pulse(&mut self, elem: Elem) {
        if !self.reduced && self.press[elem as usize].value < 0.5 {
            self.pulse_until[elem as usize] = self.now + 0.08;
        }
    }

    /// Pointer position, in window fractions from -1 to 1, for the sky's depth.
    pub fn set_pointer(&mut self, x: f32, y: f32) {
        self.pointer_target = (x.clamp(-1.5, 1.5), y.clamp(-1.5, 1.5));
    }

    fn motion(&self) -> f32 {
        if self.reduced {
            0.0
        } else {
            1.0
        }
    }

    /// (alpha, offset) of something that appears at `start`. With animations off it only fades, without moving.
    fn enter(&self, start: f64, delay: f32, dur: f32, dist: f32) -> (f32, f32) {
        if self.reduced {
            return (tween(self.now, start, 0.0, 200.0), 0.0);
        }
        let p = tween(self.now, start, delay, dur);
        (p, dist * (1.0 - p))
    }

    fn leave(&self, start: f64, delay: f32, dur: f32) -> f32 {
        if self.reduced {
            return 1.0 - ramp(self.now, start, 0.0, 200.0);
        }
        1.0 - tween(self.now, start, delay, dur)
    }

    /// One step of the clock, before drawing.
    pub fn advance(&mut self, now: f64) {
        self.now = now;
        let dt = ((now - self.last) as f32).clamp(0.0, 0.1);
        self.last = now;
        let tau_hover = if self.reduced { 0.0 } else { 0.07 };
        let hot_counts = self.hot != Elem::None && self.published.iter().any(|c| c.elem == self.hot);
        for elem in Elem::ALL {
            let i = elem as usize;
            self.hover[i].target = if self.hot == elem && hot_counts { 1.0 } else { 0.0 };
            self.hover[i].step(dt, tau_hover);
            let pressed = self.down == elem || now < self.pulse_until[i];
            self.press[i].target = if pressed { 1.0 } else { 0.0 };
            let tau_press = if pressed { 0.03 } else { 0.09 };
            self.press[i].step(dt, if self.reduced { 0.0 } else { tau_press });
            self.ring[i].target = if self.focus == elem && self.keyboard { 1.0 } else { 0.0 };
            self.ring[i].step(dt, if self.reduced { 0.0 } else { 0.05 });
        }
        self.toggle.step(dt, if self.reduced { 0.0 } else { 0.06 });
        self.error_flash.step(dt, 0.12);
        // The service step is a single call that reports nothing: a second or two on a fresh install, half a minute
        // when an update replaces a running service. The line creeps toward its end and reaches it only with Done.
        if self.t_prewarm.is_finite() && self.screen == Screen::Working && !self.finish_pending {
            let k = (-(now - self.t_prewarm).max(0.0) / SERVICE_TAU).exp() as f32;
            self.target = self.target.max(SERVICE_END - (SERVICE_END - self.prewarm_from) * k);
        }
        // The line never goes back, never passes what NSIS reported, and glides between reports. It keeps a speed of
        // its own (critically damped), so a report after a pause bends its motion instead of kicking it forward.
        let next = if self.reduced {
            self.speed = 0.0;
            self.shown + (self.target - self.shown) * (1.0 - (-dt / 0.08).exp())
        } else {
            const W: f32 = 6.0;
            // The installer reports few, large steps (18 to 75 % in one): at most this speed, a large step is a glide
            // that fills part of the pause before the next one instead of a dash across the track. Once the
            // installer has finished, the line only has to arrive, and may do so twice as fast.
            let top = if self.finish_pending { 0.8 } else { 0.4 };
            let (e, k) = (self.shown - self.target, (-W * dt).exp());
            let c = self.speed + W * e;
            self.speed = ((self.speed - W * c * dt) * k).clamp(0.0, top);
            (self.target + (e + c * dt) * k).min(self.shown + top * dt)
        };
        if next >= self.target {
            self.speed = 0.0;
        }
        self.shown = next.min(self.target.max(self.shown)).max(self.shown).min(1.0);
        if self.target >= 1.0 && (1.0 - self.shown) < 0.0002 {
            self.shown = 1.0;
        }
        if self.finish_pending && (self.reduced || (self.shown >= 0.985 && (now - self.t_work) > 0.62)) {
            self.finish_now();
        }
        // A stage can change what an open question offers.
        self.publish_controls();
        let k = 1.0 - (-dt * 5.0).exp();
        self.pointer.0 += (self.pointer_target.0 - self.pointer.0) * k;
        self.pointer.1 += (self.pointer_target.1 - self.pointer.1) * k;
        self.publish_status();
    }

    /// The sky's sway, which keeps the depth alive when the pointer rests.
    pub fn sky_pointer(&self) -> (f32, f32) {
        if self.reduced {
            return (0.0, 0.0);
        }
        let t = self.now as f32;
        (self.pointer.0 + (t * 0.17).sin() * 0.28, self.pointer.1 + (t * 0.13 + 1.1).sin() * 0.22)
    }

    fn publish_status(&mut self) {
        let percent = if self.screen == Screen::Working && self.percent_on { (self.shown * 100.0).floor() as i32 } else { -1 };
        let text = match self.screen {
            Screen::Working => self.label.clone(),
            Screen::Done => tr().done.to_string(),
            Screen::Failed => self.fail_text.clone(),
            Screen::Start => self.error_text(),
        };
        if self.status.0 != text || self.status.1 != percent {
            self.status = (text.clone(), percent);
            self.effect(Effect::Status(text, percent));
        }
    }

    fn error_off(&mut self) {
        if self.t_error.is_finite() && !self.t_error_off.is_finite() {
            self.t_error_off = self.now;
        }
    }

    fn error_text(&self) -> String {
        if self.t_error.is_finite() && !self.t_error_off.is_finite() {
            self.error.clone()
        } else {
            String::new()
        }
    }

    fn dialog_alpha(&self) -> f32 {
        match self.dialog {
            Dialog::Closed => 0.0,
            Dialog::Open => self.dialog_from + (1.0 - self.dialog_from) * tween(self.now, self.t_dialog, 0.0, 220.0),
            Dialog::Closing => self.dialog_from * (1.0 - tween(self.now, self.t_dialog, 0.0, 180.0)),
        }
    }

    fn dialog_active(&self) -> bool {
        self.dialog == Dialog::Open
    }

    /// The uninstall data choice is on: the confirmation reads differently from the plain one.
    fn deletes_data(&self) -> bool {
        self.p.uninstall && self.p.data == 1 && self.desktop
    }

    /// The controls of the current screen, with a rectangle from the same layout as the drawing.
    fn controls_now(&self) -> Vec<Control> {
        let s = self.s;
        let mut out = Vec::with_capacity(6);
        let rect = |r: Rect| r.scaled(s).outer(0.0);
        let mut add = |elem: Elem, r: Rect, name: String, checked: Option<bool>, default: bool| out.push(Control { elem, rect: rect(r), name, checked, default });
        let (minimize, close) = window_buttons();
        add(Elem::Minimize, minimize, tr().minimize.to_string(), None, false);
        add(Elem::Close, close, tr().close_window.to_string(), None, false);
        if self.dialog_active() {
            let layout = self.dialog_layout();
            let (_, _, stay_name, leave_name) = self.dialog_texts();
            add(Elem::DialogStay, layout.stay, stay_name.to_string(), None, true);
            if !leave_name.is_empty() {
                add(Elem::DialogLeave, layout.leave, leave_name.to_string(), None, false);
            }
            return out;
        }
        match self.screen {
            Screen::Start if self.p.uninstall => {
                let layout = self.uninstall_layout();
                add(Elem::Primary, layout.button, self.primary_label().0.to_string(), None, true);
                add(Elem::Secondary, layout.cancel, tr().cancel.to_string(), None, false);
                if self.p.data == 1 {
                    add(Elem::Toggle, layout.card, tr().data_chip.to_string(), Some(self.desktop), false);
                }
            }
            Screen::Start => {
                add(Elem::Primary, self.primary_rect(), self.primary_label().0.to_string(), None, true);
                let layout = self.start_layout();
                if !self.p.dir_fixed {
                    add(Elem::Folder, layout.change, fill(tr().change_aria, &self.folder, ""), None, false);
                }
                add(Elem::Toggle, layout.toggle_row, tr().desktop.to_string(), Some(self.desktop), false);
            }
            Screen::Done if self.p.auto => {}
            Screen::Done => {
                let layout = self.done_layout();
                let name = if self.p.uninstall { tr().close_installer.to_string() } else { fill(tr().open_app, product(), "") };
                add(Elem::Primary, layout.button, name, None, true);
                if !self.p.uninstall {
                    add(Elem::Secondary, layout.link, fill(tr().close_no_open, product(), ""), None, false);
                }
            }
            Screen::Failed => {
                let layout = self.failure_layout();
                add(Elem::Primary, layout.button, tr().close.to_string(), None, true);
                if self.fail_link {
                    add(Elem::Link, layout.link, tr().link_webview.to_string(), None, false);
                }
            }
            Screen::Working => {}
        }
        drop(add);
        out
    }

    fn publish_controls(&mut self) {
        let controls = self.controls_now();
        if controls != self.published {
            *self.shared.controls.lock().unwrap() = controls.clone();
            self.published = controls;
            self.effect(Effect::SyncControls);
        }
    }

    fn primary_label(&self) -> (&'static str, Icon) {
        if self.p.uninstall {
            (if self.deletes_data() { tr().remove_all } else { tr().remove }, Icon::Trash)
        } else {
            (if self.update { tr().update } else { tr().install }, Icon::Download)
        }
    }

    fn primary_rect(&self) -> Rect {
        let (text, _) = self.primary_label();
        let w = (34.0 + 20.0 + 10.0 + self.assets.measure(text, &BUTTON) + 34.0).max(208.0);
        let y = if self.p.uninstall { self.uninstall_layout().button.y } else { START_BUTTON_Y };
        Rect::new(COL_C - w / 2.0, y, w, BUTTON_H)
    }

    /// Shortens the middle of a path to fit, the way Explorer does.
    fn fit_path(&self, path: &str, style: &Style, max: f32) -> String {
        if self.assets.measure(path, style) <= max {
            return path.to_string();
        }
        let chars: Vec<char> = path.chars().collect();
        let mut head = chars.len() / 3;
        let mut tail = chars.len() - head;
        while head + (chars.len() - tail) > 4 {
            let candidate: String = chars[..head].iter().chain(['…'].iter()).chain(chars[tail..].iter()).collect();
            if self.assets.measure(&candidate, style) <= max {
                return candidate;
            }
            if head > chars.len() - tail {
                head -= 1;
            } else {
                tail += 1;
            }
        }
        chars[..head].iter().chain(['…'].iter()).chain(chars[tail..].iter()).collect()
    }

    fn start_layout(&self) -> StartLayout {
        let card = Rect::new(COL_X, CARD_Y, COL_W, ROW_H * 3.0);
        let change_w = if self.p.dir_fixed { 0.0 } else { self.assets.measure(tr().change, &GHOST) + 28.0 };
        let change = Rect::new(COL_X + COL_W - 14.0 - change_w, CARD_Y + ROW_H / 2.0 - 16.0, change_w, 32.0);
        let path_room = COL_W - 50.0 - 18.0 - if change_w > 0.0 { change_w + 14.0 } else { 0.0 };
        let toggle_row = Rect::new(COL_X, CARD_Y + ROW_H, COL_W, ROW_H);
        let switch = Rect::new(COL_X + COL_W - 18.0 - 42.0, toggle_row.y + ROW_H / 2.0 - 12.0, 42.0, 24.0);
        StartLayout { card, path: self.fit_path(&self.folder, &SMALL, path_room), change, toggle_row, switch, size_text: size_text(self.p.size_mb) }
    }

    fn uninstall_layout(&self) -> UninstallLayout {
        let sub_top = SUB_Y - 15.0;
        let sub_h = self.assets.height(tr().un_sub, &SUB, Wrap::Center(COL_W));
        let top = sub_top + sub_h + 26.0;
        let (card, title_y, hint_top) = match self.p.data {
            1 => {
                let hint_h = self.assets.height(tr().data_hint, &BODY, Wrap::Left(HINT_W));
                let h = (48.0 + hint_h + 18.0).max(84.0);
                (Rect::new(COL_X, top, COL_W, h), top + 32.0, top + 42.0)
            }
            0 => (Rect::new(COL_X, top, COL_W, 0.0), top, top),
            _ => {
                let note = fill(tr().data_note, &self.p.data_folder, "");
                let note_h = self.assets.height(&note, &BODY, Wrap::Left(COL_W - 50.0 - 20.0));
                (Rect::new(COL_X, top, COL_W, note_h + 34.0), top, top + 17.0)
            }
        };
        let switch = Rect::new(COL_X + COL_W - 18.0 - 42.0, card.y + card.h / 2.0 - 12.0, 42.0, 24.0);
        let folder_y = card.y + card.h + 34.0;
        let folder = self.fit_path(&self.folder, &SMALL, COL_W - 80.0);
        let button_y = (folder_y + 30.0).max(START_BUTTON_Y - 30.0);
        let (text, _) = self.primary_label();
        let w = (34.0 + 20.0 + 10.0 + self.assets.measure(text, &BUTTON) + 34.0).max(208.0);
        let button = Rect::new(COL_C - w / 2.0, button_y, w, BUTTON_H);
        let cancel_w = self.assets.measure(tr().cancel, &LINK) + 24.0;
        let cancel = Rect::new(COL_C - cancel_w / 2.0, button_y + BUTTON_H + 14.0, cancel_w, 26.0);
        UninstallLayout { sub_top, card, title_y, hint_top, switch, folder_y, folder, button, cancel }
    }

    fn done_text_now(&self) -> String {
        if self.p.uninstall {
            self.done_text.clone()
        } else if self.p.auto {
            fill(if self.p.restart { tr().updated_starting } else { tr().updated }, product(), "")
        } else {
            fill(tr().installed_in, product(), &self.fit_path(&self.folder, &SUB, COL_W - 120.0))
        }
    }

    fn done_layout(&self) -> DoneLayout {
        let text_h = self.assets.height(&self.done_text_now(), &SUB, Wrap::Center(COL_W));
        let link_h = if self.p.uninstall { 0.0 } else { 16.0 + 24.0 };
        let actions = if self.p.auto { 0.0 } else { 30.0 + BUTTON_H + link_h };
        let total = CIRCLE_R * 2.0 + 30.0 + 40.0 + 14.0 + text_h + actions;
        let top = BAR_H + ((WINDOW_H - BAR_H - total) / 2.0).max(8.0);
        let circle_y = top + CIRCLE_R;
        let heading = top + CIRCLE_R * 2.0 + 30.0 + 32.0;
        let text_top = heading + 14.0 + 8.0;
        let label = if self.p.uninstall { tr().close.to_string() } else { fill(tr().open_app, product(), "") };
        let icon = if self.p.uninstall { 0.0 } else { 20.0 + 10.0 };
        let w = (34.0 + icon + self.assets.measure(&label, &BUTTON) + 34.0).max(208.0);
        let button = Rect::new(COL_C - w / 2.0, text_top + text_h + 30.0, w, BUTTON_H);
        let link_w = self.assets.measure(tr().close, &LINK) + 24.0;
        let link = Rect::new(COL_C - link_w / 2.0, button.y + BUTTON_H + 14.0, link_w, 26.0);
        DoneLayout { circle_y, heading, text_top, button, link }
    }

    fn failure_layout(&self) -> FailureLayout {
        // Everything is stacked and centered, however long the text is.
        let text_h = self.assets.height(&self.fail_text, &SUB, Wrap::Center(COL_W));
        let link_h = if self.fail_link { 8.0 + 26.0 } else { 0.0 };
        let total = 48.0 + 22.0 + 30.0 + 14.0 + text_h + 26.0 + 46.0 + link_h;
        let top = BAR_H + ((WINDOW_H - BAR_H - total) / 2.0).max(8.0);
        let icon_y = top + 24.0;
        let heading = top + 48.0 + 22.0 + 24.0;
        let text_top = heading + 14.0 + 6.0;
        let w = 34.0 + self.assets.measure(tr().close, &BUTTON) + 34.0;
        let button = Rect::new(COL_C - w / 2.0, text_top + text_h + 26.0, w.max(140.0), 46.0);
        let button = Rect::new(COL_C - button.w / 2.0, button.y, button.w, button.h);
        let link_w = self.assets.measure(tr().link_webview, &LINK) + 24.0;
        let link = Rect::new(COL_C - link_w / 2.0, button.y + 46.0 + 8.0, link_w, 26.0);
        FailureLayout { icon_y, heading, text_top, button, link }
    }

    fn dialog_texts(&self) -> (&'static str, String, &'static str, &'static str) {
        let t = tr();
        if self.t_prewarm.is_finite() {
            (t.dlg_finish_title, t.dlg_finish_body.to_string(), t.dlg_wait, t.dlg_close)
        } else if self.p.uninstall {
            (t.dlg_cant_title, t.dlg_cant_remove.to_string(), t.dlg_ok, "")
        } else if self.must_run_through() {
            (t.dlg_cant_title, t.dlg_cant_update.to_string(), t.dlg_ok, "")
        } else if self.p.fresh {
            (t.dlg_stop_title, t.dlg_stop_fresh.to_string(), t.dlg_continue, t.dlg_stop)
        } else {
            (t.dlg_stop_title, t.dlg_stop_existing.to_string(), t.dlg_continue, t.dlg_stop)
        }
    }

    fn dialog_layout(&self) -> DialogLayout {
        let (_, body, stay, leave) = self.dialog_texts();
        let body_h = self.assets.height(&body, &DIALOG_BODY, Wrap::Center(380.0));
        let h = 58.0 + body_h + 26.0 + 42.0 + 26.0;
        let card = Rect::new(WINDOW_W / 2.0 - 220.0, BAR_H + (WINDOW_H - BAR_H - h) / 2.0, 440.0, h);
        let stay_w = 26.0 + self.assets.measure(stay, &DIALOG_BUTTON) + 26.0;
        let leave_w = if leave.is_empty() { 0.0 } else { 24.0 + self.assets.measure(leave, &DIALOG_BUTTON) + 24.0 };
        let total = if leave.is_empty() { stay_w } else { stay_w + 12.0 + leave_w };
        let x = card.x + card.w / 2.0 - total / 2.0;
        let y = card.y + card.h - 26.0 - 42.0;
        DialogLayout { card, body_top: card.y + 58.0, stay: Rect::new(x, y, stay_w, 42.0), leave: Rect::new(x + stay_w + 12.0, y, leave_w, 42.0) }
    }

    /// Writes down this frame's drawing steps.
    pub fn build(&mut self, list: &mut Vec<Item>) {
        list.clear();
        let s = self.s;
        let now = self.now;
        let t_show = self.t_show;
        let (wide_w, wide_h) = self.device_size();
        let accent = Color::hsl(self.p.hue, 1.0, 0.78);
        let glow_color = Color::hsl(self.p.hue, 1.0, 0.70);
        let uninstall = self.p.uninstall;
        let auto = self.p.auto;

        // Taken apart first, so the painter can borrow the bitmaps alone.
        let start = if !uninstall && !auto && (self.screen == Screen::Start || self.t_work.is_finite()) { Some(self.start_layout()) } else { None };
        let un = if uninstall { Some(self.uninstall_layout()) } else { None };
        let primary_rect = self.primary_rect();
        let primary_face = self.primary_label();
        let done = if self.t_done.is_finite() || self.finish_pending { Some(self.done_layout()) } else { None };
        let done_text = self.done_text_now();
        let failure = if self.screen == Screen::Failed { Some(self.failure_layout()) } else { None };
        let dialog_layout = self.dialog_layout();
        let dialog_texts = self.dialog_texts();
        let dir_fixed = self.p.dir_fixed;
        let data = self.p.data;
        let data_note = fill(tr().data_note, &self.p.data_folder, "");
        let working_path = self.fit_path(&self.folder, &SUB, COL_W - 110.0);

        let enter_values = EnterValues {
            word: self.enter(t_show, 60.0, 420.0, 10.0),
            sub: self.enter(t_show, 110.0, 420.0, 8.0),
            button: self.enter(t_show, 170.0, 420.0, 10.0),
            chips: [self.enter(t_show, 220.0, 420.0, 10.0), self.enter(t_show, 260.0, 420.0, 10.0), self.enter(t_show, 300.0, 420.0, 10.0)],
            bar: self.enter(t_show, 0.0, 380.0, 0.0),
        };
        let hover = |e: Elem, this: &Scene| this.hover[e as usize].value;
        let press = |e: Elem, this: &Scene| this.press[e as usize].value;
        let ring = |e: Elem, this: &Scene| this.ring[e as usize].value;

        let motion = self.motion();
        let work_on = self.t_work.is_finite();
        let done_on = self.t_done.is_finite();
        let fail_on = self.t_fail.is_finite();

        // Leaving the start screen: everything keyed to the moment NSIS accepted the choice.
        let chip_leave = [self.leave(self.t_work, 0.0, 260.0), self.leave(self.t_work, 40.0, 260.0), self.leave(self.t_work, 80.0, 260.0)];
        let sub_leave = self.leave(self.t_work, 0.0, 200.0);
        let label_in = self.enter(self.t_work, 240.0, 300.0, 6.0);
        let sub2_in = self.enter(self.t_work, 90.0, 280.0, 0.0);
        let steps_in = [self.enter(self.t_work, 240.0, 320.0, 8.0), self.enter(self.t_work, 300.0, 320.0, 8.0), self.enter(self.t_work, 360.0, 320.0, 8.0)];
        // The app's curve leaves very fast; for something flowing into another shape it starts a little softer.
        let morph_time = if self.reduced { ramp(now, self.t_work, 0.0, 200.0) } else { ramp(now, self.t_work, 0.0, 450.0) };
        let morph = if self.reduced { morph_time } else { crate::anim::ui_ease(morph_time.powf(1.6)) };
        let line_in = if self.reduced { 0.0 } else { smoothstep(0.6, 1.0, morph_time) };
        let label_out = self.leave(self.t_work, 0.0, 120.0);

        // Leaving for the end: the line gathers, the rest goes first.
        let done_out = if self.reduced { 1.0 - ramp(now, self.t_done, 0.0, 200.0) } else { 1.0 - tween(now, self.t_done, 0.0, 180.0) };
        let fail_out = if fail_on { 1.0 - ramp(now, self.t_fail, 0.0, 180.0) } else { 1.0 };

        let label_alpha = ramp(now, self.t_label, 0.0, 220.0);
        let percent_alpha = if self.percent_on {
            ramp(now, self.t_percent, 0.0, 200.0)
        } else if self.t_percent_off.is_finite() {
            ramp(self.t_percent_off, self.t_percent, 0.0, 200.0) * (1.0 - ramp(now, self.t_percent_off, 0.0, 200.0))
        } else {
            0.0
        };
        let percent = ((self.shown * 100.0).floor() as i32).clamp(0, 100);

        let shown = self.shown;
        let target_full = self.target >= 1.0;
        let indeterminate = self.indeterminate;
        let t_indeterminate = self.t_indeterminate;
        let t_determinate = self.t_determinate;
        let cancelling = self.t_cancel.is_finite();
        let hover_primary = hover(Elem::Primary, self);
        let press_primary = press(Elem::Primary, self);
        let ring_primary = ring(Elem::Primary, self);
        let toggle = self.toggle.value;
        let error_flash = self.error_flash.value;
        let t_error = self.t_error;
        let error = self.error.clone();
        let error_alpha = if !t_error.is_finite() {
            0.0
        } else if self.t_error_off.is_finite() {
            tween(self.t_error_off, t_error, 0.0, 240.0) * (1.0 - ramp(now, self.t_error_off, 0.0, 160.0))
        } else {
            tween(now, t_error, 0.0, 240.0)
        };
        let error_dy = if t_error.is_finite() { 6.0 * (1.0 - tween(now, t_error, 0.0, 300.0)) * motion } else { 0.0 };
        let label = self.label.clone();
        let label_was = self.label_was.clone();
        let steps = self.steps.clone();
        let screen = self.screen;
        let reduced = self.reduced;
        let fail_text = self.fail_text.clone();
        let fail_link = self.fail_link;
        let t_done = self.t_done;
        let t_fail = self.t_fail;
        let t_cancel = self.t_cancel;
        let t_work = self.t_work;
        let dialog_alpha = self.dialog_alpha();
        let mut hovers = [0f32; ELEM_COUNT];
        let mut presses = [0f32; ELEM_COUNT];
        let mut rings = [0f32; ELEM_COUNT];
        for elem in Elem::ALL {
            hovers[elem as usize] = hover(elem, self);
            presses[elem as usize] = press(elem, self);
            rings[elem as usize] = ring(elem, self);
        }
        let version = self.p.version.clone();
        let own_border = self.p.own_border;
        // The uninstall data choice turns the button rose as its switch moves.
        let rose = if uninstall && data == 1 { self.toggle.value } else { 0.0 };
        let gather_to = done.as_ref().map(|d| d.circle_y).unwrap_or(WORD_Y - 40.0);

        let mut p = Painter { list, assets: &mut self.assets, s };

        // The sky comes up out of the window's own dark.
        let sky_in = if reduced { ramp(now, t_show, 0.0, 200.0) } else { crate::anim::ui_ease(ramp(now, t_show, 0.0, 450.0)) };
        if sky_in < 1.0 {
            p.push(Cmd::Veil { rect: IRect::new(0, 0, wide_w, wide_h), color: SKY, alpha: 1.0 - sky_in });
        }

        if own_border {
            let (w, h, line) = (wide_w, wide_h, s.round().max(1.0) as i32);
            for rect in [IRect::new(0, 0, w, line), IRect::new(0, h - line, w, h), IRect::new(0, line, line, h - line), IRect::new(w - line, line, w, h - line)] {
                p.push(Cmd::Veil { rect, color: WHITE, alpha: 0.09 });
            }
        }

        // Title bar.
        {
            let bar_alpha = enter_values.bar.0;
            let (logo, side) = p.assets.logo(22.0);
            p.push(Cmd::Sprite { id: logo, x: (16.0 * s).round(), y: ((BAR_H - side as f32 / s) / 2.0 * s).round(), alpha: bar_alpha });
            let title = &fill(if uninstall { tr().title_uninstall } else { tr().title_install }, product(), "");
            p.text(title, &SMALL, 48.0, 27.0, Align::Left, BAR_TEXT, bar_alpha, 0.0);
            let (minimize, close) = window_buttons();
            for (elem, r, icon, hot_color) in [(Elem::Minimize, minimize, Icon::Minimize, WHITE), (Elem::Close, close, Icon::Close, Color::rgb(0xe8, 0x4a, 0x5f))] {
                let (h, pr, rg) = (hovers[elem as usize], presses[elem as usize], rings[elem as usize]);
                let bg_alpha = if elem == Elem::Close { 0.92 * h } else { 0.09 * h } * (1.0 - 0.25 * pr);
                p.fill(r, 7.0, hot_color, bg_alpha);
                let icon_color = BAR_TEXT.mix(WHITE, h);
                p.icon(icon, 16.0, 1.8, r.x + r.w / 2.0, r.y + r.h / 2.0, icon_color, bar_alpha, 0.0);
                focus_ring(&mut p, r, 7.0, accent, rg);
            }
        }

        // The wordmark, as on the app's home screen.
        let word_alpha = enter_values.word.0 * if done_on { done_out } else { 1.0 } * fail_out;
        let word_rise = if done_on { -8.0 * (1.0 - done_out) * motion } else { 0.0 };
        if word_alpha > 0.0 {
            let w_all = p.assets.measure(&format!("{}.", product()), &WM);
            let w_name = p.assets.measure(product(), &WM);
            let x0 = COL_C - w_all / 2.0;
            let shift = enter_values.word.1 + word_rise;
            p.text(product(), &WM, x0, WORD_Y, Align::Left, TEXT, word_alpha, shift);
            p.text(".", &WM, x0 + w_name, WORD_Y, Align::Left, accent, word_alpha, shift);
        }

        // Start screen: the line under the wordmark.
        if !auto && (!work_on || (morph < 1.0 && !fail_on) || sub_leave > 0.0) {
            let (sub_a, sub_dy) = enter_values.sub;
            let sub_alpha = sub_a * if work_on { sub_leave } else { 1.0 } * fail_out;
            if let Some(layout) = un.as_ref() {
                p.wrapped(tr().un_sub, &SUB, Wrap::Center(COL_W), COL_C, layout.sub_top, MUTED, sub_alpha, sub_dy);
            } else {
                let text = fill(tr().version_line, &version, "");
                p.text(&text, &SUB, COL_C, SUB_Y, Align::Center, MUTED, sub_alpha, sub_dy);
            }
        }

        // Install: the card with the folder, the shortcut and the size.
        if let (Some(layout), false) = (start.as_ref(), fail_on) {
            let lift = |i: usize| -> (f32, f32) {
                let (a, dy) = enter_values.chips[i];
                let out = chip_leave[i];
                (a * if work_on { out } else { 1.0 }, dy + if work_on { (1.0 - out) * 10.0 * motion } else { 0.0 })
            };
            let (card_a, card_dy) = lift(0);
            if card_a > 0.0 {
                let card = layout.card.offset(0.0, card_dy);
                let border = WHITE.mix(ROSE, error_flash);
                p.card(card, card_a, border, 0.09 + 0.45 * error_flash);
                for i in 1..3 {
                    p.fill(Rect::new(card.x + 18.0, card.y + ROW_H * i as f32, card.w - 36.0, 1.0), 0.0, WHITE, 0.06 * card_a);
                }
                // The folder.
                let (a, dy) = lift(0);
                let top = layout.card.y;
                p.icon(Icon::Folder, 18.0, 1.8, COL_X + 26.0, top + ROW_H / 2.0, CARD_ICON, a, dy);
                p.text(tr().folder_label, &LABEL, COL_X + 50.0, top + 25.0, Align::Left, TEXT, a, dy);
                p.text(&layout.path, &SMALL, COL_X + 50.0, top + 43.0, Align::Left, MUTED.mix(ROSE, error_flash), a, dy);
                if !dir_fixed {
                    let h = hovers[Elem::Folder as usize];
                    let pr = presses[Elem::Folder as usize];
                    let shift = dy + 1.0 * pr * motion;
                    let r = layout.change.offset(0.0, shift);
                    p.fill_bordered(r, 10.0, WHITE, (0.06 + 0.05 * h) * a, WHITE, (0.10 + 0.08 * h) * a, 1.0);
                    let rest = layout.change;
                    p.text(tr().change, &GHOST, rest.x + rest.w / 2.0, rest.y + 21.0, Align::Center, CARD_TEXT.mix(WHITE, h), a, shift);
                    focus_ring(&mut p, r, 10.0, accent, rings[Elem::Folder as usize] * a);
                }
                // The shortcut.
                let (a, dy) = lift(1);
                let row = layout.toggle_row.offset(0.0, dy);
                let rest = layout.toggle_row;
                let h = hovers[Elem::Toggle as usize];
                p.fill(Rect::new(row.x + 6.0, row.y + 4.0, row.w - 12.0, row.h - 8.0), 12.0, WHITE, 0.04 * h * a);
                p.icon(Icon::Desktop, 18.0, 1.8, COL_X + 26.0, rest.y + ROW_H / 2.0, CARD_ICON, a, dy);
                p.text(tr().desktop, &LABEL, COL_X + 50.0, rest.y + ROW_H / 2.0 + 5.0, Align::Left, TEXT, a, dy);
                p.switch(layout.switch.offset(0.0, dy), toggle, accent, glow_color, a);
                focus_ring(&mut p, Rect::new(row.x + 4.0, row.y + 4.0, row.w - 8.0, row.h - 8.0), 12.0, accent, rings[Elem::Toggle as usize] * a);
                // The size.
                let (a, dy) = lift(2);
                let top = layout.card.y + ROW_H * 2.0;
                p.icon(Icon::Disk, 18.0, 1.8, COL_X + 26.0, top + ROW_H / 2.0, CARD_ICON, a, dy);
                p.text(tr().size_label, &LABEL, COL_X + 50.0, top + ROW_H / 2.0 + 5.0, Align::Left, TEXT, a, dy);
                p.text(&layout.size_text, &LABEL, COL_X + COL_W - 20.0, top + ROW_H / 2.0 + 5.0, Align::Right, CARD_TEXT, a, dy);
            }
        }

        // Uninstall: the data choice, the folder and the cancel link.
        if let (Some(layout), false) = (un.as_ref(), fail_on) {
            let lift = |i: usize| -> (f32, f32) {
                let (a, dy) = enter_values.chips[i];
                let out = chip_leave[i];
                (a * if work_on { out } else { 1.0 }, dy + if work_on { (1.0 - out) * 10.0 * motion } else { 0.0 })
            };
            let (a, dy) = lift(0);
            if a > 0.0 && data != 0 {
                let card = layout.card.offset(0.0, dy);
                if data == 1 {
                    let h = hovers[Elem::Toggle as usize];
                    p.card(card, a, WHITE.mix(ROSE, toggle), 0.09 + 0.06 * h + 0.45 * toggle);
                    p.fill(card.grown(-4.0), 15.0, WHITE, 0.035 * h * a);
                    p.icon(Icon::Layers, 18.0, 1.8, COL_X + 26.0, layout.title_y - 5.0, CARD_ICON.mix(ROSE, toggle), a, dy);
                    p.text(tr().data_title, &LABEL, COL_X + 50.0, layout.title_y, Align::Left, TEXT.mix(ROSE, toggle), a, dy);
                    p.wrapped(tr().data_hint, &BODY, Wrap::Left(HINT_W), COL_X + 50.0, layout.hint_top, MUTED, a, dy);
                    p.switch(layout.switch.offset(0.0, dy), toggle, ROSE, ROSE, a);
                    focus_ring(&mut p, card, 18.0, accent, rings[Elem::Toggle as usize] * a);
                } else {
                    p.card(card, a, WHITE, 0.09);
                    p.icon(Icon::Info, 18.0, 1.8, COL_X + 26.0, layout.hint_top + 10.0, CARD_ICON, a, dy);
                    p.wrapped(&data_note, &BODY, Wrap::Left(COL_W - 50.0 - 20.0), COL_X + 50.0, layout.hint_top, CARD_TEXT, a, dy);
                }
            }
            let (a, dy) = lift(1);
            if a > 0.0 {
                let text = fill(tr().folder_line, &layout.folder, "");
                let w = p.assets.measure(&text, &SMALL);
                let x = COL_C - (w + 24.0) / 2.0;
                p.icon(Icon::Folder, 15.0, 1.8, x + 7.0, layout.folder_y - 4.5, DIM, a, dy);
                p.text(&text, &SMALL, x + 24.0, layout.folder_y, Align::Left, DIM, a, dy);
            }
            let (a, dy) = lift(2);
            if a > 0.0 {
                let color = MUTED.mix(WHITE, hovers[Elem::Secondary as usize] * 0.5);
                let r = layout.cancel.offset(0.0, dy);
                p.text(tr().cancel, &LINK, COL_C, layout.cancel.y + 18.0, Align::Center, color, a, dy);
                focus_ring(&mut p, r, 8.0, accent, rings[Elem::Secondary as usize] * a);
            }
        }

        // An error of the chosen folder, right under the button.
        // It fades out where it is, also when the next screen has already begun.
        if error_alpha > 0.0 {
            p.wrapped(&error, &SUB, Wrap::Center(COL_W), COL_C, START_BUTTON_Y + BUTTON_H + 16.0, ROSE, error_alpha, error_dy);
        }

        // The button, which becomes the line. The app's own update starts at work, with no button to press.
        if !auto && (!fail_on || screen == Screen::Failed && fail_out > 0.0) {
            let (btn_a, btn_dy) = enter_values.button;
            let lift = (-2.0 * hover_primary + 2.4 * press_primary) * motion;
            let shrink = 1.0 - 0.018 * press_primary * motion;
            let base = primary_rect.offset(0.0, btn_dy + lift);
            let base = Rect::new(base.x + base.w * (1.0 - shrink) / 2.0, base.y + base.h * (1.0 - shrink) / 2.0, base.w * shrink, base.h * shrink);
            let bright = accent.mix(Color::hsl(288.0, 1.0, 0.86), hover_primary).mix(Color::hsl(288.0, 0.92, 0.70), press_primary * 0.7);
            let bright = bright.mix(ROSE, 0.55 * rose);
            let glow_tint = glow_color.mix(ROSE, rose);
            let face = (primary_face.0, Some(primary_face.1));
            let glow_a = 0.42 + 0.30 * hover_primary - 0.14 * press_primary;
            if !work_on || (reduced && morph < 1.0) {
                // With animations off the button fades where it stands, as it is.
                let a = if work_on { 1.0 - morph } else { btn_a };
                p.glow(base.offset(0.0, 10.0), 16.0, 30.0, BLACK, 0.35 * a);
                p.glow(base, 16.0, 26.0 + 10.0 * hover_primary, glow_tint, glow_a * a);
                p.fill_bordered(base, 16.0, bright, a, WHITE, 0.28 * a, 1.0);
                p.fill(Rect::new(base.x + 14.0, base.y + 1.0, base.w - 28.0, 1.0), 0.0, WHITE, 0.30 * a);
                if rose > 0.0 && rose < 1.0 {
                    button_face(&mut p, (tr().remove, Some(Icon::Trash)), &primary_rect, a * (1.0 - rose), btn_dy + lift);
                    button_face(&mut p, (tr().remove_all, Some(Icon::Trash)), &primary_rect, a * rose, btn_dy + lift);
                } else {
                    button_face(&mut p, face, &primary_rect, a, btn_dy + lift);
                }
                focus_ring(&mut p, base, 16.0, accent, ring_primary * a);
            } else if !reduced && morph < 1.0 {
                let rect = base.lerp(TRACK, morph);
                let radius = lerp(16.0, rect.h / 2.0, morph).min(rect.h / 2.0);
                let color = bright.mix(Color::rgb(0x2b, 0x28, 0x30), smoothstep(0.42, 1.0, morph_time));
                let glow_fade = 1.0 - smoothstep(0.0, 0.8, morph_time);
                // What only the resting button has goes as it starts to move, and the line takes over as it arrives.
                let edge = 1.0 - smoothstep(0.0, 0.3, morph_time);
                let shape = 1.0 - line_in;
                p.glow(rect.offset(0.0, 10.0 * glow_fade), radius, 30.0, BLACK, 0.35 * glow_fade);
                p.glow(rect, radius, 26.0 + 10.0 * hover_primary, glow_tint, glow_a * glow_fade);
                p.fill_bordered(rect, radius, color, shape, WHITE, 0.28 * edge * shape, 1.0);
                p.fill(Rect::new(rect.x + 14.0, rect.y + 1.0, rect.w - 28.0, 1.0), 0.0, WHITE, 0.30 * edge);
                if label_out > 0.0 {
                    button_face(&mut p, face, &primary_rect, label_out, btn_dy + lift);
                }
            }
        }

        // The working screen.
        if work_on && !done_on && !fail_on || (work_on && done_on && done_out > 0.0) || (work_on && fail_on && fail_out > 0.0) {
            let out = if done_on { done_out } else { fail_out };
            let (sub_a, _) = sub2_in;
            let text = if uninstall { fill(tr().removing_from, &working_path, "") } else { fill(tr().installing_to, &working_path, "") };
            p.text(&text, &SUB, COL_C, SUB_Y, Align::Center, MUTED, sub_a * out, 0.0);
            let (la, ldy) = label_in;
            // A new step's name comes up from below as the old one leaves upward.
            let shift = crate::anim::ui_ease(label_alpha);
            let changing = shift < 1.0 && !reduced;
            let new_alpha = la * label_alpha * out;
            let old_alpha = la * (1.0 - label_alpha) * out;
            let (new_dy, old_dy) = if changing { (5.0 * (1.0 - shift), -5.0 * shift) } else { (0.0, 0.0) };
            p.text(&label, &SUB, TRACK.x, LABEL_Y, Align::Left, TEXT, new_alpha, ldy + new_dy);
            p.text(&label_was, &SUB, TRACK.x, LABEL_Y, Align::Left, TEXT, old_alpha, ldy + old_dy);
            if percent_alpha > 0.0 {
                // Russian, as the app writes it: a space that does not break before the sign (polish item 74).
                let text = format!("{percent}\u{a0}%");
                p.text(&text, &PERCENT, TRACK.x + TRACK.w, LABEL_Y, Align::Right, MUTED, la * percent_alpha * out, ldy);
            }
            if !uninstall {
                for (i, step) in steps.iter().enumerate() {
                    let (a, dy) = steps_in[i];
                    let alpha = a * out;
                    if alpha <= 0.0 {
                        continue;
                    }
                    let top = STEPS_Y + i as f32 * STEP_H + dy;
                    let look = |state: StepState| match state {
                        StepState::Pending => (WHITE, DIM, 0.2),
                        StepState::Active => (accent, TEXT, 1.0),
                        StepState::Done => (GREEN, CARD_TEXT, 1.0),
                    };
                    let change = tween(now, step.since, 0.0, 300.0);
                    let ((was_dot, was_ink, was_alpha), (dot, ink, dot_a)) = (look(step.prev), look(step.state));
                    let (dot_color, text_color, dot_alpha) = (was_dot.mix(dot, change), was_ink.mix(ink, change), lerp(was_alpha, dot_a, change));
                    let cy = top + 9.0;
                    let cx = TRACK.x + 4.0;
                    let active = match (step.state, step.prev) {
                        (StepState::Active, _) => change,
                        (_, StepState::Active) => 1.0 - change,
                        _ => 0.0,
                    };
                    if active > 0.0 {
                        let breathe = 0.65 + 0.35 * (now as f32 * 2.6).sin() * motion;
                        p.glow(Rect::new(cx - 3.5, cy - 3.5, 7.0, 7.0), 3.5, 12.0, glow_color, breathe * alpha * active);
                    }
                    // The finished step lights up over a few frames: a short flare that settles to a calm dot.
                    let lit = if step.state == StepState::Done { smoothstep(0.0, 1.0, ramp(now, step.since, 0.0, 60.0)) * motion } else { 0.0 };
                    let flare = lit * (1.0 - ramp(now, step.since, 0.0, 520.0));
                    if flare > 0.0 {
                        p.radial(cx, cy, 24.0, GREEN, 0.55 * flare * flare * alpha);
                        p.glow(Rect::new(cx - 3.5, cy - 3.5, 7.0, 7.0), 3.5, 14.0, GREEN, 0.9 * flare * alpha);
                    }
                    let grow = 1.0 + 0.8 * lit * (1.0 - ramp(now, step.since, 0.0, 320.0));
                    let r = 3.5 * grow;
                    p.fill(Rect::new(cx - r, cy - r, r * 2.0, r * 2.0), r, dot_color, dot_alpha * alpha);
                    let text_y = STEPS_Y + i as f32 * STEP_H + 14.0;
                    if !step.was.is_empty() && change < 1.0 {
                        p.text(&step.was, &BODY, TRACK.x + 18.0, text_y, Align::Left, text_color, alpha * (1.0 - change), dy);
                        p.text(&step.text, &BODY, TRACK.x + 18.0, text_y, Align::Left, text_color, alpha * change, dy);
                    } else {
                        p.text(&step.text, &BODY, TRACK.x + 18.0, text_y, Align::Left, text_color, alpha, dy);
                    }
                }
            }
        }

        // The line itself, and what it gathers into.
        if work_on && fail_out > 0.0 && (line_in > 0.0 || (reduced && morph > 0.0)) && !(done_on && !reduced && ramp(now, t_done, 0.0, 240.0) >= 1.0) && (!done_on || !reduced || done_out > 0.0) {
            let track_alpha = if reduced { morph } else { line_in };
            let gather = if done_on && !reduced { ease_in_out(ramp(now, t_done, 0.0, 240.0)) } else { 0.0 };
            let alpha = track_alpha * if done_on && reduced { done_out } else { 1.0 } * fail_out;
            let w = TRACK.w * shown;
            let t = now as f32;
            // Without a percent (checking, WebView2) the track holds only the running segment: a fill and its
            // point under it read as progress that the segment then overruns. Real progress takes over with a
            // cross-fade.
            let sweeping = indeterminate && !cancelling && !target_full;
            let settled = if sweeping {
                0.0
            } else if t_determinate.is_finite() {
                ramp(now, t_determinate, 0.0, 240.0)
            } else {
                1.0
            };
            // What is being taken back is no longer progress: the filled part dims and the point goes out.
            let cancel_fade = if cancelling { 1.0 - ramp(now, t_cancel, 0.0, 260.0) } else { 1.0 };
            // The filled part is never narrower than 4 px: until progress reaches that, it comes up instead of growing.
            let fill_alpha = alpha * (0.22 + 0.78 * cancel_fade) * settled * smoothstep(0.0, 4.0, w);
            let head_alpha = alpha * cancel_fade * ramp(now, t_work, 380.0, 240.0) * settled * if indeterminate && w < 0.5 { 0.0 } else { 1.0 };
            let (c0, c1) = (Color::hsl(288.0, 1.0, 0.70), Color::hsl(288.0, 1.0, 0.84));
            let blik_period = 1.7;
            let blik_phase = (t % blik_period) / blik_period;
            // 40 px past an end the highlight still lights the end: it fades out there before it starts over.
            let blik_ends = smoothstep(0.0, 0.08, blik_phase) * (1.0 - smoothstep(0.92, 1.0, blik_phase));
            let blik_a = if reduced { 0.0 } else { 0.85 * blik_ends * cancel_fade };
            let breathe = 0.86 + 0.14 * (t * 2.2).sin() * motion;
            // The highlight running along the filled part, and its glow above it.
            let bar = |p: &mut Painter, fill: Rect, look: f32| {
                let blik_x = (fill.x - 40.0 + (fill.w + 80.0) * blik_phase) * s;
                p.push(Cmd::Bar { rect: fill.scaled(s), color0: c0, color1: c1, alpha: fill_alpha * look, blik_x, blik_w: 34.0 * s, blik_alpha: blik_a });
                if !reduced {
                    let in_fill = smoothstep(fill.x - 20.0, fill.x + 20.0, blik_x / s) * (1.0 - smoothstep(fill.x + fill.w - 20.0, fill.x + fill.w + 20.0, blik_x / s));
                    p.radial(blik_x / s, fill.y + 2.0, 26.0, accent, 0.16 * in_fill * settled * cancel_fade * look);
                }
            };
            // The bright point at the head of the line.
            let head_point = |p: &mut Painter, head: Rect, look: f32| {
                p.glow(head, 6.0, 22.0, DOT_GLOW, breathe * head_alpha * look);
                p.glow(head, 6.0, 10.0, DOT_GLOW, head_alpha * look);
                p.fill(head, 6.0, DOT, head_alpha * look);
            };
            if gather <= 0.0 {
                p.fill(TRACK, 2.0, WHITE, 0.12 * alpha);
                if w >= 0.5 && fill_alpha > 0.0 {
                    let fill = Rect::new(TRACK.x, TRACK.y, w.max(4.0), TRACK.h);
                    // The glow stays on whole pixels: it does not need more than that, and it costs the most.
                    let glow_rect = Rect::new(fill.x, fill.y, ((fill.w * s).round()) / s, fill.h);
                    p.glow(glow_rect, 2.0, 12.0, Color::hsl(288.0, 1.0, 0.72), 0.9 * fill_alpha);
                    p.glow(glow_rect, 2.0, 26.0, glow_color, 0.45 * fill_alpha);
                    bar(&mut p, fill, 1.0);
                }
                if head_alpha > 0.0 {
                    head_point(&mut p, Rect::new(TRACK.x + w.max(4.0) - 6.0, TRACK.y - 4.0, 12.0, 12.0), 1.0);
                }
                // Real progress taking over fades the segment from where its own coming up had got to.
                let appear = if indeterminate && !target_full {
                    ramp(now, t_indeterminate, 0.0, 240.0)
                } else {
                    ramp(t_determinate, t_indeterminate, 0.0, 240.0) * (1.0 - settled)
                };
                if appear > 0.0 && t_indeterminate.is_finite() {
                    // No percent to show (checking, WebView2, cancelling): a soft segment runs along the whole track.
                    let cycle = 1.5;
                    let phase = ((now - t_indeterminate.min(now)) as f32 % cycle) / cycle;
                    let eased = ease_in_out(phase);
                    if !reduced {
                        let span = 110.0 * (1.0 - (phase * 2.0 - 1.0).abs()).powf(0.7) + 14.0;
                        let x = TRACK.x + (TRACK.w - span) * eased;
                        // A segment already running when cancelling begins turns rose as it goes.
                        let rose = 1.0 - cancel_fade;
                        let segment = Rect::new(x, TRACK.y, span, TRACK.h);
                        // Each run comes up at the start of the track and goes out at its end, so the next does not jump back.
                        let ends = smoothstep(0.0, 0.1, phase) * (1.0 - smoothstep(0.9, 1.0, phase));
                        p.glow(segment, 2.0, 14.0, glow_color.mix(ROSE, rose), 0.8 * appear * ends * alpha);
                        p.fill(segment, 2.0, accent.mix(ROSE, rose), appear * ends * alpha);
                    } else {
                        let breathe = 0.45 + 0.25 * ramp(now, t_indeterminate, 0.0, 400.0);
                        p.fill(TRACK, 2.0, accent, breathe * alpha * appear);
                    }
                }
            } else {
                // Gathering: from the filled part into a small drop on its way up to the circle. The line's own look,
                // its track, gradient, highlight and bright point, hands over to the drop's on the way.
                let start = Rect::new(TRACK.x, TRACK.y, w.max(4.0), TRACK.h);
                let end = Rect::new(COL_C - DROP_R, gather_to - DROP_R, DROP_R * 2.0, DROP_R * 2.0);
                let e = ease_in(gather);
                let rect = Rect::new(lerp(start.x, end.x, gather), lerp(start.y, end.y, e), lerp(start.w, end.w, gather), lerp(start.h, end.h, e));
                let look = 1.0 - smoothstep(0.0, 0.35, gather);
                p.fill(TRACK, 2.0, WHITE, 0.12 * alpha * look);
                p.glow(rect, rect.h / 2.0, 12.0, Color::hsl(288.0, 1.0, 0.72), 0.9 * fill_alpha * look);
                p.glow(rect, rect.h / 2.0, 26.0, glow_color, 0.45 * fill_alpha * look);
                p.glow(rect, rect.h / 2.0, 20.0, glow_color, 0.7 * (1.0 - look));
                p.fill(rect, rect.h / 2.0, accent, 1.0);
                if look > 0.0 {
                    bar(&mut p, rect, look);
                    head_point(&mut p, Rect::new(rect.x + rect.w - 6.0, rect.y + rect.h / 2.0 - 6.0, 12.0, 12.0), look);
                }
            }
        }

        // The end.
        if let (true, Some(layout)) = (done_on, done.as_ref()) {
            let since = (now - t_done) as f32;
            let born = since - 0.24;
            // The circle grows out of the drop's own size.
            let first = DROP_R / CIRCLE_R;
            let (scale, alpha) = if reduced {
                (1.0, ramp(now, t_done, 0.0, 220.0))
            } else if born >= 0.0 {
                (first + (1.0 - first) * bounce(born), 1.0)
            } else {
                (0.0, 0.0)
            };
            let cy = layout.circle_y;
            if alpha > 0.0 {
                let r = CIRCLE_R * scale;
                let c = Rect::new(COL_C - r, cy - r, r * 2.0, r * 2.0);
                let halo = r + 9.0 * clamp01((scale - first) / (1.0 - first));
                p.fill(Rect::new(COL_C - halo, cy - halo, halo * 2.0, halo * 2.0), halo, accent, 0.12 * alpha);
                p.glow(c, r, 32.0, glow_color, 0.6 * alpha);
                // The flash at the moment the circle is born: a soft bloom and a ring running out of it.
                if !reduced {
                    // Both light up over a few frames rather than in one, and still reach their full strength.
                    let bloom = ramp(now, t_done, 240.0, 520.0);
                    if (0.0..1.0).contains(&bloom) {
                        let decay = 1.0 - ((bloom - 0.1) / 0.9).max(0.0);
                        let fade = smoothstep(0.0, 0.1, bloom) * decay * decay;
                        p.radial(COL_C, cy, 64.0 + 160.0 * crate::anim::ui_ease(bloom), accent, 0.55 * fade);
                        p.radial(COL_C, cy, 26.0 + 48.0 * crate::anim::ui_ease(bloom), WHITE, 0.5 * fade);
                    }
                    let wave = ramp(now, t_done, 270.0, 560.0);
                    if wave > 0.0 && wave < 1.0 {
                        let e = crate::anim::ui_ease(wave);
                        let strength = smoothstep(0.0, 0.08, wave) * (1.0 - wave);
                        p.push(Cmd::Ring { cx: COL_C * s, cy: cy * s, radius: (CIRCLE_R + 66.0 * e) * s, width: (2.2 * (1.0 - wave) + 0.4) * s, color: accent, alpha: 0.6 * strength });
                    }
                }
                p.fill(c, r, accent, alpha);
                let check = if reduced { 1.0 } else { tween(now, t_done, 340.0, 300.0) };
                if check > 0.0 {
                    p.push(Cmd::Check { cx: COL_C * s, cy: cy * s, size: 30.0 * s * scale.max(0.9), width: 30.0 / 24.0 * 2.6 * s, progress: check, color: INK, alpha });
                }
            }
            let (ha, hdy) = if reduced { (ramp(now, t_done, 0.0, 220.0), 0.0) } else { (tween(now, t_done, 280.0, 300.0), 8.0 * (1.0 - tween(now, t_done, 280.0, 300.0))) };
            p.text(tr().done, &HEADING, COL_C, layout.heading, Align::Center, TEXT, ha, hdy);
            let sa = if reduced { ramp(now, t_done, 0.0, 220.0) } else { tween(now, t_done, 340.0, 280.0) };
            p.wrapped(&done_text, &SUB, Wrap::Center(COL_W), COL_C, layout.text_top, MUTED, sa, 0.0);
            let (ba, bdy) = if reduced { (ramp(now, t_done, 0.0, 220.0), 0.0) } else { (tween(now, t_done, 420.0, 340.0), 10.0 * (1.0 - tween(now, t_done, 420.0, 340.0))) };
            if ba > 0.0 && !auto {
                let lift = (-2.0 * hover_primary + 2.4 * press_primary) * motion;
                let bright = accent.mix(Color::hsl(288.0, 1.0, 0.86), hover_primary).mix(Color::hsl(288.0, 0.92, 0.70), press_primary * 0.7);
                let grow = 0.96 + 0.04 * ba;
                let mut r = layout.button.offset(0.0, bdy + lift);
                if !reduced {
                    r = Rect::new(r.x + r.w * (1.0 - grow) / 2.0, r.y + r.h * (1.0 - grow) / 2.0, r.w * grow, r.h * grow);
                }
                p.glow(r.offset(0.0, 10.0), 16.0, 30.0, BLACK, 0.35 * ba);
                p.glow(r, 16.0, 26.0 + 10.0 * hover_primary, glow_color, (0.42 + 0.30 * hover_primary - 0.14 * press_primary) * ba);
                p.fill_bordered(r, 16.0, bright, ba, WHITE, 0.28 * ba, 1.0);
                p.fill(Rect::new(r.x + 14.0, r.y + 1.0, r.w - 28.0, 1.0), 0.0, WHITE, 0.30 * ba);
                let open = fill(tr().open_app, product(), "");
                let face = if uninstall { (tr().close, None) } else { (open.as_str(), Some(Icon::Open)) };
                button_face(&mut p, face, &layout.button, ba, bdy + lift);
                focus_ring(&mut p, r, 16.0, accent, ring_primary * ba);
            }
            if !uninstall && !auto {
                let la = if reduced { ramp(now, t_done, 0.0, 220.0) } else { tween(now, t_done, 560.0, 300.0) };
                let color = MUTED.mix(WHITE, hovers[Elem::Secondary as usize] * 0.5);
                p.text(tr().close, &LINK, COL_C, layout.link.y + 18.0, Align::Center, color, la, 0.0);
                focus_ring(&mut p, layout.link, 8.0, accent, rings[Elem::Secondary as usize] * la);
            }
        }

        // A failure.
        if let (Some(layout), true) = (failure.as_ref(), fail_on) {
            let (a, dy) = if reduced { (ramp(now, t_fail, 0.0, 220.0), 0.0) } else { (tween(now, t_fail, 120.0, 320.0), 8.0 * (1.0 - tween(now, t_fail, 120.0, 320.0))) };
            let born = if reduced { 1.0 } else { 0.5 + 0.5 * bounce((now - t_fail) as f32 - 0.1) };
            let r = 24.0 * born;
            let cy = layout.icon_y;
            p.glow(Rect::new(COL_C - r, cy - r, r * 2.0, r * 2.0), r, 28.0, ROSE, 0.4 * a);
            p.fill(Rect::new(COL_C - r, cy - r, r * 2.0, r * 2.0), r, ROSE, a);
            // An exclamation mark, drawn from the same shapes as everything else.
            p.fill(Rect::new(COL_C - 1.8, cy - 12.0 * born, 3.6, 14.0 * born), 1.8, INK, a);
            p.fill(Rect::new(COL_C - 2.0, cy + 6.0 * born, 4.0, 4.0), 2.0, INK, a);
            let title = if uninstall { tr().fail_remove } else { tr().fail_install };
            p.text(title, &FAIL_HEADING, COL_C, layout.heading, Align::Center, TEXT, a, dy);
            p.wrapped(&fail_text, &SUB, Wrap::Center(COL_W), COL_C, layout.text_top, CARD_TEXT, a, dy);
            let (ba, bdy) = if reduced { (a, 0.0) } else { (tween(now, t_fail, 240.0, 320.0), 8.0 * (1.0 - tween(now, t_fail, 240.0, 320.0))) };
            let lift = (-2.0 * hover_primary + 2.4 * press_primary) * motion;
            let rect = layout.button.offset(0.0, bdy + lift);
            let border = 0.5 + 0.4 * hover_primary;
            p.fill_bordered(rect, 14.0, accent, (0.07 + 0.10 * hover_primary) * ba, Color::hsl(288.0, 1.0, 0.80), border * ba, 1.6);
            let text_color = Color::hsl(288.0, 1.0, 0.88);
            p.text(tr().close, &BUTTON, COL_C, layout.button.y + 29.0, Align::Center, text_color, ba, bdy + lift);
            focus_ring(&mut p, rect, 14.0, accent, ring_primary * ba);
            if fail_link {
                let color = Color::hsl(288.0, 1.0, 0.86).mix(WHITE, hovers[Elem::Link as usize] * 0.4);
                p.text(tr().link_webview, &LINK, COL_C, layout.link.y + 18.0, Align::Center, color, ba, 0.0);
                focus_ring(&mut p, layout.link, 8.0, accent, rings[Elem::Link as usize] * ba);
            }
        }

        // The confirmation on top of everything but the window's own buttons.
        if dialog_alpha > 0.0 {
            let (title, text, stay, leave) = dialog_texts;
            let rise = 8.0 * (1.0 - dialog_alpha) * motion;
            p.push(Cmd::Veil { rect: IRect::new(0, (BAR_H * s) as i32, wide_w, wide_h), color: SKY, alpha: 0.8 * dialog_alpha });
            let card = dialog_layout.card.offset(0.0, rise);
            p.glow(card.offset(0.0, 16.0), 18.0, 48.0, BLACK, 0.5 * dialog_alpha);
            p.fill_bordered(card, 18.0, Color::rgb(0x17, 0x14, 0x1d), dialog_alpha, WHITE, 0.10 * dialog_alpha, 1.0);
            let rest = dialog_layout.card;
            p.text(title, &DIALOG_TITLE, rest.x + rest.w / 2.0, rest.y + 40.0, Align::Center, TEXT, dialog_alpha, rise);
            p.wrapped(&text, &DIALOG_BODY, Wrap::Center(380.0), rest.x + rest.w / 2.0, dialog_layout.body_top, MUTED, dialog_alpha, rise);
            let stay_r = dialog_layout.stay.offset(0.0, rise);
            let leave_r = dialog_layout.leave.offset(0.0, rise);
            let (sh, sp) = (hovers[Elem::DialogStay as usize], presses[Elem::DialogStay as usize]);
            let lift_s = (-1.5 * sh + 1.5 * sp) * motion;
            let stay_rect = stay_r.offset(0.0, lift_s);
            p.glow(stay_rect, 12.0, 20.0 + 8.0 * sh, glow_color, (0.38 + 0.26 * sh) * dialog_alpha);
            p.fill_bordered(stay_rect, 12.0, accent.mix(WHITE, 0.14 * sh), dialog_alpha, WHITE, 0.25 * dialog_alpha, 1.0);
            let stay_rest = dialog_layout.stay;
            p.text(stay, &DIALOG_BUTTON_DARK, stay_rest.x + stay_rest.w / 2.0, stay_rest.y + 26.0, Align::Center, INK, dialog_alpha, rise + lift_s);
            focus_ring(&mut p, stay_rect, 12.0, accent, rings[Elem::DialogStay as usize] * dialog_alpha);
            if !leave.is_empty() {
                let (lh, lp) = (hovers[Elem::DialogLeave as usize], presses[Elem::DialogLeave as usize]);
                let lift_l = (-1.5 * lh + 1.5 * lp) * motion;
                let leave_rect = leave_r.offset(0.0, lift_l);
                p.fill_bordered(leave_rect, 12.0, WHITE, (0.04 + 0.05 * lh) * dialog_alpha, WHITE, (0.14 + 0.10 * lh) * dialog_alpha, 1.0);
                let leave_rest = dialog_layout.leave;
                p.text(leave, &DIALOG_BUTTON, leave_rest.x + leave_rest.w / 2.0, leave_rest.y + 26.0, Align::Center, CARD_TEXT, dialog_alpha, rise + lift_l);
                focus_ring(&mut p, leave_rect, 12.0, accent, rings[Elem::DialogLeave as usize] * dialog_alpha);
            }
        }
    }
}

/// The window's own minimize and close buttons.
fn window_buttons() -> (Rect, Rect) {
    (Rect::new(WINDOW_W - 92.0, 8.0, 38.0, 28.0), Rect::new(WINDOW_W - 48.0, 8.0, 38.0, 28.0))
}

/// The icon and text of a big button, centered in it.
fn button_face(p: &mut Painter, face: (&str, Option<Icon>), rect: &Rect, alpha: f32, shift: f32) {
    let (text, icon) = face;
    let text_w = p.assets.measure(text, &BUTTON);
    let icon_w = if icon.is_some() { 20.0 + 10.0 } else { 0.0 };
    let total = icon_w + text_w;
    let x = rect.x + rect.w / 2.0 - total / 2.0;
    let cy = rect.y + rect.h / 2.0;
    if let Some(icon) = icon {
        p.icon(icon, 20.0, 2.2, x + 10.0, cy, INK, alpha, shift);
    }
    p.text(text, &BUTTON_DARK, x + icon_w, cy + 6.0, Align::Left, INK, alpha, shift);
}

/// The keyboard's mark, well away from the shape it marks, so it can be seen on any part of the sky.
fn focus_ring(p: &mut Painter, rect: Rect, radius: f32, accent: Color, amount: f32) {
    if amount <= 0.003 {
        return;
    }
    let offset = 3.0 + 3.0 * (1.0 - amount);
    p.fill_bordered(rect.grown(offset), radius + offset, BLACK, 0.0, accent.mix(WHITE, 0.25), 0.95 * amount, 2.0);
}

/// "0,9 GB" of the installed size.
pub fn size_text(size_mb: u32) -> String {
    let gb = size_mb as f32 / 1024.0;
    let tenths = (gb * 10.0).ceil() as u32;
    format!("{}{}{} {}", tenths / 10, tr().decimal, tenths % 10, tr().gb)
}
