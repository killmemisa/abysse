use super::super::{extract_backup, publish};
use anyhow::{Result, ensure};
use clash_verge_service_ipc::OwnerIdentity;
use std::{
    ffi::c_void,
    fs, io,
    io::{Cursor, Write as _},
    os::windows::ffi::OsStrExt as _,
    path::{Path, PathBuf},
    ptr,
};
use tempfile::{TempDir, tempdir};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::{
        ACE_HEADER,
        Authorization::{
            ConvertStringSecurityDescriptorToSecurityDescriptorW, GetNamedSecurityInfoW, SDDL_REVISION_1,
            SE_FILE_OBJECT,
        },
        DACL_SECURITY_INFORMATION, GetAce, GetSecurityDescriptorControl, PROTECTED_DACL_SECURITY_INFORMATION,
        SE_DACL_PROTECTED, SetFileSecurityW,
    },
};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

struct Descriptor(*mut c_void);

impl Drop for Descriptor {
    fn drop(&mut self) {
        // SAFETY: Both descriptor-producing Win32 APIs used here return LocalAlloc memory.
        unsafe { LocalFree(self.0) };
    }
}

fn protected_dacl(path: &Path, aces: &str) -> Result<()> {
    let sddl: Vec<_> = format!("D:P{aces}").encode_utf16().chain(Some(0)).collect();
    let mut sd = ptr::null_mut();
    // SAFETY: The UTF-16 string is terminated and the output pointer is writable.
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, ptr::null_mut())
    } == 0
    {
        return Err(io::Error::last_os_error().into());
    }
    let sd = Descriptor(sd);
    let path: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: The descriptor and terminated path are valid for this call.
    if unsafe {
        SetFileSecurityW(
            path.as_ptr(),
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            sd.0,
        )
    } == 0
    {
        return Err(io::Error::last_os_error().into());
    }
    Ok(())
}

fn dacl(path: &Path) -> Result<(bool, Vec<Vec<u8>>)> {
    let path: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut acl = ptr::null_mut();
    let mut sd = ptr::null_mut();
    // SAFETY: Only the DACL and its backing descriptor are requested.
    let status = unsafe {
        GetNamedSecurityInfoW(
            path.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            ptr::null_mut(),
            ptr::null_mut(),
            &mut acl,
            ptr::null_mut(),
            &mut sd,
        )
    };
    if status != 0 {
        return Err(io::Error::from_raw_os_error(status as i32).into());
    }
    let sd = Descriptor(sd);
    ensure!(!acl.is_null(), "missing fixture DACL");
    let mut control = 0;
    let mut revision = 0;
    // SAFETY: The descriptor owns acl and remains live throughout the ACE copies.
    unsafe {
        if GetSecurityDescriptorControl(sd.0, &mut control, &mut revision) == 0 {
            return Err(io::Error::last_os_error().into());
        }
        let mut entries = Vec::new();
        for i in 0..u32::from((*acl).AceCount) {
            let mut ace = ptr::null_mut();
            if GetAce(acl, i, &mut ace) == 0 {
                return Err(io::Error::last_os_error().into());
            }
            let len = usize::from((*ace.cast::<ACE_HEADER>()).AceSize);
            entries.push(std::slice::from_raw_parts(ace.cast::<u8>(), len).to_vec());
        }
        Ok((control & SE_DACL_PROTECTED != 0, entries))
    }
}

fn fixture() -> Result<(TempDir, PathBuf, String)> {
    let OwnerIdentity::Windows { sid } = crate::core::owner_identity::current_owner_identity()? else {
        anyhow::bail!("expected Windows token");
    };
    let root = tempdir()?;
    protected_dacl(root.path(), &format!("(A;OICI;FA;;;{sid})"))?;
    let destination = root.path().join("destination");
    fs::create_dir(&destination)?;
    protected_dacl(&destination, &format!("(A;OICI;FA;;;{sid})(A;OICI;FR;;;SY)"))?;
    Ok((root, destination, sid))
}

fn restore(destination: &Path, files: &[&str]) -> Result<()> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for &name in files {
        zip.start_file(name, SimpleFileOptions::default())?;
        zip.write_all(b"archive fixture")?;
    }
    extract_backup(&mut ZipArchive::new(zip.finish()?)?, destination, None)
}

fn win32(error: Option<&anyhow::Error>) -> Option<i32> {
    error?
        .chain()
        .find_map(|cause| cause.downcast_ref::<io::Error>().and_then(io::Error::raw_os_error))
}

#[test]
fn writable_protected_file_keeps_dacl_and_named_stream() -> Result<()> {
    let (root, dest, sid) = fixture()?;
    let target = dest.join("profiles.yaml");
    let stream = dest.join("profiles.yaml:fixture-note");
    let empty_stream = dest.join("profiles.yaml:empty-note");
    let sibling = root.path().join("other-name");
    let keep = dest.join("keep.txt");
    fs::write(&target, b"old")?;
    fs::write(&stream, b"local note")?;
    fs::write(&empty_stream, b"")?;
    fs::hard_link(&target, &sibling)?;
    fs::write(&keep, b"neighbor")?;
    protected_dacl(&target, &format!("(A;;FA;;;{sid})"))?;
    let before = dacl(&target)?;
    assert!(before.0);

    let result = restore(&dest, &["profiles.yaml"]);
    let accepted = result.is_ok();
    let archived = fs::read(&target)? == b"archive fixture";
    let unchanged_dacl = dacl(&target)? == before;
    let streams_ok = fs::read(stream).is_ok_and(|bytes| bytes == b"local note")
        && fs::read(empty_stream).is_ok_and(|bytes| bytes.is_empty());
    let sibling_ok = fs::read(&sibling)? == b"old"
        && dacl(&sibling)? == before
        && fs::read(root.path().join("other-name:fixture-note")).is_ok_and(|bytes| bytes == b"local note")
        && fs::read(root.path().join("other-name:empty-note")).is_ok_and(|bytes| bytes.is_empty());
    let neighbor_ok = fs::read(keep)? == b"neighbor";
    eprintln!(
        "protected replace: accepted={accepted}, archived={archived}, dacl_preserved={unchanged_dacl}, streams_preserved={streams_ok}, sibling_preserved={sibling_ok}, neighbor_ok={neighbor_ok}"
    );
    result?;
    assert!(archived && unchanged_dacl && streams_ok && sibling_ok && neighbor_ok);
    Ok(())
}

#[test]
fn readonly_late_file_rolls_back_protected_original() -> Result<()> {
    let (_root, dest, sid) = fixture()?;
    let first = dest.join("config.yaml");
    let first_stream = dest.join("config.yaml:fixture-note");
    let last = dest.join("profiles.yaml");
    let last_stream = dest.join("profiles.yaml:fixture-note");
    fs::write(&first, b"first old")?;
    fs::write(&first_stream, b"first note")?;
    fs::write(&last, b"last old")?;
    fs::write(&last_stream, b"last note")?;
    protected_dacl(&first, &format!("(A;;FA;;;{sid})"))?;
    let first_dacl = dacl(&first)?;
    let last_dacl = dacl(&last)?;
    let mut perm = fs::metadata(&last)?.permissions();
    perm.set_readonly(true);
    fs::set_permissions(&last, perm)?;

    let result = restore(&dest, &["config.yaml", "profiles.yaml"]);
    let readonly = fs::metadata(&last)?.permissions().readonly();
    // Only release the fixture attribute after observing the restore, so TempDir can remove it.
    let mut perm = fs::metadata(&last)?.permissions();
    #[expect(
        clippy::permissions_set_readonly_false,
        reason = "Windows-only test; clears the read-only attribute"
    )]
    perm.set_readonly(false);
    fs::set_permissions(&last, perm)?;
    let code = win32(result.as_ref().err());
    let first_ok = fs::read(&first)? == b"first old"
        && dacl(&first)? == first_dacl
        && fs::read(first_stream).is_ok_and(|v| v == b"first note");
    let last_ok = fs::read(&last)? == b"last old"
        && dacl(&last)? == last_dacl
        && fs::read(last_stream).is_ok_and(|v| v == b"last note");
    eprintln!(
        "read-only late entry: win32={code:?}, readonly={readonly}, protected_original_restored={first_ok}, last_original_preserved={last_ok}"
    );
    assert!(code == Some(5) && readonly && first_ok && last_ok);
    Ok(())
}

#[test]
fn denied_data_write_cannot_be_bypassed_with_rename() -> Result<()> {
    let (_root, dest, sid) = fixture()?;
    let target = dest.join("profiles.yaml");
    let moved = dest.join("rename-control");
    fs::write(&target, b"old")?;
    protected_dacl(&target, &format!("(D;;0x2;;;{sid})(A;;FA;;;{sid})"))?;
    let write = fs::OpenOptions::new().write(true).open(&target);
    assert_eq!(write.unwrap_err().raw_os_error(), Some(5));
    fs::rename(&target, &moved)?;
    fs::rename(moved, &target)?;
    let before = dacl(&target)?;

    let result = restore(&dest, &["profiles.yaml"]);
    let code = win32(result.as_ref().err());
    let unchanged = fs::read(&target)? == b"old" && dacl(&target)? == before;
    eprintln!("write-denied entry: rename_allowed=true, win32={code:?}, original_preserved={unchanged}");
    assert!(code == Some(5) && unchanged);
    Ok(())
}

#[test]
fn new_profile_and_directory_inherit_the_destination_policy() -> Result<()> {
    let mut observations = Vec::new();
    for existing_profiles in [true, false] {
        let (_root, dest, sid) = fixture()?;
        let profiles = dest.join("profiles");
        let reference = if existing_profiles {
            fs::create_dir(&profiles)?;
            protected_dacl(&profiles, &format!("(A;OICI;FA;;;{sid})"))?;
            profiles.clone()
        } else {
            let dir = dest.join("reference");
            fs::create_dir(&dir)?;
            dir
        };
        let reference_file = reference.join("ordinary-neighbor");
        fs::write(&reference_file, b"neighbor")?;
        let expected_dir = dacl(&reference)?;
        let expected_file = dacl(&reference_file)?;
        restore(&dest, &["profiles/new.yaml"])?;
        let actual = profiles.join("new.yaml");
        let matched_dir = dacl(&profiles)? == expected_dir;
        let matched_file = dacl(&actual)? == expected_file;
        let bytes_ok = fs::read(actual)? == b"archive fixture" && fs::read(reference_file)? == b"neighbor";
        eprintln!(
            "new profile: existing_parent={existing_profiles}, directory_matches={matched_dir}, file_matches={matched_file}, bytes_ok={bytes_ok}"
        );
        observations.push((matched_dir, matched_file, bytes_ok));
    }
    assert!(observations.iter().all(|&case| case == (true, true, true)));
    Ok(())
}

#[test]
fn workspace_and_its_children_are_private_from_creation() -> Result<()> {
    let (root, dest, sid) = fixture()?;
    let strict = dest.join("profiles");
    fs::create_dir(&strict)?;
    protected_dacl(&strict, &format!("(A;OICI;FA;;;{sid})"))?;
    let reference_directory = root.path().join("ordinary-directory");
    let reference_file = strict.join("ordinary-file");
    fs::create_dir(&reference_directory)?;
    fs::write(&reference_file, b"fixture")?;
    let expected_root = dacl(root.path())?;
    let expected_child_dir = dacl(&reference_directory)?;
    let expected_child_file = dacl(&reference_file)?;
    assert!(expected_root.0 && expected_root != dacl(&dest)?);
    let workspace = publish::workspace(&dest)?;
    let staged = workspace.path().join("staged").join("profiles");
    fs::create_dir_all(&staged)?;
    let file = staged.join("new.yaml");
    fs::write(&file, b"staged fixture")?;

    let root_ok = dacl(workspace.path())? == expected_root;
    let directory_ok = dacl(&staged)? == expected_child_dir;
    let file_ok = dacl(&file)? == expected_child_file;
    eprintln!(
        "workspace in broader parent: protected_owner_only={root_ok}, nested_directory_owner_only={directory_ok}, staged_file_owner_only={file_ok}"
    );
    assert!(root_ok && directory_ok && file_ok);
    Ok(())
}

#[test]
fn hidden_and_system_files_follow_the_zip_overwrite_policy() -> Result<()> {
    use std::os::windows::fs::{MetadataExt as _, OpenOptionsExt as _};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM, FILE_FLAG_OPEN_REPARSE_POINT,
    };

    let mut matches = Vec::new();
    for (attribute, label) in [(FILE_ATTRIBUTE_HIDDEN, "hidden"), (FILE_ATTRIBUTE_SYSTEM, "system")] {
        let (root, dest, _) = fixture()?;
        let ordinary = dest.join("ordinary-control");
        let target = dest.join("profiles.yaml");
        for path in [&ordinary, &target] {
            let mut file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .attributes(attribute)
                .open(path)?;
            file.write_all(b"original")?;
            assert_ne!(file.metadata()?.file_attributes() & attribute, 0);
        }

        let sibling = root.path().join("original-hard-link");
        fs::hard_link(&target, &sibling)?;
        assert_eq!(fs::read(&sibling)?, b"original");
        let original_dacl = dacl(&target)?;
        assert!(!original_dacl.0 && !original_dacl.1.is_empty());
        let original_sibling_dacl = dacl(&sibling)?;

        // These are the Windows options used by zip 9.1.3's create_outfile.
        let control = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&ordinary)
            .and_then(|mut file| file.write_all(b"archive fixture"));
        let result = restore(&dest, &["profiles.yaml"]);
        let control_code = control.as_ref().err().and_then(io::Error::raw_os_error);
        let restore_code = win32(result.as_ref().err());
        let control_ok = control.is_ok();
        let restore_ok = result.is_ok();
        let expected_bytes = if control_ok {
            b"archive fixture".as_slice()
        } else {
            b"original"
        };
        let correct_bytes = fs::read(&ordinary)? == expected_bytes && fs::read(&target)? == expected_bytes;
        let control_kept_attribute = fs::metadata(&ordinary)?.file_attributes() & attribute != 0;
        let restore_kept_attribute = fs::metadata(&target)?.file_attributes() & attribute != 0;
        let restore_kept_dacl = dacl(&target)? == original_dacl;
        let sibling_kept_bytes = fs::read(&sibling)? == b"original";
        let sibling_kept_dacl = dacl(&sibling)? == original_sibling_dacl;
        let same_result =
            control_ok == restore_ok && (control_ok || (control_code == Some(5) && restore_code == control_code));
        eprintln!(
            "{label} overwrite: control_ok={control_ok}, restore_ok={restore_ok}, control_win32={control_code:?}, restore_win32={restore_code:?}, expected_bytes={correct_bytes}, control_kept_attribute={control_kept_attribute}, restore_kept_attribute={restore_kept_attribute}, restore_kept_dacl={restore_kept_dacl}, sibling_kept_bytes={sibling_kept_bytes}, sibling_kept_dacl={sibling_kept_dacl}"
        );
        if let Err(error) = result {
            eprintln!("{label} restore error: {error:#}");
        }
        matches.push(
            same_result
                && correct_bytes
                && control_kept_attribute
                && restore_kept_attribute
                && restore_kept_dacl
                && sibling_kept_bytes
                && sibling_kept_dacl,
        );
        root.close()?;
    }
    assert!(matches.into_iter().all(|matched| matched));
    Ok(())
}
