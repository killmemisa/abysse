use anyhow::{Context as _, Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use std::os::windows::{
    ffi::OsStringExt as _,
    io::{AsRawHandle as _, FromRawHandle as _, OwnedHandle},
};
use std::{
    ffi::OsString,
    io,
    mem::size_of_val,
    path::{Path, PathBuf},
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_ITEMS, ERROR_PATH_NOT_FOUND, HANDLE, LocalFree},
    Security::{
        Authorization::ConvertSidToStringSidW,
        Cryptography::{
            BCRYPT_USE_SYSTEM_PREFERRED_RNG, BCryptGenRandom, CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN,
            CryptProtectData, CryptUnprotectData,
        },
        GetTokenInformation, ImpersonateLoggedOnUser, RevertToSelf, SECURITY_IMPERSONATION_LEVEL,
        SecurityImpersonation, TOKEN_ELEVATION, TOKEN_INFORMATION_CLASS, TOKEN_LINKED_TOKEN, TOKEN_QUERY,
        TOKEN_STATISTICS, TOKEN_TYPE, TOKEN_USER, TokenElevation, TokenElevationType, TokenElevationTypeLimited,
        TokenImpersonationLevel, TokenLinkedToken, TokenPrimary, TokenSessionId, TokenStatistics, TokenType, TokenUser,
    },
    System::{
        Com::CoTaskMemFree,
        Registry::{
            HKEY, HKEY_USERS, KEY_CREATE_SUB_KEY, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_BINARY, REG_OPTION_VOLATILE,
            RRF_RT_REG_BINARY, RRF_RT_REG_SZ, RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW,
            RegEnumValueW, RegGetValueW, RegOpenKeyExW, RegSetValueExW,
        },
        SystemInformation::GetTickCount64,
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
    UI::Shell::{
        FOLDERID_LocalAppData, FOLDERID_RoamingAppData, GetUserProfileDirectoryW, KF_FLAG_DONT_VERIFY,
        SHGetKnownFolderPath,
    },
};
use windows_sys::core::GUID;

pub(super) const PROFILE_PRESERVED: i32 = 20;
const STARTUP_LEFT: i32 = 22;
const DATA_LEFT: i32 = 23;

/// What a cleanup that was allowed to run could not remove.
#[derive(Debug)]
pub(super) struct Leftovers {
    startup: bool,
    data: bool,
    detail: String,
}

impl Leftovers {
    /// Setup words its last screen by this status, so it names one kind only when the other is gone.
    pub(super) const fn exit_code(&self) -> i32 {
        match (self.startup, self.data) {
            (true, false) => STARTUP_LEFT,
            (false, true) => DATA_LEFT,
            _ => 1,
        }
    }
}

impl std::fmt::Display for Leftovers {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.detail)
    }
}

impl std::error::Error for Leftovers {}
const GRANT_LIFETIME_MS: u64 = 15 * 60 * 1000;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Principal {
    sid: String,
    logon: u64,
    session: u32,
}

#[derive(Serialize, Deserialize)]
struct Grant {
    initiator: Principal,
    bundle: String,
    nonce: String,
    issued: u64,
}

fn now() -> u64 {
    unsafe { GetTickCount64() }
}

pub(super) fn product() -> Result<&'static str> {
    match clash_verge_service_ipc::CHANNEL_IDENTITY.id {
        "production" => Ok("Abysse"),
        "alpha" => Ok("Abysse Alpha"),
        _ => anyhow::bail!("unsupported package channel for personal cleanup"),
    }
}

fn token_info<T: Default>(token: HANDLE, class: TOKEN_INFORMATION_CLASS) -> Result<T> {
    let mut value = T::default();
    let mut written = 0;
    let length = size_of_val(&value) as u32;
    if unsafe { GetTokenInformation(token, class, (&raw mut value).cast(), length, &mut written) } == 0 {
        return Err(io::Error::last_os_error()).context("read token information");
    }
    ensure!(written == length, "incomplete token information");
    Ok(value)
}

fn current_token() -> Result<OwnedHandle> {
    let mut handle = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut handle) } == 0 {
        return Err(io::Error::last_os_error()).context("open process token");
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

fn limited_principal(token: HANDLE) -> Result<Principal> {
    ensure!(
        token_info::<i32>(token, TokenElevationType)? == TokenElevationTypeLimited
            && token_info::<TOKEN_ELEVATION>(token, TokenElevation)?.TokenIsElevated == 0,
        "a filtered interactive token is required"
    );
    let session = token_info::<u32>(token, TokenSessionId)?;
    ensure!(session != 0, "session zero has no interactive initiator");
    let auth = token_info::<TOKEN_STATISTICS>(token, TokenStatistics)?.AuthenticationId;
    let logon = ((auth.HighPart as u32 as u64) << 32) | u64::from(auth.LowPart);
    let mut len = 0;
    unsafe { GetTokenInformation(token, TokenUser, null_mut(), 0, &mut len) };
    ensure!(len as usize >= size_of::<TOKEN_USER>(), "no token user");
    let mut buffer = vec![0usize; (len as usize).div_ceil(size_of::<usize>())];
    if unsafe { GetTokenInformation(token, TokenUser, buffer.as_mut_ptr().cast(), len, &mut len) } == 0 {
        return Err(io::Error::last_os_error()).context("get token user");
    }
    let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
    let mut raw = null_mut();
    if unsafe { ConvertSidToStringSidW(user.User.Sid, &mut raw) } == 0 {
        return Err(io::Error::last_os_error()).context("format token SID");
    }
    let sid = unsafe { windows::core::PWSTR(raw).to_string() };
    unsafe { LocalFree(raw.cast()) };
    Ok(Principal {
        sid: sid?,
        session,
        logon,
    })
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

struct Key(HKEY);
impl Drop for Key {
    fn drop(&mut self) {
        unsafe { RegCloseKey(self.0) };
    }
}
fn check_win(code: u32) -> io::Result<()> {
    if code == 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(code as i32))
    }
}
fn missing(code: u32) -> bool {
    matches!(code, ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND)
}

impl Key {
    fn open(parent: HKEY, subkey: &str, access: u32) -> Result<Option<Self>> {
        let mut key = null_mut();
        let code = unsafe { RegOpenKeyExW(parent, wide(subkey).as_ptr(), 0, access, &mut key) };
        if missing(code) {
            return Ok(None);
        }
        check_win(code)?;
        Ok(Some(Self(key)))
    }
    fn grants(principal: &Principal, create: bool) -> Result<Option<Self>> {
        // Opening HKEY_USERS by the token SID never falls back to another user's HKCU/.Default.
        let path = format!(r"{}\Software", principal.sid);
        let access = if create { KEY_CREATE_SUB_KEY } else { KEY_QUERY_VALUE };
        let Some(software) = Self::open(HKEY_USERS, &path, access)? else {
            return Ok(None);
        };
        let name = format!("{}.UninstallGrants", clash_verge_service_ipc::MACOS_APP_BUNDLE_ID);
        if !create {
            return Self::open(software.0, &name, KEY_QUERY_VALUE | KEY_SET_VALUE);
        }
        let mut key = null_mut();
        check_win(unsafe {
            RegCreateKeyExW(
                software.0,
                wide(&name).as_ptr(),
                0,
                null(),
                REG_OPTION_VOLATILE,
                KEY_SET_VALUE | KEY_QUERY_VALUE,
                null(),
                &mut key,
                null_mut(),
            )
        })?;
        Ok(Some(Self(key)))
    }
    fn take(&self, name: &[u16]) -> Result<bool> {
        let code = unsafe { RegDeleteValueW(self.0, name.as_ptr()) };
        if missing(code) {
            return Ok(false);
        }
        check_win(code)?;
        Ok(true)
    }
    fn read_grant(&self, name: &[u16]) -> Result<Option<Grant>> {
        let mut bytes = [0u8; 4096];
        let mut size = bytes.len() as u32;
        let code = unsafe {
            RegGetValueW(
                self.0,
                null(),
                name.as_ptr(),
                RRF_RT_REG_BINARY,
                null_mut(),
                bytes.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if missing(code) {
            return Ok(None);
        }
        check_win(code)?;
        Ok(Some(serde_json::from_slice(&dpapi(&bytes[..size as usize], false)?)?))
    }
    // A cancelled wizard or over-the-shoulder elevation may leave the initiator's volatile receipt.
    // Purge only authenticated expired receipts in this account's channel on the next launch.
    fn discard_expired(&self, user: &Principal) -> Result<()> {
        const MAX_OUTSTANDING: usize = 32;
        let mut names = Vec::new();
        for index in 0..MAX_OUTSTANDING {
            let mut name = [0u16; 65];
            let mut size = name.len() as u32;
            let status = unsafe {
                RegEnumValueW(
                    self.0,
                    index as u32,
                    name.as_mut_ptr(),
                    &mut size,
                    null(),
                    null_mut(),
                    null_mut(),
                    null_mut(),
                )
            };
            if status == ERROR_NO_MORE_ITEMS {
                break;
            }
            check_win(status)?;
            ensure!(size == 64, "unexpected entry in the private uninstall grant key");
            names.push(name);
        }
        let mut remaining = names.len();
        let tick = now();
        for name in names {
            if let Some(g) = self.read_grant(&name)? {
                if g.initiator.sid == user.sid
                    && g.bundle == clash_verge_service_ipc::MACOS_APP_BUNDLE_ID
                    && grant_name(&g.nonce)? == name
                    && !fresh(g.issued, tick)
                    && self.take(&name)?
                {
                    remaining -= 1;
                }
            } else {
                remaining -= 1;
            }
        }
        ensure!(remaining < MAX_OUTSTANDING, "too many outstanding uninstall grants");
        Ok(())
    }
}

fn dpapi(bytes: &[u8], seal: bool) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into()?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    let ok = unsafe {
        if seal {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if ok == 0 {
        return Err(io::Error::last_os_error()).context("protect or verify the uninstall grant");
    }
    let result = if output.cbData > 0 && !output.pbData.is_null() {
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) }.to_vec()
    } else {
        Vec::new()
    };
    unsafe { LocalFree(output.pbData.cast()) };
    Ok(result)
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(result, "{byte:02x}").expect("writing to String");
    }
    result
}

fn grant_name(nonce: &str) -> Result<Vec<u16>> {
    ensure!(
        nonce.len() == 64 && nonce.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        "invalid grant nonce"
    );
    Ok(wide(&hex(&Sha256::digest(nonce.as_bytes()))))
}

/// Only the original asInvoker entry can issue a grant, before Windows asks for elevation.
pub(super) fn issue_grant() -> Result<Option<String>> {
    product()?;
    let initiator = match limited_principal(current_token()?.as_raw_handle()) {
        Ok(user) => user,
        Err(_) => return Ok(None),
    };
    write_grant(initiator)
}

/// An uninstaller elevated without a grant (started from its folder or by another tool) may issue one
/// only for the person at this desktop, and only when that desktop is the very account, logon and session
/// whose limited token Windows linked to this elevated one. Another account's elevation gets none.
pub(super) fn issue_desktop_grant() -> Result<Option<String>> {
    product()?;
    let linked = (|| -> Result<Principal> {
        let current = current_token()?;
        let linked = token_info::<TOKEN_LINKED_TOKEN>(current.as_raw_handle(), TokenLinkedToken)?;
        let token = unsafe { OwnedHandle::from_raw_handle(linked.LinkedToken) };
        limited_principal(token.as_raw_handle())
    })();
    let Ok(initiator) = linked else { return Ok(None) };
    if desktop_access_token(&initiator).is_err() {
        return Ok(None);
    }
    write_grant(initiator)
}

fn write_grant(initiator: Principal) -> Result<Option<String>> {
    let mut random = [0u8; 32];
    ensure!(
        unsafe {
            BCryptGenRandom(
                null_mut(),
                random.as_mut_ptr(),
                random.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        } == 0,
        "cannot generate uninstall grant"
    );
    let nonce = hex(&random);
    let key = Key::grants(&initiator, true)?.context("initiator registry hive unavailable")?;
    key.discard_expired(&initiator)?;
    let grant = Grant {
        initiator,
        nonce: nonce.clone(),
        bundle: clash_verge_service_ipc::MACOS_APP_BUNDLE_ID.into(),
        issued: now(),
    };
    let bytes = dpapi(&serde_json::to_vec(&grant)?, true)?;
    check_win(unsafe {
        RegSetValueExW(
            key.0,
            grant_name(&nonce)?.as_ptr(),
            0,
            REG_BINARY,
            bytes.as_ptr(),
            bytes.len().try_into()?,
        )
    })?;
    Ok(Some(nonce))
}

/// Best-effort cancellation of an unconsumed grant when runas fails in the original launcher.
pub(super) fn revoke_grant(nonce: &str) -> Result<()> {
    let initiator = limited_principal(current_token()?.as_raw_handle())?;
    if let Some(key) = Key::grants(&initiator, false)? {
        key.take(&grant_name(nonce)?)?;
    }
    Ok(())
}

fn fresh(issued: u64, tick: u64) -> bool {
    tick.checked_sub(issued).is_some_and(|age| age <= GRANT_LIFETIME_MS)
}

fn authorize(
    grant: Option<&Grant>,
    principal: &Principal,
    nonce: &str,
    tick: u64,
    claim: impl FnOnce() -> Result<bool>,
) -> Result<bool> {
    let Some(grant) = grant else { return Ok(false) };
    if grant.initiator != *principal
        || grant.nonce != nonce
        || grant.bundle != clash_verge_service_ipc::MACOS_APP_BUNDLE_ID
        || !fresh(grant.issued, tick)
    {
        return Ok(false);
    }
    // Only one process can successfully delete this random, never reissued registry value.
    claim()
}

fn known_folder(id: &GUID, token: &OwnedHandle) -> Result<PathBuf> {
    let mut raw = null_mut();
    let hr = unsafe { SHGetKnownFolderPath(id, KF_FLAG_DONT_VERIFY as u32, token.as_raw_handle(), &mut raw) };
    let value = windows::core::PWSTR(raw);
    let path = if hr >= 0 && !raw.is_null() {
        Some(PathBuf::from(OsString::from_wide(unsafe { value.as_wide() })))
    } else {
        None
    };
    unsafe { CoTaskMemFree(raw.cast()) };
    let path = path.with_context(|| format!("get user application data directory (HRESULT {hr:#010x})"))?;
    ensure!(path.is_absolute(), "user application data path is not absolute");
    Ok(path)
}

fn profile_root(token: &OwnedHandle) -> Result<PathBuf> {
    let mut buffer = vec![0u16; 32768];
    let mut size = buffer.len() as u32;
    if unsafe { GetUserProfileDirectoryW(token.as_raw_handle(), buffer.as_mut_ptr(), &mut size) } == 0 {
        return Err(io::Error::last_os_error()).context("read the token's profile directory");
    }
    let end = buffer
        .iter()
        .position(|c| *c == 0)
        .context("unterminated user profile path")?;
    Ok(PathBuf::from(OsString::from_wide(&buffer[..end])))
}

struct DataFolder {
    folder: Option<PathBuf>,
    // Hold ancestor directories without write/delete sharing through the complete operation.
    _pins: Vec<std::fs::File>,
}

impl DataFolder {
    fn pin(profile: &Path, folder: &Path, suffix: &str) -> Result<Self> {
        use std::os::windows::fs::{MetadataExt as _, OpenOptionsExt as _};
        use std::path::{Component, Prefix};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_LIST_DIRECTORY, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
        };
        let mut components = profile.components();
        ensure!(
            matches!(components.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
                && matches!(components.next(), Some(Component::RootDir))
                && profile.parent().is_some()
                && components.all(|c| matches!(c, Component::Normal(_))),
            "not a local user profile"
        );
        ensure!(
            folder == profile.join("AppData").join(suffix),
            "redirected or unverified user data folder"
        );
        let mut pins = Vec::new();
        for parent in folder.ancestors().collect::<Vec<_>>().into_iter().rev() {
            let file = match std::fs::OpenOptions::new()
                .access_mode(FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES)
                .share_mode(FILE_SHARE_READ)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
                .open(parent)
            {
                Ok(file) => file,
                Err(e) if e.kind() == io::ErrorKind::NotFound && parent.starts_with(profile) && parent != profile => {
                    return Ok(Self {
                        folder: None,
                        _pins: pins,
                    });
                }
                Err(e) => return Err(e).context("cannot pin a user data directory"),
            };
            let metadata = file.metadata()?;
            ensure!(
                metadata.is_dir() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
                "user data path contains a redirect"
            );
            pins.push(file);
        }
        Ok(Self {
            folder: Some(folder.into()),
            _pins: pins,
        })
    }
    fn remove(&self) -> Result<()> {
        if let Some(folder) = &self.folder {
            remove_channel_data(folder)?;
        }
        Ok(())
    }
}

fn remove_channel_data(folder: &Path) -> Result<()> {
    let target = folder.join(clash_verge_service_ipc::MACOS_APP_BUNDLE_ID);
    match std::fs::remove_dir_all(&target) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).with_context(|| format!("remove user data at {target:?}")),
    }
}

fn remove_value(user_sid: &str, path: &str, value: &str) -> Result<()> {
    if let Some(key) = Key::open(HKEY_USERS, &format!(r"{user_sid}\{path}"), KEY_SET_VALUE)? {
        key.take(&wide(value))?;
    }
    Ok(())
}

fn opens_installed_application(command: &str, root: &Path) -> bool {
    let executable = if cfg!(feature = "alpha-channel") {
        "abysse-alpha.exe"
    } else {
        "abysse.exe"
    };
    command.to_lowercase() == format!("\"{}\" \"%1\"", root.join(executable).display()).to_lowercase()
}

// The application registers abysse:// for its user on every start, under this fixed name on both
// channels (src-tauri/src/utils/init.rs). A handler that opens another copy stays.
fn remove_link_handler(user_sid: &str) -> Result<()> {
    let class = format!(r"{user_sid}\Software\Classes\abysse");
    let Some(key) = Key::open(HKEY_USERS, &format!(r"{class}\Shell\Open\Command"), KEY_QUERY_VALUE)? else {
        return Ok(());
    };
    let mut text = [0u16; 1024];
    let mut size = size_of_val(&text) as u32;
    let code = unsafe {
        RegGetValueW(
            key.0,
            null(),
            null(),
            RRF_RT_REG_SZ,
            null_mut(),
            text.as_mut_ptr().cast(),
            &mut size,
        )
    };
    drop(key);
    if code != 0 {
        return Ok(());
    }
    let length = text.iter().position(|unit| *unit == 0).unwrap_or(text.len());
    let Ok(root) = super::user_launcher::registered_root() else {
        return Ok(());
    };
    if opens_installed_application(&String::from_utf16_lossy(&text[..length]), &root) {
        check_win(unsafe { RegDeleteTreeW(HKEY_USERS, wide(&class).as_ptr()) })?;
    }
    Ok(())
}

// Validate both personal directories before changing any startup or settings entries.
fn guarded_cleanup<T>(
    verified: Result<bool>,
    remove_data: bool,
    prepare: impl FnOnce() -> Result<T>,
    startup: impl FnOnce() -> Result<()>,
    settings: impl FnOnce(T) -> Result<()>,
) -> Result<bool> {
    if !verified.unwrap_or(false) {
        return Ok(false);
    }
    let folders = if remove_data {
        let Ok(folders) = prepare() else { return Ok(false) };
        Some(folders)
    } else {
        None
    };
    let startup = startup();
    let settings = folders.map_or(Ok(()), settings);
    let (startup_left, data_left) = (startup.is_err(), settings.is_err());
    finish([startup, settings]).map_err(|error| Leftovers {
        startup: startup_left,
        data: data_left,
        detail: error.to_string(),
    })?;
    Ok(true)
}

fn finish<const N: usize>(results: [Result<()>; N]) -> Result<()> {
    let errors: Vec<_> = results
        .into_iter()
        .filter_map(Result::err)
        .map(|e| format!("{e:#}"))
        .collect();
    ensure!(errors.is_empty(), "{}", errors.join("; "));
    Ok(())
}

fn clean_as_limited(token: &OwnedHandle, principal: &Principal, nonce: &str, remove_data: bool) -> Result<bool> {
    let verified = (|| -> Result<bool> {
        let name = grant_name(nonce)?;
        let Some(key) = Key::grants(principal, false)? else {
            return Ok(false);
        };
        let grant = key.read_grant(&name)?;
        authorize(grant.as_ref(), principal, nonce, now(), || key.take(&name))
    })();
    let product = product()?;
    guarded_cleanup(
        verified,
        remove_data,
        || {
            let profile = profile_root(token)?;
            let roaming = DataFolder::pin(&profile, &known_folder(&FOLDERID_RoamingAppData, token)?, "Roaming")?;
            let local = DataFolder::pin(&profile, &known_folder(&FOLDERID_LocalAppData, token)?, "Local")?;
            Ok((roaming, local))
        },
        || {
            finish([
                super::profile_tasks::remove_own_logon_tasks(&principal.sid),
                remove_value(
                    &principal.sid,
                    r"Software\Microsoft\Windows\CurrentVersion\Run",
                    product,
                ),
                remove_link_handler(&principal.sid),
            ])
        },
        |(roaming, local)| {
            finish([
                roaming.remove(),
                local.remove(),
                remove_value(
                    &principal.sid,
                    &format!(r"Software\Abysse\{product}"),
                    "Installer Language",
                ),
            ])
        },
    )
}

fn require_matching_token<T>(expected: &Principal, token: T, actual: &Principal) -> Result<T> {
    ensure!(
        actual == expected,
        "no usable token for the same account, logon and session"
    );
    Ok(token)
}

// A linked token may only support SecurityIdentification. Another access token is usable
// solely if Windows reports the very same limited principal. The grant still decides origin.
fn desktop_access_token(expected: &Principal) -> Result<OwnedHandle> {
    use windows_sys::Win32::{
        Security::{DuplicateTokenEx, SecurityImpersonation, TOKEN_DUPLICATE, TOKEN_IMPERSONATE, TokenImpersonation},
        System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        UI::WindowsAndMessaging::{GetShellWindow, GetWindowThreadProcessId},
    };
    let shell = unsafe { GetShellWindow() };
    let mut pid = 0;
    ensure!(
        !shell.is_null() && unsafe { GetWindowThreadProcessId(shell, &mut pid) } != 0 && pid != 0,
        "no interactive shell window"
    );
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    ensure!(!process.is_null(), "cannot open interactive process");
    let process = unsafe { OwnedHandle::from_raw_handle(process) };
    let mut token = null_mut();
    if unsafe { OpenProcessToken(process.as_raw_handle(), TOKEN_DUPLICATE | TOKEN_QUERY, &mut token) } == 0 {
        return Err(io::Error::last_os_error()).context("open a limited primary token");
    }
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    let actual = limited_principal(token.as_raw_handle())?;
    let token = require_matching_token(expected, token, &actual)?;
    let mut duplicate = null_mut();
    if unsafe {
        DuplicateTokenEx(
            token.as_raw_handle(),
            TOKEN_IMPERSONATE | TOKEN_QUERY | TOKEN_DUPLICATE,
            null(),
            SecurityImpersonation,
            TokenImpersonation,
            &mut duplicate,
        )
    } == 0
    {
        return Err(io::Error::last_os_error()).context("obtain a limited impersonation token");
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(duplicate) })
}

// Impersonating an identification-level token succeeds, yet every access check under it fails.
fn opens_objects(token: HANDLE) -> bool {
    match token_info::<TOKEN_TYPE>(token, TokenType) {
        Ok(kind) if kind == TokenPrimary => true,
        Ok(_) => token_info::<SECURITY_IMPERSONATION_LEVEL>(token, TokenImpersonationLevel)
            .is_ok_and(|level| level >= SecurityImpersonation),
        Err(_) => false,
    }
}

pub(super) fn cleanup(nonce: &str, remove_data: bool) -> Result<bool> {
    let linked = (|| -> Result<_> {
        let current = current_token()?;
        let linked = token_info::<TOKEN_LINKED_TOKEN>(current.as_raw_handle(), TokenLinkedToken)?;
        let token = unsafe { OwnedHandle::from_raw_handle(linked.LinkedToken) };
        let principal = limited_principal(token.as_raw_handle())?;
        Ok((token, principal))
    })();
    let Ok((mut token, principal)) = linked else {
        return Ok(false);
    };
    if !opens_objects(token.as_raw_handle()) || unsafe { ImpersonateLoggedOnUser(token.as_raw_handle()) } == 0 {
        let Ok(access) = desktop_access_token(&principal) else {
            return Ok(false);
        };
        if unsafe { ImpersonateLoggedOnUser(access.as_raw_handle()) } == 0 {
            return Ok(false);
        }
        token = access;
    }
    let result = clean_as_limited(&token, &principal, nonce, remove_data);
    if unsafe { RevertToSelf() } == 0 {
        return Err(io::Error::last_os_error()).context("revert user impersonation");
    }
    result
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::os::windows::fs::OpenOptionsExt as _;
    use std::time::{SystemTime, UNIX_EPOCH};

    const NONCE: &str = "1111111111111111111111111111111111111111111111111111111111111111";
    const CHANNEL: &str = clash_verge_service_ipc::MACOS_APP_BUNDLE_ID;
    const CHANNELS: [&str; 2] = ["local.abysse.desktop", "local.abysse.desktop.alpha"];

    fn identity(account: &str) -> Principal {
        Principal {
            sid: account.into(),
            logon: 42,
            session: 6,
        }
    }
    fn grant() -> Grant {
        Grant {
            initiator: identity("A"),
            bundle: CHANNEL.into(),
            nonce: NONCE.into(),
            issued: 100,
        }
    }

    #[test]
    fn identification_only_linked_token_accepts_only_same_limited_identity_and_still_requires_grant() -> Result<()> {
        let expected = identity("A");
        assert_eq!(
            require_matching_token(&expected, "primary token", &identity("A"))?,
            "primary token"
        );
        for wrong in [
            identity("B"),
            Principal {
                session: 9,
                ..identity("A")
            },
            Principal {
                logon: 9,
                ..identity("A")
            },
        ] {
            assert!(require_matching_token(&expected, (), &wrong).is_err());
        }
        let checked = authorize(None, &expected, NONCE, 100, || panic!("missing proof was claimed"));
        assert!(!guarded_cleanup(
            checked,
            true,
            || -> Result<()> { panic!("read folders") },
            || panic!("modified startup"),
            |()| panic!("modified settings")
        )?);
        Ok(())
    }

    #[test]
    fn only_a_link_handler_of_this_installation_is_removed() {
        let root = Path::new(r"C:\Program Files\Abysse");
        let executable = if cfg!(feature = "alpha-channel") {
            "abysse-alpha.exe"
        } else {
            "abysse.exe"
        };
        assert!(opens_installed_application(
            &format!(r#""c:\program files\abysse\{executable}" "%1""#),
            root
        ));
        assert!(!opens_installed_application(
            &format!(r#""D:\build\debug\{executable}" "%1""#),
            root
        ));
    }

    // An elevated process receives the linked token at identification level.
    #[test]
    fn identification_level_token_is_not_used_to_open_the_profile() -> Result<()> {
        use windows_sys::Win32::Security::{
            DuplicateTokenEx, SecurityIdentification, TOKEN_DUPLICATE, TokenImpersonation,
        };
        let mut process = null_mut();
        ensure!(unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &mut process) } != 0);
        let process = unsafe { OwnedHandle::from_raw_handle(process) };
        assert!(opens_objects(process.as_raw_handle()));
        for (level, usable) in [(SecurityIdentification, false), (SecurityImpersonation, true)] {
            let mut copy = null_mut();
            ensure!(
                unsafe {
                    DuplicateTokenEx(
                        process.as_raw_handle(),
                        TOKEN_QUERY,
                        null(),
                        level,
                        TokenImpersonation,
                        &mut copy,
                    )
                } != 0
            );
            let copy = unsafe { OwnedHandle::from_raw_handle(copy) };
            assert_eq!(opens_objects(copy.as_raw_handle()), usable);
        }
        Ok(())
    }

    #[test]
    fn only_the_original_account_logon_session_channel_and_fresh_nonce_can_claim() -> Result<()> {
        let ticket = grant();
        assert!(authorize(Some(&ticket), &identity("A"), NONCE, 101, || Ok(true))?);
        let never = || -> Result<bool> { panic!("unproven grant was claimed") };
        assert!(!authorize(None, &identity("A"), NONCE, 101, never)?);
        assert!(!authorize(Some(&ticket), &identity("B"), NONCE, 101, never)?);
        for other in [
            Principal {
                logon: 1,
                ..identity("A")
            },
            Principal {
                session: 7,
                ..identity("A")
            },
        ] {
            assert!(!authorize(Some(&ticket), &other, NONCE, 101, never)?);
        }
        assert!(!authorize(Some(&ticket), &identity("A"), &"a".repeat(64), 101, never)?);
        assert!(!authorize(Some(&ticket), &identity("A"), NONCE, 99, never)?);
        assert!(!authorize(
            Some(&ticket),
            &identity("A"),
            NONCE,
            101 + GRANT_LIFETIME_MS,
            never
        )?);
        let wrong = Grant {
            bundle: "other".into(),
            ..ticket
        };
        assert!(!authorize(Some(&wrong), &identity("A"), NONCE, 101, never)?);
        for malformed in ["", "..\\Software", &"X".repeat(64), &"1".repeat(65)] {
            assert!(grant_name(malformed).is_err());
        }
        Ok(())
    }

    struct Profiles(PathBuf);
    impl Profiles {
        fn create() -> Result<Self> {
            let id = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
            let fixture = Self(std::env::temp_dir().join(format!("abysse-profile-{}-{id}", std::process::id())));
            fs::create_dir(&fixture.0)?;
            for user in ["A", "B"] {
                for channel in CHANNELS {
                    for marker in fixture.markers(user, channel) {
                        fs::create_dir_all(marker.parent().unwrap())?;
                        fs::write(marker, format!("{user} {channel}"))?;
                    }
                }
            }
            Ok(fixture)
        }
        // Distinct fake user hives, scheduler markers, roaming and local profile data.
        fn markers(&self, user: &str, channel: &str) -> [PathBuf; 5] {
            let home = self.0.join(user);
            let keys = home.join("mock-hive").join(channel);
            [
                home.join("AppData/Roaming").join(channel).join("config"),
                home.join("AppData/Local").join(channel).join("cache"),
                keys.join("Installer Language"),
                keys.join("Run"),
                keys.join("shared task"),
            ]
        }
        fn verify(&self, user: &str, channel: &str, expected: [bool; 5]) -> Result<()> {
            for (marker, exists) in self.markers(user, channel).iter().zip(expected) {
                assert_eq!(marker.try_exists()?, exists, "{marker:?}");
                if exists {
                    assert_eq!(fs::read_to_string(marker)?, format!("{user} {channel}"));
                }
            }
            Ok(())
        }
        fn unselected_survive(&self) -> Result<()> {
            for user in ["A", "B"] {
                for channel in CHANNELS {
                    if user != "A" || channel != CHANNEL {
                        self.verify(user, channel, [true; 5])?;
                    }
                }
            }
            Ok(())
        }
        fn apply(
            &self,
            grant: Option<&Grant>,
            operator: &str,
            consumed: &std::cell::Cell<bool>,
            remove_data: bool,
            redirected: bool,
        ) -> Result<bool> {
            let principal = identity(operator);
            let checked = authorize(grant, &principal, NONCE, 101, || Ok(!consumed.replace(true)));
            let home = self.0.join(&principal.sid);
            let markers = self.markers(&principal.sid, CHANNEL);
            guarded_cleanup(
                checked,
                remove_data,
                || {
                    let local_home = if redirected { self.0.join("B") } else { home.clone() };
                    Ok((
                        DataFolder::pin(&home, &home.join("AppData/Roaming"), "Roaming")?,
                        DataFolder::pin(&home, &local_home.join("AppData/Local"), "Local")?,
                    ))
                },
                || unlink_marker(&markers[3]),
                |(roaming, local)| finish([roaming.remove(), local.remove(), unlink_marker(&markers[2])]),
            )
        }
    }
    impl Drop for Profiles {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).expect("remove the isolated profiles fixture");
        }
    }
    fn unlink_marker(marker: &Path) -> Result<()> {
        match fs::remove_file(marker) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            result => Ok(result?),
        }
    }

    #[test]
    fn same_account_checked_removes_only_its_channel_and_replay_preserves_recreated_data() -> Result<()> {
        let profiles = Profiles::create()?;
        let once = std::cell::Cell::new(false);
        assert!(profiles.apply(Some(&grant()), "A", &once, true, false)?);
        profiles.verify("A", CHANNEL, [false, false, false, false, true])?;
        let settings = &profiles.markers("A", CHANNEL)[0];
        fs::create_dir_all(settings.parent().unwrap())?;
        fs::write(settings, format!("A {CHANNEL}"))?;
        assert!(!profiles.apply(Some(&grant()), "A", &once, true, false)?);
        profiles.verify("A", CHANNEL, [true, false, false, false, true])?;
        profiles.unselected_survive()?;
        Ok(())
    }

    #[test]
    fn same_account_unchecked_preserves_files_and_language_and_repeat_tolerates_absent_run() -> Result<()> {
        let profiles = Profiles::create()?;
        for _ in 0..2 {
            assert!(profiles.apply(Some(&grant()), "A", &false.into(), false, false)?);
            profiles.verify("A", CHANNEL, [true, true, true, false, true])?;
        }
        profiles.unselected_survive()?;
        Ok(())
    }

    #[test]
    fn cross_account_and_unproven_entries_preserve_every_marker() -> Result<()> {
        let profiles = Profiles::create()?;
        let once = std::cell::Cell::new(false);
        for checked in [false, true] {
            assert!(!profiles.apply(Some(&grant()), "B", &once, checked, false)?);
            assert!(!profiles.apply(None, "A", &once, checked, false)?);
            assert!(!once.get());
        }
        profiles.verify("A", CHANNEL, [true; 5])?;
        profiles.unselected_survive()?;
        Ok(())
    }

    #[test]
    fn redirected_folder_aborts_before_run_language_or_either_directory() -> Result<()> {
        let profiles = Profiles::create()?;
        assert!(!profiles.apply(Some(&grant()), "A", &false.into(), true, true)?);
        profiles.verify("A", CHANNEL, [true; 5])?;
        profiles.unselected_survive()?;
        Ok(())
    }

    #[test]
    fn retained_shared_task_and_denied_run_report_partial_after_eligible_settings_cleanup() -> Result<()> {
        let profiles = Profiles::create()?;
        let markers = profiles.markers("A", CHANNEL);
        let error = guarded_cleanup(
            Ok(true),
            true,
            || Ok(()),
            || {
                finish([
                    Err(anyhow::anyhow!("shared task retained")),
                    Err(io::Error::from_raw_os_error(5).into()),
                ])
            },
            |()| {
                finish([
                    unlink_marker(&markers[0]),
                    unlink_marker(&markers[1]),
                    unlink_marker(&markers[2]),
                ])
            },
        )
        .unwrap_err();
        assert!(error.to_string().contains("shared task retained"));
        assert!(error.to_string().contains('5'));
        // The data went, so the last screen must not send the user to look for it.
        assert_eq!(
            error.downcast_ref::<Leftovers>().map(Leftovers::exit_code),
            Some(STARTUP_LEFT)
        );
        profiles.verify("A", CHANNEL, [false, false, false, true, true])?;
        profiles.unselected_survive()?;
        Ok(())
    }

    #[test]
    fn locked_profile_fails_then_retries_only_its_channel() -> Result<()> {
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
        let folder = std::env::temp_dir().join(format!("abysse-user-data-test-{}-{nonce}", std::process::id()));
        fs::create_dir(&folder)?;
        let own = folder.join(clash_verge_service_ipc::MACOS_APP_BUNDLE_ID);
        let other = folder.join(if cfg!(feature = "alpha-channel") {
            "local.abysse.desktop"
        } else {
            "local.abysse.desktop.alpha"
        });
        fs::create_dir(&own)?;
        fs::create_dir(&other)?;
        fs::write(other.join("settings"), b"preserve")?;
        let held = OpenOptions::new()
            .create_new(true)
            .write(true)
            .share_mode(0)
            .open(own.join("busy"))?;
        assert!(remove_channel_data(&folder).is_err());
        drop(held);
        remove_channel_data(&folder)?;
        remove_channel_data(&folder)?;
        assert!(!own.exists());
        assert_eq!(fs::read(other.join("settings"))?, b"preserve");
        fs::remove_file(other.join("settings"))?;
        fs::remove_dir(other)?;
        fs::remove_dir(folder)?;
        Ok(())
    }
}
