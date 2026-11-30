use super::{Change, file_id, handle_id, metadata};
use anyhow::{Context as _, Result, ensure};
use std::{
    ffi::{OsStr, OsString},
    fs::{self, File, OpenOptions},
    io,
    os::windows::{
        ffi::{OsStrExt as _, OsStringExt as _},
        fs::{MetadataExt as _, OpenOptionsExt as _},
        io::AsRawHandle as _,
    },
    path::Path,
    ptr,
};
use windows_sys::Win32::{
    Foundation::{
        ERROR_ACCESS_DENIED, ERROR_HANDLE_EOF, ERROR_INSUFFICIENT_BUFFER, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    },
    Security::{
        ACL, ACL_SIZE_INFORMATION, AclSizeInformation, DACL_SECURITY_INFORMATION, EqualSid, GROUP_SECURITY_INFORMATION,
        GetAclInformation, GetKernelObjectSecurity, GetSecurityDescriptorControl, GetSecurityDescriptorDacl,
        GetSecurityDescriptorGroup, GetSecurityDescriptorOwner, OWNER_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SE_DACL_PROTECTED, SetKernelObjectSecurity,
    },
    Storage::FileSystem::{
        DELETE, FILE_ATTRIBUTE_ENCRYPTED, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_RENAME_INFO, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        FileRenameInfo, FindClose, FindFirstStreamW, FindNextStreamW, FindStreamInfoStandard, READ_CONTROL,
        SetFileInformationByHandle, WIN32_FIND_STREAM_DATA, WRITE_DAC,
    },
};

pub(super) fn move_to_vacant(from: &Path, to: &Path) -> io::Result<()> {
    let file = OpenOptions::new()
        .access_mode(DELETE)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(from)?;
    rename(&file, to)
}

fn rename(file: &File, to: &Path) -> io::Result<()> {
    let parent = to.parent().ok_or(io::ErrorKind::InvalidInput)?.canonicalize()?;
    let path = parent.join(to.file_name().ok_or(io::ErrorKind::InvalidInput)?);
    let name: Vec<_> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let bytes = std::mem::size_of_val(name.as_slice());
    let len: u32 = (offset + bytes).try_into().map_err(|_| io::ErrorKind::InvalidInput)?;
    // Zero flags request a single no-clobber rename by handle, without Win32 move/copy ACL processing.
    let mut buffer = vec![FILE_RENAME_INFO::default(); (len as usize).div_ceil(size_of::<FILE_RENAME_INFO>())];
    let info = buffer.as_mut_ptr();
    // SAFETY: This aligned buffer has space for the header and the byte-counted UTF-16 name.
    unsafe {
        // FileNameLength excludes the terminator required for the Win32 path.
        (*info).FileNameLength = (bytes - size_of::<u16>()) as u32;
        ptr::copy_nonoverlapping(name.as_ptr(), info.cast::<u8>().add(offset).cast(), name.len());
        if SetFileInformationByHandle(file.as_raw_handle(), FileRenameInfo, info.cast(), len) == 0 {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

struct Security {
    buffer: Vec<usize>,
    owner: PSID,
    group: PSID,
    acl: *mut ACL,
    dacl_present: bool,
}

impl Security {
    const fn descriptor(&self) -> PSECURITY_DESCRIPTOR {
        self.buffer.as_ptr().cast_mut().cast()
    }

    fn read(file: &File) -> io::Result<Self> {
        let mut buffer = vec![0usize; 64];
        loop {
            let capacity = std::mem::size_of_val(buffer.as_slice()) as u32;
            let mut needed = 0;
            // SAFETY: The handle remains open and the writable buffer is word-aligned.
            if unsafe {
                GetKernelObjectSecurity(
                    file.as_raw_handle(),
                    OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                    buffer.as_mut_ptr().cast(),
                    capacity,
                    &mut needed,
                )
            } != 0
            {
                break;
            }
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32) || needed <= capacity {
                return Err(error);
            }
            buffer.resize((needed as usize).div_ceil(size_of::<usize>()), 0);
        }
        let descriptor = buffer.as_mut_ptr().cast();
        let mut owner = ptr::null_mut();
        let mut group = ptr::null_mut();
        let mut acl = ptr::null_mut();
        let mut present = 0;
        let mut defaulted = 0;
        // SAFETY: All returned pointers refer to this self-relative descriptor. Its buffer is never resized again.
        unsafe {
            if GetSecurityDescriptorOwner(descriptor, &mut owner, &mut defaulted) == 0
                || GetSecurityDescriptorGroup(descriptor, &mut group, &mut defaulted) == 0
                || GetSecurityDescriptorDacl(descriptor, &mut present, &mut acl, &mut defaulted) == 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(Self {
            buffer,
            owner,
            group,
            acl,
            dacl_present: present != 0,
        })
    }

    fn protected(&self) -> io::Result<bool> {
        let mut control = 0;
        let mut revision = 0;
        // SAFETY: The descriptor belongs to this Security and the outputs are writable.
        if unsafe { GetSecurityDescriptorControl(self.descriptor(), &mut control, &mut revision) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(control & SE_DACL_PROTECTED != 0)
    }

    fn acl_entries(&self) -> io::Result<Option<(u8, &[u8])>> {
        // SAFETY: A non-null DACL points into the owned kernel security descriptor.
        let Some(acl) = (unsafe { self.acl.as_ref() }) else {
            return Ok(None);
        };
        let mut sizes = ACL_SIZE_INFORMATION::default();
        // SAFETY: The output buffer matches the AclSizeInformation layout.
        if unsafe {
            GetAclInformation(
                acl,
                (&raw mut sizes).cast(),
                size_of::<ACL_SIZE_INFORMATION>() as u32,
                AclSizeInformation,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        let start = size_of::<ACL>();
        let used = sizes.AclBytesInUse as usize;
        if !(start..=usize::from(acl.AclSize)).contains(&used) {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "Invalid Windows ACL length"));
        }
        // SAFETY: Only the occupied ACE array follows the header. The unused tail is never read.
        let entries = unsafe { std::slice::from_raw_parts(self.acl.cast::<u8>().add(start), used - start) };
        Ok(Some((acl.AclRevision, entries)))
    }

    fn verify(&self, file: &File) -> Result<()> {
        let current = Self::read(file)?;
        // SAFETY: The SIDs are owned by live descriptors and checked for null before comparison.
        let same_sid = |a: PSID, b: PSID| a == b || (!a.is_null() && !b.is_null() && unsafe { EqualSid(a, b) } != 0);
        ensure!(same_sid(self.owner, current.owner), "Restore file owner differs");
        ensure!(same_sid(self.group, current.group), "Restore file group differs");
        ensure!(
            self.dacl_present == current.dacl_present,
            "Restore DACL presence differs"
        );
        ensure!(
            self.protected()? == current.protected()?,
            "Restore DACL protection differs"
        );
        ensure!(
            self.acl_entries()? == current.acl_entries()?,
            "Restore DACL entries differ"
        );
        Ok(())
    }

    fn apply(&self, file: &File) -> Result<()> {
        let protection = if self.protected()? {
            PROTECTED_DACL_SECURITY_INFORMATION
        } else {
            // The new file already inherits. Asking to unprotect it can rebuild ACEs from the staging parent.
            0
        };
        // SAFETY: The target was opened with WRITE_DAC and the descriptor is a live buffer returned by GetKernelObjectSecurity.
        if unsafe {
            SetKernelObjectSecurity(
                file.as_raw_handle(),
                DACL_SECURITY_INFORMATION | protection,
                self.descriptor(),
            )
        } == 0
        {
            return Err(io::Error::last_os_error().into());
        }
        self.verify(file)
    }
}

struct Streams(HANDLE);

impl Drop for Streams {
    fn drop(&mut self) {
        // SAFETY: Only a successful FindFirstStreamW handle is stored here.
        unsafe { FindClose(self.0) };
    }
}

fn copy_streams(original: &Path, replacement: &Path) -> Result<()> {
    let wide: Vec<_> = original
        .canonicalize()?
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let mut entry = WIN32_FIND_STREAM_DATA::default();
    // SAFETY: The path is nul-terminated and the output buffer matches FindStreamInfoStandard.
    let first = unsafe { FindFirstStreamW(wide.as_ptr(), FindStreamInfoStandard, (&raw mut entry).cast(), 0) };
    if first == INVALID_HANDLE_VALUE {
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_HANDLE_EOF as i32) {
            return Ok(());
        }
        return Err(error.into());
    }
    let streams = Streams(first);
    loop {
        let end = entry
            .cStreamName
            .iter()
            .position(|&c| c == 0)
            .context("Invalid Windows stream name")?;
        let name = &entry.cStreamName[..end];
        let suffix = ":$DATA".encode_utf16().collect::<Vec<_>>();
        ensure!(
            name.first() == Some(&(b':' as u16)) && name[1..].ends_with(&suffix),
            "Unsupported Windows stream"
        );
        let component = &name[1..name.len() - suffix.len()];
        if !component.is_empty() {
            ensure!(
                !component
                    .iter()
                    .any(|&c| [b'/' as u16, b'\\' as u16, b':' as u16].contains(&c)),
                "Invalid Windows stream name"
            );
            let stream = OsString::from_wide(name);
            let stream_path = |base: &OsStr| {
                let mut path = base.to_owned();
                path.push(&stream);
                path
            };
            let mut input = File::open(stream_path(original.as_os_str()))?;
            let mut output = File::create_new(stream_path(replacement.as_os_str()))?;
            let count = io::copy(&mut input, &mut output)?;
            ensure!(
                i64::try_from(count)? == entry.StreamSize,
                "Windows stream changed during restore"
            );
        }
        // SAFETY: The enumeration handle and correctly sized buffer remain live.
        if unsafe { FindNextStreamW(streams.0, (&raw mut entry).cast()) } == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_HANDLE_EOF as i32) {
                break;
            }
            return Err(err.into());
        }
    }
    Ok(())
}

fn write_staged(staged: &Path, file: &mut File) -> Result<()> {
    let mut input = File::open(staged)?;
    let source = input.metadata()?;
    ensure!(
        io::copy(&mut input, file)? == source.len(),
        "Incomplete staged restore file"
    );
    file.set_modified(source.modified()?)?;
    if source.permissions().readonly() {
        let mut permissions = file.metadata()?.permissions();
        permissions.set_readonly(true);
        file.set_permissions(permissions)?;
    }
    Ok(())
}

pub(super) fn install(
    staged: &Path,
    live: &Path,
    original: &Path,
    workspace: &Path,
    changes: &mut Vec<Change>,
) -> Result<()> {
    let Some(meta) = metadata(live)? else {
        // CREATE_NEW lets Windows assign the actual parent's inheritable ACL before the first byte.
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .share_mode(0)
            .open(live)?;
        let pending = changes.len();
        changes.push(Change::Installed(live.to_owned(), None));
        let id = handle_id(&file)?;
        changes[pending] = Change::Installed(live.to_owned(), Some(id));
        return write_staged(staged, &mut file);
    };

    ensure!(meta.is_file(), "Expected a regular restore file: {}", live.display());
    let source = OpenOptions::new()
        .access_mode(GENERIC_WRITE | READ_CONTROL | DELETE)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(live)?;
    let info = source.metadata()?;
    ensure!(
        info.is_file() && info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "Restore file changed"
    );
    if info.permissions().readonly() {
        return Err(io::Error::from_raw_os_error(ERROR_ACCESS_DENIED as i32).into());
    }
    ensure!(
        info.file_attributes() & FILE_ATTRIBUTE_ENCRYPTED == 0,
        "Cannot preserve EFS encryption during restore"
    );
    let expected_id = handle_id(&source)?;
    let security = Security::read(&source)?;

    fs::create_dir_all(original.parent().context("Missing original file parent")?)?;
    rename(&source, original).with_context(|| format!("Saving original {}", live.display()))?;
    changes.push(Change::Saved {
        live: live.to_owned(),
        original: original.to_owned(),
    });
    ensure!(file_id(original)? == expected_id, "Original restore file was replaced");
    security.verify(&source).context("Checking saved original protection")?;

    // The workspace restricts access from creation, including while named streams are copied.
    const PRESERVED_ATTRIBUTES: u32 = FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM;
    let attributes = info.file_attributes() & PRESERVED_ATTRIBUTES;
    let replacement = workspace.join("replacement");
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .attributes(attributes)
        .access_mode(GENERIC_WRITE | READ_CONTROL | WRITE_DAC | DELETE)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
        .open(&replacement)?;
    let id = handle_id(&file)?;
    copy_streams(original, &replacement)?;
    write_staged(staged, &mut file)?;
    ensure!(
        file.metadata()?.file_attributes() & PRESERVED_ATTRIBUTES == attributes,
        "Could not preserve Windows restore file attributes"
    );
    security
        .apply(&file)
        .context("Applying protection before publication")?;
    rename(&file, live).with_context(|| format!("Publishing {}", live.display()))?;
    changes.push(Change::Installed(live.to_owned(), Some(id)));
    security
        .verify(&file)
        .context("Checking protection after publication")?;
    Ok(())
}
