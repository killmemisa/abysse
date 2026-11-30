use anyhow::{Context as _, Result, ensure};
use windows::{
    Win32::{
        Foundation::{ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND},
        System::{
            Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize},
            TaskScheduler::{ITaskService, TASK_LOGON_INTERACTIVE_TOKEN, TASK_LOGON_TYPE, TaskScheduler},
            Variant::VARIANT,
        },
    },
    core::{BSTR, HRESULT},
};

// The two logon task names are shared between accounts. Only the registered interactive
// principal identifies whose autostart the machine-wide name currently represents.
// Task Scheduler can only delete by name, so a registration replacing the principal between
// inspection and deletion would be lost. The uninstaller runs only while no account has this
// channel's application open, and only that application registers these names.
pub(super) fn remove_own_logon_tasks(user_sid: &str) -> Result<()> {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok()?;
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }
    let _apartment = Apartment;
    let service: ITaskService = unsafe { CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER) }?;
    let empty = VARIANT::default();
    unsafe { service.Connect(&empty, &empty, &empty, &empty) }?;
    let folder = unsafe { service.GetFolder(&BSTR::from(r"\")) }?;
    let product = if cfg!(feature = "alpha-channel") {
        "Abysse Alpha"
    } else {
        "Abysse"
    };
    for name in [BSTR::from(product), BSTR::from(format!("{product} (Admin)"))] {
        let task = match unsafe { folder.GetTask(&name) } {
            Ok(task) => task,
            Err(error) if task_missing(error.code()) => continue,
            Err(error) => return Err(error).context("cannot inspect the channel logon task"),
        };
        let principal = unsafe { task.Definition()?.Principal()? };
        let mut logon_type = TASK_LOGON_TYPE::default();
        unsafe { principal.LogonType(&mut logon_type) }?;
        if logon_type != TASK_LOGON_INTERACTIVE_TOKEN {
            continue;
        }
        let mut user = BSTR::default();
        unsafe { principal.UserId(&mut user) }?;
        if !task_belongs_to(user_sid, &String::from_utf16(&user)?, account_sid)? {
            continue;
        }
        match unsafe { folder.DeleteTask(&name, 0) } {
            Ok(()) => {}
            Err(error) if task_missing(error.code()) => {}
            Err(error) => return Err(error).with_context(|| format!("cannot remove the logon task {name}")),
        }
    }
    Ok(())
}

fn task_missing(code: HRESULT) -> bool {
    code == HRESULT::from_win32(ERROR_FILE_NOT_FOUND.0) || code == HRESULT::from_win32(ERROR_PATH_NOT_FOUND.0)
}

fn task_belongs_to(user_sid: &str, principal: &str, resolve: impl FnOnce(&str) -> Result<String>) -> Result<bool> {
    if principal.starts_with("S-1-") {
        return Ok(principal == user_sid);
    }
    // Task Scheduler names an account of this computer without the computer. Windows resolves
    // that form as it resolves a qualified one, and only the resulting SID decides.
    ensure!(!principal.is_empty(), "the registered task names no Windows account");
    Ok(resolve(principal)? == user_sid)
}

fn account_sid(name: &str) -> Result<String> {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::{Authorization::ConvertSidToStringSidW, LookupAccountNameW, SidTypeUser},
    };
    ensure!(!name.contains('\0'), "invalid task principal");
    let wide = name.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let mut sid = [0usize; 17]; // SECURITY_MAX_SID_SIZE is 68 bytes
    let mut sid_size = size_of_val(&sid) as u32;
    let mut domain = [0u16; 256];
    let mut domain_size = domain.len() as u32;
    let mut kind = 0;
    if unsafe {
        LookupAccountNameW(
            std::ptr::null(),
            wide.as_ptr(),
            sid.as_mut_ptr().cast(),
            &mut sid_size,
            domain.as_mut_ptr(),
            &mut domain_size,
            &mut kind,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error()).context("cannot resolve the registered task principal");
    }
    ensure!(kind == SidTypeUser, "task principal is not a Windows user");
    let mut ptr = std::ptr::null_mut();
    if unsafe { ConvertSidToStringSidW(sid.as_mut_ptr().cast(), &mut ptr) } == 0 {
        return Err(std::io::Error::last_os_error()).context("cannot convert the task principal SID");
    }
    let value = unsafe { windows::core::PWSTR(ptr).to_string() };
    unsafe { LocalFree(ptr.cast()) };
    Ok(value?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_verified_accounts_logon_task_is_selected() -> Result<()> {
        let resolve = |name: &str| match name {
            r"EXAMPLE\A" | "A" => Ok("S-1-5-21-1".to_owned()),
            r"EXAMPLE\B" | "B" => Ok("S-1-5-21-2".to_owned()),
            _ => anyhow::bail!("account unavailable"),
        };
        let a = "S-1-5-21-1";
        assert!(task_belongs_to(a, a, resolve)?);
        assert!(!task_belongs_to(a, "S-1-5-21-2", resolve)?);
        assert!(task_belongs_to(a, r"EXAMPLE\A", resolve)?);
        assert!(!task_belongs_to(a, r"EXAMPLE\B", resolve)?);
        // The form Task Scheduler reports for an account of this computer.
        assert!(task_belongs_to(a, "A", resolve)?);
        assert!(!task_belongs_to(a, "B", resolve)?);
        assert!(task_belongs_to(a, "", resolve).is_err());
        assert!(task_belongs_to(a, r"OTHER\A", resolve).is_err());
        Ok(())
    }
}
