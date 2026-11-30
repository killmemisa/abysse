use super::name::validate_file_component;
use crate::{constants::files::DNS_CONFIG, utils::dirs};
use anyhow::{Result, ensure};
use std::{
    io::{Read, Seek},
    path::PathBuf,
};
use zip::{System, ZipArchive, read::ZipFileEntry};

const INVALID_PATH: &str = "Unexpected or unsafe backup archive path";

pub(super) fn matches_component(actual: &str, expected: &str) -> bool {
    if cfg!(windows) {
        actual.eq_ignore_ascii_case(expected)
    } else {
        actual == expected
    }
}

pub(super) fn validate_backup_entry(entry: &ZipFileEntry<'_>) -> Result<PathBuf> {
    ensure!(!entry.is_symlink(), "Backup archives cannot contain symbolic links");
    let directory = entry.is_dir();
    let expected_kind = if directory { 0o040000 } else { 0o100000 };
    let attrs = entry.external_attributes();
    // Some DOS writers also put a Unix type in the high half; zip's unix_mode ignores it for DOS.
    let matches_kind = |mode: u32| {
        let kind = mode & 0o170000;
        kind == 0 || kind == expected_kind
    };
    let windows_attrs = matches!(entry.system(), System::Dos | System::WindowsNTFS | System::VFAT);
    const VOLUME_DEVICE_REPARSE: u32 = 0x0008 | 0x0040 | 0x0400;
    ensure!(
        matches_kind(attrs >> 16)
            && entry.unix_mode().is_none_or(matches_kind)
            && !(windows_attrs && (attrs & VOLUME_DEVICE_REPARSE != 0 || (!directory && attrs & 0x10 != 0)))
            && (!directory || entry.size() == 0),
        "Unexpected backup archive entry type"
    );

    let name = entry.name().map_err(|_| anyhow::anyhow!(INVALID_PATH))?;
    // Check the decoded spelling before zip can remove prefixes, dot components or repeated separators.
    if let Some((parent, leaf)) = name.split_once(['/', '\\']) {
        ensure!(matches_component(parent, "profiles") && directory == leaf.is_empty(), INVALID_PATH);
        if !directory {
            validate_file_component(leaf).map_err(|_| anyhow::anyhow!(INVALID_PATH))?;
            let stem = leaf.split('.').next().unwrap_or_default().trim_end_matches(' ');
            ensure!(
                !["CONIN$", "CONOUT$", "CLOCK$"].iter().any(|device| stem.eq_ignore_ascii_case(device)),
                INVALID_PATH
            );
            // zip 9.1.3's Windows device check splits stems of four or more bytes at byte 3.
            #[cfg(windows)]
            ensure!(
                stem.len() < 4 || stem.is_char_boundary(3),
                "Profile name cannot be extracted by zip 9.1.3 on Windows"
            );
        }
    } else {
        ensure!(
            !directory && [dirs::CLASH_CONFIG, dirs::VERGE_CONFIG, dirs::PROFILE_YAML, DNS_CONFIG]
                .iter()
                .any(|expected| matches_component(&name, expected)),
            INVALID_PATH
        );
    }
    entry.enclosed_name().ok_or_else(|| anyhow::anyhow!(INVALID_PATH))
}

pub(super) fn validate_backup_paths<R: Read + Seek>(archive: &ZipArchive<R>) -> Result<Vec<(PathBuf, bool)>> {
    let entries = (0..archive.len())
        .map(|index| {
            let entry = archive.by_index_data(index)?;
            Ok((validate_backup_entry(&entry)?, entry.is_dir()))
        })
        .collect::<Result<Vec<_>>>()?;

    #[cfg(windows)]
    let (mut paths, compare) = {
        use std::os::windows::ffi::OsStrExt as _;
        use windows::Win32::Globalization::{CSTR_EQUAL, CompareStringOrdinal};

        let wide = entries
            .iter()
            .map(|(path, _)| path.as_os_str().encode_wide().collect::<Vec<_>>())
            .collect::<Vec<_>>();
        let compare = |a: &Vec<u16>, b: &Vec<u16>| {
            // SAFETY: Both slices contain complete, nonempty UTF-16 paths bounded by the ZIP name length.
            let order = unsafe { CompareStringOrdinal(a, b, true) };
            order.0.cmp(&CSTR_EQUAL.0)
        };
        (wide, compare)
    };
    #[cfg(not(windows))]
    let (mut paths, compare) = (entries.iter().map(|(path, _)| path).collect::<Vec<_>>(), Ord::cmp);

    paths.sort_unstable_by(compare);
    ensure!(
        paths.windows(2).all(|pair| !compare(&pair[0], &pair[1]).is_eq()),
        "Duplicate backup archive path"
    );
    Ok(entries)
}
