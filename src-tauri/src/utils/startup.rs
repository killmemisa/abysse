use crate::utils::{dirs, log_retention};
use anyhow::{Context as _, Result};
use chrono::Local;
use std::{
    fs::OpenOptions,
    io::{Read as _, Write as _},
    path::{Path, PathBuf},
};

const STARTUP_LOG_FILE: &str = "startup.log";

pub(crate) fn report_error(error: &anyhow::Error) {
    let detail = format!("{error:#}");
    eprintln!("[abysse] startup failed: {detail}");

    let log_result = startup_log_path().and_then(|path| {
        append_error(&path, &detail).with_context(|| format!("startup log {}", path.display()))?;
        Ok(path)
    });
    let message = match log_result {
        Ok(path) => format!(
            "Abysse could not start.\n\n{detail}\n\nDiagnostic log:\n{}",
            path.display()
        ),
        Err(log_error) => {
            eprintln!("[abysse] failed to write startup log: {log_error:#}");
            format!("Abysse could not start.\n\n{detail}\n\nThe diagnostic log could not be written:\n{log_error:#}")
        }
    };

    let _ = rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title("Abysse startup failed")
        .set_description(message)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
}

fn startup_log_path() -> Result<PathBuf> {
    Ok(dirs::preinit_app_data_dir()?.join("logs").join(STARTUP_LOG_FILE))
}

fn append_error(path: &Path, detail: &str) -> Result<()> {
    let _lock = log_retention::FILE_LOCK.lock();
    let parent = path.parent().context("startup log has no parent directory")?;
    std::fs::create_dir_all(parent).context("failed to create startup log directory")?;

    // Startup failures can occur before Config and the main logger are available.
    let protect = startup_protection_enabled(parent.parent());
    let mut bounded;
    if protect {
        let limit = clash_verge_logging::protection::MAX_RECORD_BYTES;
        bounded = detail[..detail.floor_char_boundary(limit)].to_owned();
        if detail.len() > limit {
            bounded.push_str(" ... [log entry truncated]");
        }
    } else {
        bounded = detail.to_owned();
    }
    let detail = bounded;
    if protect
        && log_retention::regular_file(path)?.is_some_and(|metadata| {
            metadata.len().saturating_add(detail.len() as u64 + 128) > log_retention::STARTUP_LIMIT
        })
    {
        log_retention::retain_tail(path, log_retention::STARTUP_LIMIT / 2)?;
    }

    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(path).context("failed to open startup log")?;
    writeln!(
        file,
        "[{}] ERROR [Startup] {detail}",
        Local::now().format("%Y-%m-%d %H:%M:%S%.3f")
    )
    .context("failed to write startup log")?;
    file.flush().context("failed to flush startup log")?;
    Ok(())
}

fn startup_protection_enabled(app_directory: Option<&Path>) -> bool {
    #[derive(serde::Deserialize)]
    struct Settings {
        abysse_log_protection: Option<bool>,
    }
    let read = || -> Option<bool> {
        let file = std::fs::File::open(app_directory?.join("verge.yaml")).ok()?;
        let mut yaml = String::new();
        file.take(1024 * 1024).read_to_string(&mut yaml).ok()?;
        serde_yaml_ng::from_str::<Settings>(&yaml).ok()?.abysse_log_protection
    };
    read().unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_log_respects_saved_opt_out_and_bounds_repeated_failures() -> Result<()> {
        let root = std::env::temp_dir().join(format!("abysse-startup-log-{}", std::process::id()));
        let path = root.join("logs/startup.log");
        for _ in 0..120 {
            append_error(&path, &"error ".repeat(5000))?;
        }
        assert!(std::fs::metadata(&path)?.len() <= log_retention::STARTUP_LIMIT);
        let content = std::fs::read_to_string(&path)?;
        assert!(content.contains("log entry truncated"));
        std::fs::write(root.join("verge.yaml"), "abysse_log_protection: false\n")?;
        assert!(!startup_protection_enabled(Some(&root)));
        append_error(&path, &"x".repeat(2 * 1024 * 1024))?;
        assert!(std::fs::metadata(&path)?.len() > log_retention::STARTUP_LIMIT);
        for file in [path, root.join("verge.yaml")] {
            std::fs::remove_file(file)?;
        }
        std::fs::remove_dir(root.join("logs"))?;
        std::fs::remove_dir(root)?;
        Ok(())
    }
}
