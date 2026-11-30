use super::user_data;
use anyhow::{Context, Result, ensure};
use std::ffi::{OsStr, OsString};
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::PathBuf;
use windows_sys::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx, CoUninitialize};
use windows_sys::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
use windows_sys::Win32::UI::Shell::{SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW};

const LAUNCH: &str = "--launch-product-uninstall";
const HELPER: &str = r"resources\abysse-service-install.exe";

fn wide(value: &OsStr) -> Vec<u16> {
    value.encode_wide().chain(Some(0)).collect()
}

pub(super) fn registered_root() -> Result<PathBuf> {
    let product = user_data::product()?;
    // This native helper has the package architecture, so the default view is its own.
    let key = wide(OsStr::new(&format!(
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{product}"
    )));
    let name = wide(OsStr::new("InstallLocation"));
    let mut data = vec![0u16; 32768];
    let mut bytes = (data.len() * size_of::<u16>()) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            data.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    if status != 0 {
        return Err(io::Error::from_raw_os_error(status as i32)).context("read registered installation directory");
    }
    ensure!(bytes >= 2 && bytes.is_multiple_of(2), "invalid registered path");
    let path = &data[..bytes as usize / 2 - 1];
    ensure!(!path.contains(&0), "embedded NUL in registered path");
    let path = match path {
        [34, quoted @ .., 34] => quoted,
        unquoted => unquoted,
    };
    Ok(PathBuf::from(OsString::from_wide(path)))
}

pub(super) fn run_if_requested() -> Result<bool> {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new(LAUNCH)) {
        return Ok(false);
    }
    ensure!(args.next().is_none(), "unexpected uninstall launcher arguments");
    let root = registered_root()?;
    clash_verge_service_ipc::verify_package_paths(
        &root,
        "F|resources\\abysse-service-install.exe\nF|uninstall.exe",
        None,
    )?;
    ensure!(
        std::fs::canonicalize(root.join(HELPER))? == std::fs::canonicalize(std::env::current_exe()?)?,
        "uninstall launcher does not belong to the registered installation"
    );
    let hr = unsafe { CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) };
    ensure!(hr >= 0, "initialize the Windows shell (HRESULT {hr:#010x})");
    let grant = user_data::issue_grant().unwrap_or_else(|err| {
        eprintln!("Unable to verify the initiating account. Personal cleanup will be skipped: {err:#}");
        None
    });
    let parameters = grant
        .as_ref()
        .map(|nonce| format!("/PROFILEGRANT={nonce}"))
        .unwrap_or_default();
    let parameters = wide(OsStr::new(&parameters));
    let file = wide(root.join("uninstall.exe").as_os_str());
    let directory = wide(root.as_os_str());
    let verb = wide(OsStr::new("runas"));
    let mut request = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC,
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        lpParameters: parameters.as_ptr(),
        lpDirectory: directory.as_ptr(),
        nShow: 1,
        ..Default::default()
    };
    let started = unsafe { ShellExecuteExW(&mut request) };
    let err = io::Error::last_os_error();
    unsafe { CoUninitialize() };
    if started == 0 {
        if let Some(nonce) = grant {
            let _ = user_data::revoke_grant(&nonce);
        }
        return Err(err).context("start the registered Windows uninstaller");
    }
    // The interactive NSIS worker reports the result. Release our own installed image
    // before it removes the payload. Automation uses setup.exe /UNINSTALL /S (ExecWait).
    Ok(true)
}
