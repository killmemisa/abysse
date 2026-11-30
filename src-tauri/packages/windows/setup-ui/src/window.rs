//! The real window. One thread keeps the messages going, also while the window is dragged, and answers NSIS at
//! once; another paints, so that neither a drag nor a slow frame holds the other back.
//!
//! The window has no system frame but stays a normal Windows window: DWM gives it its shadow, the rounded corners
//! of Windows 11, and the open, close and minimize animations. The buttons are real but invisible child windows
//! lying exactly over what is drawn: they bring keyboard focus, Enter, Esc and the screen reader.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicIsize, AtomicU32, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

use windows::core::{w, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, COLORREF, HANDLE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDCW, CreateDIBSection, CreateSolidBrush, DeleteDC, DeleteObject, ExtCreateRegion, GdiFlush, GetDC, GetMonitorInfoW,
    MonitorFromPoint, MonitorFromWindow, ReleaseDC, SelectClipRgn, SelectObject, ScreenToClient, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
    MONITORINFO, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST, RGNDATA, SRCCOPY,
};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_MULTITHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::{
    CreateWaitableTimerExW, OpenProcess, SetWaitableTimer, Sleep, WaitForSingleObject, CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, INFINITE, PROCESS_SYNCHRONIZE, TIMER_ALL_ACCESS,
};
use windows::Win32::UI::Controls::{InitCommonControlsEx, ICC_PROGRESS_CLASS, INITCOMMONCONTROLSEX, MARGINS, PBM_SETPOS, PBM_SETRANGE32};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, GetSystemMetricsForDpi, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetActiveWindow, GetFocus, ReleaseCapture, SetCapture, SetFocus, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT, VK_DOWN, VK_ESCAPE, VK_LEFT, VK_RIGHT, VK_TAB, VK_UP,
};
use windows::Win32::UI::Shell::{FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, ShellExecuteW, FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH};
use windows::Win32::UI::WindowsAndMessaging::*;

use crate::compose::Compositor;
use crate::preview::{script, Player, Step, SCENES};
use crate::scene::{Control, Effect, Elem, Event, Params, Scene, Shared, NSIS_IDLE, PROGRESS_BOX, STAGE_EXTRACT, STAGE_PREWARM, STATUS_BOX, WINDOW_H, WINDOW_W};
use crate::i18n::{product, tr};
use crate::stats::Stats;
use crate::Options;

// NSIS talks to the message window with these; see installer.nsi.
const UI_QUERY: u32 = 0x8001;
const UI_FOLDER_ERROR: u32 = 0x8002;
const UI_BEGIN: u32 = 0x8003;
const UI_STAGE: u32 = 0x8004;
const UI_PROGRESS: u32 = 0x8005;
const UI_DONE: u32 = 0x8006;
const UI_FAILED: u32 = 0x8007;
const UI_EXIT: u32 = 0x8008;
const UI_SET_FRESH: u32 = 0x8009;
const REPLY_CONTINUE: isize = 0x5631;
const REPLY_ABORT: isize = 0x5632;
const REPLY_STATE: isize = 0x5700;
const REPLY_DESKTOP: isize = 0x10;

const WM_MOUSELEAVE: u32 = 0x02A3;
const WM_APP_READY: u32 = 0x8040;
const WM_APP_FAILED: u32 = 0x8041;
const WM_APP_EFFECT: u32 = 0x8042;
const WM_APP_TEST_DPI: u32 = 0x8043;

const CONTROL_BASE: i32 = 100;
const ID_STATUS: i32 = 300;
const ID_PROGRESS: i32 = 301;
const IDOK_: i32 = 1;
const IDCANCEL_: i32 = 2;

struct Ui {
    tx: Sender<Event>,
    shared: Arc<Shared>,
    main: AtomicIsize,
    controls: Mutex<Vec<(Elem, isize)>>,
    status: AtomicIsize,
    progress: AtomicIsize,
    default_id: AtomicI32,
    last_focus: AtomicIsize,
    pending_text: Mutex<String>,
    hot: AtomicU32,
    capture: AtomicU32,
    tracking: AtomicBool,
    repaint_all: AtomicBool,
    shown: AtomicBool,
    pinned_dpi: bool,
    no_activate: bool,
    preview: bool,
    token: String,
    display_changed: AtomicBool,
    monitor: AtomicIsize,
}

static UI: OnceLock<Ui> = OnceLock::new();
/// The share of its full size the window is drawn at on a screen too small for it (an f32's bits).
static FIT: AtomicU32 = AtomicU32::new(0x3F80_0000);

fn fit() -> f32 {
    f32::from_bits(FIT.load(Ordering::SeqCst))
}

fn ui() -> &'static Ui {
    UI.get().expect("window state")
}

fn hwnd(value: isize) -> HWND {
    HWND(value as *mut c_void)
}

fn system_animations_on() -> bool {
    let mut enabled = windows::core::BOOL(1);
    unsafe {
        let _ = SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, Some(&mut enabled as *mut _ as *mut c_void), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0));
    }
    enabled.as_bool()
}

#[repr(C)]
struct OsVersion {
    size: u32,
    major: u32,
    minor: u32,
    build: u32,
    platform: u32,
    service_pack: [u16; 128],
}

#[link(name = "ntdll", kind = "raw-dylib")]
extern "system" {
    fn RtlGetVersion(info: *mut OsVersion) -> i32;
}

fn is_windows_11() -> bool {
    let mut info = OsVersion { size: std::mem::size_of::<OsVersion>() as u32, major: 0, minor: 0, build: 0, platform: 0, service_pack: [0; 128] };
    unsafe { RtlGetVersion(&mut info) == 0 && info.build >= 22000 }
}

fn is_remote() -> bool {
    unsafe { GetSystemMetrics(SM_REMOTESESSION) != 0 }
}

pub fn run(mut o: Options) -> i32 {
    if let Ok(extra) = std::env::var("ABYSSE_SETUP_UI_ARGS") {
        apply_extra(&mut o, &extra);
    }
    if o.backdrop {
        return run_backdrop(&o);
    }
    match run_window(o) {
        Ok(code) => code,
        Err(_) => 3,
    }
}

/// Test runs add options through the environment, since NSIS builds the command line.
fn apply_extra(o: &mut Options, extra: &str) {
    let mut parts = extra.split('|');
    while let Some(name) = parts.next() {
        match name {
            "--stats" => o.stats = parts.next().map(str::to_string),
            "--no-activate" => o.no_activate = true,
            "--topmost" => o.topmost = true,
            "--reduced-motion" => o.reduced = Some(true),
            "--remote" => o.remote = true,
            "--dpi" => o.dpi = parts.next().and_then(|v| v.parse().ok()),
            "--position" => {
                if let Some(value) = parts.next() {
                    let mut numbers = value.split(',').filter_map(|v| v.parse::<i32>().ok());
                    if let (Some(x), Some(y)) = (numbers.next(), numbers.next()) {
                        o.position = Some((x, y));
                    }
                }
            }
            _ => {}
        }
    }
}

fn run_window(o: Options) -> windows::core::Result<i32> {
    let (tx, rx) = channel::<Event>();
    let shared = Arc::new(Shared::new(&o.dir, o.desktop));
    unsafe {
        let instance = GetModuleHandleW(None)?.into();
        let init = INITCOMMONCONTROLSEX { dwSize: std::mem::size_of::<INITCOMMONCONTROLSEX>() as u32, dwICC: ICC_PROGRESS_CLASS };
        let _ = InitCommonControlsEx(&init);

        let mut cursor = POINT::default();
        let _ = GetCursorPos(&mut cursor);
        let monitor = MonitorFromPoint(cursor, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        let _ = GetMonitorInfoW(monitor, &mut info);
        let (mut dpi_x, mut dpi_y) = (96u32, 96u32);
        let _ = GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
        let dpi = o.dpi.unwrap_or(dpi_x).clamp(72, 480);
        let work = info.rcWork;
        // A screen whose free area is smaller than the window gets the whole window drawn smaller.
        let full = dpi as f32 / 96.0;
        let fit = if o.dpi.is_some() {
            1.0
        } else {
            let room_w = (work.right - work.left) as f32 * 0.96 / (WINDOW_W * full);
            let room_h = (work.bottom - work.top) as f32 * 0.94 / (WINDOW_H * full);
            room_w.min(room_h).clamp(0.6, 1.0)
        };
        FIT.store(fit.to_bits(), Ordering::SeqCst);
        let scale = full * fit;
        let (w, h) = ((WINDOW_W * scale).round() as i32, (WINDOW_H * scale).round() as i32);
        let (x, y) = o.position.unwrap_or((work.left + (work.right - work.left - w) / 2, work.top + (work.bottom - work.top - h) / 2));

        let icon = LoadIconW(Some(instance), PCWSTR(1 as *const u16)).unwrap_or_default();
        let class = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(main_proc),
            hInstance: instance,
            hIcon: icon,
            hIconSm: icon,
            hCursor: LoadCursorW(None, IDC_ARROW)?,
            hbrBackground: CreateSolidBrush(COLORREF(0x000A_0607)),
            lpszClassName: w!("AbysseSetupWindow"),
            ..Default::default()
        };
        RegisterClassExW(&class);

        let title = HSTRING::from(crate::i18n::fill(if o.uninstall { tr().title_uninstall } else { tr().title_install }, product(), ""));
        let mut ex_style = WINDOW_EX_STYLE(0);
        if o.no_activate {
            ex_style |= WS_EX_NOACTIVATE;
        }
        if o.topmost {
            ex_style |= WS_EX_TOPMOST;
        }
        let token = o.token.clone();
        UI.set(Ui {
            tx: tx.clone(),
            shared: shared.clone(),
            main: AtomicIsize::new(0),
            controls: Mutex::new(Vec::new()),
            status: AtomicIsize::new(0),
            progress: AtomicIsize::new(0),
            default_id: AtomicI32::new(0),
            last_focus: AtomicIsize::new(0),
            pending_text: Mutex::new(String::new()),
            hot: AtomicU32::new(0),
            capture: AtomicU32::new(0),
            tracking: AtomicBool::new(false),
            repaint_all: AtomicBool::new(true),
            shown: AtomicBool::new(false),
            pinned_dpi: o.dpi.is_some(),
            no_activate: o.no_activate,
            preview: o.preview,
            token,
            display_changed: AtomicBool::new(false),
            monitor: AtomicIsize::new(0),
        })
        .ok();

        let main = CreateWindowExW(
            ex_style,
            w!("AbysseSetupWindow"),
            &title,
            WS_POPUP | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPSIBLINGS,
            x,
            y,
            w,
            h,
            None,
            None,
            Some(instance),
            None,
        )?;
        ui().main.store(main.0 as isize, Ordering::SeqCst);
        set_icons(main, dpi);

        // The system's shadow needs a frame reaching into the client area; everything drawn there is opaque.
        let margins = MARGINS { cxLeftWidth: 1, cxRightWidth: 1, cyTopHeight: 1, cyBottomHeight: 1 };
        let _ = DwmExtendFrameIntoClientArea(main, &margins);
        let dark = windows::core::BOOL(1);
        let _ = DwmSetWindowAttribute(main, DWMWA_USE_IMMERSIVE_DARK_MODE, &dark as *const _ as *const c_void, 4);
        let corners = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(main, DWMWA_WINDOW_CORNER_PREFERENCE, &corners as *const _ as *const c_void, 4);
        // rgba(255,255,255,.09) of the concept over its dark.
        let border = COLORREF(0x0020_1D1D);
        let _ = DwmSetWindowAttribute(main, DWMWA_BORDER_COLOR, &border as *const _ as *const c_void, 4);
        SetWindowPos(main, None, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED)?;
        // Moves while the window is being made are not moves to another display.
        ui().monitor.store(MonitorFromWindow(main, MONITOR_DEFAULTTONEAREST).0 as isize, Ordering::SeqCst);
        ui().display_changed.store(false, Ordering::SeqCst);

        create_controls(main, instance)?;

        if o.parent != 0 {
            let parent = o.parent;
            std::thread::spawn(move || watch_parent(parent));
        }
        let main_value = main.0 as isize;
        std::thread::Builder::new().stack_size(4 * 1024 * 1024).spawn(move || render_thread(main_value, o, rx, shared, scale)).ok();

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            if msg.message == WM_KEYDOWN {
                let key = msg.wParam.0 as u16;
                if key == VK_TAB.0 || key == VK_LEFT.0 || key == VK_RIGHT.0 || key == VK_UP.0 || key == VK_DOWN.0 {
                    let _ = ui().tx.send(Event::KeyboardMode(true));
                }
            }
            if msg.message == WM_LBUTTONDOWN || msg.message == WM_NCLBUTTONDOWN {
                let _ = ui().tx.send(Event::KeyboardMode(false));
            }
            if !IsDialogMessageW(main, &msg).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        Ok(msg.wParam.0 as i32)
    }
}

/// When the installer is gone there is nothing left to show.
fn watch_parent(pid: u32) {
    unsafe {
        if let Ok(handle) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
            WaitForSingleObject(handle, INFINITE);
            let _ = CloseHandle(handle);
            std::process::exit(0);
        }
    }
}

/// The window's icons for a DPI, each from its own frame of setup-ui.ico: the taskbar and Alt+Tab never stretch one.
unsafe fn set_icons(window: HWND, dpi: u32) {
    let instance = GetModuleHandleW(None).ok().map(Into::into);
    for (kind, metric) in [(ICON_SMALL, SM_CXSMICON), (ICON_BIG, SM_CXICON)] {
        let side = GetSystemMetricsForDpi(metric, dpi);
        if let Ok(icon) = LoadImageW(instance, PCWSTR(1 as *const u16), IMAGE_ICON, side, side, LR_DEFAULTCOLOR) {
            SendMessageW(window, WM_SETICON, Some(WPARAM(kind as usize)), Some(LPARAM(icon.0 as isize)));
        }
    }
}

unsafe fn create_controls(main: HWND, instance: windows::Win32::Foundation::HINSTANCE) -> windows::core::Result<()> {
    let mut handles = Vec::new();
    for elem in Elem::ALL {
        let style = if elem == Elem::Toggle {
            WINDOW_STYLE(BS_CHECKBOX as u32 | BS_NOTIFY as u32)
        } else {
            WINDOW_STYLE(BS_PUSHBUTTON as u32 | BS_NOTIFY as u32)
        };
        let control = CreateWindowExW(
            WS_EX_LAYERED,
            w!("BUTTON"),
            PCWSTR::null(),
            WS_CHILD | WS_TABSTOP | style,
            0,
            0,
            1,
            1,
            Some(main),
            Some(HMENU((CONTROL_BASE + elem as i32) as *mut c_void)),
            Some(instance),
            None,
        )?;
        let _ = SetLayeredWindowAttributes(control, COLORREF(0), 0, LWA_ALPHA);
        handles.push((elem, control.0 as isize));
    }
    *ui().controls.lock().unwrap() = handles;
    let status = CreateWindowExW(
        WS_EX_LAYERED,
        w!("STATIC"),
        PCWSTR::null(),
        WS_CHILD | WS_VISIBLE,
        0,
        0,
        1,
        1,
        Some(main),
        Some(HMENU(ID_STATUS as *mut c_void)),
        Some(instance),
        None,
    )?;
    let _ = SetLayeredWindowAttributes(status, COLORREF(0), 0, LWA_ALPHA);
    ui().status.store(status.0 as isize, Ordering::SeqCst);
    let progress = CreateWindowExW(
        WS_EX_LAYERED,
        w!("msctls_progress32"),
        &HSTRING::from(tr().progress_name),
        WS_CHILD,
        0,
        0,
        1,
        1,
        Some(main),
        Some(HMENU(ID_PROGRESS as *mut c_void)),
        Some(instance),
        None,
    )?;
    let _ = SetLayeredWindowAttributes(progress, COLORREF(0), 0, LWA_ALPHA);
    SendMessageW(progress, PBM_SETRANGE32, Some(WPARAM(0)), Some(LPARAM(100)));
    ui().progress.store(progress.0 as isize, Ordering::SeqCst);
    sync_controls();
    Ok(())
}

fn sync_controls() {
    let ui = ui();
    let specs: Vec<Control> = ui.shared.controls.lock().unwrap().clone();
    let handles = ui.controls.lock().unwrap().clone();
    let mut default_handle = 0isize;
    unsafe {
        let focused = GetFocus();
        let main = hwnd(ui.main.load(Ordering::SeqCst));
        // Nothing or the window itself: the first sync, or a screen whose controls have all gone.
        let mut focus_lost = focused.0.is_null() || focused == main;
        for (elem, handle) in &handles {
            let control = hwnd(*handle);
            if let Some(spec) = specs.iter().find(|c| c.elem == *elem) {
                let r = spec.rect;
                let _ = MoveWindow(control, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, false);
                let _ = SetWindowTextW(control, &HSTRING::from(spec.name.as_str()));
                if let Some(checked) = spec.checked {
                    SendMessageW(control, BM_SETCHECK, Some(WPARAM(if checked { 1 } else { 0 })), None);
                }
                let _ = ShowWindow(control, SW_SHOWNA);
                if spec.default {
                    ui.default_id.store(CONTROL_BASE + *elem as i32, Ordering::SeqCst);
                    default_handle = *handle;
                }
            } else {
                if focused == control {
                    focus_lost = true;
                }
                let _ = ShowWindow(control, SW_HIDE);
            }
        }
        if default_handle == 0 {
            ui.default_id.store(0, Ordering::SeqCst);
        }
        if focus_lost && !ui.no_activate && GetActiveWindow() == main {
            let _ = SetFocus(Some(if default_handle != 0 { hwnd(default_handle) } else { main }));
        }
    }
}

fn hit_test(x: i32, y: i32) -> Elem {
    let specs = ui().shared.controls.lock().unwrap();
    specs.iter().find(|c| c.rect.contains(x, y)).map(|c| c.elem).unwrap_or(Elem::None)
}

fn loword(v: isize) -> i32 {
    (v & 0xFFFF) as i16 as i32
}

fn hiword(v: isize) -> i32 {
    ((v >> 16) & 0xFFFF) as i16 as i32
}

unsafe extern "system" fn main_proc(window: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let ui = ui();
    match msg {
        WM_NCCALCSIZE => {
            if wparam.0 != 0 {
                return LRESULT(0);
            }
        }
        WM_NCHITTEST => {
            let mut point = POINT { x: loword(lparam.0), y: hiword(lparam.0) };
            let _ = ScreenToClient(window, &mut point);
            return LRESULT(if hit_test(point.x, point.y) != Elem::None { HTCLIENT as isize } else { HTCAPTION as isize });
        }
        WM_ERASEBKGND => {
            if ui.shown.load(Ordering::SeqCst) {
                return LRESULT(1);
            }
        }
        WM_PAINT => {
            let mut paint = windows::Win32::Graphics::Gdi::PAINTSTRUCT::default();
            let _ = windows::Win32::Graphics::Gdi::BeginPaint(window, &mut paint);
            let _ = windows::Win32::Graphics::Gdi::EndPaint(window, &paint);
            ui.repaint_all.store(true, Ordering::SeqCst);
            return LRESULT(0);
        }
        WM_MOUSEMOVE => {
            let elem = hit_test(loword(lparam.0), hiword(lparam.0));
            if ui.hot.swap(elem as u32, Ordering::SeqCst) != elem as u32 {
                let _ = ui.tx.send(Event::Hot(elem));
            }
            if !ui.tracking.swap(true, Ordering::SeqCst) {
                let mut track = TRACKMOUSEEVENT { cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: window, dwHoverTime: 0 };
                let _ = TrackMouseEvent(&mut track);
            }
            return LRESULT(0);
        }
        WM_MOUSELEAVE => {
            ui.tracking.store(false, Ordering::SeqCst);
            ui.hot.store(0, Ordering::SeqCst);
            let _ = ui.tx.send(Event::Hot(Elem::None));
            return LRESULT(0);
        }
        WM_LBUTTONDOWN => {
            let elem = hit_test(loword(lparam.0), hiword(lparam.0));
            ui.capture.store(elem as u32, Ordering::SeqCst);
            if elem != Elem::None {
                SetCapture(window);
                let _ = ui.tx.send(Event::Down(elem));
            }
            return LRESULT(0);
        }
        WM_LBUTTONUP => {
            let down = Elem::from_u32(ui.capture.swap(0, Ordering::SeqCst));
            let _ = ReleaseCapture();
            let _ = ui.tx.send(Event::Up);
            if down != Elem::None && hit_test(loword(lparam.0), hiword(lparam.0)) == down {
                let _ = ui.tx.send(Event::Click(down));
            }
            return LRESULT(0);
        }
        WM_SETCURSOR => {
            if (lparam.0 & 0xFFFF) as u32 == HTCLIENT {
                let elem = Elem::from_u32(ui.hot.load(Ordering::SeqCst));
                let id = if elem.is_action() { IDC_HAND } else { IDC_ARROW };
                if let Ok(cursor) = LoadCursorW(None, id) {
                    SetCursor(Some(cursor));
                }
                return LRESULT(1);
            }
        }
        WM_COMMAND => {
            let id = (wparam.0 & 0xFFFF) as i32;
            let code = ((wparam.0 >> 16) & 0xFFFF) as u32;
            if id == IDOK_ {
                let _ = ui.tx.send(Event::Enter);
            } else if id == IDCANCEL_ {
                let _ = ui.tx.send(Event::Escape);
            } else if id >= CONTROL_BASE && id < CONTROL_BASE + 20 {
                let elem = Elem::from_u32((id - CONTROL_BASE) as u32);
                match code {
                    BN_CLICKED => {
                        let _ = ui.tx.send(Event::Click(elem));
                    }
                    BN_SETFOCUS => {
                        let _ = ui.tx.send(Event::Focus(elem));
                    }
                    BN_KILLFOCUS => {
                        let _ = ui.tx.send(Event::Focus(Elem::None));
                    }
                    _ => {}
                }
            }
            return LRESULT(0);
        }
        DM_GETDEFID => {
            let id = ui.default_id.load(Ordering::SeqCst);
            if id != 0 {
                return LRESULT(((DC_HASDEFID as isize) << 16) | id as isize);
            }
            return LRESULT(0);
        }
        WM_KEYDOWN => {
            if wparam.0 as u16 == VK_ESCAPE.0 {
                let _ = ui.tx.send(Event::Escape);
                return LRESULT(0);
            }
        }
        WM_ACTIVATE => {
            // Like a dialog: the focus comes back to where it was, at first to the main button.
            if (wparam.0 & 0xFFFF) as u32 == WA_INACTIVE {
                ui.last_focus.store(GetFocus().0 as isize, Ordering::SeqCst);
            } else {
                let last = hwnd(ui.last_focus.load(Ordering::SeqCst));
                let id = ui.default_id.load(Ordering::SeqCst);
                let target = if !last.0.is_null() && IsWindowVisible(last).as_bool() { Some(last) } else { GetDlgItem(Some(window), id).ok() };
                let _ = SetFocus(target.or(Some(window)));
            }
            return LRESULT(0);
        }
        WM_CLOSE => {
            let _ = ui.tx.send(Event::CloseRequest);
            return LRESULT(0);
        }
        WM_SIZE => {
            let _ = ui.tx.send(Event::Minimized(wparam.0 as u32 == SIZE_MINIMIZED));
            ui.repaint_all.store(true, Ordering::SeqCst);
        }
        WM_DPICHANGED => {
            set_icons(window, (wparam.0 & 0xFFFF) as u32);
            if !ui.pinned_dpi {
                let dpi = (wparam.0 & 0xFFFF) as f32;
                let r = &*(lparam.0 as *const RECT);
                let _ = SetWindowPos(window, None, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE);
                let _ = ui.tx.send(Event::Scale(dpi / 96.0 * fit()));
            }
            ui.display_changed.store(true, Ordering::SeqCst);
            return LRESULT(0);
        }
        WM_APP_TEST_DPI => {
            let mut r = RECT::default();
            let _ = GetWindowRect(window, &mut r);
            let k = wparam.0 as f32 / 96.0 * fit();
            let _ = SetWindowPos(window, None, r.left, r.top, (WINDOW_W * k).round() as i32, (WINDOW_H * k).round() as i32, SWP_NOZORDER | SWP_NOACTIVATE);
            let _ = ui.tx.send(Event::Scale(k));
            return LRESULT(0);
        }
        WM_DISPLAYCHANGE => {
            ui.display_changed.store(true, Ordering::SeqCst);
        }
        WM_MOVE => {
            // Dragged onto another display, which may refresh at another rate: the frames follow it.
            let monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST).0 as isize;
            if ui.monitor.swap(monitor, Ordering::SeqCst) != monitor {
                ui.display_changed.store(true, Ordering::SeqCst);
            }
        }
        WM_SETTINGCHANGE => {
            if wparam.0 as u32 == SPI_SETCLIENTAREAANIMATION.0 {
                let _ = ui.tx.send(Event::Reduced(!system_animations_on()));
            }
        }
        WM_APP_READY => {
            create_message_window();
            let _ = ShowWindow(window, if ui.no_activate { SW_SHOWNOACTIVATE } else { SW_SHOW });
            if !ui.no_activate {
                let _ = SetForegroundWindow(window);
            }
            ui.shown.store(true, Ordering::SeqCst);
            ui.repaint_all.store(true, Ordering::SeqCst);
            return LRESULT(0);
        }
        WM_APP_FAILED => {
            std::process::exit(3);
        }
        WM_APP_EFFECT => {
            let effects: Vec<Effect> = std::mem::take(&mut *ui.shared.effects.lock().unwrap());
            for effect in effects {
                apply_effect(window, effect);
            }
            return LRESULT(0);
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            return LRESULT(0);
        }
        _ => {}
    }
    DefWindowProcW(window, msg, wparam, lparam)
}

unsafe fn apply_effect(window: HWND, effect: Effect) {
    let ui = ui();
    match effect {
        Effect::SyncControls => sync_controls(),
        Effect::Minimize => {
            let _ = ShowWindow(window, SW_MINIMIZE);
        }
        Effect::Hide => {
            let _ = ShowWindow(window, SW_HIDE);
            if ui.preview {
                PostQuitMessage(0);
            }
        }
        Effect::Quit => PostQuitMessage(0),
        Effect::PickFolder(current) => {
            let owner = window.0 as isize;
            let tx = ui.tx.clone();
            std::thread::spawn(move || pick_folder(owner, current, tx));
        }
        Effect::OpenUrl(url) => {
            ShellExecuteW(None, w!("open"), &HSTRING::from(url), PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL);
        }
        Effect::Attention => {
            // Blinks in the taskbar only if the window is not in front.
            let info = FLASHWINFO {
                cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
                hwnd: window,
                dwFlags: FLASHW_TRAY | FLASHW_TIMERNOFG,
                uCount: 0,
                dwTimeout: 0,
            };
            let _ = FlashWindowEx(&info);
        }
        Effect::Status(text, percent) => {
            // They lie where their text is drawn, for whoever follows the reader's focus on screen.
            let mut client = RECT::default();
            let _ = GetClientRect(window, &mut client);
            let k = client.right as f32 / WINDOW_W;
            let place = |x: f32, y: f32, w: f32, h: f32| ((x * k) as i32, (y * k) as i32, (w * k) as i32, (h * k) as i32);
            let status = hwnd(ui.status.load(Ordering::SeqCst));
            let (x, y, w, h) = place(STATUS_BOX.x, STATUS_BOX.y, STATUS_BOX.w, STATUS_BOX.h);
            let _ = MoveWindow(status, x, y, w, h, false);
            let _ = SetWindowTextW(status, &HSTRING::from(text.as_str()));
            let progress = hwnd(ui.progress.load(Ordering::SeqCst));
            let (x, y, w, h) = place(PROGRESS_BOX.x, PROGRESS_BOX.y, PROGRESS_BOX.w, PROGRESS_BOX.h);
            let _ = MoveWindow(progress, x, y, w, h, false);
            if percent >= 0 {
                let _ = ShowWindow(progress, SW_SHOWNA);
                let _ = SendMessageW(progress, PBM_SETPOS, Some(WPARAM(percent as usize)), None);
            } else {
                let _ = ShowWindow(progress, SW_HIDE);
            }
        }
    }
}

/// A folder picked here stays a choice of where the product goes: picking a non-empty folder or a drive means inside it.
fn normalized_folder(picked: &str) -> String {
    let path = picked.trim_end_matches('\\');
    if path.len() <= 2 {
        return format!("{path}\\{}", product());
    }
    let last = path.rsplit('\\').next().unwrap_or("");
    if last.eq_ignore_ascii_case(product()) {
        return path.to_string();
    }
    let root = std::path::Path::new(path);
    if root.join("uninstall.exe").exists() {
        return path.to_string();
    }
    let empty = std::fs::read_dir(root).map(|mut entries| entries.next().is_none()).unwrap_or(false);
    if empty {
        path.to_string()
    } else {
        format!("{path}\\{}", product())
    }
}

fn pick_folder(owner: isize, current: String, tx: Sender<Event>) {
    let _ = tx.send(Event::FolderDialog(true));
    let picked = (|| -> windows::core::Result<Option<String>> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            dialog.SetOptions(FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR | FOS_PATHMUSTEXIST)?;
            dialog.SetTitle(&HSTRING::from(crate::i18n::fill(tr().pick_folder, product(), "")))?;
            let mut start = std::path::PathBuf::from(&current);
            while !start.exists() {
                if !start.pop() {
                    break;
                }
            }
            if let Some(text) = start.to_str() {
                if let Ok(item) = SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(text), None) {
                    let _ = dialog.SetFolder(&item);
                }
            }
            if dialog.Show(Some(hwnd(owner))).is_err() {
                return Ok(None);
            }
            let item = dialog.GetResult()?;
            let name: PWSTR = item.GetDisplayName(SIGDN_FILESYSPATH)?;
            let text = name.to_string().unwrap_or_default();
            windows::Win32::System::Com::CoTaskMemFree(Some(name.0 as *const c_void));
            Ok(Some(text))
        }
    })();
    let _ = tx.send(Event::FolderDialog(false));
    if let Ok(Some(path)) = picked {
        if !path.is_empty() {
            let _ = tx.send(Event::FolderPicked(normalized_folder(&path)));
        }
    }
}

fn create_message_window() {
    let ui = ui();
    if ui.token.is_empty() {
        return;
    }
    unsafe {
        let Ok(instance) = GetModuleHandleW(None) else { return };
        let class_name = HSTRING::from(format!("AbysseSetupUI.{}", ui.token));
        let class = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(nsis_proc),
            hInstance: instance.into(),
            lpszClassName: PCWSTR(class_name.as_ptr()),
            ..Default::default()
        };
        RegisterClassExW(&class);
        let _ = CreateWindowExW(WINDOW_EX_STYLE(0), &class_name, w!("AbysseSetupUI"), WS_POPUP, 0, 0, 0, 0, None, None, Some(instance.into()), None);
    }
}

/// NSIS's side of the conversation. It waits for each answer, so nothing here takes time.
unsafe extern "system" fn nsis_proc(window: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let ui = ui();
    match msg {
        UI_QUERY => {
            let mut reply = REPLY_STATE + ui.shared.nsis_state.load(Ordering::SeqCst) as isize;
            if ui.shared.desktop.load(Ordering::SeqCst) {
                reply += REPLY_DESKTOP;
            }
            return LRESULT(reply);
        }
        UI_FOLDER_ERROR => {
            let text = ui.pending_text.lock().unwrap().clone();
            ui.shared.nsis_state.store(NSIS_IDLE, Ordering::SeqCst);
            let _ = ui.tx.send(Event::FolderError(text));
            return LRESULT(REPLY_CONTINUE);
        }
        UI_BEGIN => {
            ui.shared.nsis_state.store(NSIS_IDLE, Ordering::SeqCst);
            let _ = ui.tx.send(Event::Begin);
            return LRESULT(REPLY_CONTINUE);
        }
        UI_STAGE => {
            // Before the answer, so that NSIS writes its first file only after the gate has shut.
            let stage = wparam.0 as u32;
            if (stage == STAGE_EXTRACT && lparam.0 == 0) || stage == STAGE_PREWARM {
                ui.shared.shut_gate();
            }
            let _ = ui.tx.send(Event::Stage(stage, lparam.0 as u32));
            return LRESULT(if ui.shared.stop_requested() { REPLY_ABORT } else { REPLY_CONTINUE });
        }
        UI_PROGRESS => {
            let _ = ui.tx.send(Event::Progress(wparam.0 as u32));
            return LRESULT(if ui.shared.stop_requested() { REPLY_ABORT } else { REPLY_CONTINUE });
        }
        UI_DONE => {
            let text = match wparam.0 {
                1 => crate::i18n::fill(tr().removed_kept, product(), ""),
                2 => crate::i18n::fill(tr().removed_deleted, product(), ""),
                3 => ui.pending_text.lock().unwrap().clone(),
                _ => String::new(),
            };
            let _ = ui.tx.send(Event::Done(text));
            return LRESULT(REPLY_CONTINUE);
        }
        UI_FAILED => {
            let text = ui.pending_text.lock().unwrap().clone();
            let _ = ui.tx.send(Event::Failed { text, link: wparam.0 != 0 });
            return LRESULT(REPLY_CONTINUE);
        }
        UI_EXIT => {
            let _ = ui.tx.send(Event::Exit);
            return LRESULT(REPLY_CONTINUE);
        }
        UI_SET_FRESH => {
            let _ = ui.tx.send(Event::Fresh(wparam.0 != 0));
            return LRESULT(REPLY_CONTINUE);
        }
        WM_SETTEXT => {
            let text = PCWSTR(lparam.0 as *const u16).to_string().unwrap_or_default();
            *ui.pending_text.lock().unwrap() = text;
            return LRESULT(1);
        }
        WM_GETTEXT => {
            let folder: Vec<u16> = ui.shared.folder.lock().unwrap().encode_utf16().collect();
            let capacity = wparam.0;
            if capacity == 0 {
                return LRESULT(0);
            }
            let count = folder.len().min(capacity - 1);
            let target = lparam.0 as *mut u16;
            std::ptr::copy_nonoverlapping(folder.as_ptr(), target, count);
            *target.add(count) = 0;
            return LRESULT(count as isize);
        }
        WM_GETTEXTLENGTH => {
            return LRESULT(ui.shared.folder.lock().unwrap().encode_utf16().count() as isize);
        }
        _ => {}
    }
    DefWindowProcW(window, msg, wparam, lparam)
}

/// The frame buffer, a bitmap GDI can copy from.
struct Surface {
    dc: HDC,
    bitmap: HBITMAP,
    bits: *mut u32,
    w: i32,
    h: i32,
}

impl Surface {
    fn new(w: i32, h: i32) -> windows::core::Result<Self> {
        unsafe {
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits: *mut c_void = std::ptr::null_mut();
            let bitmap = CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
            let dc = CreateCompatibleDC(None);
            SelectObject(dc, bitmap.into());
            Ok(Surface { dc, bitmap, bits: bits as *mut u32, w, h })
        }
    }

    fn pixels(&mut self) -> &mut [u32] {
        unsafe { std::slice::from_raw_parts_mut(self.bits, (self.w * self.h) as usize) }
    }

    fn present(&self, window: HWND, rects: &[crate::gfx::IRect], full: bool) {
        unsafe {
            let target = GetDC(Some(window));
            if full || rects.len() > 96 {
                let _ = BitBlt(target, 0, 0, self.w, self.h, Some(self.dc), 0, 0, SRCCOPY);
            } else if rects.len() <= 4 {
                for r in rects {
                    let _ = BitBlt(target, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, Some(self.dc), r.x0, r.y0, SRCCOPY);
                }
            } else if !rects.is_empty() {
                // Many small spots go in one call: a clip region is much cheaper than a call per spot.
                let mut bound = rects[0];
                for r in rects {
                    bound = bound.union(*r);
                }
                let mut data = vec![0u32; 8 + rects.len() * 4];
                data[0] = 32;
                data[1] = 1;
                data[2] = rects.len() as u32;
                data[3] = (rects.len() * 16) as u32;
                data[4] = bound.x0 as u32;
                data[5] = bound.y0 as u32;
                data[6] = bound.x1 as u32;
                data[7] = bound.y1 as u32;
                for (i, r) in rects.iter().enumerate() {
                    let at = 8 + i * 4;
                    data[at] = r.x0 as u32;
                    data[at + 1] = r.y0 as u32;
                    data[at + 2] = r.x1 as u32;
                    data[at + 3] = r.y1 as u32;
                }
                let region = ExtCreateRegion(None, (data.len() * 4) as u32, data.as_ptr() as *const RGNDATA);
                if !region.is_invalid() {
                    SelectClipRgn(target, Some(region));
                    let _ = BitBlt(target, bound.x0, bound.y0, bound.x1 - bound.x0, bound.y1 - bound.y0, Some(self.dc), bound.x0, bound.y0, SRCCOPY);
                    SelectClipRgn(target, None);
                    let _ = DeleteObject(region.into());
                } else {
                    let _ = BitBlt(target, 0, 0, self.w, self.h, Some(self.dc), 0, 0, SRCCOPY);
                }
            }
            let _ = GdiFlush();
            ReleaseDC(Some(window), target);
        }
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteDC(self.dc);
            let _ = DeleteObject(self.bitmap.into());
        }
    }
}

#[repr(C)]
#[derive(Default)]
struct OpenAdapter {
    hdc: isize,
    adapter: u32,
    luid_low: u32,
    luid_high: i32,
    source: u32,
}

#[repr(C)]
#[derive(Default)]
struct WaitVblank {
    adapter: u32,
    device: u32,
    source: u32,
}

#[repr(C)]
struct CloseAdapter {
    adapter: u32,
}

#[link(name = "gdi32", kind = "raw-dylib")]
extern "system" {
    fn D3DKMTOpenAdapterFromHdc(p: *mut OpenAdapter) -> i32;
    fn D3DKMTWaitForVerticalBlankEvent(p: *const WaitVblank) -> i32;
    fn D3DKMTCloseAdapter(p: *const CloseAdapter) -> i32;
}

/// Holds the frames to the display's refresh; without one to follow, as over RDP, to a precise timer.
struct Pacer {
    adapter: Option<(u32, u32)>,
    per_frame: u32,
    vblank_ms: f64,
    timer: Option<HANDLE>,
    timer_period: f64,
    next: Instant,
    short_waits: u32,
    /// When the refresh the current frame started on came.
    anchor: Instant,
}

impl Pacer {
    fn new() -> Self {
        let timer = unsafe { CreateWaitableTimerExW(None, PCWSTR::null(), CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, TIMER_ALL_ACCESS.0).ok() };
        Pacer { adapter: None, per_frame: 1, vblank_ms: 0.0, timer, timer_period: 1.0 / 60.0, next: Instant::now(), short_waits: 0, anchor: Instant::now() }
    }

    /// Sleeps until `until`, to within a fraction of a millisecond.
    fn sleep_until(&self, until: Instant) {
        let now = Instant::now();
        if until <= now {
            return;
        }
        let left = until.duration_since(now).as_secs_f64();
        match self.timer {
            Some(timer) => unsafe {
                let due = -((left * 10_000_000.0) as i64);
                if SetWaitableTimer(timer, &due, 0, None, None, false).is_ok() {
                    WaitForSingleObject(timer, 100);
                } else {
                    Sleep((left * 1000.0) as u32);
                }
            },
            None => unsafe { Sleep((left * 1000.0).ceil() as u32) },
        }
    }

    fn close(&mut self) {
        if let Some((adapter, _)) = self.adapter.take() {
            unsafe {
                D3DKMTCloseAdapter(&CloseAdapter { adapter });
            }
        }
    }

    fn follow_display(&mut self, window: HWND) {
        self.close();
        unsafe {
            let monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
            if !GetMonitorInfoW(monitor, &mut info as *mut _ as *mut MONITORINFO).as_bool() {
                return;
            }
            let dc = CreateDCW(PCWSTR(info.szDevice.as_ptr()), PCWSTR(info.szDevice.as_ptr()), PCWSTR::null(), None);
            if dc.is_invalid() {
                return;
            }
            let mut open = OpenAdapter { hdc: dc.0 as isize, ..Default::default() };
            let status = D3DKMTOpenAdapterFromHdc(&mut open);
            let _ = DeleteDC(dc);
            if status != 0 {
                return;
            }
            let wait = WaitVblank { adapter: open.adapter, device: 0, source: open.source };
            // How fast the display runs decides how many refreshes one frame takes: as close to 90 frames a second
            // as whole refreshes allow. A rule of "at least 58" gave a 180 Hz display only 60 (three refreshes)
            // while 165 Hz got 82.
            let mut samples = [0f64; 8];
            for sample in samples.iter_mut() {
                let begin = Instant::now();
                if D3DKMTWaitForVerticalBlankEvent(&wait) != 0 {
                    D3DKMTCloseAdapter(&CloseAdapter { adapter: open.adapter });
                    return;
                }
                *sample = begin.elapsed().as_secs_f64() * 1000.0;
            }
            samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let period = samples[4];
            if !(1.0..=60.0).contains(&period) {
                D3DKMTCloseAdapter(&CloseAdapter { adapter: open.adapter });
                return;
            }
            self.vblank_ms = period;
            self.per_frame = ((1000.0 / period / 90.0).round() as u32).max(1);
            self.adapter = Some((open.adapter, open.source));
            self.short_waits = 0;
            self.anchor = Instant::now();
        }
    }

    fn use_timer(&mut self, fps: f64) {
        self.close();
        self.timer_period = 1.0 / fps;
        self.next = Instant::now();
        self.per_frame = 1;
        self.vblank_ms = 0.0;
    }

    fn name(&self) -> &'static str {
        if self.adapter.is_some() {
            "vblank"
        } else {
            "timer"
        }
    }

    fn wait(&mut self) {
        if let Some((adapter, source)) = self.adapter {
            let wait = WaitVblank { adapter, device: 0, source };
            // Refreshes count from the one the frame started on, not from where its drawing ended: a frame that ran
            // past a refresh no longer pushes the next one back by a refresh too. Waking late only makes this count
            // fewer refreshes, never more.
            let passed = (self.anchor.elapsed().as_secs_f64() * 1000.0 / self.vblank_ms) as u32;
            let waits = self.per_frame.saturating_sub(passed).max(1);
            let begin = Instant::now();
            let mut failed = false;
            for _ in 0..waits {
                unsafe {
                    if D3DKMTWaitForVerticalBlankEvent(&wait) != 0 {
                        failed = true;
                        break;
                    }
                }
            }
            self.anchor = Instant::now();
            let elapsed = begin.elapsed().as_secs_f64() * 1000.0;
            // A single wait may end at once when drawing finished just before a refresh; several cannot.
            if failed || (waits > 1 && elapsed < 1.0) {
                self.short_waits += 1;
                if self.short_waits > 8 || failed {
                    self.use_timer(60.0);
                }
            } else if waits > 1 {
                self.short_waits = 0;
            }
            return;
        }
        self.next += std::time::Duration::from_secs_f64(self.timer_period);
        let now = Instant::now();
        if self.next <= now {
            self.next = now;
            unsafe { Sleep(1) };
            return;
        }
        self.sleep_until(self.next);
    }

    /// Holds a drawn frame until the middle of the refresh before the one it is meant for. Handed over that far from a
    /// refresh it reliably reaches the screen on the next one, also when drawing it took longer than a refresh;
    /// handed over close to a refresh it races the compositor and lands on one refresh or the next.
    fn hold(&self) {
        if self.adapter.is_some() && self.per_frame > 1 {
            self.sleep_until(self.anchor + std::time::Duration::from_secs_f64((self.per_frame as f64 - 0.5) * self.vblank_ms / 1000.0));
        }
    }

    /// Whether a frame handed over at `presented` came too late for the refresh it was meant for.
    fn missed(&self, presented: Instant) -> bool {
        self.adapter.is_some() && presented.duration_since(self.anchor).as_secs_f64() * 1000.0 > self.per_frame as f64 * self.vblank_ms
    }
}

struct Playlist {
    names: Vec<String>,
    index: usize,
    player: Option<Player>,
    ends_at: f64,
}

fn render_thread(main: isize, o: Options, rx: Receiver<Event>, shared: Arc<Shared>, scale: f32) {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
    let window = hwnd(main);
    let reduced = o.reduced.unwrap_or_else(|| !system_animations_on());
    let hue = 288.0;
    let names: Vec<String> = if o.preview {
        match &o.scene {
            Some(name) => vec![name.clone()],
            None => SCENES.iter().map(|s| s.to_string()).collect(),
        }
    } else {
        Vec::new()
    };
    let mut playlist = Playlist { names, index: 0, player: None, ends_at: f64::INFINITY };
    let params = if let Some(first) = playlist.names.first().and_then(|n| script(n)) {
        let mut p = first.params;
        p.reduced = p.reduced || reduced;
        playlist.ends_at = first.length;
        playlist.player = Some(Player::new(first.steps));
        p
    } else {
        Params {
            own_border: o.own_border || !is_windows_11(),
            uninstall: o.uninstall,
            version: o.version.clone(),
            dir: o.dir.clone(),
            size_mb: o.size_mb,
            desktop: o.desktop,
            hue,
            reduced,
            fresh: o.fresh,
            data: o.data,
            data_folder: o.data_folder.clone(),
            dir_fixed: o.dir_fixed,
            auto: o.auto,
            restart: o.restart,
        }
    };
    let Ok(mut scene) = Scene::new(params, shared.clone(), scale) else {
        unsafe {
            let _ = PostMessageW(Some(window), WM_APP_FAILED, WPARAM(0), LPARAM(0));
        }
        return;
    };
    let (mut w, mut h) = scene.device_size();
    let Ok(mut surface) = Surface::new(w, h) else {
        unsafe {
            let _ = PostMessageW(Some(window), WM_APP_FAILED, WPARAM(0), LPARAM(0));
        }
        return;
    };
    let mut compositor = Compositor::new(w, h, scale, hue, 0.0);
    if let Some(text) = &o.failed_at_start {
        scene.event(Event::Failed { text: text.replace("\\n", "\n"), link: false });
    }
    // A first frame before showing, so nothing has to appear piecemeal.
    scene.start_clock(0.0);
    scene.advance(0.0);
    compositor.frame(&mut scene, 0.0, surface.pixels());
    deliver_effects(window, &shared);
    unsafe {
        let _ = PostMessageW(Some(window), WM_APP_READY, WPARAM(0), LPARAM(0));
    }
    while !ui().shown.load(Ordering::SeqCst) {
        unsafe { Sleep(1) };
    }
    let mut pacer = Pacer::new();
    let mut remote = o.remote || is_remote();
    if remote {
        pacer.use_timer(30.0);
    } else {
        pacer.follow_display(window);
        if pacer.adapter.is_none() {
            pacer.use_timer(60.0);
        }
    }
    apply_quality(&mut compositor, remote);
    let context = format!("scale {:.2}, reduced {}, remote {}", scale, reduced, remote);
    let mut stats = o.stats.clone().map(|path| Stats::new(path, o.stats_seconds, context, w, h));
    let clock = Instant::now();
    let mut scene_clock = 0.0f64;
    scene.start_clock(0.0);
    let mut last_check = 0.0f64;
    let mut dpi_change = o.dpi_change;
    let mut warmed = false;
    loop {
        pacer.wait();
        let begin = Instant::now();
        let now = clock.elapsed().as_secs_f64();
        let t = now - scene_clock;
        while let Ok(event) = rx.try_recv() {
            if let (Some(stats), Some(what)) = (stats.as_mut(), logged(&event)) {
                stats.event(what);
            }
            scene.event(event);
        }
        if let Some(player) = playlist.player.as_mut() {
            player.due(t, |step| match step {
                Step::Ev(event) => scene.event(event.clone()),
                Step::Pointer(x, y) => scene.set_pointer(*x, *y),
            });
        }
        if t >= playlist.ends_at {
            playlist.index += 1;
            match playlist.names.get(playlist.index).and_then(|n| script(n)) {
                Some(next) => {
                    let mut p = next.params;
                    p.reduced = p.reduced || reduced;
                    playlist.ends_at = next.length;
                    playlist.player = Some(Player::new(next.steps));
                    if let Ok(new_scene) = Scene::new(p, shared.clone(), scene.scale()) {
                        scene = new_scene;
                    }
                    scene_clock = now;
                    scene.start_clock(0.0);
                    compositor.invalidate();
                }
                None => {
                    shared.effects.lock().unwrap().push(Effect::Quit);
                    playlist.ends_at = f64::INFINITY;
                }
            }
        }
        if let Some((seconds, dpi)) = dpi_change {
            if now >= seconds {
                dpi_change = None;
                unsafe {
                    let _ = PostMessageW(Some(window), WM_APP_TEST_DPI, WPARAM(dpi as usize), LPARAM(0));
                }
            }
        }
        if now - last_check > 1.0 {
            last_check = now;
            let remote_now = o.remote || is_remote();
            if remote_now != remote {
                remote = remote_now;
                if remote {
                    pacer.use_timer(30.0);
                } else {
                    pacer.follow_display(window);
                    if pacer.adapter.is_none() {
                        pacer.use_timer(60.0);
                    }
                }
                apply_quality(&mut compositor, remote);
            }
            if !warmed {
                // The first second holds the appearance; a measurement starts after it.
                warmed = true;
                if let Some(stats) = stats.as_mut() {
                    stats.reset();
                }
            }
        }
        // At once rather than within a second: until then frames would follow the refresh of the display left behind.
        if ui().display_changed.swap(false, Ordering::SeqCst) && !remote {
            pacer.follow_display(window);
            if pacer.adapter.is_none() {
                pacer.use_timer(60.0);
            }
        }
        if let Some(stats) = stats.as_mut() {
            stats.vblanks = pacer.per_frame;
            stats.vblank_ms = pacer.vblank_ms;
            stats.pacing = pacer.name();
        }
        if scene.minimized {
            // No frames while nobody can see them: only the state keeps moving.
            scene.advance(t);
            deliver_effects(window, &shared);
            unsafe { Sleep(30) };
            continue;
        }
        let (cursor, frame) = unsafe {
            let mut point = POINT::default();
            let _ = GetCursorPos(&mut point);
            let mut r = RECT::default();
            let _ = GetWindowRect(window, &mut r);
            (point, r)
        };
        if !o.preview {
            let fw = (frame.right - frame.left).max(1) as f32;
            let fh = (frame.bottom - frame.top).max(1) as f32;
            scene.set_pointer((cursor.x - frame.left) as f32 / fw * 2.0 - 1.0, (cursor.y - frame.top) as f32 / fh * 2.0 - 1.0);
        }
        scene.advance(t);
        let (nw, nh) = scene.device_size();
        if nw != w || nh != h {
            w = nw;
            h = nh;
            if let Ok(new_surface) = Surface::new(w, h) {
                surface = new_surface;
                compositor = Compositor::new(w, h, scene.scale(), hue, t);
                apply_quality(&mut compositor, remote);
            }
        }
        let mut full = ui().repaint_all.swap(false, Ordering::SeqCst);
        if full {
            compositor.invalidate();
        }
        compositor.frame(&mut scene, t, surface.pixels());
        full = full || compositor.rects.len() > 96;
        let drawn = Instant::now();
        pacer.hold();
        let presenting = Instant::now();
        surface.present(window, &compositor.rects, full);
        let presented = Instant::now();
        let quitting = shared.effects.lock().unwrap().iter().any(|e| *e == Effect::Quit);
        if let Some(stats) = stats.as_mut() {
            stats.frame(begin, drawn, presenting, presented, pacer.missed(presented), compositor.painted, compositor.rects.len());
            if stats.finished() {
                stats.write();
                std::process::exit(0);
            }
            if quitting {
                stats.write();
            }
        }
        deliver_effects(window, &shared);
    }
}

/// What NSIS told the window and what the user decided, for the timeline in --stats.
fn logged(event: &Event) -> Option<String> {
    Some(match event {
        Event::Begin => "begin".to_string(),
        Event::Stage(stage, param) => format!("stage {stage} {param}"),
        Event::Progress(value) => format!("progress {value}"),
        Event::Done(_) => "done".to_string(),
        Event::Failed { .. } => "failed".to_string(),
        Event::FolderError(_) => "folder error".to_string(),
        Event::Exit => "exit".to_string(),
        Event::CloseRequest => "close request".to_string(),
        Event::Click(elem) => format!("click {elem:?}"),
        Event::Enter => "enter".to_string(),
        Event::Escape => "escape".to_string(),
        _ => return None,
    })
}

fn apply_quality(compositor: &mut Compositor, remote: bool) {
    if remote {
        // Over a remote session every changed pixel travels the network: a calm sky costs little there.
        compositor.sky.quality.mist_cycle_frames = 150;
        compositor.sky.quality.star_divider = 6;
    } else {
        compositor.sky.quality.mist_cycle_frames = 24;
        compositor.sky.quality.star_divider = 1;
    }
}

fn deliver_effects(window: HWND, shared: &Shared) {
    if !shared.effects.lock().unwrap().is_empty() {
        unsafe {
            let _ = PostMessageW(Some(window), WM_APP_EFFECT, WPARAM(0), LPARAM(0));
        }
    }
}

unsafe extern "system" fn backdrop_proc(window: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    DefWindowProcW(window, msg, wparam, lparam)
}

/// A plain page behind the window for recordings, so the system's shadow and corners can be seen
/// and nothing else of the desktop gets into the picture.
fn run_backdrop(o: &Options) -> i32 {
    unsafe {
        let Ok(module) = GetModuleHandleW(None) else { return 3 };
        let instance = module.into();
        let class = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            lpfnWndProc: Some(backdrop_proc),
            hInstance: instance,
            hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
            hbrBackground: CreateSolidBrush(COLORREF(0x003D_3034)),
            lpszClassName: w!("AbysseSetupBackdrop"),
            ..Default::default()
        };
        RegisterClassExW(&class);
        let (x, y) = o.position.unwrap_or((100, 100));
        let scale = o.dpi.unwrap_or(96) as f32 / 96.0;
        let Ok(window) = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_TOOLWINDOW,
            w!("AbysseSetupBackdrop"),
            w!("backdrop"),
            WS_POPUP | WS_VISIBLE,
            x,
            y,
            (1080.0 * scale) as i32,
            (720.0 * scale) as i32,
            None,
            None,
            Some(instance),
            None,
        ) else {
            return 3;
        };
        let _ = window;
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    0
}
