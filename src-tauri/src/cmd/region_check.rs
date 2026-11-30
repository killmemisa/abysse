use tauri::ipc::Channel;

use crate::feat::region_check::{
    self, DeepCheck, LocalLookup, NetworkLookup, RegionExit, RegionReport, RegionRequest, RegionRow, RegionTargets,
};

/// What can be checked now: the running subscription and the nodes the check route can address.
#[tauri::command]
#[specta::specta]
pub async fn get_region_check_targets() -> RegionTargets {
    region_check::targets().await
}

/// Runs the checks through the chosen node; every row is also sent as soon as it is known.
#[tauri::command]
#[specta::specta]
pub async fn run_region_check(request: RegionRequest, on_row: Channel<RegionRow>) -> RegionReport {
    region_check::check(request, |row| {
        let _ = on_row.send(row.clone());
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn cancel_region_check() {
    region_check::cancel();
}

/// Exit countries measured earlier for the nodes of a profile; reads a local file only.
#[tauri::command]
#[specta::specta]
pub async fn get_region_exits(profile_uid: String) -> Vec<RegionExit> {
    region_check::exits(&profile_uid).await
}

/// Provider, place and time zone of the user's own address: kept from before, or asked past the
/// VPN as `how` says.
#[tauri::command]
#[specta::specta]
pub async fn get_local_network_info(language: String, how: LocalLookup) -> NetworkLookup {
    region_check::local_info(&language, how).await
}

/// Provider, place and time zone of a node's exit address, asked through that node.
#[tauri::command]
#[specta::specta]
pub async fn get_exit_network_info(request: RegionRequest, language: String) -> NetworkLookup {
    region_check::exit_info(request, &language).await
}

/// Downloads a fixed amount through the chosen node, to see whether its traffic keeps flowing.
#[tauri::command]
#[specta::specta]
pub async fn run_node_deep_check(request: RegionRequest) -> DeepCheck {
    region_check::deep_check(request).await
}
