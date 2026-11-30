//! Tells the main window's WebView2 when nobody can see it.
//!
//! wry does not pass the window's state to the WebView2 controller, so a window hidden to the
//! tray or minimized keeps a "visible" page: Chromium goes on drawing animation frames, CSS
//! animations and glass at the display's refresh rate. Microsoft asks the host to set
//! `ICoreWebView2Controller::IsVisible` itself; with it off the page is hidden, frames stop and
//! timers are throttled.

use std::ffi::c_void;

use clash_verge_logging::{Type, logging};
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            IsIconic, IsWindowVisible, KillTimer, SC_RESTORE, SIZE_MAXIMIZED, SIZE_MINIMIZED, SIZE_RESTORED,
            SetTimer, WM_NCDESTROY, WM_SHOWWINDOW, WM_SIZE, WM_SYSCOMMAND, WM_TIMER,
        },
    },
};

const SUBCLASS_ID: usize = 0x4142_5953;
const MINIMIZED_TIMER: usize = 0x4142_5954;
/// The minimize animation shows the window's content; the page is hidden after it.
const MINIMIZED_DELAY_MS: u32 = 400;

/// Follows the window for as long as it lives.
pub fn follow(window: &WebviewWindow) {
    let hwnd = match window.hwnd() {
        Ok(hwnd) => hwnd.0 as usize,
        Err(error) => {
            logging!(warn, Type::Window, "WebView visibility not followed: {error}");
            return;
        }
    };
    let attached = window.with_webview(move |webview| unsafe {
        let controller = Box::into_raw(Box::new(webview.controller()));
        if !SetWindowSubclass(HWND(hwnd as *mut c_void), Some(subclass), SUBCLASS_ID, controller as usize).as_bool() {
            drop(Box::from_raw(controller));
            logging!(warn, Type::Window, "WebView visibility not followed: subclass refused");
        }
    });
    if let Err(error) = attached {
        logging!(warn, Type::Window, "WebView visibility not followed: {error}");
    }
}

fn show(controller: &ICoreWebView2Controller, visible: bool) {
    // SAFETY: the controller is a live COM reference owned by the subclass, used on the window's thread.
    if let Err(error) = unsafe { controller.SetIsVisible(visible) } {
        logging!(warn, Type::Window, "WebView visibility could not be set to {visible}: {error}");
    }
}

unsafe extern "system" fn subclass(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    data: usize,
) -> LRESULT {
    unsafe {
        let controller = &*(data as *const ICoreWebView2Controller);
        match msg {
            WM_SHOWWINDOW => {
                let _ = KillTimer(Some(hwnd), MINIMIZED_TIMER);
                show(controller, wparam.0 != 0 && !IsIconic(hwnd).as_bool());
            }
            WM_SIZE => match wparam.0 as u32 {
                SIZE_MINIMIZED => {
                    SetTimer(Some(hwnd), MINIMIZED_TIMER, MINIMIZED_DELAY_MS, None);
                }
                SIZE_RESTORED | SIZE_MAXIMIZED => {
                    let _ = KillTimer(Some(hwnd), MINIMIZED_TIMER);
                    if IsWindowVisible(hwnd).as_bool() {
                        show(controller, true);
                    }
                }
                _ => {}
            },
            // A restore from the taskbar: the page starts drawing before the window grows back.
            WM_SYSCOMMAND if (wparam.0 & 0xFFF0) as u32 == SC_RESTORE && IsIconic(hwnd).as_bool() => {
                let _ = KillTimer(Some(hwnd), MINIMIZED_TIMER);
                if IsWindowVisible(hwnd).as_bool() {
                    show(controller, true);
                }
            }
            WM_TIMER if wparam.0 == MINIMIZED_TIMER => {
                let _ = KillTimer(Some(hwnd), MINIMIZED_TIMER);
                if IsIconic(hwnd).as_bool() {
                    show(controller, false);
                }
                return LRESULT(0);
            }
            WM_NCDESTROY => {
                let _ = KillTimer(Some(hwnd), MINIMIZED_TIMER);
                let _ = RemoveWindowSubclass(hwnd, Some(subclass), SUBCLASS_ID);
                drop(Box::from_raw(data as *mut ICoreWebView2Controller));
            }
            _ => {}
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }
}
