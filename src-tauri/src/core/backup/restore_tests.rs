use super::{extract_backup, paths::validate_backup_entry, write_backup};
use anyhow::Result;
use bytes::Bytes;
use std::{
    fs::{self, File},
    io::{Cursor, Write as _},
};
use tempfile::tempdir;
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

#[test]
fn a_port_password_from_another_installation_is_left_out_and_the_port_closed() -> Result<()> {
    let foreign = crate::config::encrypt_with_key("\"fixture-password\"", &[7; 32]).expect("synthetic encryption");
    let archived = format!("abysse_local_port_open: true\nabysse_local_port_password: '{foreign}'\nlanguage: fr\n");
    // This installation without a key yet, and with a key of its own.
    for local_key in [None, Some([1u8; 32])] {
        let destination = tempdir()?;
        let root = destination.path();
        if let Some(key) = local_key {
            fs::write(root.join(".encryption_key"), key)?;
        }
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        writer.start_file("verge.yaml", SimpleFileOptions::default())?;
        writer.write_all(archived.as_bytes())?;
        extract_backup(&mut ZipArchive::new(writer.finish()?)?, root, None)?;
        let output: serde_yaml_ng::Value = serde_yaml_ng::from_slice(&fs::read(root.join("verge.yaml"))?)?;
        assert!(output.get("abysse_local_port_password").is_none());
        assert_eq!(output["abysse_local_port_open"].as_bool(), Some(false));
        assert_eq!(output["language"].as_str(), Some("fr"));
    }
    Ok(())
}

#[test]
fn a_port_password_this_installation_encrypted_is_kept() -> Result<()> {
    let home = tempdir()?;
    let key = home.path().join(".encryption_key");
    fs::write(&key, [7; 32])?;
    let own = crate::config::encrypt_with_key("\"fixture-password\"", &[7; 32]).expect("synthetic encryption");
    let mut document: serde_yaml_ng::Mapping = serde_yaml_ng::from_str(&format!(
        "abysse_local_port_open: true\nabysse_local_port_password: '{own}'\n"
    ))?;
    let original = document.clone();
    assert!(super::drop_unreadable_secrets(&mut document, &key)?.is_empty());
    assert_eq!(document, original);
    Ok(())
}

#[test]
fn a_backup_holding_the_earlier_dns_preset_restores_the_current_defaults() -> Result<()> {
    use crate::utils::init::{EARLIER_DNS_CONFIG, replace_earlier_dns_config};

    let destination = tempdir()?;
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    writer.start_file("dns_config.yaml", SimpleFileOptions::default())?;
    writer.write_all(EARLIER_DNS_CONFIG.as_bytes())?;
    extract_backup(&mut ZipArchive::new(writer.finish()?)?, destination.path(), None)?;
    let restored = fs::read_to_string(destination.path().join("dns_config.yaml"))?;
    assert_eq!(Some(restored), replace_earlier_dns_config(EARLIER_DNS_CONFIG)?);
    Ok(())
}

#[test]
fn kill_switch_restore_keeps_local_protection_and_leaves_the_owner_marker_private() -> Result<()> {
    for (local_choice, pending, archived_choice) in [(false, false, true), (false, true, true), (true, false, false)] {
        let destination = tempdir()?;
        let root = destination.path();
        let local = format!("abysse_kill_switch: {local_choice}\nenable_tun_mode: true\n");
        let active: super::LocalRestoreSettings = serde_yaml_ng::from_str(&local)?;
        fs::write(root.join("verge.yaml"), local)?;
        let archived = format!("abysse_kill_switch: {archived_choice}\nenable_tun_mode: false\nlanguage: fr\n");
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        writer.start_file("verge.yaml", SimpleFileOptions::default())?;
        writer.write_all(archived.as_bytes())?;
        super::extract_backup_with_protection(&mut ZipArchive::new(writer.finish()?)?, root, &active, pending)?;
        let output: serde_yaml_ng::Value = serde_yaml_ng::from_slice(&fs::read(root.join("verge.yaml"))?)?;
        assert_eq!(output["abysse_kill_switch"].as_bool(), Some(local_choice));
        assert_eq!(output["enable_tun_mode"].as_bool(), Some(local_choice || pending));
        assert_eq!(output["language"].as_str(), Some("fr"));

        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        writer.start_file("kill-switch-recovery.pending", SimpleFileOptions::default())?;
        writer.write_all(b"foreign owner")?;
        assert!(super::extract_backup_with_protection(&mut ZipArchive::new(writer.finish()?)?, root, &active, pending).is_err());
        assert!(!root.join("kill-switch-recovery.pending").exists());
    }
    Ok(())
}

#[tokio::test]
async fn writer_archive_restores_from_file_and_memory() -> Result<()> {
    let fixture = tempdir()?;
    let source = fixture.path().join("source");
    fs::create_dir_all(source.join("profiles"))?;
    fs::write(source.join("config.yaml"), b"mode: rule\n")?;
    fs::write(source.join("profiles.yaml"), b"items: []\n")?;
    fs::write(source.join("verge.yaml"), b"enable_system_proxy: false\n")?;
    fs::write(source.join("profiles/fixture.js"), b"// inert fixture\n")?;
    fs::write(source.join("profiles/verge.yaml"), b"enable_system_proxy: [true]\n")?;
    fs::write(source.join("profiles/東京 профиль.yaml"), b"proxies: []\n")?;
    fs::write(source.join("dns_config.yaml"), b"dns: {}\n")?;

    let bytes = Bytes::from(write_backup(Cursor::new(Vec::new()), &source).await?.into_inner());
    let zip_path = fixture.path().join("backup.zip");
    fs::write(&zip_path, &bytes)?;
    let from_file = fixture.path().join("from-file");
    let from_memory = fixture.path().join("from-memory");
    fs::create_dir(&from_file)?;
    fs::write(from_file.join("unrelated.txt"), b"local value")?;
    extract_backup(&mut ZipArchive::new(File::open(zip_path)?)?, &from_file, None)?;
    assert_eq!(fs::read(from_file.join("unrelated.txt"))?, b"local value");
    extract_backup(&mut ZipArchive::new(Cursor::new(bytes))?, &from_memory, None)?;

    for path in [from_file, from_memory] {
        let profile = path.join("profiles/fixture.js");
        assert!(fs::symlink_metadata(&profile)?.file_type().is_file());
        assert_eq!(fs::read(profile)?, b"// inert fixture\n");
        assert_eq!(fs::read(path.join("profiles/verge.yaml"))?, b"enable_system_proxy: [true]\n");
        assert_eq!(fs::read(path.join("profiles/東京 профиль.yaml"))?, b"proxies: []\n");
        assert_eq!(fs::read(path.join("dns_config.yaml"))?, b"dns: {}\n");
        assert_eq!(fs::read(path.join("config.yaml"))?, b"mode: rule\n");
        assert_eq!(fs::read(path.join("profiles.yaml"))?, b"items: []\n");
        assert_eq!(fs::read(path.join("verge.yaml"))?, b"enable_system_proxy: false\n");
    }
    Ok(())
}

fn archive_with_config() -> Result<ZipWriter<Cursor<Vec<u8>>>> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    writer.start_file("config.yaml", SimpleFileOptions::default())?;
    writer.write_all(b"archive value")?;
    Ok(writer)
}

fn assert_rejected_before_writes(bytes: &[u8], expected_reason: &str) -> Result<()> {
    let fixture = tempdir()?;
    let existing = fixture.path().join("existing");
    let missing = fixture.path().join("missing");
    fs::create_dir(&existing)?;
    let sentinel = existing.join("config.yaml");
    fs::write(&sentinel, b"original value")?;

    for destination in [&existing, &missing] {
        let mut archive = ZipArchive::new(Cursor::new(bytes))?;
        let err = extract_backup(&mut archive, destination, None).expect_err("invalid archive was accepted");
        assert!(err.to_string().contains(expected_reason), "unexpected error: {err:#}");
    }
    assert_eq!(fs::read(sentinel)?, b"original value");
    assert_eq!(fs::read_dir(existing)?.count(), 1);
    assert!(!missing.try_exists()?);
    Ok(())
}

#[test]
fn mismatched_second_header_is_rejected_before_writes() -> Result<()> {
    let mut writer = archive_with_config()?;
    writer.start_file("profiles.yaml", SimpleFileOptions::default())?;
    writer.write_all(b"second entry")?;
    let mut bytes = writer.finish()?.into_inner();
    let name = b"profiles.yaml";
    let matches: Vec<_> = bytes
        .windows(name.len())
        .enumerate()
        .filter_map(|(index, window)| (window == name).then_some(index))
        .collect();
    assert_eq!(matches.len(), 2);
    // The local filename precedes its central-directory copy in this writer's output.
    bytes[matches[0]] = b'x';
    let err = ZipArchive::new(Cursor::new(&bytes))?.validate_header_consistency().unwrap_err();
    assert!(err.to_string().contains("filename mismatch"));
    assert_rejected_before_writes(&bytes, "Inconsistent backup archive headers")
}

#[test]
fn symlink_after_regular_file_is_rejected_before_writes() -> Result<()> {
    let mut writer = archive_with_config()?;
    // The regular file also blocks link creation if extraction ever reverts to its default options.
    writer.add_symlink(
        "config.yaml/fixture-link",
        "fixture-target.txt",
        SimpleFileOptions::default(),
    )?;
    let bytes = writer.finish()?.into_inner();
    assert_rejected_before_writes(&bytes, "Backup archives cannot contain symbolic links")
}

#[test]
fn corrupt_second_payload_is_rejected_before_writes() -> Result<()> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    writer.start_file("config.yaml", options)?;
    writer.write_all(b"archive value")?;
    let payload = b"unique CRC payload for second entry";
    writer.start_file("profiles.yaml", options)?;
    writer.write_all(payload)?;
    let mut bytes = writer.finish()?.into_inner();

    let offsets: Vec<_> = bytes
        .windows(payload.len())
        .enumerate()
        .filter_map(|(offset, window)| (window == payload).then_some(offset))
        .collect();
    assert_eq!(offsets.len(), 1);
    bytes[offsets[0]] ^= 1;
    ZipArchive::new(Cursor::new(&bytes))?.validate_header_consistency()?;
    assert_rejected_before_writes(&bytes, "checksum")
}

#[test]
fn late_key_entry_is_rejected_before_writes() -> Result<()> {
    let mut writer = archive_with_config()?;
    let options = SimpleFileOptions::default();
    writer.add_directory("profiles/", options)?;
    for name in [
        "profiles/fixture.yaml",
        "verge.yaml",
        "dns_config.yaml",
        "profiles.yaml",
        ".encryption_key",
    ] {
        writer.start_file(name, options)?;
        writer.write_all(b"fixture: archived\n")?;
    }
    let bytes = writer.finish()?.into_inner();

    let root = tempdir()?;
    let existing = root.path().join("existing");
    let missing = root.path().join("missing");
    fs::create_dir(&existing)?;
    let config = existing.join("config.yaml");
    let marker = existing.join(".encryption_key");
    fs::write(&config, b"original config")?;
    fs::write(&marker, b"original marker")?;

    let rejected = |path: &std::path::Path| -> Result<bool> {
        Ok(extract_backup(&mut ZipArchive::new(Cursor::new(&bytes))?, path, None).is_err())
    };
    let result = (
        rejected(&existing)?,
        rejected(&missing)?,
        fs::read(config)? == b"original config",
        fs::read(marker)? == b"original marker",
        fs::read_dir(existing)?.count(),
        missing.try_exists()?,
    );
    assert_eq!(result, (true, true, true, true, 2, false));
    Ok(())
}

#[test]
fn incomplete_archive_and_empty_profiles_directory_restore() -> Result<()> {
    let root = tempdir()?;
    let single = root.path().join("single");
    extract_backup(&mut ZipArchive::new(archive_with_config()?.finish()?)?, &single, None)?;
    assert_eq!(fs::read(single.join("config.yaml"))?, b"archive value");
    assert_eq!(fs::read_dir(single)?.count(), 1);

    let empty = root.path().join("empty");
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    writer.add_directory("profiles/", SimpleFileOptions::default())?;
    extract_backup(&mut ZipArchive::new(writer.finish()?)?, &empty, None)?;
    assert_eq!(fs::read_dir(empty.join("profiles"))?.count(), 0);
    Ok(())
}

#[test]
fn unexpected_entries_are_rejected_before_writes() -> Result<()> {
    for name in ["unexpected.txt", "profiles/group/test.yaml", "profiles/../.encryption_key"] {
        let mut writer = archive_with_config()?;
        writer.start_file(name, SimpleFileOptions::default())?;
        let bytes = writer.finish()?.into_inner();
        let archive = ZipArchive::new(Cursor::new(&bytes))?;
        assert_eq!(archive.by_index_data(1)?.name()?, name);
        assert_rejected_before_writes(&bytes, "Unexpected or unsafe backup archive path")?;
    }
    Ok(())
}

#[test]
fn unsafe_entry_metadata_is_rejected_without_extraction() -> Result<()> {
    for name in [
        "/config.yaml",
        r"\\server\share\config.yaml",
        r"C:\config.yaml",
        "C:config.yaml",
        r"profiles\..\.encryption_key",
        "profiles/./safe.js",
        "profiles//safe.js",
        "profiles/file.js:stream",
        "profiles/file.",
        "profiles/file ",
        "profiles/NUL.txt",
        "profiles/COM¹.yaml",
        "profiles/file\nname.js",
        "extra/",
        "profiles/extra/",
    ] {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        if name.ends_with('/') {
            writer.add_directory(name, SimpleFileOptions::default())?;
        } else {
            writer.start_file(name, SimpleFileOptions::default())?;
        }
        let archive = ZipArchive::new(writer.finish()?)?;
        let entry = archive.by_index_data(0)?;
        assert_eq!(entry.name()?, name);
        assert!(validate_backup_entry(&entry).is_err(), "{name:?}");
    }
    Ok(())
}

#[test]
fn special_file_mode_is_rejected() -> Result<()> {
    let mut bytes = archive_with_config()?.finish()?.into_inner();
    let central = ZipArchive::new(Cursor::new(&bytes))?
        .by_index_data(0)?
        .central_header_start() as usize;
    // The writer masks off the file-type bits. Mark the central entry as a Unix FIFO.
    bytes[central + 5] = 3;
    bytes[central + 38..central + 42].copy_from_slice(&(0o010644_u32 << 16).to_le_bytes());
    let archive = ZipArchive::new(Cursor::new(bytes))?;
    let entry = archive.by_index_data(0)?;
    assert_eq!(entry.unix_mode(), Some(0o010644));
    assert!(validate_backup_entry(&entry).is_err());
    Ok(())
}

#[cfg(windows)]
#[test]
fn windows_separators_and_case_resolve_to_the_same_destination() -> Result<()> {
    let root = tempdir()?;
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    writer.start_file(r"PrOfIlEs\safe.JS", SimpleFileOptions::default())?;
    writer.write_all(b"// fixture\n")?;
    let mut archive = ZipArchive::new(writer.finish()?)?;
    assert_eq!(archive.by_index_data(0)?.name()?, r"PrOfIlEs\safe.JS");
    extract_backup(&mut archive, root.path(), None)?;
    assert_eq!(fs::read(root.path().join("profiles/safe.js"))?, b"// fixture\n");

    let mut writer = archive_with_config()?;
    writer.start_file("CONFIG.YAML", SimpleFileOptions::default())?;
    assert_rejected_before_writes(&writer.finish()?.into_inner(), "Duplicate backup archive path")
}

#[cfg(windows)]
#[tokio::test]
async fn unsupported_unicode_stem_fails_before_writes() -> Result<()> {
    let root = tempdir()?;
    let source = root.path().join("source");
    fs::create_dir_all(source.join("profiles"))?;
    for name in ["config.yaml", "profiles.yaml", "verge.yaml"] {
        fs::write(source.join(name), b"{}\n")?;
    }
    fs::write(source.join("profiles/пример.yaml"), b"{}\n")?;
    let bytes = write_backup(Cursor::new(Vec::new()), &source).await?.into_inner();
    assert_rejected_before_writes(&bytes, "Profile name cannot be extracted by zip 9.1.3 on Windows")
}

fn assert_invalid_verge_before_writes(yaml: &[u8]) -> Result<()> {
    use std::path::Path;

    let names = [
        "verge.yaml",
        #[cfg(windows)]
        "VeRgE.YaMl",
    ];
    let mut observed = Vec::new();
    for name in names {
        let options = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored)
            .last_modified_time(zip::DateTime::default());
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        writer.start_file("config.yaml", options)?;
        writer.write_all(b"archive value")?;
        writer.start_file(name, options)?;
        writer.write_all(yaml)?;
        let bytes = writer.finish()?.into_inner();

        let root = tempdir()?;
        let existing = root.path().join("existing");
        let missing = root.path().join("missing");
        fs::create_dir(&existing)?;
        let old_config = b"mode: direct\n";
        let old_verge = b"enable_system_proxy: true\n";
        fs::write(existing.join("config.yaml"), old_config)?;
        fs::write(existing.join("verge.yaml"), old_verge)?;

        let restore = |path: &Path| -> Result<_> {
            let mut archive = ZipArchive::new(Cursor::new(&bytes))?;
            Ok(match extract_backup(&mut archive, path, None) {
                Ok(()) => "accepted",
                Err(error) if error.to_string() == "Invalid settings in verge.yaml" => "invalid verge.yaml",
                Err(_) => "unexpected error",
            })
        };
        let examine = |path: &Path| -> Result<_> {
            let config = fs::read(path.join("config.yaml"))?;
            let verge = fs::read(path.join("verge.yaml"))?;
            Ok((
                (config == old_config, verge == old_verge),
                (config == b"archive value", verge == yaml),
                fs::read_dir(path)?.count(),
            ))
        };
        let existing_result = restore(&existing)?;
        let missing_result = restore(&missing)?;
        let existing_files = examine(&existing)?;
        let missing_files = missing.try_exists()?.then(|| examine(&missing)).transpose()?;
        observed.push((name, existing_result, missing_result, existing_files, missing_files));
    }

    let unchanged = ((true, true), (false, false), 2);
    let expected = names.map(|name| (name, "invalid verge.yaml", "invalid verge.yaml", unchanged, None));
    assert_eq!(observed, expected);
    Ok(())
}

#[test]
fn invalid_verge_type_is_rejected_before_writes() -> Result<()> {
    let yaml = b"enable_system_proxy: [true]\n";
    assert!(serde_yaml_ng::from_slice::<serde_yaml_ng::Value>(yaml)?["enable_system_proxy"].is_sequence());
    assert_invalid_verge_before_writes(yaml)
}

#[test]
fn malformed_verge_yaml_is_rejected_before_writes() -> Result<()> {
    let yaml = b"enable_system_proxy: [\n";
    assert!(serde_yaml_ng::from_slice::<serde_yaml_ng::Value>(yaml).is_err());
    assert_invalid_verge_before_writes(yaml)
}

#[test]
fn invalid_verge_utf8_is_rejected_before_writes() -> Result<()> {
    assert_invalid_verge_before_writes(b"enable_system_proxy: \xff\n")
}

#[cfg(windows)]
#[test]
fn locked_last_file_rolls_back_and_retry_succeeds() -> Result<()> {
    use std::{io, os::windows::fs::OpenOptionsExt as _};

    let root = tempdir()?;
    let destination = root.path().join("destination");
    fs::create_dir(&destination)?;
    let config = destination.join("config.yaml");
    let profiles = destination.join("profiles.yaml");
    let keep = destination.join("keep.txt");
    let added = destination.join("profiles/added.yaml");
    let original_config = b"original config";
    let original_profiles = b"original profiles";
    let neighbor = b"unrelated";
    fs::write(&config, original_config)?;
    fs::write(&profiles, original_profiles)?;
    fs::write(&keep, neighbor)?;

    let members: [(&str, &[u8]); 3] = [
        ("config.yaml", b"new config"),
        ("profiles/added.yaml", b"new profile"),
        ("profiles.yaml", b"new profiles"),
    ];
    let options = SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored)
        .last_modified_time(zip::DateTime::default());
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, data) in members {
        writer.start_file(name, options)?;
        writer.write_all(data)?;
    }
    let bytes = writer.finish()?.into_inner();
    let restore = || extract_backup(&mut ZipArchive::new(Cursor::new(&bytes))?, &destination, None);

    let held = fs::OpenOptions::new().read(true).share_mode(1).open(&profiles)?;
    let failure = restore().err();
    let win32 = failure.as_ref().and_then(|error| {
        error.chain().find_map(|cause| cause.downcast_ref::<io::Error>().and_then(io::Error::raw_os_error))
    });
    let config_after = fs::read(&config)?;
    let profiles_after = fs::read(&profiles)?;
    let keep_after = fs::read(&keep)?;
    let added_after = added.try_exists()?.then(|| fs::read(&added)).transpose()?;
    let directory_after = destination.join("profiles").try_exists()?;
    let entries_after = fs::read_dir(&destination)?.count();
    eprintln!(
        "locked restore: win32={win32:?}, config_original={}, config_archived={}, profiles_original={}, \
         keep_original={}, added_exists={}, added_archived={}, profiles_dir_exists={directory_after}, entries={entries_after}",
        config_after == original_config, config_after == members[0].1, profiles_after == original_profiles,
        keep_after == neighbor, added_after.is_some(), added_after.as_deref() == Some(members[1].1),
    );

    drop(held);
    restore()?;
    for (name, data) in members {
        assert!(fs::read(destination.join(name))? == data, "retry did not publish {name}");
    }
    assert!(fs::read(keep)? == neighbor);
    eprintln!("unlocked retry: three archive members and the unrelated file verified");

    assert_eq!(win32, Some(32), "unexpected restore result: {failure:?}");
    assert!(config_after == original_config);
    assert!(profiles_after == original_profiles);
    assert!(keep_after == neighbor);
    assert!(added_after.is_none());
    assert!(!directory_after);
    assert_eq!(entries_after, 3);
    Ok(())
}

#[cfg(windows)]
#[test]
fn late_publication_error_restores_files_or_retains_their_originals() -> Result<()> {
    use super::publish;
    use std::{os::windows::fs::OpenOptionsExt as _, path::PathBuf};

    #[derive(Clone, Copy, Debug)]
    enum Interference {
        None,
        Lock,
        Replace,
    }

    for (interference, expected_config) in [
        (Interference::None, "original config"),
        (Interference::Lock, "new config"),
        (Interference::Replace, "other writer"),
    ] {
        let root = tempdir()?;
        let destination = root.path().join("destination");
        fs::create_dir(&destination)?;
        let workspace = publish::workspace(&destination)?;
        let recovery = workspace.path().to_path_buf();
        let staged = recovery.join("staged");
        fs::create_dir_all(staged.join("profiles"))?;

        let names = ["config.yaml", "profiles/added.yaml", "profiles.yaml"];
        for (name, data) in names.into_iter().zip(["new config", "new profile", "last"]) {
            fs::write(staged.join(name), data)?;
        }
        let config = destination.join("config.yaml");
        let added = destination.join("profiles/added.yaml");
        let collision = destination.join("profiles.yaml");
        fs::write(&config, b"original config")?;
        fs::create_dir(&collision)?;
        fs::write(collision.join("keep.txt"), b"unrelated")?;

        let mut held = Ok(None);
        let mut saw_published = false;
        let entries = names.into_iter().map(|name| {
            if name == "profiles.yaml" {
                saw_published = fs::read(&config).is_ok_and(|bytes| bytes == b"new config")
                    && fs::read(&added).is_ok_and(|bytes| bytes == b"new profile");
                held = match interference {
                    Interference::None => Ok(None),
                    Interference::Lock => fs::OpenOptions::new().read(true).share_mode(1).open(&config).map(Some),
                    Interference::Replace => {
                        let other = root.path().join("other-writer-file");
                        fs::write(&other, b"other writer").and_then(|()| fs::rename(other, &config)).map(|()| None)
                    }
                };
            }
            (PathBuf::from(name), false)
        });
        let error = publish::publish(workspace, &destination, entries).expect_err("the last file collides with a directory");
        drop(held?);
        assert!(saw_published, "both files must have their new bytes before the final entry");
        assert!(!destination.join("profiles").try_exists()?);
        assert!(fs::read(collision.join("keep.txt"))? == b"unrelated");
        assert!(fs::read(&config)? == expected_config.as_bytes());
        if matches!(interference, Interference::None) {
            assert!(!recovery.try_exists()?);
        } else {
            let message = format!("{error:#}");
            let originals = recovery.join("originals");
            assert!(message.contains("rollback incomplete") && message.contains("profiles.yaml"), "{message}");
            assert!(message.contains(originals.to_string_lossy().as_ref()), "{message}");
            assert!(fs::read(originals.join("config.yaml"))? == b"original config");
        }
        eprintln!("late failure: saw published config and profile, checked recovery with interference={interference:?}");
    }
    Ok(())
}

#[test]
fn restoring_over_a_hard_link_preserves_its_other_name() -> Result<()> {
    let root = tempdir()?;
    let destination = root.path().join("destination");
    fs::create_dir(&destination)?;
    let neighbor = root.path().join("outside-marker");
    let config = destination.join("config.yaml");
    fs::write(&neighbor, b"original marker")?;
    fs::hard_link(&neighbor, &config)?;

    extract_backup(&mut ZipArchive::new(archive_with_config()?.finish()?)?, &destination, None)?;

    assert!(fs::read(config)? == b"archive value");
    assert!(fs::read(neighbor)? == b"original marker");
    Ok(())
}

#[cfg(windows)]
mod windows_protection;

mod startup_script;
