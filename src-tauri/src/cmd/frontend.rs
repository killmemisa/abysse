use clash_verge_logging::{Type, logging};
use std::sync::atomic::{AtomicBool, Ordering};

// Native process lifetime: tray reopening and WebView recovery cannot repeat it.
static STARTUP_PING_CLAIMED: AtomicBool = AtomicBool::new(false);

#[tauri::command]
#[specta::specta]
pub fn claim_startup_ping() -> bool {
    !STARTUP_PING_CLAIMED.swap(true, Ordering::Relaxed)
}

#[derive(Debug, serde::Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum FrontendErrorSource {
    Bootstrap,
    Window,
    Promise,
    React,
    Router,
    Latency,
}

#[tauri::command]
#[specta::specta]
pub fn log_frontend_error(source: FrontendErrorSource, message: String) {
    let message: String = message.chars().take(6000).collect();
    logging!(
        warn,
        Type::Frontend,
        "{source:?}: {}",
        message.replace('\r', "").replace('\n', " | ")
    );
}
