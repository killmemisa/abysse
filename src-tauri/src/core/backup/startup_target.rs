use super::publish::{file_id, metadata};
use anyhow::{Context as _, Result, ensure};
use std::path::{Component, Path, PathBuf};

const AMBIGUOUS: &str = "Cannot identify the local startup script safely during restore";
const OVERLAP: &str = "Backup would replace the local startup script";

fn check_ancestors(path: &Path) -> Result<()> {
    #[cfg(windows)]
    {
        use std::path::Prefix;
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;

        let Some(Component::Prefix(prefix)) = path.components().next() else {
            anyhow::bail!("{AMBIGUOUS}: expected a local drive");
        };
        let Prefix::Disk(letter) = prefix.kind() else {
            anyhow::bail!("{AMBIGUOUS}: network and device paths are unsupported");
        };
        let root = [u16::from(letter), b':' as u16, b'\\' as u16, 0];
        // SAFETY: root is a terminated drive root. Only removable, fixed, optical and RAM drives are local.
        ensure!(
            matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 5 | 6),
            "{AMBIGUOUS}: expected a local drive"
        );
    }
    for ancestor in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        if metadata(ancestor)?.is_none() {
            break;
        }
    }
    Ok(())
}

// PowerShell is invoked without -File. An unquoted first word can be a command in its own right.
#[cfg(windows)]
fn powershell_command(raw: &str) -> Result<Option<&Path>> {
    if raw.ends_with(".sh") {
        return Ok(None);
    }
    ensure!(
        raw.chars()
            .all(|ch| ch.is_alphanumeric() || matches!(ch, ' ' | ':' | '/' | '\\' | '.' | '-' | '_' | '~')),
        "{AMBIGUOUS}: shell expression in script path"
    );
    let Some((first, _)) = raw.split_once(' ') else {
        return Ok(None);
    };
    let first = Path::new(first);
    ensure!(first.is_absolute(), "{AMBIGUOUS}: ambiguous first word");
    let first_name = first.file_name().and_then(|n| n.to_str()).context(AMBIGUOUS)?;
    super::name::validate_file_component(first_name).context(AMBIGUOUS)?;
    Ok(Some(first))
}

// File attributes of every name the command can resolve to once an extension is appended.
#[cfg(windows)]
fn command_matches(command: &Path) -> Result<Vec<u32>> {
    use std::os::windows::ffi::OsStrExt as _;
    use windows_sys::Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE},
        Storage::FileSystem::{FindClose, FindFirstFileW, FindNextFileW, WIN32_FIND_DATAW},
    };

    let mut pattern = command.as_os_str().to_owned();
    pattern.push(".*");
    let wide: Vec<_> = pattern.encode_wide().chain(Some(0)).collect();
    let mut data = WIN32_FIND_DATAW::default();
    // SAFETY: the search includes long and short names of any extension, and wide is terminated.
    let search = unsafe { FindFirstFileW(wide.as_ptr(), &mut data) };
    if search == INVALID_HANDLE_VALUE {
        let error = std::io::Error::last_os_error();
        ensure!(
            error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32),
            "{AMBIGUOUS}: {error}"
        );
        return Ok(Vec::new());
    }
    let mut matches = vec![data.dwFileAttributes];
    // SAFETY: search came from a successful FindFirstFileW and stays open until FindClose.
    let error = unsafe {
        while FindNextFileW(search, &mut data) != 0 {
            matches.push(data.dwFileAttributes);
        }
        let error = std::io::Error::last_os_error();
        FindClose(search);
        error
    };
    // Only the end of the listing proves that nothing else matches.
    ensure!(
        error.raw_os_error() == Some(ERROR_NO_MORE_FILES as i32),
        "{AMBIGUOUS}: {error}"
    );
    Ok(matches)
}

// Restore replaces files only in its own two directories. Elsewhere it can still change where a link leads.
#[cfg(windows)]
pub(super) fn check_matches(attributes: &[u32], restored: bool) -> Result<()> {
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    ensure!(
        !attributes
            .iter()
            .any(|found| restored || found & FILE_ATTRIBUTE_REPARSE_POINT != 0),
        "{AMBIGUOUS}: first word can select another command"
    );
    Ok(())
}

#[cfg(windows)]
pub(super) fn check_command(command: &Path, root: &Path, entries: &[(PathBuf, bool)]) -> Result<()> {
    let directory = command.parent().context(AMBIGUOUS)?;
    let directory_id = file_id(directory).context(AMBIGUOUS)?;
    let mut restored = false;
    for target in [root, root.join("profiles").as_path()] {
        restored |= metadata(target)?.is_some() && file_id(target).context(AMBIGUOUS)? == directory_id;
    }
    ensure!(
        metadata(command)?.is_none() || !restored,
        "{AMBIGUOUS}: existing first word"
    );
    check_matches(&command_matches(command)?, restored)?;
    for (relative, is_directory) in entries {
        let live = root.join(relative);
        let parent = live.parent().context(AMBIGUOUS)?;
        if !*is_directory && metadata(parent)?.is_some() {
            ensure!(
                file_id(parent).context(AMBIGUOUS)? != directory_id,
                "{AMBIGUOUS}: backup can supply a shell command"
            );
        }
    }
    Ok(())
}

pub(super) fn check(destination: &Path, entries: &[(PathBuf, bool)], selected: &str) -> Result<()> {
    if selected.is_empty() {
        return Ok(());
    }
    let script = Path::new(selected);
    ensure!(
        script.is_absolute() && !script.components().any(|part| part == Component::ParentDir),
        "{AMBIGUOUS}: expected an absolute path without parent traversal"
    );
    #[cfg(windows)]
    for part in script.components() {
        if let Component::Normal(name) = part {
            super::name::validate_file_component(name.to_str().context(AMBIGUOUS)?).context(AMBIGUOUS)?;
        }
    }
    check_ancestors(script)?;
    ensure!(
        metadata(script)?.is_some_and(|m| m.is_file()),
        "{AMBIGUOUS}: file is missing or not regular"
    );
    let script_id = file_id(script).context(AMBIGUOUS)?;
    let root = std::path::absolute(destination)?;
    check_ancestors(&root)?;
    #[cfg(windows)]
    if let Some(command) = powershell_command(selected)? {
        check_command(command, &root, entries)?;
    }
    #[cfg(not(windows))]
    ensure!(
        selected.ends_with(".sh") || selected.chars().all(|ch| ch.is_alphanumeric() || "/._-".contains(ch)),
        "{AMBIGUOUS}: shell expression in script path"
    );

    for (relative, directory) in entries {
        if *directory {
            continue;
        }
        let live = root.join(relative);
        let parent = live.parent().context(AMBIGUOUS)?;
        // Validated archive files are direct children of the destination or of its profiles directory.
        if metadata(parent)?.is_none() {
            continue;
        }
        if metadata(&live)?.is_some() {
            ensure!(file_id(&live).context(AMBIGUOUS)? != script_id, "{OVERLAP}");
        }
    }
    Ok(())
}
