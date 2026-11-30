use super::{CmdResult, coded_error};
use crate::{
    config::routing_modules::RoutingSettings,
    feat::{
        routing_modules::{self, RoutingEditFailure, RoutingModulesView},
        ru_browser::{self, RuBrowserView},
    },
    utils::help::mask_err,
};

#[tauri::command]
#[specta::specta]
pub async fn get_ru_browsers() -> RuBrowserView {
    ru_browser::view().await
}

#[tauri::command]
#[specta::specta]
pub async fn set_ru_browser(id: String) -> CmdResult<RuBrowserView> {
    ru_browser::choose(&id)
        .await
        .map_err(|err| coded_error("RU_BROWSER_SAVE_FAILED", mask_err(&format!("{err:#}"))))
}

#[tauri::command]
#[specta::specta]
pub async fn get_routing_modules(profile_uid: String) -> CmdResult<RoutingModulesView> {
    routing_modules::read(&profile_uid)
        .await
        .map_err(|err| coded_error("ROUTING_MODULES_READ_FAILED", mask_err(&format!("{err:#}"))))
}

#[tauri::command]
#[specta::specta]
pub async fn save_routing_modules(profile_uid: String, settings: RoutingSettings) -> CmdResult<RoutingModulesView> {
    routing_modules::save(&profile_uid, settings).await.map_err(|err| {
        let code = match err.downcast_ref::<RoutingEditFailure>() {
            Some(RoutingEditFailure::Stale) => "ROUTING_MODULES_STALE",
            Some(RoutingEditFailure::Invalid) => "ROUTING_MODULES_INVALID",
            None => "ROUTING_MODULES_SAVE_FAILED",
        };
        coded_error(code, mask_err(&format!("{err:#}")))
    })
}
