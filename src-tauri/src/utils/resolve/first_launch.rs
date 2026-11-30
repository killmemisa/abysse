//! Silent start keeps the window hidden, but not on the first launch of a new installation: after an install or an
//! update the user has just asked to open the app.

use std::{
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use anyhow::Result;

use crate::utils::dirs;

/// Holds the installation whose launch last showed the window.
const SHOWN: &str = "window-shown-install";

/// Whether silent start hides the window of this launch.
pub(super) fn starts_silently(silent_start: bool, shown: Option<&str>, installation: &str) -> bool {
    silent_start && shown == Some(installation)
}

/// The version and when the executable and the uninstaller next to it were written. Setup writes its uninstaller
/// anew every time, so a reinstall of the very same package is a new installation too.
pub(super) fn installation() -> String {
    let exe = std::env::current_exe().ok();
    let uninstaller = exe.as_deref().and_then(Path::parent).map(|dir| dir.join("uninstall.exe"));
    format!(
        "{} {} {}",
        env!("CARGO_PKG_VERSION"),
        written(exe.as_deref()),
        written(uninstaller.as_deref())
    )
}

fn written(path: Option<&Path>) -> u64 {
    path.and_then(|path| path.metadata().ok())
        .and_then(|meta| meta.modified().ok())
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_secs())
}

fn path() -> Result<PathBuf> {
    Ok(dirs::app_home_dir()?.join(SHOWN))
}

pub(super) fn shown() -> Option<String> {
    Some(std::fs::read_to_string(path().ok()?).ok()?.trim().to_string())
}

pub(super) fn remember(installation: &str) -> Result<()> {
    std::fs::write(path()?, installation)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::starts_silently;

    #[test]
    fn silent_start_holds_only_after_this_installation_has_shown_the_window() {
        assert!(!starts_silently(false, Some("1.0.20 1 2"), "1.0.20 1 2"));
        assert!(starts_silently(true, Some("1.0.20 1 2"), "1.0.20 1 2"));
        assert!(!starts_silently(true, Some("1.0.19 1 2"), "1.0.20 1 2"));
        assert!(!starts_silently(true, Some("1.0.20 1 2"), "1.0.20 1 3"));
        assert!(!starts_silently(true, None, "1.0.20 1 2"));
    }
}
