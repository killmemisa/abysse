use super::{CmdResult, coded_error};
use crate::{
    feat::provider_settings::{self, ProviderSettingsView},
    utils::help::mask_err,
};

fn failure(code: &str, err: &anyhow::Error) -> super::CommandFailure {
    coded_error(code, mask_err(&format!("{err:#}")))
}

#[tauri::command]
#[specta::specta]
pub async fn get_provider_settings() -> CmdResult<ProviderSettingsView> {
    provider_settings::view()
        .await
        .map_err(|err| failure("PROVIDER_SETTINGS_READ_FAILED", &err))
}

#[tauri::command]
#[specta::specta]
pub async fn reset_provider_setting(key: String) -> CmdResult<ProviderSettingsView> {
    provider_settings::reset(&key)
        .await
        .map_err(|err| failure("PROVIDER_SETTING_RESET_FAILED", &err))
}

#[tauri::command]
#[specta::specta]
pub async fn set_provider_settings_allowed(enabled: bool) -> CmdResult<ProviderSettingsView> {
    provider_settings::set_allowed(enabled)
        .await
        .map_err(|err| failure("PROVIDER_SETTINGS_SAVE_FAILED", &err))
}
