use anyhow::{Context as _, Result, ensure};
use clash_verge_logging::{Type, logging};
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
};
#[cfg(not(windows))]
use tempfile::{Builder, TempDir as Workspace};

#[cfg(windows)]
mod private_workspace;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use private_workspace::Workspace;

pub(super) fn metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt as _;
                use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
                ensure!(
                    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
                    "Restore path is a reparse point: {}",
                    path.display()
                );
            }
            ensure!(!meta.is_symlink(), "Restore path is a symbolic link: {}", path.display());
            Ok(Some(meta))
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

pub(super) fn workspace(destination: &Path) -> Result<Workspace> {
    let destination = std::path::absolute(destination)?;
    for parent in destination.ancestors() {
        if let Some(meta) = metadata(parent)? {
            ensure!(meta.is_dir(), "Expected a restore directory: {}", parent.display());
            #[cfg(windows)]
            return private_workspace::create(parent);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt as _;
                return Ok(Builder::new().prefix(".abysse-restore-")
                    .permissions(fs::Permissions::from_mode(0o700)).tempdir_in(parent)?);
            }
        }
    }
    anyhow::bail!("No directory available for restore staging")
}

// Each move must fail if the target exists, including when restoring a saved original.
#[cfg(windows)]
use windows::move_to_vacant;

#[cfg(not(windows))]
fn move_to_vacant(from: &Path, to: &Path) -> io::Result<()> {
    let mut path = tempfile::TempPath::try_from_path(from)?;
    // A failed move must leave the original in place, including during rollback.
    path.disable_cleanup(true);
    path.persist_noclobber(to).map_err(|err| err.error)
}

type FileId = (u64, u128);

#[cfg(unix)]
pub(super) fn file_id(path: &Path) -> io::Result<FileId> {
    use std::os::unix::fs::MetadataExt as _;
    let meta = fs::symlink_metadata(path)?;
    Ok((meta.dev(), u128::from(meta.ino())))
}

#[cfg(windows)]
pub(super) fn file_id(path: &Path) -> io::Result<FileId> {
    use std::os::windows::fs::OpenOptionsExt as _;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    let handle = fs::OpenOptions::new()
        .access_mode(0)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    handle_id(&handle)
}

#[cfg(windows)]
fn handle_id(handle: &fs::File) -> io::Result<FileId> {
    use std::os::windows::io::AsRawHandle as _;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ID_INFO, FileIdInfo, GetFileInformationByHandle, GetFileInformationByHandleEx,
    };
    let mut id = FILE_ID_INFO::default();
    // SAFETY: The handle remains open and the buffer has the requested FILE_ID_INFO layout.
    if unsafe {
        GetFileInformationByHandleEx(
            handle.as_raw_handle(),
            FileIdInfo,
            (&raw mut id).cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32,
        )
    } != 0
    {
        let index = u128::from_ne_bytes(id.FileId.Identifier);
        if index != 0 {
            return Ok((id.VolumeSerialNumber, index));
        }
    }
    // Older filesystems may only supply the 64-bit index.
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: The handle remains open and information is a writable buffer of the required type.
    if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    if index == 0 {
        return Err(io::Error::new(io::ErrorKind::Unsupported, "Filesystem did not supply a file identifier"));
    }
    Ok((u64::from(info.dwVolumeSerialNumber), u128::from(index)))
}

enum Change {
    Saved { live: PathBuf, original: PathBuf },
    Installed(PathBuf, Option<FileId>),
    Directory(PathBuf, Option<FileId>),
}

fn directory(path: &Path, workspace: &Path, mut journal: Option<&mut Vec<Change>>) -> Result<Option<FileId>> {
    let anchor = workspace.parent().context("Missing restore workspace parent")?;
    if path != anchor {
        ensure!(path.starts_with(anchor), "Restore path outside destination");
        directory(path.parent().context("Missing restore parent")?, workspace, journal.as_deref_mut())?;
    }
    match metadata(path)? {
        Some(meta) => {
            ensure!(meta.is_dir(), "Expected a restore directory: {}", path.display());
            Ok(None)
        }
        None => {
            let changes = journal.context("Restore directory disappeared")?;
            #[cfg(windows)]
            fs::create_dir(path)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt as _;
                fs::DirBuilder::new().mode(0o700).create(path)?;
            }
            // The final parent supplies the directory ACL. Journal creation even if identifying it fails.
            let entry = changes.len();
            changes.push(Change::Directory(path.to_owned(), None));
            let id = file_id(path).with_context(|| format!("Identifying new directory {}", path.display()))?;
            changes[entry] = Change::Directory(path.to_owned(), Some(id));
            Ok(Some(id))
        }
    }
}

pub(super) fn publish(
    workspace: Workspace,
    destination: &Path,
    entries: impl IntoIterator<Item = (PathBuf, bool)>,
) -> Result<()> {
    let destination = std::path::absolute(destination)?;
    let staged = workspace.path().join("staged");
    let originals = workspace.path().join("originals");
    let mut changes = Vec::new();
    let result: Result<()> = (|| {
        let mut new_profile_directory = None;
        directory(&destination, workspace.path(), Some(&mut changes))?;
        for (relative, is_dir) in entries {
            ensure!(
                !relative.as_os_str().is_empty() && relative.components().all(|c| matches!(c, Component::Normal(_))),
                "Invalid restore path"
            );
            let live = destination.join(&relative);
            let prepared = staged.join(&relative);
            let (live_dir, staged_dir) = if is_dir {
                (live.as_path(), prepared.as_path())
            } else {
                (live.parent().context("Missing restore parent")?, prepared.parent().context("Missing staged parent")?)
            };
            let created = directory(live_dir, workspace.path(), Some(&mut changes))?;
            if live_dir != destination {
                let permissions = fs::metadata(staged_dir)?.permissions();
                if let Some(id) = created {
                    // profiles/ is the only archive directory; apply its final mode after publishing its children.
                    new_profile_directory = Some((live_dir.to_owned(), id, permissions.clone()));
                }
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt as _;
                    let mode = permissions.mode();
                    if mode & 0o700 != 0o700 {
                        fs::set_permissions(staged_dir, fs::Permissions::from_mode(mode | 0o700))?;
                    }
                }
            }
            if is_dir {
                continue;
            }
            #[cfg(windows)]
            windows::install(&prepared, &live, &originals.join(&relative), workspace.path(), &mut changes)?;
            #[cfg(not(windows))]
            {
                let id = file_id(&prepared)?;
                if let Some(meta) = metadata(&live)? {
                    ensure!(meta.is_file(), "Expected a regular restore file: {}", live.display());
                    let original = originals.join(&relative);
                    fs::create_dir_all(original.parent().context("Missing original file parent")?)?;
                    move_to_vacant(&live, &original).with_context(|| format!("Saving original {}", live.display()))?;
                    changes.push(Change::Saved { live: live.clone(), original });
                }
                move_to_vacant(&prepared, &live).with_context(|| format!("Publishing {}", live.display()))?;
                changes.push(Change::Installed(live, Some(id)));
            }
        }
        if let Some((path, id, permissions)) = new_profile_directory {
            directory(&path, workspace.path(), None)?;
            ensure!(file_id(&path)? == id, "Created directory was replaced: {}", path.display());
            fs::set_permissions(path, permissions)?;
        }
        Ok(())
    })();

    if let Err(publication) = result {
        let mut failures = Vec::new();
        for (_index, change) in changes.into_iter().rev().enumerate() {
            let live = match &change {
                Change::Saved { live, .. } | Change::Installed(live, _) | Change::Directory(live, _) => live,
            };
            let undo: Result<()> = (|| {
                directory(live.parent().context("Missing rollback parent")?, workspace.path(), None)?;
                match &change {
                    Change::Saved { original, .. } => move_to_vacant(original, live)?,
                    Change::Installed(_, id) => {
                        let expected = id.context("Installed file identity unavailable")?;
                        ensure!(file_id(live)? == expected, "Published file was replaced");
                        ensure!(metadata(live)?.is_some_and(|m| m.is_file()), "Published file changed");
                        #[cfg(windows)]
                        move_to_vacant(live, &workspace.path().join(format!("retracted-{_index}")))?;
                        #[cfg(not(windows))]
                        fs::remove_file(live)?;
                    }
                    Change::Directory(_, id) => {
                        let expected = id.context("Created directory identity unavailable")?;
                        ensure!(file_id(live)? == expected, "Created directory was replaced");
                        ensure!(metadata(live)?.is_some_and(|m| m.is_dir()), "Created directory changed");
                        fs::remove_dir(live)?;
                    }
                }
                Ok(())
            })();
            if let Err(err) = undo {
                failures.push(format!("{}: {err:#}", live.display()));
            }
        }
        if !failures.is_empty() {
            let recovery = workspace.keep();
            let details = format!(
                "Restore publication failed ({publication:#}); rollback incomplete ({}). Recovery directory: {}. Saved originals, if any: {}",
                failures.join("; "),
                recovery.display(),
                originals.display()
            );
            return Err(publication.context(details));
        }
        if let Err(err) = workspace.close() {
            logging!(warn, Type::Backup, "Restore rolled back; temporary file cleanup failed: {err}");
        }
        return Err(publication);
    }
    if let Err(err) = workspace.close() {
        logging!(warn, Type::Backup, "Restore files published; temporary file cleanup failed: {err}");
    }
    Ok(())
}
