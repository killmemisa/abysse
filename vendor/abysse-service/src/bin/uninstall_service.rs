#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn main() {
    panic!("This program is not intended to run on this platform.");
}

#[cfg_attr(
    windows,
    allow(dead_code, reason = "the installer alone records the core rules it adds")
)]
mod shared;

#[cfg(windows)]
use anyhow::Context as _;
use anyhow::Error;
#[cfg(any(target_os = "linux", target_os = "macos"))]
use shared::run_command;
use shared::{enter_repair_gate, run_maintenance_if_requested};

/// Removes approved cores after service deletion. Locked files are left for a later retry.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn remove_installed_cores() {
    let paths = match clash_verge_service_ipc::service_paths() {
        Ok(paths) => paths,
        Err(error) => {
            eprintln!("Could not locate core directory for cleanup: {error}");
            return;
        }
    };
    let cores = paths.core_dir();
    match std::fs::remove_dir_all(&cores) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => eprintln!(
            "Could not remove core directory {cores:?}: {error}. \
             A process may still hold a core open; this does not affect the uninstall."
        ),
    }
}

/// The protected directories stay intact until every own rule is confirmed absent.
#[cfg(windows)]
fn cleanup_windows_cores(
    cores: &std::path::Path,
    remove_rules: impl FnOnce(&std::collections::BTreeSet<String>) -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    use std::{fs, os::windows::fs::MetadataExt};
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    let records = shared::core_firewall_records(cores);
    // Released packages could stage these cores without leaving inventory or even an SCM registration.
    let mut names = std::collections::BTreeSet::new();
    // The installer adds the first rule for a core, the service the second once a tunnel needs it.
    let mut own_rules = |core: &std::path::Path| -> anyhow::Result<()> {
        names.insert(shared::core_firewall_rule_name(core)?);
        names.insert(clash_verge_service_ipc::core_tunnel_firewall_rule_name(core)?);
        Ok(())
    };
    for file_name in ["abysse-mihomo.exe", "abysse-mihomo-alpha.exe"] {
        own_rules(file_name.as_ref())?;
    }
    for directory in [cores, records.as_path()] {
        let metadata = match fs::symlink_metadata(directory) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error).with_context(|| format!("cannot inspect {directory:?}")),
        };
        anyhow::ensure!(
            metadata.is_dir() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
            "refusing indirect or non-directory core cleanup path {directory:?}"
        );
        for entry in fs::read_dir(directory).with_context(|| format!("cannot read {directory:?}"))? {
            let entry = entry.with_context(|| format!("cannot list {directory:?}"))?;
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path).with_context(|| format!("cannot inspect {path:?}"))?;
            anyhow::ensure!(
                metadata.is_file() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
                "unexpected core cleanup entry {path:?}"
            );
            let bookkeeping = path.extension().is_some_and(|extension| {
                extension.eq_ignore_ascii_case(clash_verge_service_ipc::CORE_STAGING_EXTENSION)
                    || extension.eq_ignore_ascii_case(clash_verge_service_ipc::CORE_DISPLACED_EXTENSION)
            });
            if !bookkeeping {
                own_rules(&path)?;
            }
        }
    }
    remove_rules(&names)?;
    for directory in [cores, records.as_path()] {
        ignore_missing(fs::remove_dir_all(directory)).with_context(|| format!("cannot remove {directory:?}"))?;
    }
    Ok(())
}

#[cfg(windows)]
fn ignore_missing(result: std::io::Result<()>) -> std::io::Result<()> {
    match result {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

#[cfg(windows)]
fn ensure_firewall_rule_absent(
    mut exists: impl FnMut() -> anyhow::Result<bool>,
    remove: impl FnOnce() -> anyhow::Result<()>,
) -> anyhow::Result<()> {
    if exists()? {
        remove()?;
        anyhow::ensure!(!exists()?, "firewall rule still present after removal");
    }
    Ok(())
}

#[cfg(windows)]
fn remove_core_firewall_rules(names: &std::collections::BTreeSet<String>) -> anyhow::Result<()> {
    use windows::{
        Win32::{
            Foundation::ERROR_FILE_NOT_FOUND,
            NetworkManagement::WindowsFirewall::{INetFwPolicy2, NetFwPolicy2},
            System::Com::{
                CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize,
            },
        },
        core::{BSTR, HRESULT},
    };

    // Balance S_OK and S_FALSE on this thread, after all local COM interfaces are released.
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
        .ok()
        .context("cannot initialize firewall COM")?;
    struct ComApartment;
    impl Drop for ComApartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    let _apartment = ComApartment;
    let policy: INetFwPolicy2 = unsafe { CoCreateInstance(&NetFwPolicy2, None, CLSCTX_INPROC_SERVER) }
        .context("cannot open Windows Firewall policy")?;
    let rules = unsafe { policy.Rules() }.context("cannot access Windows Firewall rules")?;
    let missing = HRESULT::from_win32(ERROR_FILE_NOT_FOUND.0);
    for name in names {
        let key = BSTR::from(name.as_str());
        let exists = || match unsafe { rules.Item(&key) } {
            Ok(_) => Ok(true),
            Err(error) if error.code() == missing => Ok(false),
            Err(error) => Err(error).context("cannot query firewall rule"),
        };
        ensure_firewall_rule_absent(exists, || match unsafe { rules.Remove(&key) } {
            Ok(()) => Ok(()),
            Err(error) if error.code() == missing => Ok(()),
            Err(error) => Err(error).context("cannot remove firewall rule"),
        })
        .with_context(|| format!("cannot confirm cleanup of {name:?}"))?;
    }
    Ok(())
}

#[cfg(any(windows, test))]
fn poll_until<T>(
    max_attempts: usize,
    mut probe: impl FnMut() -> Result<Option<T>, Error>,
    mut pause: impl FnMut(),
    timeout_message: &str,
) -> Result<T, Error> {
    for attempt in 0..max_attempts {
        if let Some(value) = probe()? {
            return Ok(value);
        }
        if attempt + 1 < max_attempts {
            pause();
        }
    }
    Err(anyhow::anyhow!("{timeout_message}"))
}

#[cfg(target_os = "macos")]
fn main() -> Result<(), Error> {
    use std::env;
    use std::path::Path;

    if run_maintenance_if_requested()? {
        return Ok(());
    }
    let _gate = enter_repair_gate()?;
    let debug = env::args().any(|arg| arg == "--debug");

    let bundle_path = format!(
        "/Library/PrivilegedHelperTools/{}.bundle",
        clash_verge_service_ipc::MACOS_SERVICE_ID
    );
    let plist_file = format!(
        "/Library/LaunchDaemons/{}.plist",
        clash_verge_service_ipc::MACOS_SERVICE_ID
    );
    let service_id = clash_verge_service_ipc::MACOS_SERVICE_ID;

    let _ = run_command("launchctl", &["stop", service_id], debug);
    let _ = run_command("launchctl", &["disable", &format!("system/{}", service_id)], debug);
    let _ = run_command("launchctl", &["bootout", &format!("system/{}", service_id)], debug);

    if Path::new(&plist_file).exists() {
        std::fs::remove_file(&plist_file).map_err(|e| anyhow::anyhow!("Failed to remove plist file: {}", e))?;
    }

    if Path::new(&bundle_path).exists() {
        std::fs::remove_dir_all(&bundle_path)
            .map_err(|e| anyhow::anyhow!("Failed to remove bundle directory: {}", e))?;
    }

    if let Err(error) = shared::repair_active_owner_state() {
        eprintln!("Warning: failed to repair active owner state during uninstall: {error:#}");
    }
    remove_installed_cores();

    Ok(())
}

#[cfg(target_os = "linux")]
fn main() -> Result<(), Error> {
    use std::env;

    if run_maintenance_if_requested()? {
        return Ok(());
    }
    let _gate = enter_repair_gate()?;
    let debug = env::args().any(|arg| arg == "--debug");
    let service_name = clash_verge_service_ipc::SERVICE_SLUG;

    let _ = run_command("systemctl", &["stop", &format!("{}.service", service_name)], debug);
    let _ = run_command("systemctl", &["disable", &format!("{}.service", service_name)], debug);

    let unit_file = format!("/etc/systemd/system/{}.service", service_name);
    if std::path::Path::new(&unit_file).exists() {
        std::fs::remove_file(&unit_file).map_err(|e| anyhow::anyhow!("Failed to remove service file: {}", e))?;
    }

    let _ = run_command("systemctl", &["daemon-reload"], debug);
    let target = clash_verge_service_ipc::prepare_service_install_directory()?.join("abysse-service");
    if target.exists() {
        std::fs::remove_file(&target)
            .map_err(|error| anyhow::anyhow!("Failed to remove service binary {target:?}: {error}"))?;
    }
    // A fallback publish may have displaced a locked service image aside; best-effort.
    let _ = std::fs::remove_file(target.with_extension(clash_verge_service_ipc::CORE_DISPLACED_EXTENSION));

    if let Err(error) = shared::repair_active_owner_state() {
        eprintln!("Warning: failed to repair active owner state during uninstall: {error:#}");
    }
    remove_installed_cores();

    Ok(())
}

#[cfg(windows)]
fn validate_uninstall_arguments(mut arguments: impl Iterator<Item = std::ffi::OsString>) -> anyhow::Result<()> {
    match (arguments.next().as_deref(), arguments.next()) {
        (None, None) => Ok(()),
        (Some(option), None) if option == "--debug" => Ok(()),
        _ => anyhow::bail!("unknown uninstaller arguments; refusing full service removal"),
    }
}

#[cfg(windows)]
fn main() -> anyhow::Result<()> {
    use platform_lib::{
        Error as WindowsServiceError,
        service::{ServiceAccess, ServiceState},
        service_manager::{ServiceManager, ServiceManagerAccess},
    };
    use std::{thread, time::Duration};

    const ERROR_SERVICE_DOES_NOT_EXIST: i32 = 1060;
    const ERROR_SERVICE_NOT_ACTIVE: i32 = 1062;
    const ERROR_SERVICE_MARKED_FOR_DELETE: i32 = 1072;
    const POLL_ATTEMPTS: usize = 200;
    const POLL_INTERVAL: Duration = Duration::from_millis(100);

    fn has_raw_error(error: &WindowsServiceError, code: i32) -> bool {
        matches!(error, WindowsServiceError::Winapi(error) if error.raw_os_error() == Some(code))
    }

    if run_maintenance_if_requested()? {
        return Ok(());
    }
    validate_uninstall_arguments(std::env::args_os().skip(1))?;
    // Resolve before deleting the SCM registration that may supply the recovery path.
    let paths = clash_verge_service_ipc::service_paths()?;
    let gate = enter_repair_gate()?;
    let manager_access = ServiceManagerAccess::CONNECT;
    let service_manager = ServiceManager::local_computer(None::<&str>, manager_access)?;

    let service_access = ServiceAccess::QUERY_STATUS
        | ServiceAccess::QUERY_CONFIG
        | ServiceAccess::READ_CONTROL
        | ServiceAccess::STOP
        | ServiceAccess::DELETE;
    let target = paths.install_dir().join("abysse-service.exe");
    let wait_for_deletion = || {
        poll_until(
            POLL_ATTEMPTS,
            || match service_manager.open_service(
                clash_verge_service_ipc::WINDOWS_SERVICE_NAME,
                ServiceAccess::QUERY_STATUS,
            ) {
                Ok(_) => Ok(None),
                Err(error) if has_raw_error(&error, ERROR_SERVICE_MARKED_FOR_DELETE) => Ok(None),
                Err(error) if has_raw_error(&error, ERROR_SERVICE_DOES_NOT_EXIST) => Ok(Some(())),
                Err(error) => Err(error.into()),
            },
            || thread::sleep(POLL_INTERVAL),
            "timed out waiting for service deletion",
        )
    };
    let service = match service_manager.open_service(clash_verge_service_ipc::WINDOWS_SERVICE_NAME, service_access) {
        Ok(service) => {
            shared::require_own_service_registration(&service, &target)?;
            let service_status = service.query_status()?;
            if service_status.current_state != ServiceState::Stopped {
                if let Err(error) = service.stop()
                    && !has_raw_error(&error, ERROR_SERVICE_NOT_ACTIVE)
                {
                    return Err(error.into());
                }
                poll_until(
                    POLL_ATTEMPTS,
                    || {
                        let status = service.query_status()?;
                        Ok((status.current_state == ServiceState::Stopped).then_some(()))
                    },
                    || thread::sleep(POLL_INTERVAL),
                    "timed out waiting for service to stop",
                )?;
            }

            Some(service)
        }
        // A retry must finish file cleanup even if the service was already deleted.
        Err(error) if has_raw_error(&error, ERROR_SERVICE_DOES_NOT_EXIST) => None,
        Err(error) if has_raw_error(&error, ERROR_SERVICE_MARKED_FOR_DELETE) => {
            wait_for_deletion()?;
            None
        }
        Err(error) => return Err(error.into()),
    };
    shared::repair_active_owner_state()?;
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(clash_verge_service_ipc::finish_stopped_service_uninstall(|| {
            // Retain the stopped registration and image during fallible inventory cleanup. They
            // also supply the trusted recovery path when the ProgramData known folder is unavailable.
            cleanup_windows_cores(&paths.core_dir(), remove_core_firewall_rules)?;
            for file in [
                target.with_extension(clash_verge_service_ipc::CORE_DISPLACED_EXTENSION),
                target.with_extension(format!("exe.{}", clash_verge_service_ipc::CORE_STAGING_EXTENSION)),
            ] {
                ignore_missing(std::fs::remove_file(&file)).with_context(|| format!("cannot remove {file:?}"))?;
            }
            if let Some(service) = service {
                service.delete()?;
                drop(service);
                wait_for_deletion()?;
            }
            ignore_missing(std::fs::remove_file(&target)).with_context(|| format!("cannot remove {target:?}"))
        }))?;
    println!("Service and approved cores uninstalled; channel firewall cleanup confirmed.");
    // Nothing reads the remaining state without the service, and the runtime configurations in it
    // carry server credentials. The repair gate is a file inside, so it is released first.
    drop(gate);
    let state = paths.persistent_state_dir();
    // The stopped service process can hold its log for a moment after SCM lets go of it.
    let removed = poll_until(
        20,
        || Ok(ignore_missing(std::fs::remove_dir_all(state)).ok()),
        || thread::sleep(POLL_INTERVAL),
        "its files are still in use",
    );
    if let Err(error) = removed {
        eprintln!("Could not remove the service state at {state:?}: {error}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::poll_until;
    use std::cell::Cell;

    #[test]
    fn poll_until_retries_transient_state_before_success() -> anyhow::Result<()> {
        let attempts = Cell::new(0);
        let pauses = Cell::new(0);

        let result = poll_until(
            3,
            || {
                let next = attempts.get() + 1;
                attempts.set(next);
                Ok((next == 3).then_some("deleted"))
            },
            || pauses.set(pauses.get() + 1),
            "service deletion timed out",
        )?;

        assert_eq!(result, "deleted");
        assert_eq!(attempts.get(), 3);
        assert_eq!(pauses.get(), 2);
        Ok(())
    }

    #[cfg(windows)]
    #[test]
    fn an_unknown_mode_never_selects_full_uninstall() {
        let check = |args: &[&str]| super::validate_uninstall_arguments(args.iter().map(std::ffi::OsString::from));
        assert!(check(&[]).is_ok());
        assert!(check(&["--debug"]).is_ok());
        assert!(check(&["--verify-removal-path"]).is_err());
        assert!(check(&["--debug", "--unexpected"]).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn firewall_cleanup_requires_confirmed_absence() -> anyhow::Result<()> {
        use super::ensure_firewall_rule_absent;

        ensure_firewall_rule_absent(|| Ok(false), || panic!("absent rule was removed"))?;
        assert!(ensure_firewall_rule_absent(|| anyhow::bail!("lookup denied"), || panic!()).is_err());
        assert!(ensure_firewall_rule_absent(|| Ok(true), || anyhow::bail!("remove denied")).is_err());
        assert!(ensure_firewall_rule_absent(|| Ok(true), || Ok(())).is_err());
        let mut replies = [Ok(true), Err(anyhow::anyhow!("verification unavailable"))].into_iter();
        assert!(ensure_firewall_rule_absent(|| replies.next().unwrap(), || Ok(())).is_err());
        let present = Cell::new(true);
        ensure_firewall_rule_absent(
            || Ok(present.get()),
            || {
                present.set(false);
                Ok(())
            },
        )
    }

    #[cfg(windows)]
    #[test]
    fn core_cleanup_preserves_inventory_on_failure_and_retries_only_own_rules() -> anyhow::Result<()> {
        use super::{cleanup_windows_cores, shared};
        use std::{collections::BTreeSet, fs, os::windows::fs::OpenOptionsExt as _};

        let root = std::env::temp_dir().join(format!("abysse-ks2-uninstall-test-{}", std::process::id()));
        fs::create_dir(&root)?;
        let cores = root.join("cores");
        let records = shared::core_firewall_records(&cores);
        fs::create_dir(&cores)?;
        fs::create_dir(&records)?;
        fs::write(cores.join("legacy.exe"), b"fake core")?;
        fs::write(cores.join("legacy.exe.next"), b"staged")?;
        fs::write(records.join("inventory-only.exe"), b"")?;

        let names = |files: &[&str]| -> anyhow::Result<BTreeSet<String>> {
            files
                .iter()
                .flat_map(|file| {
                    [
                        shared::core_firewall_rule_name(file.as_ref()),
                        clash_verge_service_ipc::core_tunnel_firewall_rule_name(file.as_ref()),
                    ]
                })
                .collect()
        };
        let official = ["abysse-mihomo.exe", "abysse-mihomo-alpha.exe"];
        let expected = names(&[official[0], official[1], "legacy.exe", "inventory-only.exe"])?;
        #[cfg(feature = "alpha-channel")]
        assert!(
            expected
                .iter()
                .all(|rule| rule.starts_with("Abysse Alpha Service core "))
        );
        #[cfg(not(any(feature = "alpha-channel", feature = "development-channel")))]
        assert!(expected.iter().all(|rule| rule.starts_with("Abysse Service core ")));
        assert_eq!(expected.len(), 8);
        assert!(
            cleanup_windows_cores(&cores, |actual| {
                assert_eq!(actual, &expected);
                anyhow::bail!("simulated firewall failure")
            })
            .is_err()
        );
        assert!(cores.join("legacy.exe").is_file());
        assert!(records.join("inventory-only.exe").is_file());
        use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
        let locked = fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .open(records.join("inventory-only.exe"))?;
        assert!(
            cleanup_windows_cores(&cores, |actual| {
                assert_eq!(actual, &expected);
                Ok(())
            })
            .is_err()
        );
        drop(locked);
        assert!(!cores.exists() && records.join("inventory-only.exe").is_file());
        cleanup_windows_cores(&cores, |actual| {
            assert_eq!(actual, &names(&[official[0], official[1], "inventory-only.exe"])?);
            Ok(())
        })?;
        assert!(!cores.exists() && !records.exists());
        cleanup_windows_cores(&cores, |actual| {
            assert_eq!(actual, &names(&official)?);
            Ok(())
        })?;
        fs::remove_dir(root)?;
        Ok(())
    }
}
