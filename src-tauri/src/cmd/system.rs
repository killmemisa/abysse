use crate::core::{
    notification::{self, PendingFailure},
    runstate::{RUN_STATE, RunStateView},
};

/// Returns one coherent core/service snapshot instead of independently refreshed state.
#[tauri::command]
#[specta::specta]
pub async fn get_runtime_state() -> Result<RunStateView, String> {
    Ok(RUN_STATE.settled().await.to_view())
}

/// When the connection came up (RFC 3339), while it is up: Home counts its session timer from it.
#[tauri::command]
#[specta::specta]
pub async fn get_connection_since() -> Option<String> {
    crate::core::connection_clock::refresh().await;
    crate::core::connection_clock::since().map(|at| at.to_rfc3339())
}

#[tauri::command]
#[specta::specta]
pub async fn get_pending_failures() -> Vec<PendingFailure> {
    notification::pending_failures()
}
