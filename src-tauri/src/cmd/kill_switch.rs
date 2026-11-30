use super::{CmdResult, WithErrorCode as _};
use crate::{
    config::IVerge,
    core::kill_switch_status::{self, KillSwitchState},
};

#[tauri::command]
#[specta::specta]
pub async fn get_kill_switch_state() -> KillSwitchState {
    kill_switch_status::snapshot().await
}

#[tauri::command]
#[specta::specta]
pub async fn set_kill_switch_enabled(enabled: bool) -> CmdResult<KillSwitchState> {
    let patch = IVerge {
        abysse_kill_switch: Some(enabled),
        ..IVerge::default()
    };
    Box::pin(crate::feat::patch_verge(&patch, false))
        .await
        .with_error_code(if enabled {
            "KILL_SWITCH_ENABLE_FAILED"
        } else {
            "KILL_SWITCH_RELEASE_FAILED"
        })?;
    Ok(kill_switch_status::snapshot().await)
}
