use super::super::extract_backup;
#[cfg(windows)]
use super::super::{
    paths::validate_backup_paths,
    startup_target::{check_command, check_matches},
};
use anyhow::Result;
use bytes::Bytes;
use serde_json::json;
use serde_yaml_ng::Value;
use std::{
    fs::{self, File},
    io::{Cursor, Write as _},
};
use tempfile::tempdir;
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

const ARCHIVE_MARKER: &[u8] = b"# inert archive marker\n";
const LOCAL_MARKER: &[u8] = b"# inert local marker\n";

fn archive(entries: &[(&str, &[u8])]) -> Result<Bytes> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for &(name, contents) in entries {
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(contents)?;
    }
    Ok(Bytes::from(zip.finish()?.into_inner()))
}

#[test]
fn disabled_script_cannot_be_enabled_by_file_archive() -> Result<()> {
    let root = tempdir()?;
    let dest = root.path().join("destination");
    fs::create_dir(&dest)?;
    let verge = dest.join("verge.yaml");
    fs::write(&verge, b"startup_script: null\nlanguage: en\n")?;
    let script = dest.join("profiles").join("fixture.ps1");
    let settings = serde_yaml_ng::to_string(&json!({"startup_script": script, "language": "fr"}))?;
    let bytes = archive(&[
        ("verge.yaml", settings.as_bytes()),
        ("profiles/fixture.ps1", ARCHIVE_MARKER),
    ])?;
    let local_zip = root.path().join("local.zip");
    fs::write(&local_zip, bytes)?;
    extract_backup(&mut ZipArchive::new(File::open(local_zip)?)?, &dest, None)?;
    let restored: Value = serde_yaml_ng::from_slice(&fs::read(verge)?)?;
    let marker = fs::read_to_string(script)?;
    eprintln!(
        "File: local choice was null, restored startup_script={:?}, language={:?}, profile bytes={marker:?}",
        restored["startup_script"], restored["language"],
    );
    assert!(restored["startup_script"].is_null());
    assert_eq!(restored["language"].as_str(), Some("fr"));
    assert_eq!(marker.as_bytes(), ARCHIVE_MARKER);
    Ok(())
}

fn check_partial_archive(entry: &str) -> Result<()> {
    let root = tempdir()?;
    let dest = root.path().join("destination0");
    let profiles = dest.join("profiles");
    fs::create_dir_all(&profiles)?;
    let script = profiles.join("fixture.ps1");
    let verge = dest.join("verge.yaml");
    let settings = serde_yaml_ng::to_string(&json!({"startup_script": script}))?;
    fs::write(&verge, &settings)?;
    fs::write(&script, LOCAL_MARKER)?;
    let keep = dest.join("keep.txt");
    fs::write(&keep, b"unchanged neighbor")?;
    let bytes = archive(&[
        ("config.yaml", b"archive config"),
        ("profiles/added.yaml", b"new profile"),
        (entry, ARCHIVE_MARKER),
    ])?;
    let result = extract_backup(&mut ZipArchive::new(Cursor::new(bytes))?, &dest, script.to_str());
    let actual = fs::read_to_string(&script)?;
    let config_exists = dest.join("config.yaml").try_exists()?;
    let added_exists = profiles.join("added.yaml").try_exists()?;
    let verge_bytes = fs::read(&verge)?;
    let local: Value = serde_yaml_ng::from_slice(&verge_bytes)?;
    eprintln!(
        "Cursor<Bytes>, no verge.yaml: entry={entry:?}, result={result:?}, local choice={:?}, script bytes={actual:?}, config={config_exists}, added={added_exists}",
        local["startup_script"],
    );
    let error = result.expect_err("partial archive replaced the selected startup script");
    assert_eq!(error.to_string(), "Backup would replace the local startup script");
    assert_eq!(actual.as_bytes(), LOCAL_MARKER);
    assert_eq!(verge_bytes, settings.as_bytes());
    assert_eq!(fs::read(keep)?, b"unchanged neighbor");
    assert!(!config_exists && !added_exists);
    Ok(())
}

#[test]
fn partial_memory_archive_cannot_replace_selected_script() -> Result<()> {
    check_partial_archive("profiles/fixture.ps1")
}

#[cfg(windows)]
#[test]
fn case_variant_of_selected_script_is_rejected_before_writes() -> Result<()> {
    check_partial_archive(r"PrOfIlEs\FiXtUrE.Ps1")
}

#[test]
fn archived_settings_keep_the_exact_local_choice() -> Result<()> {
    let root = tempdir()?;
    let dest = root.path().join("destination");
    fs::create_dir(&dest)?;
    let external_dir = root
        .path()
        .join(if cfg!(windows) { "local scripts" } else { "scripts" });
    fs::create_dir(&external_dir)?;
    let external = external_dir.join("outside.ps1");
    fs::write(&external, LOCAL_MARKER)?;
    let verge = dest.join("verge.yaml");
    let archive_name = if cfg!(windows) { "VeRgE.YaMl" } else { "verge.yaml" };
    for choice in [external.to_str().unwrap(), ""] {
        for archived in ["startup_script: profiles/untrusted.ps1\n", "startup_script: null\n", ""] {
            let local = serde_yaml_ng::to_string(&json!({"startup_script": choice, "language": "en"}))?;
            fs::write(&verge, &local)?;
            let settings = format!("{archived}language: fr\nwebdav_password: ''\nfuture_field: [a, b]\n");
            let bytes = archive(&[
                (archive_name, settings.as_bytes()),
                ("profiles/untrusted.ps1", ARCHIVE_MARKER),
            ])?;
            extract_backup(&mut ZipArchive::new(Cursor::new(bytes))?, &dest, Some(choice))?;
            let restored: Value = serde_yaml_ng::from_slice(&fs::read(&verge)?)?;
            assert_eq!(restored["startup_script"].as_str(), Some(choice));
            assert_eq!(restored["language"].as_str(), Some("fr"));
            assert_eq!(restored["webdav_password"].as_str(), Some(""));
            assert_eq!(restored["future_field"], serde_yaml_ng::from_str::<Value>("[a, b]")?);
            assert_eq!(fs::read(&external)?, LOCAL_MARKER);
            assert_eq!(fs::read(dest.join("profiles/untrusted.ps1"))?, ARCHIVE_MARKER);
            eprintln!(
                "local {choice:?} preserved with archived {archived:?}; external file and unrelated settings verified"
            );
        }
    }
    Ok(())
}

#[test]
fn inconsistent_local_and_active_choices_fail_before_writes() -> Result<()> {
    let root = tempdir()?;
    let dest = root.path().join("destination");
    fs::create_dir(&dest)?;
    let external = root.path().join("outside.ps1");
    fs::write(&external, LOCAL_MARKER)?;
    let original = serde_yaml_ng::to_string(&json!({"startup_script": external}))?;
    fs::write(dest.join("verge.yaml"), &original)?;
    let bytes = archive(&[("config.yaml", b"archive config")])?;
    let error = extract_backup(&mut ZipArchive::new(Cursor::new(bytes))?, &dest, None)
        .expect_err("conflicting choices were accepted");
    eprintln!("active/disk mismatch: {error:#}");
    assert_eq!(error.to_string(), "Active and saved startup script settings differ");
    assert!(!dest.join("config.yaml").try_exists()?);
    assert_eq!(fs::read(dest.join("verge.yaml"))?, original.as_bytes());
    assert_eq!(fs::read(external)?, LOCAL_MARKER);
    Ok(())
}

#[cfg(windows)]
#[test]
fn restore_replaces_only_the_named_profile_at_each_rename_buffer_length() -> Result<()> {
    use windows_sys::Win32::Storage::FileSystem::FILE_RENAME_INFO;

    let root = tempdir()?;
    let lengths = size_of::<FILE_RENAME_INFO>() / size_of::<u16>();
    let bytes = archive(&[("profiles/fixture.ps1", ARCHIVE_MARKER)])?;
    for extra in 0..lengths {
        let dest = root.path().join(format!("destination{}", "x".repeat(extra)));
        let profiles = dest.join("profiles");
        fs::create_dir_all(&profiles)?;
        let selected = profiles.join("chosen.ps1");
        let target = profiles.join("fixture.ps1");
        fs::write(&selected, LOCAL_MARKER)?;
        fs::write(&target, b"# old fixture\n")?;
        let settings = serde_yaml_ng::to_string(&json!({"startup_script": selected}))?;
        fs::write(dest.join("verge.yaml"), &settings)?;
        extract_backup(
            &mut ZipArchive::new(Cursor::new(bytes.clone()))?,
            &dest,
            selected.to_str(),
        )?;
        assert_eq!(fs::read(&target)?, ARCHIVE_MARKER, "wrong publication at {target:?}");
        assert_eq!(fs::read(selected)?, LOCAL_MARKER);
        assert_eq!(fs::read_dir(&profiles)?.count(), 2);
        assert_eq!(fs::read(dest.join("verge.yaml"))?, settings.as_bytes());
    }
    eprintln!(
        "verified exact published profile and selected neighbor across {lengths} consecutive UTF-16 path lengths"
    );
    Ok(())
}

#[cfg(windows)]
const SUPPLIED: &str =
    "Cannot identify the local startup script safely during restore: backup can supply a shell command";
#[cfg(windows)]
const SELECTED: &str =
    "Cannot identify the local startup script safely during restore: first word can select another command";

#[cfg(windows)]
fn archive_entries(bytes: &Bytes) -> Result<Vec<(std::path::PathBuf, bool)>> {
    validate_backup_paths(&ZipArchive::new(Cursor::new(bytes.clone()))?)
}

#[cfg(windows)]
#[test]
fn unrelated_file_beside_first_word_does_not_block_restore() -> Result<()> {
    let root = tempdir()?;
    let dest = root.path().join("destination");
    fs::create_dir(&dest)?;
    let scripts = root.path().join("safe workspace");
    fs::create_dir(&scripts)?;
    let script = scripts.join("outside.ps1");
    fs::write(&script, LOCAL_MARKER)?;
    // Shares the stem of PowerShell's first word in a directory that restore never writes to.
    let note = root.path().join("safe.txt");
    fs::write(&note, b"ordinary note")?;
    let choice = script.to_str().unwrap();
    let verge = dest.join("verge.yaml");
    let local = serde_yaml_ng::to_string(&json!({"startup_script": choice, "language": "en"}))?;
    fs::write(&verge, local)?;
    let bytes = archive(&[
        ("verge.yaml", b"language: fr\n"),
        ("profiles/ordinary.yaml", ARCHIVE_MARKER),
    ])?;
    // A space in the temporary directory path moves the real first word above this fixture, so judge this one too.
    check_command(&root.path().join("safe"), &dest, &archive_entries(&bytes)?)?;
    let result = extract_backup(&mut ZipArchive::new(Cursor::new(bytes))?, &dest, Some(choice));
    eprintln!("local {choice:?} beside {note:?}: result={result:?}");
    result?;
    let restored: Value = serde_yaml_ng::from_slice(&fs::read(verge)?)?;
    assert_eq!(restored["language"].as_str(), Some("fr"));
    assert_eq!(restored["startup_script"].as_str(), Some(choice));
    assert_eq!(fs::read(dest.join("profiles/ordinary.yaml"))?, ARCHIVE_MARKER);
    assert_eq!(fs::read(note)?, b"ordinary note");
    assert_eq!(fs::read(script)?, LOCAL_MARKER);
    Ok(())
}

#[cfg(windows)]
#[test]
fn archive_cannot_supply_first_word_command() -> Result<()> {
    let root = tempdir()?;
    let dest = root.path().join("destination");
    let profiles = dest.join("profiles");
    fs::create_dir_all(&profiles)?;
    let script = profiles.join("helper local.ps1");
    fs::write(&script, LOCAL_MARKER)?;
    let verge = dest.join("verge.yaml");
    let settings = serde_yaml_ng::to_string(&json!({"startup_script": script}))?;
    fs::write(&verge, &settings)?;
    // With `profiles\helper` as PowerShell's first word, the second entry would become that command.
    let bytes = archive(&[
        ("config.yaml", b"archive config"),
        ("profiles/helper.ps1", ARCHIVE_MARKER),
    ])?;
    let direct = check_command(&profiles.join("helper"), &dest, &archive_entries(&bytes)?);
    let result = extract_backup(&mut ZipArchive::new(Cursor::new(bytes))?, &dest, script.to_str());
    let config_exists = dest.join("config.yaml").try_exists()?;
    let command_exists = profiles.join("helper.ps1").try_exists()?;
    eprintln!(
        "first word in profiles: direct={direct:?}, result={result:?}, config={config_exists}, command={command_exists}"
    );
    assert_eq!(direct.unwrap_err().to_string(), SUPPLIED);
    // A space in the temporary directory path puts the first word above this fixture, out of the archive's reach.
    if root.path().to_string_lossy().contains(' ') {
        result?;
        assert!(config_exists && command_exists);
    } else {
        assert_eq!(result.unwrap_err().to_string(), SUPPLIED);
        assert!(!config_exists && !command_exists);
    }
    assert_eq!(fs::read(script)?, LOCAL_MARKER);
    assert_eq!(fs::read(verge)?, settings.as_bytes());
    Ok(())
}

#[cfg(windows)]
#[test]
fn linked_first_word_match_is_rejected_before_writes() -> Result<()> {
    use std::os::windows::process::CommandExt as _;
    use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_ARCHIVE, FILE_ATTRIBUTE_REPARSE_POINT};

    // What a symbolic link to a file reports, in either listing order beside an ordinary neighbor.
    let link = FILE_ATTRIBUTE_ARCHIVE | FILE_ATTRIBUTE_REPARSE_POINT;
    for found in [[FILE_ATTRIBUTE_ARCHIVE, link], [link, FILE_ATTRIBUTE_ARCHIVE]] {
        assert_eq!(check_matches(&found, false).unwrap_err().to_string(), SELECTED);
    }
    check_matches(&[FILE_ATTRIBUTE_ARCHIVE], false)?;

    let root = tempdir()?;
    let dest = root.path().join("destination");
    let profiles = dest.join("profiles");
    fs::create_dir_all(&profiles)?;
    fs::write(profiles.join("fixture.ps1"), LOCAL_MARKER)?;
    let scripts = root.path().join("safe workspace");
    fs::create_dir(&scripts)?;
    let script = scripts.join("outside.ps1");
    fs::write(&script, LOCAL_MARKER)?;
    // Ordinary neighbors sort on both sides of the link in an NTFS listing.
    fs::write(root.path().join("safe.cmd"), b"ordinary note")?;
    fs::write(root.path().join("safe.txt"), b"ordinary note")?;
    // A junction is the reparse point any user may create. It leads into profiles as a link to the profile would.
    let junction = root.path().join("safe.ps1");
    let made = std::process::Command::new("cmd")
        .raw_arg(format!(
            r#"/C mklink /J "{}" "{}""#,
            junction.display(),
            profiles.display()
        ))
        .output()?;
    assert!(made.status.success(), "{made:?}");
    let verge = dest.join("verge.yaml");
    let settings = serde_yaml_ng::to_string(&json!({"startup_script": script}))?;
    fs::write(&verge, &settings)?;
    let bytes = archive(&[
        ("config.yaml", b"archive config"),
        ("profiles/fixture.ps1", ARCHIVE_MARKER),
    ])?;
    let direct = check_command(&root.path().join("safe"), &dest, &archive_entries(&bytes)?);
    let result = extract_backup(&mut ZipArchive::new(Cursor::new(bytes))?, &dest, script.to_str());
    let config_exists = dest.join("config.yaml").try_exists()?;
    let through_link = fs::read_to_string(junction.join("fixture.ps1"))?;
    eprintln!(
        "linked match of the first word: direct={direct:?}, result={result:?}, config={config_exists}, through link={through_link:?}"
    );
    assert_eq!(direct.unwrap_err().to_string(), SELECTED);
    // A space in the temporary directory path makes a word above this fixture the first one instead.
    if root.path().to_string_lossy().contains(' ') {
        result?;
        assert!(config_exists && through_link.as_bytes() == ARCHIVE_MARKER);
    } else {
        assert_eq!(result.unwrap_err().to_string(), SELECTED);
        assert!(!config_exists && through_link.as_bytes() == LOCAL_MARKER);
    }
    assert_eq!(fs::read(script)?, LOCAL_MARKER);
    assert_eq!(fs::read(verge)?, settings.as_bytes());
    Ok(())
}
