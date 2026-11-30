use super::publish_local_backup;
use anyhow::Result;
use std::{
    fs::{self, File},
    io::{self, Read as _},
    path::{Path, PathBuf},
    sync::mpsc,
};
use tempfile::{TempDir, tempdir};
use zip::ZipArchive;

const MANUAL: &str = "windows-backup-2026-11-10_12-34-56.zip";
const AUTO: &str = "windows-backup-2026-11-10_12-34-56-auto-scheduled.zip";

fn fixture() -> Result<(TempDir, TempDir)> {
    let root = tempdir()?;
    fs::write(root.path().join("config.yaml"), "mode: global\n")?;
    fs::write(root.path().join("verge.yaml"), "control: keep\n")?;
    fs::write(root.path().join("profiles.yaml"), "items: []\n")?;
    Ok((root, tempdir()?))
}

fn paths(dir: &Path) -> io::Result<Vec<PathBuf>> {
    let mut entries = fs::read_dir(dir)?
        .map(|entry| entry.map(|e| e.path()))
        .collect::<io::Result<Vec<_>>>()?;
    entries.sort();
    Ok(entries)
}

fn assert_readable_zip(path: &Path, expected_config: &str) -> Result<()> {
    let mut archive = ZipArchive::new(File::open(path)?)?;
    let mut config = String::new();
    archive.by_name("config.yaml")?.read_to_string(&mut config)?;
    assert_eq!(config, expected_config);
    for index in 0..archive.len() {
        io::copy(&mut archive.by_index(index)?, &mut io::sink())?;
    }
    Ok(())
}

#[tokio::test]
async fn collisions_preserve_existing_and_numbered_archives() -> Result<()> {
    let (root, history) = fixture()?;
    let save = |name| publish_local_backup(root.path(), history.path(), name);
    let manual = save(MANUAL).await?;
    assert_eq!(manual.as_str(), MANUAL);
    let manual_path = history.path().join(MANUAL);
    assert_readable_zip(&manual_path, "mode: global\n")?;
    let original = fs::read(&manual_path)?;
    let occupied = history.path().join(AUTO);
    fs::copy(&manual_path, &occupied)?;

    fs::write(root.path().join("config.yaml"), "mode: direct\n")?;
    let first = save(AUTO).await?;
    assert_eq!(first.as_str(), "windows-backup-2026-11-10_12-34-56-auto-scheduled-2.zip");
    let first_path = history.path().join(first.as_str());
    let first_bytes = fs::read(&first_path)?;

    fs::write(root.path().join("config.yaml"), "mode: rule\n")?;
    let second = save(AUTO).await?;
    assert_eq!(second.as_str(), "windows-backup-2026-11-10_12-34-56-auto-scheduled-3.zip");
    assert_eq!(fs::read(occupied)?, original);
    assert_eq!(fs::read(&first_path)?, first_bytes);
    assert_readable_zip(&first_path, "mode: direct\n")?;
    assert_readable_zip(&history.path().join(second.as_str()), "mode: rule\n")?;
    assert_eq!(paths(history.path())?.len(), 4);
    Ok(())
}

#[tokio::test]
async fn invalid_yaml_cleans_up_the_unfinished_archive() -> Result<()> {
    let (root, history) = fixture()?;
    let neighbor = history.path().join("neighbor.zip");
    fs::write(&neighbor, b"existing")?;
    fs::write(root.path().join("verge.yaml"), "broken: [\n")?;

    let err = publish_local_backup(root.path(), history.path(), MANUAL).await.unwrap_err();
    assert!(err.is::<serde_yaml_ng::Error>());
    assert_eq!(fs::read(&neighbor)?, b"existing");
    assert_eq!(paths(history.path())?, [neighbor]);
    Ok(())
}

#[test]
fn dropping_a_pending_backup_removes_only_its_work() -> Result<()> {
    let (root, history) = fixture()?;
    let neighbor = history.path().join("neighbor.zip");
    fs::write(&neighbor, b"existing")?;
    let runtime = tokio::runtime::Builder::new_current_thread().max_blocking_threads(1).build()?;
    let (ready, entered) = mpsc::channel();
    let (release, gate) = mpsc::channel::<()>();
    // Occupy the only blocking worker so the first async filesystem read stays pending.
    let worker = runtime.spawn_blocking(move || {
        let _ = ready.send(());
        let _ = gate.recv();
    });
    entered.recv()?;
    runtime.block_on(async {
        let mut save = Box::pin(publish_local_backup(root.path(), history.path(), MANUAL));
        assert!(futures::poll!(save.as_mut()).is_pending());
        let staged: Vec<_> = paths(history.path())?.into_iter().filter(|p| p.is_dir()).collect();
        assert_eq!(staged.len(), 1);
        let partial = paths(&staged[0])?;
        assert_eq!(partial.len(), 1);
        let mut header = [0u8; 4];
        File::open(&partial[0])?.read_exact(&mut header)?;
        assert_eq!(&header, b"PK\x03\x04");
        assert!(!history.path().join(MANUAL).exists());
        drop(save);
        assert_eq!(paths(history.path())?, std::slice::from_ref(&neighbor));
        drop(release);
        worker.await?;
        Ok::<(), anyhow::Error>(())
    })?;
    drop(runtime);
    assert_eq!(fs::read(&neighbor)?, b"existing");
    assert_eq!(paths(history.path())?, [neighbor]);
    Ok(())
}

#[tokio::test]
async fn publication_error_leaves_the_directory_intact() -> Result<()> {
    let (root, history) = fixture()?;
    let neighbor = history.path().join("neighbor.zip");
    fs::write(&neighbor, b"existing")?;
    // A single 300-character component exceeds the Windows filesystem limit at publication.
    let name = format!("{}.zip", "a".repeat(300));
    let err = publish_local_backup(root.path(), history.path(), &name).await.unwrap_err();
    assert_ne!(err.downcast_ref::<io::Error>().unwrap().kind(), io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read(&neighbor)?, b"existing");
    assert_eq!(paths(history.path())?, [neighbor]);
    Ok(())
}
