/// The core interruption card reports the height of its text after each layout.
#[tauri::command]
#[specta::specta]
pub fn core_alert_ready(window: tauri::WebviewWindow, incident: String, height: f64) {
    #[cfg(windows)]
    crate::core::notify::core_alert_desktop::card_ready(&window, &incident, height);
    #[cfg(not(windows))]
    let _ = (window, incident, height);
}

/// The card was dismissed, or clicked to open the connection state.
#[tauri::command]
#[specta::specta]
pub fn core_alert_close(window: tauri::WebviewWindow, incident: String, open: bool) {
    #[cfg(windows)]
    crate::core::notify::core_alert_desktop::card_closed(&window, &incident, open);
    #[cfg(not(windows))]
    let _ = (window, incident, open);
}
