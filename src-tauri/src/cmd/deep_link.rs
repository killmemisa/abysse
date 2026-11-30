use crate::utils::resolve::{self, DeepLinkImportRequest};

#[tauri::command]
#[specta::specta]
pub fn get_pending_deep_link_import() -> Option<DeepLinkImportRequest> {
    resolve::pending_deep_link_import()
}

#[tauri::command]
#[specta::specta]
pub fn answer_deep_link_import(id: u32, accept: bool) {
    resolve::answer_deep_link_import(id, accept);
}
