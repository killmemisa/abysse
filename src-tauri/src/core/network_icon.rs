//! Opt-in Windows 11 taskbar module, off by default: the Wi-Fi glyph under TUN and the clock in
//! another time zone. No network or system time configuration is changed.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
pub(crate) struct Status {
    pub state: String,
    #[serde(default)]
    pub error: i32,
    /// The taskbar clock's state: one helper serves both features.
    #[serde(default)]
    pub clock: String,
}

/// A Windows time zone for the taskbar clock: its key, the name Windows shows and its time now.
#[derive(Clone, Debug, Serialize, specta::Type)]
pub(crate) struct TimeZone {
    pub id: String,
    pub name: String,
    pub now: String,
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{Status, TimeZone};
    use crate::{config::Config, core::CoreManager, utils::dirs};
    use anyhow::{Context as _, Result, bail};
    use clash_verge_logging::{Type, logging};
    use sha2::{Digest as _, Sha256};
    use std::{process::Stdio, sync::LazyLock, time::Duration};
    use tokio::{
        io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader},
        process::Command,
        sync::{Mutex, oneshot},
        task::JoinHandle,
        time::{interval, timeout},
    };
    use windows::{
        Win32::{
            Foundation::{FILETIME, SYSTEMTIME},
            Globalization::{GetTimeFormatEx, TIME_NOSECONDS},
            System::Time::{
                DYNAMIC_TIME_ZONE_INFORMATION, EnumDynamicTimeZoneInformation, FileTimeToSystemTime,
                SystemTimeToTzSpecificLocalTimeEx,
            },
        },
        core::PCWSTR,
    };

    struct Worker {
        stop: oneshot::Sender<()>,
        task: JoinHandle<()>,
    }
    static WORKER: Mutex<Option<Worker>> = Mutex::const_new(None);
    static STATUS: LazyLock<parking_lot::Mutex<Status>> = LazyLock::new(|| {
        parking_lot::Mutex::new(Status {
            state: "disabled".into(),
            error: 0,
            clock: "disabled".into(),
        })
    });

    /// What the person turned on, and why the last attempt to turn each feature on failed.
    struct Wanted {
        wifi: bool,
        clock: Option<String>,
        wifi_failure: Option<String>,
        clock_failure: Option<String>,
    }
    static WANTED: parking_lot::Mutex<Wanted> = parking_lot::Mutex::new(Wanted {
        wifi: false,
        clock: None,
        wifi_failure: None,
        clock_failure: None,
    });

    // Windows 10 has no such taskbar. The helper itself refuses Windows 11 builds it does not know.
    static SUPPORTED: LazyLock<bool> = LazyLock::new(|| {
        use winreg::{
            RegKey,
            enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY},
        };
        RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey_with_flags(
                r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
                KEY_READ | KEY_WOW64_64KEY,
            )
            .and_then(|key| key.get_value::<String, _>("CurrentBuildNumber"))
            .ok()
            .and_then(|build| build.parse::<u32>().ok())
            .is_some_and(|build| build >= 22000)
    });

    pub fn supported() -> bool {
        *SUPPORTED
    }
    pub fn status() -> Status {
        if !supported() {
            return Status {
                state: "unsupported".into(),
                error: 0,
                clock: "unsupported".into(),
            };
        }
        let Status { state, error, clock } = STATUS.lock().clone();
        let wanted = WANTED.lock();
        let disabled = || "disabled".to_owned();
        Status {
            state: if wanted.wifi {
                state
            } else {
                wanted.wifi_failure.clone().unwrap_or_else(disabled)
            },
            clock: if wanted.clock.is_some() {
                Some(clock).filter(|clock| !clock.is_empty()).unwrap_or_else(disabled)
            } else {
                wanted.clock_failure.clone().unwrap_or_else(disabled)
            },
            error,
        }
    }
    fn state(value: &str) {
        *STATUS.lock() = Status {
            state: value.into(),
            error: 0,
            clock: value.into(),
        };
    }

    /// A line of the helper: the status and, while something is on and not drawn, what Explorer
    /// shows instead. The helper sends one on every change, so each goes to the log.
    #[derive(serde::Deserialize)]
    struct Line {
        #[serde(flatten)]
        status: Status,
        #[serde(default)]
        clock_detail: String,
        #[serde(default)]
        icon_detail: String,
    }
    fn read_line(text: &str) -> serde_json::Result<Status> {
        let Line {
            status,
            clock_detail,
            icon_detail,
        } = serde_json::from_str(text)?;
        logging!(
            info,
            Type::System,
            "Taskbar module: Wi-Fi icon {}, clock {}, code {}",
            status.state,
            status.clock,
            status.error
        );
        if !clock_detail.is_empty() {
            logging!(info, Type::System, "Taskbar module clock: {clock_detail}");
        }
        if !icon_detail.is_empty() {
            logging!(info, Type::System, "Taskbar module Wi-Fi icon: {icon_detail}");
        }
        Ok(status)
    }
    fn failed(error: &anyhow::Error) {
        logging!(warn, Type::System, "Taskbar module: {error:#}");
    }

    fn valid_module_name(name: &str) -> bool {
        name.strip_prefix("abysse-network-icon-")
            .and_then(|name| name.strip_suffix(".dll"))
            .is_some_and(|hash| {
                hash.len() == 16
                    && hash
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            })
    }

    /// The name scripts/build-network-icon.mjs writes into the manifest for this library.
    fn cache_name(library: &[u8]) -> String {
        let digest: String = Sha256::digest(library)
            .iter()
            .take(8)
            .map(|byte| format!("{byte:02x}"))
            .collect();
        format!("abysse-network-icon-{digest}.dll")
    }

    fn prepare_helper() -> Result<std::path::PathBuf> {
        use std::fs;
        let resources = dirs::app_resources_dir()?;
        let manifest = fs::read_to_string(resources.join("network-icon.module"))
            .context("The network icon module is missing from this build")?;
        let module = manifest.trim();
        anyhow::ensure!(valid_module_name(module), "Invalid network icon module manifest");
        let library = fs::read(resources.join("abysse-network-icon.dll"))?;
        // Explorer keeps a module loaded under its cache name: another build must never take that name.
        anyhow::ensure!(
            module == cache_name(&library),
            "The network icon module does not match its manifest"
        );
        let cache = dirs::app_home_dir()?.join("cache").join("network-icon");
        fs::create_dir_all(&cache)?;
        // Explorer keeps its DLL loaded. Never load the installer's copy in the shell.
        for (name, source) in [
            (module, library),
            (
                "abysse-network-icon-host.exe",
                fs::read(resources.join("abysse-network-icon-host.exe"))?,
            ),
            ("network-icon.module", manifest.as_bytes().to_vec()),
        ] {
            let destination = cache.join(name);
            if fs::read(&destination).ok().as_deref() != Some(source.as_slice()) {
                fs::write(destination, source)?;
            }
        }
        // Locked previous versions stay until Explorer exits. Never remove unrelated cache files.
        for entry in fs::read_dir(&cache)?.flatten() {
            let name = entry.file_name();
            if let Some(name) = name.to_str().filter(|name| *name != module && valid_module_name(name)) {
                let _ = fs::remove_file(cache.join(name));
            }
        }
        Ok(cache.join("abysse-network-icon-host.exe"))
    }

    fn wide(text: &[u16]) -> String {
        let length = text.iter().position(|unit| *unit == 0).unwrap_or(text.len());
        String::from_utf16_lossy(&text[..length])
    }
    fn zones() -> impl Iterator<Item = DYNAMIC_TIME_ZONE_INFORMATION> {
        (0..).map_while(|index| {
            let mut zone = DYNAMIC_TIME_ZONE_INFORMATION::default();
            // SAFETY: the pointer refers to a live local of the type the call fills.
            (unsafe { EnumDynamicTimeZoneInformation(index, &raw mut zone) } == 0).then_some(zone)
        })
    }
    fn utc_now() -> Option<SYSTEMTIME> {
        let since = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .ok()?;
        // A FILETIME counts 100 ns from 1601, 11 644 473 600 seconds before the Unix epoch.
        let ticks = (since.as_secs() + 11_644_473_600) * 10_000_000 + u64::from(since.subsec_nanos() / 100);
        let file = FILETIME {
            dwLowDateTime: ticks as u32,
            dwHighDateTime: (ticks >> 32) as u32,
        };
        let mut time = SYSTEMTIME::default();
        // SAFETY: both pointers refer to live locals of the types the call reads and fills.
        unsafe { FileTimeToSystemTime(&raw const file, &raw mut time) }.ok()?;
        Some(time)
    }
    /// The zone's time now in the person's short time format, by the zone's rules for this year.
    fn time_in(zone: &DYNAMIC_TIME_ZONE_INFORMATION, utc: &SYSTEMTIME) -> Option<String> {
        let mut local = SYSTEMTIME::default();
        // SAFETY: the pointers refer to live values of the types the call reads and fills.
        unsafe { SystemTimeToTzSpecificLocalTimeEx(Some(zone), utc, &raw mut local) }.ok()?;
        let mut text = [0_u16; 128];
        // SAFETY: the call writes at most the length of the buffer; null names the person's locale and format.
        let written = unsafe {
            GetTimeFormatEx(
                PCWSTR::null(),
                TIME_NOSECONDS,
                Some(&raw const local),
                PCWSTR::null(),
                Some(&mut text),
            )
        };
        let length = usize::try_from(written).ok()?.checked_sub(1)?;
        Some(String::from_utf16_lossy(text.get(..length)?))
    }
    fn zone_name(id: &str) -> Option<String> {
        use winreg::{
            RegKey,
            enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY},
        };
        RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey_with_flags(
                format!(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Time Zones\{id}"),
                KEY_READ | KEY_WOW64_64KEY,
            )
            .and_then(|key| key.get_value::<String, _>("Display"))
            .ok()
            .filter(|name| !name.is_empty())
    }
    pub fn time_zones() -> Vec<TimeZone> {
        if !supported() {
            return Vec::new();
        }
        let utc = utc_now();
        let mut zones: Vec<(i32, TimeZone)> = zones()
            .filter_map(|zone| {
                let id = wide(&zone.TimeZoneKeyName);
                let now = utc.as_ref().and_then(|utc| time_in(&zone, utc)).unwrap_or_default();
                (!id.is_empty()).then(|| {
                    let name = zone_name(&id).unwrap_or_else(|| id.clone());
                    (zone.Bias, TimeZone { id, name, now })
                })
            })
            .collect();
        // West to east as Windows lists them: the bias is the minutes added to local time for UTC.
        zones.sort_by(|(west, first), (east, second)| east.cmp(west).then_with(|| first.name.cmp(&second.name)));
        zones.into_iter().map(|(_, zone)| zone).collect()
    }

    /// The line the helper reads every two seconds: Wi-Fi with its TUN interface, then the clock's zone.
    fn frame_line(alias: Option<&str>, zone: Option<&str>) -> String {
        let field = |text: &str, limit: usize| {
            !text.is_empty() && text.len() <= limit && !text.contains(['\t', '\n', '\r', '\0'])
        };
        let zone = zone.filter(|zone| field(zone, 127)).unwrap_or_default();
        match alias.filter(|alias| field(alias, 255)) {
            Some(alias) => format!("1\t{alias}\t{zone}\n"),
            None => format!("0\t\t{zone}\n"),
        }
    }
    async fn tun_alias() -> Option<String> {
        if !Config::verge().await.data_arc().enable_tun_mode.unwrap_or(false) {
            return None;
        }
        let alias = Config::runtime()
            .await
            .data_arc()
            .config
            .as_ref()
            .and_then(|config| config.get("tun"))
            .filter(|tun| tun.get("enable").and_then(serde_yaml_ng::Value::as_bool) == Some(true))
            .and_then(|tun| tun.get("device"))
            .and_then(serde_yaml_ng::Value::as_str)
            .map(str::to_owned)?;
        let alive = CoreManager::global().get_running_sidecar_pid().is_some()
            || crate::core::service::owned_core_is_running().await;
        alive.then_some(alias)
    }
    async fn frame() -> String {
        let (wifi, zone) = {
            let wanted = WANTED.lock();
            (wanted.wifi, wanted.clock.clone())
        };
        // A slow TUN check leaves the Wi-Fi glyph for this frame and never blinks the clock.
        let alias = if wifi {
            timeout(Duration::from_secs(1), tun_alias()).await.ok().flatten()
        } else {
            None
        };
        frame_line(alias.as_deref(), zone.as_deref())
    }

    /// Turns the Wi-Fi glyph on or off. A failure leaves its reason in the status, which the
    /// settings show in the person's language.
    pub async fn set_enabled(enabled: bool) -> Result<()> {
        let previous = {
            let mut wanted = WANTED.lock();
            wanted.wifi_failure = None;
            std::mem::replace(&mut wanted.wifi, enabled)
        };
        reconcile().await.inspect_err(|error| {
            failed(error);
            let failure = STATUS.lock().state.clone();
            let mut wanted = WANTED.lock();
            wanted.wifi = previous;
            wanted.wifi_failure = Some(failure);
        })
    }

    /// Shows the taskbar clock in `zone`, a Windows time zone key, or stops with `None`.
    pub async fn set_clock(zone: Option<String>) -> Result<()> {
        if let Some(zone) = zone.as_deref()
            && !zones().any(|known| wide(&known.TimeZoneKeyName) == zone)
        {
            WANTED.lock().clock_failure = Some("zone_unknown".into());
            bail!("Windows does not know the time zone {zone}");
        }
        let previous = {
            let mut wanted = WANTED.lock();
            wanted.clock_failure = None;
            std::mem::replace(&mut wanted.clock, zone)
        };
        reconcile().await.inspect_err(|error| {
            failed(error);
            let failure = STATUS.lock().clock.clone();
            let mut wanted = WANTED.lock();
            wanted.clock = previous;
            wanted.clock_failure = Some(failure);
        })
    }

    /// Settings read at startup: a failure stays in the status while the settings stay on.
    pub async fn start(wifi: bool, clock: Option<String>) -> Result<()> {
        if !supported() {
            return Ok(());
        }
        {
            let mut wanted = WANTED.lock();
            wanted.wifi = wifi;
            wanted.clock = clock;
        }
        reconcile().await.inspect_err(failed)
    }

    /// Runs the helper while either feature is on; what each feature wants travels in its frames.
    #[expect(
        clippy::significant_drop_tightening,
        reason = "The worker lock keeps a start or a stop whole until the new worker is stored"
    )]
    async fn reconcile() -> Result<()> {
        let mut worker = WORKER.lock().await;
        let wanted = {
            let wanted = WANTED.lock();
            wanted.wifi || wanted.clock.is_some()
        };
        if wanted && worker.as_ref().is_some_and(|worker| !worker.task.is_finished()) {
            return Ok(());
        }
        if let Some(mut previous) = worker.take() {
            let _ = previous.stop.send(());
            if timeout(Duration::from_secs(4), &mut previous.task).await.is_err() {
                previous.task.abort();
                let _ = previous.task.await;
            }
            logging!(info, Type::System, "Taskbar module: helper stopped");
        }
        state("disabled");
        if !wanted {
            return Ok(());
        }
        logging!(info, Type::System, "Taskbar module: starting the helper");
        anyhow::ensure!(supported(), "The taskbar module needs Windows 11");
        let executable = tokio::task::spawn_blocking(prepare_helper)
            .await?
            .inspect_err(|_| state("module_missing"))?;
        let mut child = Command::new(executable)
            .arg("--owner")
            .arg(std::process::id().to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .kill_on_drop(true)
            .spawn()
            .inspect_err(|_| state("helper_stopped"))
            .context("Could not start the network icon helper")?;
        let mut input = child.stdin.take().context("Missing module input")?;
        let mut output = BufReader::new(child.stdout.take().context("Missing module output")?).lines();
        let Ok(Ok(Some(initial))) = timeout(Duration::from_secs(3), output.next_line()).await else {
            state("helper_stopped");
            bail!("The network icon helper did not answer");
        };
        let initial = read_line(&initial).inspect_err(|_| state("module_error"))?;
        if initial.state != "waiting_tun" {
            let detail = format!(
                "The network icon helper stopped: {} (code {})",
                initial.state, initial.error
            );
            *STATUS.lock() = initial;
            bail!(detail);
        }
        *STATUS.lock() = initial;
        let (stop, mut stopping) = oneshot::channel();
        let task = tokio::spawn(async move {
            let mut timer = interval(Duration::from_secs(2));
            loop {
                tokio::select! {
                    _ = &mut stopping => break,
                    line = output.next_line() => {
                        match line {
                            Ok(Some(line)) => match read_line(&line) {
                                Ok(status) => *STATUS.lock() = status,
                                Err(_) => { state("module_error"); break; }
                            },
                            _ => {
                                logging!(warn, Type::System, "Taskbar module: the helper stopped by itself");
                                state("helper_stopped");
                                break;
                            }
                        }
                    }
                    _ = timer.tick() => {
                        let message = frame().await;
                        if !matches!(timeout(Duration::from_secs(1), input.write_all(message.as_bytes())).await, Ok(Ok(()))) {
                            state("helper_stopped"); break;
                        }
                    }
                }
            }
            // EOF asks the helper to clear the lease and restore the stock glyph and clock.
            drop(input);
            if timeout(Duration::from_secs(3), child.wait()).await.is_err() {
                let _ = child.kill().await;
            }
        });
        *worker = Some(Worker { stop, task });
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::{cache_name, frame_line, read_line, time_zones, valid_module_name};

        #[test]
        fn network_icon_reads_helper_lines_with_and_without_details() {
            let status = read_line(r#"{"state":"waiting_tun","error":0,"clock":"active"}"#);
            assert!(status.is_ok_and(|status| status.state == "waiting_tun" && status.clock == "active"));
            let status = read_line(
                r#"{"state":"layout_unsupported","error":5,"clock":"format_unsupported","clock_detail":"time Text \"\"","icon_detail":"U+E839 in Inlines"}"#,
            );
            assert!(status.is_ok_and(|status| status.clock == "format_unsupported" && status.error == 5));
            assert!(read_line("not json").is_err());
        }

        #[test]
        fn network_icon_manifest_only_accepts_bundled_module_basenames() {
            assert!(valid_module_name("abysse-network-icon-0123456789abcdef.dll"));
            for name in [
                "../abysse-network-icon-0123456789abcdef.dll",
                "C:\\foreign.dll",
                "abysse-network-icon-evil.dll",
                "abysse-network-icon-0123456789abcdef.dll:stream",
            ] {
                assert!(!valid_module_name(name));
            }
        }

        #[test]
        fn network_icon_cache_name_is_the_one_the_build_script_writes() {
            // SHA-256 of "abc" begins ba7816bf8f01cfea: the first 16 hex digits Node writes.
            assert_eq!(cache_name(b"abc"), "abysse-network-icon-ba7816bf8f01cfea.dll");
            assert!(valid_module_name(&cache_name(b"abc")));
        }

        #[test]
        fn network_icon_frames_carry_the_tun_interface_and_the_clock_zone() {
            let paris = Some("Romance Standard Time");
            assert_eq!(frame_line(Some("Abysse"), paris), "1\tAbysse\tRomance Standard Time\n");
            assert_eq!(frame_line(Some("Abysse"), None), "1\tAbysse\t\n");
            assert_eq!(frame_line(None, paris), "0\t\tRomance Standard Time\n");
            assert_eq!(frame_line(None, None), "0\t\t\n");
            // Nothing that could split a frame reaches the helper.
            assert_eq!(frame_line(Some("A\tbysse"), Some("Romance\nStandard Time")), "0\t\t\n");
            assert_eq!(frame_line(Some(&"a".repeat(256)), Some(&"z".repeat(128))), "0\t\t\n");
        }

        #[test]
        fn network_icon_lists_windows_time_zones_with_names_and_their_time() {
            let zones = time_zones();
            let paris = zones.iter().find(|zone| zone.id == "Romance Standard Time");
            assert!(paris.is_some_and(|zone| zone.name.contains("01:00") && !zone.now.is_empty()));
            let west = zones.iter().position(|zone| zone.id == "Pacific Standard Time");
            let east = zones.iter().position(|zone| zone.id == "Tokyo Standard Time");
            assert!(west.is_some() && east.is_some() && west < east);
        }
    }
}

pub(crate) fn status() -> Status {
    #[cfg(target_os = "windows")]
    {
        platform::status()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Status {
            state: "unsupported".into(),
            error: 0,
            clock: "unsupported".into(),
        }
    }
}

#[cfg_attr(
    not(target_os = "windows"),
    allow(
        clippy::missing_const_for_fn,
        reason = "Same signature as the Windows implementation"
    )
)]
pub(crate) fn time_zones() -> Vec<TimeZone> {
    #[cfg(target_os = "windows")]
    {
        platform::time_zones()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

#[cfg_attr(
    not(target_os = "windows"),
    expect(clippy::unused_async, reason = "Same async signature as the Windows implementation")
)]
pub(crate) async fn set_enabled(enabled: bool) -> anyhow::Result<()> {
    #[cfg(target_os = "windows")]
    {
        platform::set_enabled(enabled).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        anyhow::ensure!(!enabled, "The network icon module is only available on Windows 11");
        Ok(())
    }
}

#[cfg_attr(
    not(target_os = "windows"),
    expect(clippy::unused_async, reason = "Same async signature as the Windows implementation")
)]
pub(crate) async fn set_clock(zone: Option<String>) -> anyhow::Result<()> {
    #[cfg(target_os = "windows")]
    {
        platform::set_clock(zone).await
    }
    #[cfg(not(target_os = "windows"))]
    {
        anyhow::ensure!(zone.is_none(), "The taskbar clock is only available on Windows 11");
        Ok(())
    }
}

#[cfg_attr(
    not(target_os = "windows"),
    expect(clippy::unused_async, reason = "Same async signature as the Windows implementation")
)]
pub(crate) async fn initialize() -> anyhow::Result<()> {
    #[cfg(target_os = "windows")]
    {
        let _write = crate::config::Config::lock_config_write().await;
        let verge = crate::config::Config::verge().await.data_arc();
        platform::start(
            verge.abysse_physical_network_icon.unwrap_or(false),
            verge.taskbar_clock_zone(),
        )
        .await?;
    }
    Ok(())
}
