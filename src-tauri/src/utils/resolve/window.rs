use dark_light::{Mode as SystemTheme, detect as detect_system_theme};
use tauri::utils::config::Color;
use tauri::webview::PageLoadEvent;
use tauri::{Theme, WebviewWindow};

use crate::{config::Config, core::handle, utils::resolve::window_script::build_window_initial_script};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use clash_verge_logging::logging;
use clash_verge_logging::{Type, logging_error};

const DARK_BACKGROUND_COLOR: Color = Color(5, 6, 11, 255); // #05060B
const LIGHT_BACKGROUND_COLOR: Color = Color(245, 245, 245, 255); // #F5F5F5
const DARK_BACKGROUND_HEX: &str = "#05060B";
const LIGHT_BACKGROUND_HEX: &str = "#F5F5F5";

const DEFAULT_WIDTH: f64 = 1200.0;
const DEFAULT_HEIGHT: f64 = 850.0;
/// Room left between a new window and the edges of the screen's work area.
const SCREEN_MARGIN: f64 = 16.0;

const MINIMAL_WIDTH: f64 = 940.0;
const MINIMAL_HEIGHT: f64 = 640.0;

#[cfg(any(target_os = "linux", target_os = "windows"))]
const DEFAULT_DECORATIONS: bool = false;
#[cfg(not(any(target_os = "linux", target_os = "windows")))]
const DEFAULT_DECORATIONS: bool = true;

/// A page the next main window opens at instead of the configured start page.
#[cfg(windows)]
static NEXT_START_PAGE: parking_lot::Mutex<Option<&'static str>> = parking_lot::Mutex::new(None);

#[cfg(windows)]
pub(crate) fn open_next_window_at(page: &'static str) {
    *NEXT_START_PAGE.lock() = Some(page);
}

#[cfg(windows)]
pub(crate) fn take_next_start_page() -> Option<&'static str> {
    NEXT_START_PAGE.lock().take()
}

const fn restored_window_size_is_too_small(width: u32, height: u32) -> bool {
    width < MINIMAL_WIDTH as u32 || height < MINIMAL_HEIGHT as u32
}

/// The default size on this monitor: less on a screen whose work area cannot hold
/// it (1920 × 1080 at 125 % leaves about 820 px), so the window opens whole; never below
/// the minimal size.
fn default_size(monitor: Option<tauri::Monitor>) -> (f64, f64) {
    let Some(monitor) = monitor else {
        return (DEFAULT_WIDTH, DEFAULT_HEIGHT);
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area().size;
    let fit =
        |default: f64, room: u32, minimal: f64| default.min(f64::from(room) / scale - 2.0 * SCREEN_MARGIN).max(minimal);
    (
        fit(DEFAULT_WIDTH, area.width, MINIMAL_WIDTH),
        fit(DEFAULT_HEIGHT, area.height, MINIMAL_HEIGHT),
    )
}

fn restore_default_size_if_needed(window: &WebviewWindow) {
    let Ok(size) = window.outer_size() else {
        return;
    };

    if !restored_window_size_is_too_small(size.width, size.height) {
        return;
    }

    let (width, height) = default_size(window.current_monitor().ok().flatten());
    logging_error!(Type::Window, window.set_size(tauri::LogicalSize::new(width, height)));
    logging_error!(Type::Window, window.center());
}

pub async fn build_new_window(focus_after_load: bool) -> Result<WebviewWindow, String> {
    let app_handle = handle::Handle::app_handle();
    let (width, height) = default_size(app_handle.primary_monitor().ok().flatten());

    let config = Config::verge().await;
    let latest = config.latest_arc();
    let start_page = match latest.start_page.as_deref().unwrap_or("/") {
        "/diagnostics" => "/",
        page => page,
    };
    #[cfg(windows)]
    let start_page = take_next_start_page().unwrap_or(start_page);
    let initial_theme_mode = match latest.theme_mode.as_deref() {
        Some("dark") => "dark",
        Some("light") => "light",
        _ => "system",
    };

    let resolved_theme = match initial_theme_mode {
        "dark" => Some(Theme::Dark),
        "light" => Some(Theme::Light),
        _ => None,
    };

    let prefers_dark_background = match resolved_theme {
        Some(Theme::Dark) => true,
        Some(Theme::Light) => false,
        _ => !matches!(detect_system_theme().ok(), Some(SystemTheme::Light)),
    };

    let background_color = if prefers_dark_background {
        DARK_BACKGROUND_COLOR
    } else {
        LIGHT_BACKGROUND_COLOR
    };

    let initial_script = build_window_initial_script(initial_theme_mode, DARK_BACKGROUND_HEX, LIGHT_BACKGROUND_HEX);

    let mut builder = tauri::WebviewWindowBuilder::new(
        app_handle,
        "main", /* the unique window label */
        tauri::WebviewUrl::App(start_page.into()),
    )
    .title(if cfg!(feature = "abysse-alpha") { "Abysse Alpha" } else { "Abysse" })
    .center()
    .decorations(DEFAULT_DECORATIONS)
    .fullscreen(false)
    .focused(focus_after_load)
    .inner_size(width, height)
    .min_inner_size(MINIMAL_WIDTH, MINIMAL_HEIGHT)
    .visible(false) // 等待主题色准备好后再展示，避免启动色差
    .initialization_script(&initial_script)
    .general_autofill_enabled(false) // 禁用自动填充
    .on_page_load(move |window, payload| {
        if payload.event() != PageLoadEvent::Finished {
            return;
        }

        logging_error!(Type::Window, window.show());
        if focus_after_load {
            logging_error!(Type::Window, window.set_focus());
        }
    });

    if let Some(theme) = resolved_theme {
        builder = builder.theme(Some(theme));
    }

    builder = builder.background_color(background_color);

    #[cfg(target_os = "macos")]
    {
        builder = builder.title_bar_style(tauri::TitleBarStyle::Transparent).hidden_title(true);
    }

    match builder.build() {
        Ok(window) => {
            logging_error!(Type::Window, window.set_background_color(Some(background_color)));
            restore_default_size_if_needed(&window);
            #[cfg(target_os = "windows")]
            register_webview_diagnostics(&window);
            #[cfg(target_os = "windows")]
            crate::utils::webview_visibility::follow(&window);
            // A new page supersedes any reload marker left by the old window.
            #[cfg(target_os = "macos")]
            take_webview_needs_reload();
            Ok(window)
        }
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(target_os = "windows")]
fn register_webview_diagnostics(window: &WebviewWindow) {
    use crate::utils::{window_manager::WindowManager, window_recovery::WebviewFailure};
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE, COREWEBVIEW2_PROCESS_FAILED_REASON,
            ICoreWebView2ProcessFailedEventArgs2, ICoreWebView2Settings3,
        },
        ProcessFailedEventHandler,
    };
    use webview2_windows_core::Interface as _;

    let generation = WindowManager::register_webview_generation();
    window.on_window_event(|event| {
        if matches!(event, tauri::WindowEvent::Focused(true)) {
            WindowManager::recover_webview_if_visible();
        }
    });

    logging_error!(
        Type::Window,
        window.with_webview(move |webview| unsafe {
            let register = || {
                let core = webview.controller().CoreWebView2()?;
                if let Ok(settings) = core
                    .Settings()
                    .and_then(|settings| settings.cast::<ICoreWebView2Settings3>())
                {
                    logging_error!(Type::Window, settings.SetAreBrowserAcceleratorKeysEnabled(false));
                }
                let callback = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND(0);
                        args.ProcessFailedKind(&mut kind)?;
                        logging!(
                            error,
                            Type::Window,
                            "WebView2 process failure: kind={kind:?}, generation={generation}"
                        );
                        if let Ok(details) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                            let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON(0);
                            let mut exit_code = 0;
                            let reason_result = details.Reason(&mut reason);
                            let exit_result = details.ExitCode(&mut exit_code);
                            logging!(
                                error,
                                Type::Window,
                                "WebView2 failure details: reason={:?}, exit_code={:?}",
                                reason_result.ok().map(|_| reason.0),
                                exit_result.ok().map(|_| exit_code)
                            );
                        }
                        let failure = match kind {
                            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => WebviewFailure::BrowserExited,
                            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => WebviewFailure::RendererExited,
                            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
                                WebviewFailure::Unresponsive
                            }
                            _ => WebviewFailure::Other,
                        };
                        WindowManager::on_webview_failure(generation, failure);
                    }
                    Ok(())
                }));
                let mut token = 0;
                // The COM event owns the callback until this control is destroyed.
                core.add_ProcessFailed(&callback, &mut token)
            };
            logging_error!(Type::Window, register());
        })
    );
}

/// Defers recovery of a terminated hidden main webview until its next activation.
#[cfg(target_os = "macos")]
static WEBVIEW_NEEDS_RELOAD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "macos")]
pub fn take_webview_needs_reload() -> bool {
    WEBVIEW_NEEDS_RELOAD.swap(false, std::sync::atomic::Ordering::SeqCst)
}

///
/// macOS may kill hidden WebContent under memory pressure. Clean orphaned Mihomo subscriptions,
/// reload visible webviews immediately, and defer a hidden main-window reload until activation.
/// Registering this callback replaces Tauri's default automatic reload.
#[cfg(target_os = "macos")]
pub fn on_web_content_process_terminated(webview: &tauri::Webview) {
    if handle::Handle::global().is_exiting() {
        return;
    }

    logging!(
        warn,
        Type::Window,
        "WebView 渲染进程已被系统终止（label={}），开始恢复",
        webview.label()
    );

    let window = webview.window();
    let is_user_visible = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);

    // Only the main window has a path that consumes the deferred marker.
    let is_main_window = webview.label() == "main";
    let reload_now = is_user_visible || !is_main_window;

    if !reload_now {
        WEBVIEW_NEEDS_RELOAD.store(true, std::sync::atomic::Ordering::SeqCst);
        logging!(info, Type::Window, "窗口不可见，页面将在下次打开窗口时重载");
    }

    // Clean before reload so cleanup cannot remove subscriptions created by the new page.
    let webview = webview.clone();
    crate::process::AsyncHandler::spawn(move || async move {
        if let Err(err) = handle::Handle::mihomo().clear_all_ws_connections() {
            logging!(warn, Type::Window, "清理 Mihomo WebSocket 连接失败: {err}");
        } else {
            logging!(info, Type::Window, "已清理全部 Mihomo WebSocket 连接");
        }
        if reload_now {
            logging_error!(Type::Window, webview.reload());
        }
    });
}

/// Consumes the shared marker for native unminimize paths that bypass `activate_window`.
#[cfg(target_os = "macos")]
pub fn reload_main_window_if_needed() {
    if !take_webview_needs_reload() {
        return;
    }
    let Some(window) = crate::utils::window_manager::WindowManager::get_main_window() else {
        return;
    };
    logging!(info, Type::Window, "渲染进程曾被系统终止，窗口聚焦后重载页面");
    if let Err(e) = window.reload() {
        logging!(warn, Type::Window, "重载页面失败: {e}");
    }
}
