use std::time::Duration;

pub mod network {
    pub const DEFAULT_EXTERNAL_CONTROLLER: &str = "127.0.0.1:19097";

    pub mod ports {
        #[cfg(not(target_os = "windows"))]
        pub const DEFAULT_REDIR: u16 = 17895;
        #[cfg(target_os = "linux")]
        pub const DEFAULT_TPROXY: u16 = 17896;
        pub const DEFAULT_MIXED: u16 = if cfg!(feature = "abysse-alpha") { 17898 } else { 17897 };
        pub const DEFAULT_SOCKS: u16 = 17898;
        pub const DEFAULT_HTTP: u16 = 17899;
    }
}

pub mod timing {
    use super::Duration;

    pub const CONFIG_UPDATE_DEBOUNCE: Duration = Duration::from_millis(300);
    pub const STARTUP_ERROR_DELAY: Duration = Duration::from_secs(2);

    // How long a re-asked staging request is worth waiting for. One that already landed answers in
    // milliseconds; anything slower means the Service is still working, so ReplaceCore beats waiting.
    pub const STAGE_CONFIRM_TIMEOUT: Duration = Duration::from_secs(5);

    pub const RUNTIME_PROVIDER_SYNC_DELAY: Duration = Duration::from_secs(15);
    pub const RUNTIME_PROVIDER_SYNC_RETRY_DELAY: Duration = Duration::from_secs(15);
    // mihomo rewrites provider caches in place.
    pub const RUNTIME_PROVIDER_SETTLE: Duration = Duration::from_secs(2);

    // Windows 服务冷启动较慢,避免过早回退 sidecar。
    #[cfg(target_os = "windows")]
    pub const SERVICE_WAIT_MAX: Duration = Duration::from_millis(30000);
    #[cfg(target_os = "windows")]
    pub const SERVICE_WAIT_INTERVAL: Duration = Duration::from_millis(200);

    // 回退 sidecar 后继续等待服务就绪并尝试交接。
    #[cfg(target_os = "windows")]
    pub const SERVICE_HANDOFF_WINDOW: Duration = Duration::from_secs(120);
    #[cfg(target_os = "windows")]
    pub const SERVICE_HANDOFF_INTERVAL: Duration = Duration::from_secs(2);

    // 交接时等待 sidecar 释放 ext-controller 通道。
    #[cfg(target_os = "windows")]
    pub const SERVICE_START_RETRIES: usize = 5;
    #[cfg(target_os = "windows")]
    pub const SERVICE_START_RETRY_DELAY: Duration = Duration::from_millis(300);
}

pub mod files {
    pub const RUNTIME_CONFIG: &str = "abysse.yaml";
    pub const CHECK_CONFIG: &str = "abysse-check.yaml";
    pub const DNS_CONFIG: &str = "dns_config.yaml";
    pub const WINDOW_STATE: &str = "window_state_abysse_v2.json";
}

pub mod tun {
    pub const DEFAULT_STACK: &str = "mips";

    pub const DNS_HIJACK: &[&str] = &["any:53"];

    /// Windows: strict route keeps DNS queries from leaking out of the physical interfaces, and
    /// the core hijacks DNS there (its hijack mode needs strict route on Windows). macOS: hijack
    /// makes the core the system resolver for as long as it runs. Linux: Auto already hijacks
    /// with auto-route, and hijack's own rules need auto-redirect, which is off by default.
    pub const DEFAULT_STRICT_ROUTE: bool = cfg!(windows);
    pub const DEFAULT_DNS_MODE: &str = if cfg!(any(windows, target_os = "macos")) {
        "hijack"
    } else {
        ""
    };

    /// The saved clash config records here which forced move to the defaults it has had, so a
    /// later choice in the dialog stands. The core never sees this key.
    pub const DEFAULTS_KEY: &str = "abysse-tun-defaults";
    /// Raising it moves every saved TUN section to `DEFAULT_STACK` and a non-empty
    /// `DEFAULT_DNS_MODE` once more, whatever the user chose before.
    pub const DEFAULTS_GENERATION: u64 = 1;

    /// Saved dialog fields; `enable` belongs to the verge switch.
    pub const GUI_KEYS: &[&str] = &[
        "stack",
        "device",
        "auto-route",
        "route-exclude-address",
        #[cfg(target_os = "linux")]
        "auto-redirect",
        "auto-detect-interface",
        "dns-hijack",
        "dns-mode",
        "strict-route",
        "mtu",
    ];
}
