use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read as _, Seek as _, SeekFrom, Write as _},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, SystemTime},
};

use clash_verge_logging::{Type, logging, protection};
use parking_lot::Mutex;

use crate::{process::AsyncHandler, utils::dirs};

const FOLDER_BUDGET: u64 = 50 * 1024 * 1024;
const MAX_FILES: usize = 128;
pub const SNAPSHOT_LIMIT: u64 = 1024 * 1024;
pub const STARTUP_LIMIT: u64 = 1024 * 1024;
pub static FILE_LOCK: Mutex<()> = Mutex::new(());
static STARTED: AtomicBool = AtomicBool::new(false);
static CLEANUP: tokio::sync::Notify = tokio::sync::Notify::const_new();

pub fn request_cleanup() {
    CLEANUP.notify_one();
}

pub fn start() {
    if STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    AsyncHandler::spawn(|| async {
        loop {
            if protection::enabled() {
                let result = tokio::task::spawn_blocking(move || {
                    let _lock = FILE_LOCK.lock();
                    if !protection::enabled() {
                        return Ok(());
                    }
                    let root = dirs::app_logs_dir()?;
                    if !plain_directory(&root)? {
                        return Ok(());
                    }
                    let startup = root.join("startup.log");
                    if regular_file(&startup)?.is_some_and(|metadata| metadata.len() > STARTUP_LIMIT) {
                        retain_tail(&startup, STARTUP_LIMIT / 2)?;
                    }
                    prune(&root, FOLDER_BUDGET, MAX_FILES).map_err(anyhow::Error::from)
                })
                .await;
                match result {
                    Ok(Ok(())) => (),
                    Ok(Err(error)) => logging!(warn, Type::File, "Log retention incomplete: {error:#}"),
                    Err(error) => logging!(warn, Type::File, "Log retention task failed: {error}"),
                }
            }
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(30)) => (),
                _ = CLEANUP.notified() => (),
            }
        }
    });
}

fn linked(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt as _;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

fn plain_directory(path: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(metadata.is_dir() && !linked(&metadata)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}

pub fn regular_file(path: &Path) -> io::Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && !linked(&metadata) => Ok(Some(metadata)),
        Ok(_) => Err(io::Error::other("log path is not a regular file")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn tail(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    regular_file(path)?.ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    let offset = length.saturating_sub(limit);
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::new();
    file.take(limit).read_to_end(&mut bytes)?;
    if offset > 0 {
        // Keep complete recent lines where possible, and always valid UTF-8.
        if let Some(newline) = bytes.iter().position(|byte| *byte == b'\n') {
            bytes.drain(..=newline);
        } else {
            let start = bytes.iter().position(|byte| byte & 0xc0 != 0x80).unwrap_or(bytes.len());
            bytes.drain(..start);
        }
    }
    Ok(bytes)
}

pub fn retain_tail(path: &Path, limit: u64) -> io::Result<()> {
    if path
        .parent()
        .is_none_or(|parent| !plain_directory(parent).unwrap_or(false))
    {
        return Err(io::Error::other("refusing to trim a log in a linked directory"));
    }
    let bytes = tail(path, limit)?;
    let mut file = OpenOptions::new().write(true).truncate(true).open(path)?;
    file.write_all(&bytes)
}

pub fn copy_snapshot(source: &Path, destination: &Path) -> io::Result<()> {
    let _lock = FILE_LOCK.lock();
    if !protection::enabled() {
        fs::copy(source, destination)?;
        return Ok(());
    }
    let bytes = tail(source, SNAPSHOT_LIMIT)?;
    let mut file = OpenOptions::new().write(true).create_new(true).open(destination)?;
    file.write_all(&bytes)?;
    drop(file);
    // Bound copies immediately, including repeated opens in one long session.
    if let Some(parent) = destination.parent() {
        prune_directory(parent, 8 * SNAPSHOT_LIMIT, 8, &[destination.to_path_buf()])?;
    }
    Ok(())
}

struct LogFile {
    path: PathBuf,
    length: u64,
    modified: SystemTime,
    active: bool,
}

fn collect(directory: &Path, files: &mut Vec<LogFile>) -> io::Result<()> {
    match fs::symlink_metadata(directory) {
        Ok(metadata) if metadata.is_dir() && !linked(&metadata) => (),
        Ok(_) => return Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    }
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        if path.extension().is_none_or(|extension| extension != "log") {
            continue;
        }
        let Ok(Some(metadata)) = regular_file(&path) else {
            continue;
        };
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        files.push(LogFile {
            active: matches!(
                name.as_ref(),
                "latest.log" | "sidecar_latest.log" | "service_latest.log" | "startup.log"
            ),
            path,
            length: metadata.len(),
            modified: metadata.modified()?,
        });
    }
    Ok(())
}

fn remove_oldest(mut files: Vec<LogFile>, budget: u64, count: usize) -> io::Result<()> {
    let mut total = files.iter().fold(0_u64, |sum, file| sum.saturating_add(file.length));
    let mut remaining = files.len();
    files.sort_by_key(|file| file.modified);
    let mut failure = None;
    for file in files {
        if !protection::enabled() {
            break;
        }
        if file.active {
            continue;
        }
        if total <= budget && remaining <= count {
            continue;
        }
        match fs::remove_file(&file.path) {
            Ok(()) => {
                total = total.saturating_sub(file.length);
                remaining = remaining.saturating_sub(1);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                total = total.saturating_sub(file.length);
                remaining = remaining.saturating_sub(1);
            }
            Err(error) => failure = Some(error),
        }
    }
    failure.map_or(Ok(()), Err)
}

fn prune_directory(directory: &Path, budget: u64, count: usize, protected: &[PathBuf]) -> io::Result<()> {
    let mut files = Vec::new();
    collect(directory, &mut files)?;
    for file in &mut files {
        file.active |= protected.contains(&file.path);
    }
    remove_oldest(files, budget, count)
}

fn prune(root: &Path, budget: u64, count: usize) -> io::Result<()> {
    let Ok(metadata) = fs::symlink_metadata(root) else {
        return Ok(());
    };
    if !metadata.is_dir() || linked(&metadata) {
        return Ok(());
    }
    let mut files = Vec::new();
    // Only the application's known log directories; never follow links or recurse into user data.
    for relative in ["", "sidecar", "service"] {
        let directory = root.join(relative);
        let Ok(metadata) = fs::symlink_metadata(&directory) else {
            continue;
        };
        if !metadata.is_dir() || linked(&metadata) {
            continue;
        }
        collect(&directory, &mut files)?;
        collect(&directory.join("temp"), &mut files)?;
    }
    remove_oldest(files, budget, count)
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    #[test]
    fn retention_keeps_current_logs_and_unrelated_files() {
        let root = std::env::temp_dir().join(format!("abysse-retention-{}", std::process::id()));
        fs::create_dir_all(root.join("sidecar/temp")).unwrap();
        fs::write(root.join("latest.log"), vec![0; 40]).unwrap();
        fs::write(root.join("startup.log"), vec![0; 10]).unwrap();
        fs::write(root.join("profile.yaml"), vec![0; 100]).unwrap();
        fs::write(root.join("old.log"), vec![0; 90]).unwrap();
        File::options()
            .write(true)
            .open(root.join("old.log"))
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(SystemTime::UNIX_EPOCH))
            .unwrap();
        fs::write(root.join("sidecar/temp/snapshot.log"), vec![0; 90]).unwrap();
        prune(&root, 1024, 128).unwrap();
        assert!(
            root.join("old.log").exists(),
            "age alone must not remove a log below the limits"
        );
        prune(&root, 60, 2).unwrap();
        assert!(root.join("latest.log").exists());
        assert!(root.join("startup.log").exists());
        assert!(root.join("profile.yaml").exists());
        assert!(!root.join("old.log").exists());
        assert!(!root.join("sidecar/temp/snapshot.log").exists());
        for name in ["latest.log", "startup.log", "profile.yaml"] {
            fs::remove_file(root.join(name)).unwrap();
        }
        fs::remove_dir(root.join("sidecar/temp")).unwrap();
        fs::remove_dir(root.join("sidecar")).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn snapshots_and_startup_tail_are_bounded_without_losing_recent_lines() {
        let root = std::env::temp_dir().join(format!("abysse-log-tail-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let source = root.join("startup.log");
        fs::write(&source, format!("{}\nrecent failure\n", "🙂".repeat(600_000))).unwrap();
        retain_tail(&source, STARTUP_LIMIT / 2).unwrap();
        assert!(fs::metadata(&source).unwrap().len() < STARTUP_LIMIT);
        assert!(fs::read_to_string(&source).unwrap().contains("recent failure"));
        for i in 0..20 {
            copy_snapshot(&source, &root.join(format!("snapshot-{i}.log"))).unwrap();
        }
        assert!(fs::read_dir(&root).unwrap().count() <= 8);
        for entry in fs::read_dir(&root).unwrap() {
            fs::remove_file(entry.unwrap().path()).unwrap();
        }
        fs::remove_dir(root).unwrap();
    }
}
