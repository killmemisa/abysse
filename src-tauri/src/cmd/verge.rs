use super::{CmdResult, proxy_aware_error};
use crate::{
    cmd::StringifyErr as _,
    config::IVerge,
    core::notification::{self, FailedOperation},
    feat,
};
use clash_verge_draft::SharedDraft;

/// 获取Verge配置
#[tauri::command]
#[specta::specta]
pub async fn get_verge_config() -> CmdResult<SharedDraft<IVerge>> {
    feat::fetch_verge_config().await.stringify_err()
}

/// 修改Verge配置
#[tauri::command]
#[specta::specta]
pub async fn patch_verge_config(payload: IVerge) -> CmdResult {
    let operation = system_proxy_operation(&payload);
    // Tauri moves this future through several IPC frames on the 1 MiB UI stack.
    let update = Box::pin(feat::patch_verge(&payload, false));
    let result = match operation {
        Some(operation) => notification::asking_for(operation, update).await,
        None => update.await,
    };
    result.map_err(|error| proxy_aware_error(&error).asking_for(operation))
}

/// Extract a system proxy operation from a Verge patch.
const fn system_proxy_operation(payload: &IVerge) -> Option<FailedOperation> {
    match payload.enable_system_proxy {
        Some(true) => Some(FailedOperation::SystemProxyEnable),
        Some(false) => Some(FailedOperation::SystemProxyDisable),
        None => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn setup_commands_fit_the_webview_ipc_stack() {
        use std::mem::size_of_val;

        for (name, bytes) in [
            (
                "patch_verge_config",
                size_of_val(&patch_verge_config(IVerge::default())),
            ),
            ("install_service", size_of_val(&crate::cmd::install_service())),
            ("repair_service", size_of_val(&crate::cmd::repair_service())),
            ("restart_app", size_of_val(&crate::cmd::restart_app())),
        ] {
            assert!(bytes < 16 * 1024, "{name} command future uses {bytes} bytes");
        }
    }
}
