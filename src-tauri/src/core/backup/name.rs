use anyhow::{Result, bail};

pub(crate) fn validate_local_backup_name(filename: &str) -> Result<()> {
    let Some((stem, extension)) = filename.rsplit_once('.') else {
        bail!("Backup file name must have a non-empty stem and a .zip extension");
    };
    if stem.is_empty() || !extension.eq_ignore_ascii_case("zip") {
        bail!("Backup file name must have a non-empty stem and a .zip extension");
    }
    validate_file_component(filename)
}

pub(super) fn validate_file_component(filename: &str) -> Result<()> {
    if filename.ends_with(['.', ' '])
        || filename
            .chars()
            .any(|ch| ch.is_control() || matches!(ch, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*'))
    {
        bail!("Invalid backup file name");
    }

    let device_name = filename
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_ascii_uppercase();
    let reserved = matches!(device_name.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || device_name
            .strip_prefix("COM")
            .or_else(|| device_name.strip_prefix("LPT"))
            .is_some_and(|suffix| matches!(suffix, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"));
    if reserved {
        bail!("Reserved backup file name");
    }

    Ok(())
}

pub(crate) fn validate_webdav_backup_name(filename: &str) -> Result<()> {
    validate_local_backup_name(filename)?;
    if filename.contains('%') || filename.contains('#') {
        bail!("Backup file name is not supported by WebDAV");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{validate_local_backup_name, validate_webdav_backup_name};

    #[test]
    fn accepts_compatible_local_names() {
        for name in [
            "windows-backup-2026-11-10_12-34-56.zip",
            "linux-backup-2026-11-10_12-34-56.zip",
            "macos-backup-2026-11-10_12-34-56.zip",
            "windows-backup-auto-2026-11-10_12-34-56.zip",
            "Archive.ZIP",
            "Мой архив 2026.zip",
            "archive.part.1.zip",
            "100% backup.zip",
            "backup#1.zip",
            "备份.zip",
            "COM10.zip",
            "LPT0.zip",
            "CONsole.zip",
            "file .zip",
            "auxiliary.zip",
        ] {
            assert!(validate_local_backup_name(name).is_ok(), "{name:?}");
        }
    }

    #[test]
    fn rejects_unsafe_local_names() {
        for name in [
            "",
            ".zip",
            ".",
            "..",
            "archive",
            "archive.tar",
            "../x.zip",
            "..\\x.zip",
            "/x.zip",
            "\\x.zip",
            "C:\\x.zip",
            "C:x.zip",
            "\\\\server\\share\\x.zip",
            "\\\\?\\C:\\x.zip",
            "\\\\.\\C:\\x.zip",
            "x.zip:stream",
            "x\0.zip",
            "x\n.zip",
            "x\r.zip",
            "x\t.zip",
            "x\u{7f}.zip",
            "x\u{85}.zip",
            "x<.zip",
            "x>.zip",
            "x\".zip",
            "x|.zip",
            "x?.zip",
            "x*.zip",
            "x.zip.",
            "x.zip ",
            "NUL.tar.zip",
            "con .tar.zip",
            "cOm¹ .tar.ZIP",
        ] {
            assert!(validate_local_backup_name(name).is_err(), "{name:?}");
        }

        for device in [
            "CON", "PRN", "AUX", "NUL",
            "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "COM¹", "COM²", "COM³",
            "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9", "LPT¹", "LPT²", "LPT³",
        ] {
            for name in [
                format!("{device}.zip"),
                format!("{}.tar.ZIP", device.to_ascii_lowercase()),
                format!("{device} .zip"),
            ] {
                assert!(validate_local_backup_name(&name).is_err(), "{name:?}");
            }
        }
    }

    #[test]
    fn validates_webdav_names() {
        for name in [
            "windows-backup-2026-11-10_12-34-56.zip",
            "Archive.ZIP",
            "Мой архив 2026.zip",
            "archive.part.1.zip",
            "备份.zip",
        ] {
            assert!(validate_webdav_backup_name(name).is_ok(), "{name:?}");
        }
        for name in [
            "100% backup.zip",
            "backup#1.zip",
            "%2e%2e%2fx.zip",
            "%2E%2E%5Cx.zip",
            "x%252f.zip",
            "x.zip?query",
            "../x.zip",
            "NUL.zip",
        ] {
            assert!(validate_webdav_backup_name(name).is_err(), "{name:?}");
        }
    }
}
