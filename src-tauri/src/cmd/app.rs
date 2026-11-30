use super::CmdResult;
use crate::{
    cmd::StringifyErr as _,
    core::{AppUpdater, updater::AppUpdateState},
    feat,
    utils::dirs,
};
use smartstring::alias::String;
use tauri::AppHandle;
#[cfg(feature = "devtools")]
use tauri::Manager as _;

#[tauri::command]
#[specta::specta]
pub(crate) fn get_network_icon_status() -> crate::core::network_icon::Status {
    crate::core::network_icon::status()
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn get_taskbar_time_zones() -> Vec<crate::core::network_icon::TimeZone> {
    tokio::task::spawn_blocking(crate::core::network_icon::time_zones)
        .await
        .unwrap_or_default()
}

#[tauri::command]
#[specta::specta]
pub async fn open_app_dir() -> CmdResult<()> {
    let app_dir = dirs::app_home_dir().stringify_err()?;
    open::that(app_dir).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn open_core_dir() -> CmdResult<()> {
    let core = crate::config::Config::verge().await.latest_arc().get_valid_clash_core();
    let core_dir = feat::active_core_path(core.as_str()).stringify_err()?;
    let core_dir = core_dir.parent().ok_or("failed to get core dir")?;
    open::that(core_dir).stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn open_logs_dir() -> CmdResult<()> {
    let log_dir = dirs::app_logs_dir().stringify_err()?;
    open::that(log_dir).stringify_err()
}

// Registered in every build so the generated bindings do not depend on the feature.
#[tauri::command]
#[specta::specta]
pub fn open_devtools(app_handle: AppHandle) {
    #[cfg(feature = "devtools")]
    if let Some(window) = app_handle.get_webview_window("main") {
        if !window.is_devtools_open() {
            window.open_devtools();
        } else {
            window.close_devtools();
        }
    }
    #[cfg(not(feature = "devtools"))]
    let _ = app_handle;
}

#[tauri::command]
#[specta::specta]
pub async fn exit_app() {
    feat::quit().await;
}

#[tauri::command]
#[specta::specta]
pub async fn restart_app() -> CmdResult<()> {
    feat::restart_app().await;
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub fn get_app_update_state() -> AppUpdateState {
    AppUpdater::global().state()
}

#[tauri::command]
#[specta::specta]
pub async fn check_app_update() -> AppUpdateState {
    AppUpdater::global().check(true).await
}

#[tauri::command]
#[specta::specta]
pub async fn download_app_update() -> AppUpdateState {
    AppUpdater::global().download().await
}

#[tauri::command]
#[specta::specta]
pub fn cancel_app_update_download() {
    AppUpdater::global().cancel();
}

/// Returns only when the update was not installed.
#[tauri::command]
#[specta::specta]
pub async fn install_app_update() -> AppUpdateState {
    AppUpdater::global().install().await
}

#[tauri::command]
#[specta::specta]
pub fn get_app_dir() -> CmdResult<std::string::String> {
    let app_home_dir = dirs::app_home_dir().stringify_err()?.to_string_lossy().into();
    Ok(app_home_dir)
}

#[tauri::command]
#[specta::specta]
pub async fn download_icon_cache(
    url: std::string::String,
    name: std::string::String,
) -> CmdResult<std::string::String> {
    let url: String = url.into();
    let name: String = name.into();
    feat::download_icon_cache(url, name).await.map(Into::into)
}

#[tauri::command]
#[specta::specta]
pub async fn copy_icon_file(path: std::string::String, icon_info: feat::IconInfo) -> CmdResult<std::string::String> {
    let path: String = path.into();
    feat::copy_icon_file(path, icon_info).await.map(Into::into)
}
