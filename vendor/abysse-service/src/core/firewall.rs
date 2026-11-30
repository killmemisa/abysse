//! Windows Firewall entries for the cores this channel's service runs.

use anyhow::{Context as _, Result};
use std::path::Path;

/// Names the rule that admits the tunnel's own TCP to the approved copy of `core`.
pub fn core_tunnel_firewall_rule_name(core: &Path) -> Result<String> {
    let name = core.file_name().context("core path has no file name")?;
    Ok(format!(
        "{} core tunnel ({})",
        crate::SERVICE_DISPLAY_NAME,
        name.to_string_lossy()
    ))
}

fn netsh_path() -> Result<std::path::PathBuf> {
    use std::os::windows::ffi::OsStringExt as _;
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

    // The caller controls inherited environment variables, including SystemRoot and PATH.
    // Ask Windows instead. WOW64 may redirect this to its own system netsh, which also
    // supports advfirewall; no filesystem-redirection override is needed.
    let mut buffer = vec![0_u16; 260];
    loop {
        let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
        if length == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        if length < buffer.len() {
            return Ok(std::path::PathBuf::from(std::ffi::OsString::from_wide(&buffer[..length])).join("netsh.exe"));
        }
        buffer.resize(length, 0);
    }
}

/// Runs `netsh advfirewall firewall` with `arguments`, failing on a non-zero exit.
///
/// netsh prints localized text only, so callers can react to the status alone.
pub fn netsh_firewall(arguments: &[&str]) -> Result<()> {
    use std::os::windows::process::CommandExt as _;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let netsh = netsh_path().context("failed to locate the Windows system netsh")?;
    let output = std::process::Command::new(&netsh)
        .args(["advfirewall", "firewall"])
        .args(arguments)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .with_context(|| format!("failed to run {}", netsh.display()))?;
    if output.status.success() {
        return Ok(());
    }
    Err(anyhow::anyhow!(
        "netsh advfirewall firewall {} failed (status: {}): {} {}",
        arguments.join(" "),
        output.status,
        String::from_utf8_lossy(&output.stdout).trim(),
        String::from_utf8_lossy(&output.stderr).trim()
    ))
}

/// Looks again, for a while, at where the running core accepts the tunnel's TCP.
///
/// Called whenever the core may open the tunnel anew: after it starts and after a configuration is
/// staged for it. The tunnel's address comes from that configuration (the fake IP range of the
/// subscription or of the DNS settings), so no rule written at installation fits every tunnel.
pub(crate) fn watch_tunnel_listeners() {
    // Tests and a test or development service must leave the machine's firewall alone.
    #[cfg(not(any(test, feature = "development-channel", feature = "test")))]
    tunnel::watcher::wake();
}

#[cfg(any(test, not(any(feature = "development-channel", feature = "test"))))]
mod tunnel {
    use std::{collections::BTreeSet, net::IpAddr, path::Path};
    use windows_sys::Win32::NetworkManagement::IpHelper::IF_TYPE_PROP_VIRTUAL;

    /// The listening addresses that belong to a tunnel adapter.
    ///
    /// The system and mixed TUN stacks hand the tunnel's TCP to a socket bound to the tunnel's own
    /// address, and Windows filters that as inbound traffic of a public network. A socket bound to
    /// every address or to the address of a network card serves the local network instead: it must
    /// stay behind the rule for private networks, so only a virtual adapter's address qualifies.
    fn on_tunnel_adapters(listening: &[IpAddr], interfaces: &[(IpAddr, u64)]) -> BTreeSet<IpAddr> {
        listening
            .iter()
            .filter(|address| {
                interfaces
                    .iter()
                    // The interface type is the top 16 bits of its LUID.
                    .any(|(owned, luid)| owned == *address && luid >> 48 == u64::from(IF_TYPE_PROP_VIRTUAL))
            })
            .copied()
            .collect()
    }

    fn rule_arguments(name: &str, core: &Path, addresses: &BTreeSet<IpAddr>) -> Vec<String> {
        let local = addresses.iter().map(ToString::to_string).collect::<Vec<_>>().join(",");
        vec![
            "add".into(),
            "rule".into(),
            format!("name={name}"),
            "dir=in".into(),
            "action=allow".into(),
            "enable=yes".into(),
            "profile=any".into(),
            "protocol=TCP".into(),
            format!("localip={local}"),
            format!("program={}", core.display()),
        ]
    }

    #[cfg(not(test))]
    pub(super) mod watcher {
        use super::{on_tunnel_adapters, rule_arguments};
        use crate::core::firewall::{core_tunnel_firewall_rule_name, netsh_firewall};
        use anyhow::{Context as _, Result};
        use std::{
            collections::BTreeSet,
            net::{IpAddr, Ipv4Addr, Ipv6Addr},
            path::{Path, PathBuf},
            sync::{Arc, OnceLock},
            time::Duration,
        };
        use tokio::{sync::Notify, time::Instant};
        use tracing::{info, warn};
        use windows_sys::Win32::{
            Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR},
            NetworkManagement::IpHelper::{
                FreeMibTable, GetExtendedTcpTable, GetUnicastIpAddressTable, MIB_TCP6ROW_OWNER_PID,
                MIB_TCP6TABLE_OWNER_PID, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID, MIB_UNICASTIPADDRESS_ROW,
                MIB_UNICASTIPADDRESS_TABLE, TCP_TABLE_OWNER_PID_LISTENER,
            },
            Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC},
        };

        // The core opens the tunnel some time after it starts or is told to reload, and may open
        // it once more while it applies the configuration.
        const WINDOW: Duration = Duration::from_secs(60);
        const STEP: Duration = Duration::from_secs(1);

        pub(in crate::core::firewall) fn wake() {
            static WAKE: OnceLock<Arc<Notify>> = OnceLock::new();
            WAKE.get_or_init(|| {
                let wake = Arc::new(Notify::new());
                tokio::spawn(watch(Arc::clone(&wake)));
                wake
            })
            .notify_one();
        }

        async fn watch(wake: Arc<Notify>) {
            loop {
                wake.notified().await;
                let mut deadline = Instant::now() + WINDOW;
                let mut allowed = None;
                while Instant::now() < deadline {
                    // Neither step fails in passing: the next start or reload tries again.
                    match tunnel_listeners().await {
                        Ok(Some(found)) if !found.1.is_empty() && allowed.as_ref() != Some(&found) => {
                            let (core, addresses) = found.clone();
                            let added = match tokio::task::spawn_blocking(move || allow(&core, &addresses)).await {
                                Ok(added) => added,
                                Err(error) => Err(error.into()),
                            };
                            if let Err(error) = added {
                                warn!("Could not allow the tunnel's TCP to the core: {error:#}");
                                break;
                            }
                            info!("Allowed the tunnel's TCP to {:?} at {:?}", found.0, found.1);
                            allowed = Some(found);
                        }
                        Ok(_) => {}
                        Err(error) => {
                            warn!("Could not look for the core's tunnel listeners: {error:#}");
                            break;
                        }
                    }
                    tokio::select! {
                        () = wake.notified() => deadline = Instant::now() + WINDOW,
                        () = tokio::time::sleep(STEP) => {}
                    }
                }
            }
        }

        /// The running core's rule target and the tunnel addresses it listens on; `None` without a core.
        async fn tunnel_listeners() -> Result<Option<(PathBuf, BTreeSet<IpAddr>)>> {
            let running = crate::core::manager::CORE_MANAGER
                .lock()
                .await
                .running_core_config()
                .await;
            let Some((pid, config)) = running else {
                return Ok(None);
            };
            let Some(name) = Path::new(&config.core_config.core_path).file_name() else {
                return Ok(None);
            };
            // The path the installer names in its own rule for this core, so both rules match the
            // same program however the request spelled it.
            let core = crate::core::service_paths()?.core_dir().join(name);
            let addresses = tokio::task::spawn_blocking(move || -> Result<_> {
                let listening = listening(pid)?;
                if listening.is_empty() {
                    return Ok(BTreeSet::new());
                }
                Ok(on_tunnel_adapters(&listening, &interfaces()?))
            })
            .await??;
            Ok(Some((core, addresses)))
        }

        fn allow(core: &Path, addresses: &BTreeSet<IpAddr>) -> Result<()> {
            let name = core_tunnel_firewall_rule_name(core)?;
            let _ = netsh_firewall(&["delete", "rule", &format!("name={name}")]);
            let arguments = rule_arguments(&name, core, addresses);
            netsh_firewall(&arguments.iter().map(String::as_str).collect::<Vec<_>>())
        }

        /// The table of listening TCP sockets of one address family, as Windows lays it out.
        fn listener_table(family: u16) -> Result<Vec<u32>> {
            let mut table = Vec::<u32>::new();
            let mut size = 0;
            // Sockets can open between the call that reports the size and the one that fills it.
            for _ in 0..4 {
                let code = unsafe {
                    GetExtendedTcpTable(
                        table.as_mut_ptr().cast(),
                        &mut size,
                        0,
                        u32::from(family),
                        TCP_TABLE_OWNER_PID_LISTENER,
                        0,
                    )
                };
                match code {
                    NO_ERROR => return Ok(table),
                    ERROR_INSUFFICIENT_BUFFER => table.resize((size as usize).div_ceil(size_of::<u32>()), 0),
                    code => {
                        return Err(std::io::Error::from_raw_os_error(code as i32))
                            .context("cannot list the listening TCP sockets");
                    }
                }
            }
            anyhow::bail!("the list of listening TCP sockets kept growing")
        }

        /// The rows of a table that starts with their count, when the buffer really holds them all.
        fn rows<Row>(table: &[u32], first: usize) -> &[Row] {
            let Some(&count) = table.first() else { return &[] };
            if align_of::<Row>() > align_of::<u32>()
                || !first.is_multiple_of(align_of::<Row>())
                || first + count as usize * size_of::<Row>() > size_of_val(table)
            {
                return &[];
            }
            // SAFETY: the checks above keep all `count` rows inside the buffer and aligned in it.
            unsafe { std::slice::from_raw_parts(table.as_ptr().cast::<u8>().add(first).cast(), count as usize) }
        }

        fn listening(pid: u32) -> Result<Vec<IpAddr>> {
            let v4 = listener_table(AF_INET)?;
            let v6 = listener_table(AF_INET6)?;
            let v4 = rows::<MIB_TCPROW_OWNER_PID>(&v4, std::mem::offset_of!(MIB_TCPTABLE_OWNER_PID, table))
                .iter()
                .filter(|row| row.dwOwningPid == pid)
                .map(|row| IpAddr::V4(Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes())));
            let v6 = rows::<MIB_TCP6ROW_OWNER_PID>(&v6, std::mem::offset_of!(MIB_TCP6TABLE_OWNER_PID, table))
                .iter()
                .filter(|row| row.dwOwningPid == pid)
                .map(|row| IpAddr::V6(Ipv6Addr::from(row.ucLocalAddr)));
            Ok(v4.chain(v6).collect())
        }

        /// Every address assigned on this computer, with the LUID of its interface.
        fn interfaces() -> Result<Vec<(IpAddr, u64)>> {
            struct Table(*mut MIB_UNICASTIPADDRESS_TABLE);
            impl Drop for Table {
                fn drop(&mut self) {
                    unsafe { FreeMibTable(self.0.cast()) };
                }
            }
            let mut table = std::ptr::null_mut();
            let code = unsafe { GetUnicastIpAddressTable(AF_UNSPEC, &mut table) };
            if code != NO_ERROR || table.is_null() {
                return Err(std::io::Error::from_raw_os_error(code as i32))
                    .context("cannot list the interface addresses");
            }
            let table = Table(table);
            // SAFETY: Windows allocated the table with `NumEntries` rows; it lives until the drop.
            let rows = unsafe {
                std::slice::from_raw_parts(
                    std::ptr::addr_of!((*table.0).Table).cast::<MIB_UNICASTIPADDRESS_ROW>(),
                    (*table.0).NumEntries as usize,
                )
            };
            Ok(rows
                .iter()
                .filter_map(|row| {
                    // SAFETY: the family names which member of the address union is set.
                    let address = match unsafe { row.Address.si_family } {
                        AF_INET => IpAddr::V4(Ipv4Addr::from(
                            unsafe { row.Address.Ipv4.sin_addr.S_un.S_addr }.to_ne_bytes(),
                        )),
                        AF_INET6 => IpAddr::V6(Ipv6Addr::from(unsafe { row.Address.Ipv6.sin6_addr.u.Byte })),
                        _ => return None,
                    };
                    Some((address, unsafe { row.InterfaceLuid.Value }))
                })
                .collect())
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const fn luid(interface_type: u64) -> u64 {
            interface_type << 48 | 7 << 24
        }

        #[test]
        fn only_a_listener_on_a_tunnel_adapter_is_opened_to_every_network_profile() {
            let tunnel4: IpAddr = "28.0.0.1".parse().unwrap();
            let tunnel6: IpAddr = "fdfe:dcba:9876::1".parse().unwrap();
            let card: IpAddr = "192.168.1.20".parse().unwrap();
            let loopback: IpAddr = "127.0.0.1".parse().unwrap();
            let interfaces = [
                (tunnel4, luid(53)),
                (tunnel6, luid(53)),
                (card, luid(6)),
                (loopback, luid(24)),
            ];
            // The tunnel's sockets, the proxy port opened to the local network on every address
            // and on one card, and a hidden local listener.
            let listening = [
                tunnel4,
                tunnel6,
                "0.0.0.0".parse().unwrap(),
                "::".parse().unwrap(),
                card,
                loopback,
            ];
            let addresses = on_tunnel_adapters(&listening, &interfaces);
            assert_eq!(addresses, BTreeSet::from([tunnel4, tunnel6]));

            let rule = rule_arguments("rule", Path::new(r"C:\cores\core.exe"), &addresses);
            assert!(rule.contains(&"profile=any".to_owned()) && rule.contains(&"protocol=TCP".to_owned()));
            assert!(rule.contains(&"localip=28.0.0.1,fdfe:dcba:9876::1".to_owned()));
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn netsh_ignores_caller_system_root() -> anyhow::Result<()> {
        const EXPECTED: &str = "CVR_TEST_EXPECTED_NETSH";
        if let Some(expected) = std::env::var_os(EXPECTED) {
            assert_eq!(super::netsh_path()?, std::path::PathBuf::from(expected));
            return Ok(());
        }
        let status = std::process::Command::new(std::env::current_exe()?)
            .args(["--exact", "core::firewall::tests::netsh_ignores_caller_system_root"])
            .env(EXPECTED, super::netsh_path()?)
            .env("SystemRoot", std::env::temp_dir().join("caller controlled (windows)"))
            .status()?;
        assert!(status.success());
        Ok(())
    }
}
