//! The browser the «Browser for Russian sites» module sends past the VPN: what this computer has,
//! and the person's choice in settings.

use anyhow::{Result, ensure};
use serde::Serialize;

use crate::config::{
    Config, IVerge,
    routing_modules::browsers::{BROWSERS, Browser, BrowserChoice, module_patterns},
};

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RuBrowserView {
    pub chosen: String,
    pub browsers: Vec<BrowserChoice>,
    /// The path patterns the module turns into rules on this system.
    pub patterns: Vec<&'static str>,
}

#[cfg(windows)]
fn installed(browser: &Browser) -> bool {
    browser.windows_installs.iter().any(|(folder, path)| {
        std::env::var_os(folder.variable()).is_some_and(|root| std::path::Path::new(&root).join(path).is_file())
    })
}

#[cfg(target_os = "macos")]
fn installed(browser: &Browser) -> bool {
    let home = std::env::var_os("HOME").map(|home| std::path::PathBuf::from(home).join("Applications"));
    [Some(std::path::PathBuf::from("/Applications")), home]
        .into_iter()
        .flatten()
        .any(|folder| folder.join(browser.macos_app).is_dir())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn installed(_: &Browser) -> bool {
    false
}

/// The ProgId of the https handler chosen in Windows' default apps.
#[cfg(windows)]
fn default_prog_id() -> Option<std::string::String> {
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice")
        .ok()?
        .get_value("ProgId")
        .ok()
}

#[cfg(not(windows))]
fn default_prog_id() -> Option<std::string::String> {
    None
}

pub async fn view() -> RuBrowserView {
    let chosen = Config::verge().await.latest_arc().ru_browser().to_owned();
    let prog_id = default_prog_id();
    let browsers = BROWSERS
        .iter()
        .map(|browser| BrowserChoice {
            id: browser.id,
            name: browser.name,
            installed: installed(browser),
            system_default: prog_id
                .as_deref()
                .is_some_and(|prog_id| prog_id.starts_with(browser.windows_prog_id)),
        })
        .collect();
    RuBrowserView {
        patterns: module_patterns(&chosen),
        chosen,
        browsers,
    }
}

pub async fn choose(id: &str) -> Result<RuBrowserView> {
    ensure!(BROWSERS.iter().any(|browser| browser.id == id), "Unknown browser {id}");
    let before = Config::verge().await.latest_arc().ru_browser().to_owned();
    let patch = IVerge {
        abysse_ru_browser: Some(id.into()),
        ..IVerge::default()
    };
    Box::pin(super::patch_verge(&patch, false)).await?;
    let after = id.to_owned();
    tokio::spawn(async move { super::routing_modules::close_browser_connections(&before, &after).await });
    Ok(view().await)
}
