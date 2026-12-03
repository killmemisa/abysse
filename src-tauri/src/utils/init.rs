use crate::{
    config::{Config, IClashTemp, IProfiles, IVerge},
    constants,
    core::handle,
    logging,
    utils::{dirs, help},
};
use anyhow::{Context as _, Result};
#[cfg(target_os = "macos")]
use chrono::Local;
use clash_verge_logging::Type;
use serde_yaml_ng::{Mapping, Value};
use std::path::{Path, PathBuf};
use tauri_plugin_shell::ShellExt as _;
use tokio::fs;

#[cfg(target_os = "macos")]
async fn is_logs_dir_writable(log_dir: &Path) -> bool {
    if !log_dir.is_dir() {
        logging!(warn, Type::Setup, "macOS logs path is not a directory: {:?}", log_dir);
        return false;
    }

    let probe_path = log_dir.join(format!(
        ".abysse-write-test-{}-{}",
        std::process::id(),
        Local::now().timestamp_nanos_opt().unwrap_or_default()
    ));

    match fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&probe_path)
        .await
    {
        Ok(_) => {
            if let Err(e) = fs::remove_file(&probe_path).await {
                logging!(
                    warn,
                    Type::Setup,
                    "failed to remove macOS logs write probe {:?}: {}",
                    probe_path,
                    e
                );
            }
            true
        }
        Err(e) => {
            logging!(
                warn,
                Type::Setup,
                "macOS logs directory is not writable {:?}: {}",
                log_dir,
                e
            );
            false
        }
    }
}

#[cfg(target_os = "macos")]
fn available_legacy_path(parent: &Path, prefix: &str) -> Result<PathBuf> {
    let timestamp = Local::now().format("%Y%m%d%H%M%S");
    let base_name = format!("{prefix}-{timestamp}");
    let candidate = parent.join(&base_name);

    if !candidate.exists() {
        return Ok(candidate);
    }

    for index in 1..100 {
        let candidate = parent.join(format!("{base_name}-{index}"));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }

    Err(anyhow::anyhow!(
        "failed to allocate legacy path under {:?} with prefix {}",
        parent,
        prefix
    ))
}

#[cfg(target_os = "macos")]
async fn migrate_legacy_macos_service_logs(log_dir: &Path) -> Result<()> {
    let legacy_service_dir = log_dir.join("service");
    if !legacy_service_dir.exists() {
        return Ok(());
    }

    let service_logs_root = dirs::service_logs_root_dir()?;
    fs::create_dir_all(&service_logs_root)
        .await
        .map_err(|e| anyhow::anyhow!("Failed to create service logs root {:?}: {}", service_logs_root, e))?;

    let archived_service_dir = available_legacy_path(&service_logs_root, "service.legacy")?;
    fs::rename(&legacy_service_dir, &archived_service_dir)
        .await
        .map_err(|e| {
            anyhow::anyhow!(
                "Failed to archive legacy macOS service logs {:?} to {:?}: {}",
                legacy_service_dir,
                archived_service_dir,
                e
            )
        })?;

    logging!(
        info,
        Type::Setup,
        "Archived legacy macOS service logs: {:?} -> {:?}",
        legacy_service_dir,
        archived_service_dir
    );

    Ok(())
}

#[cfg(target_os = "macos")]
async fn migrate_legacy_macos_logs() -> Result<()> {
    let log_dir = dirs::app_logs_dir()?;

    if !log_dir.exists() {
        return Ok(());
    }

    if is_logs_dir_writable(&log_dir).await {
        if let Err(e) = migrate_legacy_macos_service_logs(&log_dir).await {
            logging!(warn, Type::Setup, "Failed to migrate legacy macOS service logs: {e:#}");
        }
        return Ok(());
    }

    let app_home = dirs::app_home_dir()?;
    let archived_log_dir = available_legacy_path(&app_home, "logs.legacy-root")?;
    fs::rename(&log_dir, &archived_log_dir).await.map_err(|e| {
        anyhow::anyhow!(
            "Failed to archive unwritable macOS logs directory {:?} to {:?}: {}",
            log_dir,
            archived_log_dir,
            e
        )
    })?;

    logging!(
        warn,
        Type::Setup,
        "Archived unwritable macOS logs directory: {:?} -> {:?}",
        log_dir,
        archived_log_dir
    );

    fs::create_dir_all(&log_dir)
        .await
        .map_err(|e| anyhow::anyhow!("Failed to recreate macOS logs directory {:?}: {}", log_dir, e))?;
    logging!(info, Type::Setup, "Recreated macOS logs directory: {:?}", log_dir);

    Ok(())
}

const DNS_CONFIG_HEADER: &str = "# Abysse DNS Config";

/// What versions up to 1.1.2 wrote: Clash Verge Rev's preset for China. With the DNS override on,
/// it sent names to Chinese resolvers and opened a DNS server on port 53 of every interface.
pub(crate) const EARLIER_DNS_CONFIG: &str = r"dns:
  enable: true
  ipv6: false
  listen: :53
  enhanced-mode: fake-ip
  fake-ip-range: 198.18.0.1/16
  fake-ip-range6: fdfe:dcba:9876::1/64
  fake-ip-filter-mode: blacklist
  prefer-h3: false
  respect-rules: false
  use-hosts: false
  use-system-hosts: false
  fake-ip-filter:
  - '*.lan'
  - '*.local'
  - '*.arpa'
  - time.*.com
  - ntp.*.com
  - time.*.com
  - +.market.xiaomi.com
  - localhost.ptlogin2.qq.com
  - '*.msftncsi.com'
  - www.msftconnecttest.com
  default-nameserver:
  - system
  - 223.6.6.6
  - 8.8.8.8
  - 2400:3200::1
  - 2001:4860:4860::8888
  nameserver:
  - 8.8.8.8
  - https://doh.pub/dns-query
  - https://dns.alidns.com/dns-query
  fallback: []
  nameserver-policy: {}
  proxy-server-nameserver: []
  direct-nameserver: []
  direct-nameserver-follow-policy: false
  fallback-filter:
    geoip: true
    geoip-code: CN
    ipcidr:
    - 240.0.0.0/4
    - 0.0.0.0/32
    domain:
    - +.google.com
    - +.facebook.com
    - +.youtube.com
hosts: {}
";

/// The DNS page's file until the user changes it: the resolvers Abysse gives a subscription that
/// brings none, and fake-ip with the ranges TUN sets up. Every field the page edits is present,
/// because the page fills in a missing one with its own default.
fn default_dns_config() -> Mapping {
    use crate::enhance::nameservers::{REMOTE, SYSTEM};

    let list = |entries: &[&str]| Value::Sequence(entries.iter().map(|entry| Value::from(*entry)).collect());
    let dns = Mapping::from_iter([
        ("enable".into(), Value::Bool(true)),
        // Must match the frontend default used for authoritative `dns.ipv6`.
        ("ipv6".into(), Value::Bool(false)),
        // No DNS server for other devices, as for a subscription: TUN answers names inside the core.
        ("listen".into(), Value::from("")),
        ("enhanced-mode".into(), Value::from("fake-ip")),
        ("fake-ip-range".into(), Value::from("198.18.0.1/16")),
        ("fake-ip-range6".into(), Value::from("2001:2::0/64")),
        ("fake-ip-filter-mode".into(), Value::from("blacklist")),
        ("prefer-h3".into(), Value::Bool(false)),
        // The core refuses `respect-rules` without `proxy-server-nameserver`.
        ("respect-rules".into(), Value::Bool(true)),
        ("use-hosts".into(), Value::Bool(false)),
        ("use-system-hosts".into(), Value::Bool(false)),
        (
            "fake-ip-filter".into(),
            list(&[
                "*.lan",
                "*.local",
                "*.arpa",
                "time.*.com",
                "ntp.*.com",
                "*.msftncsi.com",
                "www.msftconnecttest.com",
            ]),
        ),
        ("default-nameserver".into(), list(&[SYSTEM])),
        ("nameserver".into(), list(&REMOTE)),
        ("fallback".into(), list(&[])),
        ("nameserver-policy".into(), Value::Mapping(Mapping::new())),
        ("proxy-server-nameserver".into(), list(&[SYSTEM])),
        ("direct-nameserver".into(), list(&[SYSTEM])),
        ("direct-nameserver-follow-policy".into(), Value::Bool(false)),
        (
            "fallback-filter".into(),
            Value::Mapping(Mapping::from_iter([
                ("geoip".into(), Value::Bool(false)),
                ("geoip-code".into(), Value::from("")),
                ("ipcidr".into(), list(&[])),
                ("domain".into(), list(&[])),
            ])),
        ),
    ]);
    Mapping::from_iter([
        ("dns".into(), Value::Mapping(dns)),
        ("hosts".into(), Value::Mapping(Mapping::new())),
    ])
}

pub(super) async fn init_dns_config() -> Result<()> {
    ensure_dns_config(&dirs::app_home_dir()?.join(constants::files::DNS_CONFIG)).await
}

/// The file with the defaults when `saved` still holds the earlier preset. A file whose values
/// differ from that preset is the user's.
pub(crate) fn replace_earlier_dns_config(saved: &str) -> Result<Option<String>> {
    let earlier: Mapping = serde_yaml_ng::from_str(EARLIER_DNS_CONFIG)?;
    if !serde_yaml_ng::from_str::<Mapping>(saved).is_ok_and(|saved| saved == earlier) {
        return Ok(None);
    }
    default_dns_config_file().map(Some)
}

fn default_dns_config_file() -> Result<String> {
    Ok(format!(
        "{DNS_CONFIG_HEADER}\n\n{}",
        serde_yaml_ng::to_string(&default_dns_config())?
    ))
}

/// Writes the defaults where the file is missing or still holds the earlier preset.
async fn ensure_dns_config(path: &Path) -> Result<()> {
    let file = match fs::read_to_string(path).await {
        Ok(saved) => replace_earlier_dns_config(&saved)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(default_dns_config_file()?),
        Err(error) => return Err(error).with_context(|| format!("failed to read {}", path.display())),
    };
    if let Some(file) = file {
        logging!(info, Type::Setup, "Writing the default DNS config");
        help::save_yaml_str(path, &file).await?;
    }
    Ok(())
}

async fn ensure_directories() -> Result<()> {
    let directories = [
        ("app_home", dirs::app_home_dir()?),
        ("app_profiles", dirs::app_profiles_dir()?),
        ("app_logs", dirs::app_logs_dir()?),
        ("service_logs", dirs::service_log_dir()?),
    ];

    for (name, dir) in directories {
        if !dir.exists() {
            fs::create_dir_all(&dir)
                .await
                .map_err(|e| anyhow::anyhow!("Failed to create {} directory {:?}: {}", name, dir, e))?;
            logging!(info, Type::Setup, "Created {} directory: {:?}", name, dir);
        }
    }

    Ok(())
}

async fn initialize_config_files() -> Result<()> {
    if let Ok(path) = dirs::clash_path()
        && !path.exists()
    {
        let template = IClashTemp::template().0;
        help::save_yaml(&path, &template, Some("# Abysse"))
            .await
            .map_err(|e| anyhow::anyhow!("Failed to create clash config: {}", e))?;
        logging!(info, Type::Setup, "Created clash config at {:?}", path);
    }

    if let Ok(path) = dirs::verge_path()
        && !path.exists()
    {
        let template = IVerge::template();
        help::save_yaml(&path, &template, Some("# Abysse"))
            .await
            .map_err(|e| anyhow::anyhow!("Failed to create verge config: {}", e))?;
        logging!(info, Type::Setup, "Created verge config at {:?}", path);
    }

    if let Ok(path) = dirs::profiles_path()
        && !path.exists()
    {
        let template = IProfiles::default();
        help::save_yaml(&path, &template, Some("# Abysse"))
            .await
            .map_err(|e| anyhow::anyhow!("Failed to create profiles config: {}", e))?;
        logging!(info, Type::Setup, "Created profiles config at {:?}", path);
    }

    IVerge::validate_and_fix_config()
        .await
        .map_err(|e| anyhow::anyhow!("Failed to validate verge config: {}", e))?;

    Ok(())
}

/// Initializes configuration required before Tauri setup.
pub async fn init_config() -> Result<()> {
    #[cfg(target_os = "macos")]
    migrate_legacy_macos_logs().await?;

    ensure_directories().await?;

    initialize_config_files().await?;

    Ok(())
}

/// Initializes application resources after Tauri setup.
pub async fn init_resources() -> Result<()> {
    let app_dir = dirs::app_home_dir()?;
    let res_dir = dirs::app_resources_dir()?;

    if !app_dir.exists() {
        std::mem::drop(fs::create_dir_all(&app_dir).await);
    }
    if !res_dir.exists() {
        std::mem::drop(fs::create_dir_all(&res_dir).await);
    }

    let file_list = ["Country.mmdb", "ASN.mmdb", "geoip.dat", "geosite.dat"];

    for file in file_list.iter() {
        let src_path = res_dir.join(file);
        let dest_path = app_dir.join(file);

        if src_path.exists() && !dest_path.exists() {
            handle_copy(&src_path, &dest_path, file).await;
            continue;
        }

        let src_modified = fs::metadata(&src_path).await.and_then(|m| m.modified());
        let dest_modified = fs::metadata(&dest_path).await.and_then(|m| m.modified());

        match (src_modified, dest_modified) {
            (Ok(src_modified), Ok(dest_modified)) => {
                if src_modified > dest_modified {
                    handle_copy(&src_path, &dest_path, file).await;
                }
            }
            _ => {
                logging!(debug, Type::Setup, "failed to get modified '{}'", file);
                handle_copy(&src_path, &dest_path, file).await;
            }
        };
    }

    Ok(())
}

#[cfg(target_os = "windows")]
pub fn init_scheme() -> Result<()> {
    use tauri::utils::platform::current_exe;
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};

    let app_exe = current_exe()?;
    let app_exe = dunce::canonicalize(app_exe)?;
    let app_exe = app_exe.to_string_lossy().into_owned();

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (clash, _) = hkcu.create_subkey("Software\\Classes\\abysse")?;
    clash.set_value("", &"Abysse")?;
    clash.set_value("URL Protocol", &"Abysse URL Scheme Protocol")?;
    let (default_icon, _) = hkcu.create_subkey("Software\\Classes\\abysse\\DefaultIcon")?;
    default_icon.set_value("", &app_exe)?;
    let (command, _) = hkcu.create_subkey("Software\\Classes\\abysse\\Shell\\Open\\Command")?;
    command.set_value("", &format!("\"{app_exe}\" \"%1\""))?;

    Ok(())
}
#[cfg(target_os = "linux")]
pub fn init_scheme() -> Result<()> {
    const DESKTOP_FILE: &str = "abysse.desktop";

    for scheme in DEEP_LINK_SCHEMES {
        let handler = format!("x-scheme-handler/{scheme}");
        let output = std::process::Command::new("xdg-mime")
            .arg("default")
            .arg(DESKTOP_FILE)
            .arg(&handler)
            .output()?;
        if !output.status.success() {
            return Err(anyhow::anyhow!(
                "failed to set {handler}, {}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
    }

    crate::utils::linux::mime::ensure_mimeapps_entries(DESKTOP_FILE, DEEP_LINK_SCHEMES)?;
    Ok(())
}
#[cfg(target_os = "macos")]
pub const fn init_scheme() -> Result<()> {
    Ok(())
}

#[cfg(target_os = "linux")]
const DEEP_LINK_SCHEMES: &[&str] = &["abysse"];

pub async fn startup_script() -> Result<()> {
    let app_handle = handle::Handle::app_handle();
    let script_path = {
        let verge = Config::verge().await;
        let verge = verge.data_arc();
        verge.startup_script.clone().unwrap_or_else(|| "".into())
    };

    if script_path.is_empty() {
        return Ok(());
    }

    let shell_type = if script_path.ends_with(".sh") {
        "bash"
    } else if script_path.ends_with(".ps1") || script_path.ends_with(".bat") {
        "powershell"
    } else {
        return Err(anyhow::anyhow!("unsupported script extension: {}", script_path));
    };

    let mut core_homes = vec![dirs::app_home_dir()?];
    if let Ok(service) = clash_verge_service_ipc::service_paths() {
        core_homes.push(service.persistent_state_dir().to_path_buf());
        core_homes.push(service.runtime_dir().to_path_buf());
    }
    let script = runnable_script(Path::new(script_path.as_str()), &core_homes)?;
    let working_dir = script.parent().unwrap_or(&script);

    app_handle
        .shell()
        .command(shell_type)
        .current_dir(working_dir)
        .args([&script])
        .output()
        .await?;

    Ok(())
}

/// The core writes files below its home folders, where a subscription's downloads land, so a script
/// there may not be the user's.
fn runnable_script(script: &Path, core_homes: &[PathBuf]) -> Result<PathBuf> {
    anyhow::ensure!(
        script.is_absolute(),
        "startup script path is not absolute: {}",
        script.display()
    );
    let script = dunce::canonicalize(script).with_context(|| format!("script not found: {}", script.display()))?;
    for home in core_homes {
        let home = dunce::canonicalize(home).unwrap_or_else(|_| home.clone());
        anyhow::ensure!(
            !script.starts_with(&home),
            "startup script refused: {} is inside {}, where the core writes files",
            script.display(),
            home.display()
        );
    }
    Ok(script)
}

async fn handle_copy(src: &PathBuf, dest: &PathBuf, file: &str) {
    match fs::copy(src, dest).await {
        Ok(_) => {
            logging!(debug, Type::Setup, "resources copied '{}'", file);
        }
        Err(err) => {
            logging!(
                error,
                Type::Setup,
                "failed to copy resource {} to {}: {err}",
                src.display(),
                dest.display()
            );
        }
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_earlier_dns_preset_gives_way_to_the_defaults_once() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join(constants::files::DNS_CONFIG);
        // As versions up to 1.1.2 wrote it, and as the DNS page saves it back unchanged.
        let earlier: Mapping = serde_yaml_ng::from_str(EARLIER_DNS_CONFIG)?;
        let mut reordered: Vec<_> = earlier.into_iter().collect();
        reordered.reverse();
        let resaved = crate::utils::yaml_emitter::to_mihomo_config_string(&Mapping::from_iter(reordered))?;
        for file in [format!("{DNS_CONFIG_HEADER}\n\n{EARLIER_DNS_CONFIG}"), resaved] {
            std::fs::write(&path, file)?;
            ensure_dns_config(&path).await?;
            let written = std::fs::read_to_string(&path)?;
            assert_eq!(serde_yaml_ng::from_str::<Mapping>(&written)?, default_dns_config());
            for preset in [":53", "223.6.6.6", "doh.pub", "alidns", "xiaomi", "qq.com", "CN"] {
                assert!(!written.contains(preset), "{preset}");
            }
            ensure_dns_config(&path).await?;
            assert_eq!(std::fs::read_to_string(&path)?, written);
        }

        let dns = &default_dns_config()["dns"];
        assert_eq!(
            dns["nameserver"],
            Value::from(crate::enhance::nameservers::REMOTE.to_vec())
        );
        assert_eq!(dns["respect-rules"], Value::Bool(true));
        assert!(
            dns["proxy-server-nameserver"]
                .as_sequence()
                .is_some_and(|servers| !servers.is_empty())
        );
        Ok(())
    }

    #[tokio::test]
    async fn a_dns_config_the_user_changed_is_left_alone() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join(constants::files::DNS_CONFIG);
        let mut edited: Mapping = serde_yaml_ng::from_str(EARLIER_DNS_CONFIG)?;
        if let Some(dns) = edited.get_mut("dns").and_then(Value::as_mapping_mut) {
            dns.insert("nameserver".into(), Value::from(vec!["https://dns.example/dns-query"]));
        }
        let file = serde_yaml_ng::to_string(&edited)?;
        std::fs::write(&path, &file)?;
        ensure_dns_config(&path).await?;
        assert_eq!(std::fs::read_to_string(&path)?, file);

        std::fs::remove_file(&path)?;
        ensure_dns_config(&path).await?;
        let created: Mapping = serde_yaml_ng::from_str(&std::fs::read_to_string(&path)?)?;
        assert_eq!(created, default_dns_config());
        Ok(())
    }

    #[test]
    fn startup_script_never_runs_from_where_the_core_writes() -> Result<()> {
        let root = tempfile::tempdir()?;
        let home = root.path().join("home");
        let scripts = root.path().join("scripts");
        std::fs::create_dir_all(home.join("providers").join("proxy"))?;
        std::fs::create_dir_all(&scripts)?;
        let planted = home.join("providers").join("proxy").join("run.ps1");
        let own = scripts.join("run.ps1");
        std::fs::write(&planted, "")?;
        std::fs::write(&own, "")?;
        let homes = [home];

        assert!(runnable_script(&planted, &homes).is_err());
        let climbing = scripts
            .join("..")
            .join("home")
            .join("providers")
            .join("proxy")
            .join("run.ps1");
        assert!(runnable_script(&climbing, &homes).is_err());
        assert!(runnable_script(Path::new("run.ps1"), &homes).is_err());
        assert_eq!(runnable_script(&own, &homes)?, dunce::canonicalize(&own)?);
        Ok(())
    }
}
