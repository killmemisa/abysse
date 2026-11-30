use crate::core::owner_identity::current_owner_identity;
use anyhow::{Context as _, Result, bail, ensure};
use clash_verge_service_ipc::OwnerIdentity;
use scopeguard::guard;
use std::{
    fs::{self, File, OpenOptions},
    io, mem,
    os::windows::{ffi::OsStrExt as _, fs::OpenOptionsExt as _, io::AsRawHandle as _},
    path::{Path, PathBuf},
    ptr,
};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::{
        ACCESS_ALLOWED_ACE,
        Authorization::{
            ConvertStringSecurityDescriptorToSecurityDescriptorW, GetSecurityInfo, SDDL_REVISION_1, SE_FILE_OBJECT,
        },
        CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, EqualSid, GetAce, GetSecurityDescriptorControl,
        GetSecurityDescriptorOwner, OBJECT_INHERIT_ACE, OWNER_SECURITY_INFORMATION, PSID, SE_DACL_PROTECTED,
        SECURITY_ATTRIBUTES,
    },
    Storage::FileSystem::{
        CreateDirectoryW, FILE_ALL_ACCESS, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        FILE_SHARE_WRITE, READ_CONTROL,
    },
};

pub(crate) struct Workspace {
    path: PathBuf,
    directory: Option<File>,
}

impl Workspace {
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn keep(mut self) -> PathBuf {
        mem::take(&mut self.path)
    }

    pub(crate) fn close(self) -> io::Result<()> {
        fs::remove_dir_all(self.keep())
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        drop(self.directory.take());
        if !self.path.as_os_str().is_empty() {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

pub(super) fn create(parent: &Path) -> Result<Workspace> {
    let OwnerIdentity::Windows { sid } = current_owner_identity()? else {
        bail!("Missing Windows restore identity");
    };
    // Protect the directory at creation and give its files and subdirectories the same private access.
    let sddl: Vec<_> = format!("O:{sid}D:P(A;OICI;FA;;;{sid})")
        .encode_utf16()
        .chain(Some(0))
        .collect();
    let mut sd = ptr::null_mut();
    // SAFETY: The input is terminated and the API allocates the returned descriptor.
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, ptr::null_mut())
    } == 0
    {
        return Err(io::Error::last_os_error()).context("Preparing private restore directory protection");
    }
    let sd = guard(sd, |p| unsafe {
        LocalFree(p);
    });
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: *sd,
        bInheritHandle: 0,
    };
    let mut owner = ptr::null_mut();
    let mut defaulted = 0;
    // SAFETY: owner points into sd and is used while sd is alive.
    if unsafe { GetSecurityDescriptorOwner(*sd, &mut owner, &mut defaulted) } == 0 || owner.is_null() {
        bail!("Missing private restore directory owner");
    }
    let absolute_parent = parent.canonicalize()?;
    loop {
        let name = format!(".abysse-restore-{}", nanoid::nanoid!());
        let path = parent.join(&name);
        let wide: Vec<_> = absolute_parent
            .join(&name)
            .as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect();
        // SAFETY: Both the path and the explicit security descriptor remain live through creation.
        if unsafe { CreateDirectoryW(wide.as_ptr(), &attributes) } == 0 {
            let error = io::Error::last_os_error();
            if error.kind() == io::ErrorKind::AlreadyExists {
                continue;
            }
            return Err(error).context("Creating private restore directory");
        }
        let directory = OpenOptions::new()
            .access_mode(READ_CONTROL)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&path)
            .map_err(anyhow::Error::from)
            .and_then(|directory| {
                verify_private_directory(&directory, owner)?;
                Ok(directory)
            });
        match directory {
            Ok(directory) => {
                return Ok(Workspace {
                    path,
                    directory: Some(directory),
                });
            }
            Err(error) => {
                // No payload has been prepared. Only this empty directory is eligible for removal.
                if let Err(cleanup) = fs::remove_dir(&path) {
                    return Err(error.context(format!(
                        "Could not remove unused restore directory {}: {cleanup}",
                        path.display()
                    )));
                }
                return Err(error);
            }
        }
    }
}

fn verify_private_directory(directory: &File, expected_owner: PSID) -> Result<()> {
    use std::os::windows::fs::MetadataExt as _;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    let metadata = directory.metadata()?;
    ensure!(
        metadata.is_dir() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "Unsafe restore workspace"
    );
    let mut owner = ptr::null_mut();
    let mut acl = ptr::null_mut();
    let mut sd = ptr::null_mut();
    // SAFETY: All returned pointers are backed by the descriptor allocated on success.
    let status = unsafe {
        GetSecurityInfo(
            directory.as_raw_handle(),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            ptr::null_mut(),
            &mut acl,
            ptr::null_mut(),
            &mut sd,
        )
    };
    if status != 0 {
        return Err(io::Error::from_raw_os_error(status as i32)).context("Reading restore directory protection");
    }
    let sd = guard(sd, |p| unsafe {
        LocalFree(p);
    });
    let mut control = 0;
    let mut revision = 0;
    let mut ace = ptr::null_mut();
    // SAFETY: The live descriptor owns owner and acl. Check the ACE type before reading its variable-length SID.
    unsafe {
        ensure!(
            !owner.is_null()
                && EqualSid(owner, expected_owner) != 0
                && !acl.is_null()
                && (*acl).AceCount == 1
                && GetSecurityDescriptorControl(*sd, &mut control, &mut revision) != 0
                && control & SE_DACL_PROTECTED != 0
                && GetAce(acl, 0, &mut ace) != 0
                && !ace.is_null(),
            "Filesystem did not enforce the private restore directory DACL"
        );
        ensure!(
            (*ace.cast::<windows_sys::Win32::Security::ACE_HEADER>()).AceType == 0,
            "Expected an access-allowed ACE"
        );
        let ace = &*ace.cast::<ACCESS_ALLOWED_ACE>();
        ensure!(
            u32::from(ace.Header.AceFlags) == (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE)
                && ace.Mask == FILE_ALL_ACCESS
                && EqualSid(ptr::addr_of!(ace.SidStart).cast_mut().cast(), expected_owner) != 0,
            "Unexpected access to private restore directory or its children"
        );
    }
    Ok(())
}
