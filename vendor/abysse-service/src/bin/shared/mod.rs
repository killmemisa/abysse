//! Privileged maintenance shared by the installer and uninstaller binaries.

use anyhow::Error;

#[cfg(windows)]
pub(crate) fn registration_points_to_target(registered: &std::path::Path, target: &std::path::Path) -> bool {
    let (Some(registered), Some(target)) = (registered.to_str(), target.to_str()) else {
        return false;
    };
    let command = match registered.strip_prefix('"').and_then(|value| value.strip_suffix('"')) {
        Some(path) => path,
        None if !registered.contains(char::is_whitespace) => registered,
        None => return false,
    };
    // ProgramData recovery returns a canonical verbatim disk path; SCM normally stores a DOS path.
    fn local_disk_path(value: &str) -> Option<&str> {
        let value = value.strip_prefix(r"\\?\").unwrap_or(value);
        match value.as_bytes() {
            [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic() => Some(value),
            _ => None,
        }
    }
    matches!((local_disk_path(command), local_disk_path(target)), (Some(actual), Some(expected)) if actual.eq_ignore_ascii_case(expected))
}

#[cfg(windows)]
pub(crate) fn require_own_service_registration(
    service: &platform_lib::service::Service,
    target: &std::path::Path,
) -> anyhow::Result<platform_lib::service::ServiceConfig> {
    #[cfg(not(feature = "test"))]
    clash_verge_service_ipc::require_trusted_service_registration(service)?;
    let config = service.query_config()?;
    anyhow::ensure!(
        config.service_type == platform_lib::service::ServiceType::OWN_PROCESS
            && registration_points_to_target(&config.executable_path, target),
        "registered service does not point to this channel's protected executable"
    );
    anyhow::ensure!(
        config
            .account_name
            .as_deref()
            .is_some_and(clash_verge_service_ipc::management::is_local_system_account),
        "registered service is not configured for LocalSystem"
    );
    Ok(config)
}

pub(crate) fn repair_active_owner_state() -> Result<(), Error> {
    if let Some(backup) = clash_verge_service_ipc::repair_active_owner_state()? {
        eprintln!(
            "Quarantined corrupt active owner state at {backup:?}; the next start will establish a new owner session"
        );
    }
    Ok(())
}

pub(crate) fn enter_repair_gate() -> Result<clash_verge_service_ipc::ServiceRepairGate, Error> {
    match clash_verge_service_ipc::acquire_service_repair_gate()? {
        Some(gate) => Ok(gate),
        None => {
            eprintln!("Service repair is already in progress");
            std::process::exit(clash_verge_service_ipc::REPAIR_IN_PROGRESS_EXIT_CODE);
        }
    }
}

pub(crate) fn run_maintenance_if_requested() -> Result<bool, Error> {
    if !std::env::args_os().any(|argument| argument == "--cleanup-stale-owners") {
        return Ok(false);
    }
    let removed = clash_verge_service_ipc::cleanup_stale_owner_state()?;
    println!("Removed {} stale owner state directories", removed.len());
    Ok(true)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub fn run_command(cmd: &str, args: &[&str], debug: bool) -> Result<(), Error> {
    if debug {
        println!("Executing: {} {}", cmd, args.join(" "));
    }

    let output = std::process::Command::new(cmd)
        .args(args)
        .output()
        .map_err(|e| anyhow::anyhow!("Failed to execute '{}': {}", cmd, e))?;

    if output.status.success() {
        return Ok(());
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);

    if debug {
        eprintln!(
            "Command failed (status: {}):\nstdout: {}\nstderr: {}",
            output.status, stdout, stderr
        );
    }

    Err(anyhow::anyhow!(
        "Command '{}' failed (status: {}):\nstdout: {}\nstderr: {}",
        cmd,
        output.status,
        stdout,
        stderr
    ))
}

/// Names the Windows Firewall rule that admits the approved copy of `core`.
#[cfg(windows)]
pub(crate) fn core_firewall_rule_name(core: &std::path::Path) -> Result<String, Error> {
    use anyhow::Context as _;

    let name = core.file_name().context("core path has no file name")?;
    Ok(format!(
        "{} core ({})",
        clash_verge_service_ipc::SERVICE_DISPLAY_NAME,
        name.to_string_lossy()
    ))
}

/// Survives removal of `cores`, so a later uninstall can retry failed rule deletions.
#[cfg(windows)]
pub(crate) fn core_firewall_records(cores: &std::path::Path) -> std::path::PathBuf {
    cores.with_file_name("core-firewall-rules")
}

#[cfg(windows)]
pub(crate) fn record_core_firewall_rule(core: &std::path::Path) -> Result<(), Error> {
    use anyhow::Context as _;

    // Record before changing the firewall. Independent empty files cannot truncate an
    // existing inventory if the installer crashes. The parent is installer-protected.
    let records = core_firewall_records(core.parent().context("core path has no parent")?);
    std::fs::create_dir_all(&records).context("failed to create firewall cleanup records")?;
    let record = records.join(core.file_name().context("core path has no file name")?);
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&record) {
        Ok(file) => file.sync_all().context("failed to persist firewall cleanup record"),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error).context("failed to record firewall cleanup obligation"),
    }
}
