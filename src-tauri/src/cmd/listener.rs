use super::{CmdResult, StringifyErr as _};
use crate::{
    core::listener::{ListenerProbe, ListenerProbeOutcome, ProxyPortSettings, SaveProxyPortsOutcome},
    feat,
};

#[tauri::command]
#[specta::specta]
pub async fn probe_listener(request: ListenerProbe) -> CmdResult<ListenerProbeOutcome> {
    feat::probe_listener(request).await.stringify_err()
}

#[tauri::command]
#[specta::specta]
pub async fn save_proxy_ports(settings: ProxyPortSettings) -> CmdResult<SaveProxyPortsOutcome> {
    feat::save_proxy_ports(settings)
        .await
        .map_err(|error| super::proxy_aware_error(&error))
}

/// Whether the local proxy port answers right now, whatever mode is saved for it.
#[tauri::command]
#[specta::specta]
pub async fn local_port_answers() -> bool {
    crate::utils::local_port::answers(crate::config::MixedPort::desired().await).await
}
