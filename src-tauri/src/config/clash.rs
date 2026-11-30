use crate::constants::{network, tun as tun_const};
use crate::utils::dirs::{path_to_str, sidecar_ipc_path};
use crate::utils::{dirs, help};
use anyhow::Result;
use clash_verge_logging::{Type, logging};
use serde::{Deserialize, Serialize};
use serde_yaml_ng::{Mapping, Value};
use std::{
    borrow::Cow,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    str::FromStr as _,
};

/// The default of earlier versions. It is public, so a config that still holds it has no secret.
const LEGACY_DEFAULT_SECRET: &str = "set-your-secret";

/// Dashboard sites that earlier versions allowed by default, after the app's own origins.
const LEGACY_DASHBOARD_ORIGINS: [&str; 3] = [
    "https://yacd.metacubex.one",
    "https://metacubex.github.io",
    "https://board.zash.run.place",
];

#[derive(Default, Debug, Clone)]
pub struct IClashTemp(pub Mapping);

impl IClashTemp {
    pub async fn new() -> Self {
        let clash_path_result = dirs::clash_path();
        let map_result = if let Ok(path) = clash_path_result {
            help::read_mapping(&path).await
        } else {
            Err(anyhow::anyhow!("Failed to get clash path"))
        };

        match map_result {
            Ok(map) => {
                let (config, repaired) = Self::from_saved(map);
                // Saved at once: a secret kept only in memory would be generated anew on the next launch.
                if repaired && let Err(err) = config.save_config().await {
                    logging!(warn, Type::Config, "failed to save the repaired clash config: {err:#}");
                }
                config
            }
            Err(err) => {
                logging!(
                    error,
                    Type::Config,
                    "failed to load clash config, using template: {err:#}"
                );
                Self::template()
            }
        }
    }

    /// Completes a saved config. The flag reports a repair that the file does not hold yet.
    fn from_saved(mut map: Mapping) -> (Self, bool) {
        let weak_secret = match map.get("secret") {
            None | Some(Value::Null) => true,
            Some(Value::String(secret)) => secret.is_empty() || secret == LEGACY_DEFAULT_SECRET,
            Some(_) => false,
        };
        if weak_secret {
            map.insert("secret".into(), Self::generate_secret().into());
        }
        let legacy_origins = Self::drop_legacy_origins(&mut map);
        let tun_defaults = Self::adopt_tun_defaults(&mut map);
        let forced_tun = Self::force_tun_defaults(&mut map);

        let template_map = Self::template().0;
        for (key, value) in template_map.into_iter() {
            if !map.contains_key(&key) {
                map.insert(key, value);
            }
        }

        (
            Self(Self::guard(map)),
            weak_secret || legacy_origins || tun_defaults || forced_tun,
        )
    }

    /// Moves the saved TUN section to the current stack and DNS mode once per generation, even
    /// over a choice the user made before; a choice made after that stands.
    fn force_tun_defaults(config: &mut Mapping) -> bool {
        let moved = config
            .get(tun_const::DEFAULTS_KEY)
            .and_then(Value::as_u64)
            .is_some_and(|generation| generation >= tun_const::DEFAULTS_GENERATION);
        if moved {
            return false;
        }
        // Without a section, the template's is merged in on the defaults together with the key.
        let Some(Value::Mapping(tun)) = config.get_mut("tun") else {
            return false;
        };
        tun.insert("stack".into(), tun_const::DEFAULT_STACK.into());
        // An empty default leaves the DNS mode to the user.
        if !tun_const::DEFAULT_DNS_MODE.is_empty() {
            tun.insert("dns-mode".into(), tun_const::DEFAULT_DNS_MODE.into());
        }
        config.insert(tun_const::DEFAULTS_KEY.into(), tun_const::DEFAULTS_GENERATION.into());
        true
    }

    /// Windows: a TUN section the settings dialog never saved (the dialog always writes
    /// `dns-mode`) still holds the old defaults, and takes the new ones once. A section the user
    /// saved keeps the user's choice.
    #[cfg(target_os = "windows")]
    fn adopt_tun_defaults(config: &mut Mapping) -> bool {
        let Some(Value::Mapping(tun)) = config.get_mut("tun") else {
            return false;
        };
        if tun.contains_key("dns-mode") {
            return false;
        }
        tun.insert("strict-route".into(), tun_const::DEFAULT_STRICT_ROUTE.into());
        tun.insert("dns-mode".into(), tun_const::DEFAULT_DNS_MODE.into());
        true
    }

    #[cfg(not(target_os = "windows"))]
    fn adopt_tun_defaults(_config: &mut Mapping) -> bool {
        false
    }

    /// Removes the dashboard sites of the old default from a saved config. Only that exact list is
    /// replaced: the settings dialog saves the app's own origins last, so a list the user saved differs.
    fn drop_legacy_origins(config: &mut Mapping) -> bool {
        let mut legacy = Self::app_origins();
        legacy.extend(LEGACY_DASHBOARD_ORIGINS);
        let legacy = Value::from(legacy);
        match config
            .get_mut("external-controller-cors")
            .and_then(|cors| cors.get_mut("allow-origins"))
        {
            Some(origins) if *origins == legacy => {
                *origins = Self::app_origins().into();
                true
            }
            _ => false,
        }
    }

    fn app_origins() -> Vec<&'static str> {
        vec![
            "tauri://localhost",
            "http://tauri.localhost",
            // Only enable this in dev mode
            #[cfg(feature = "verge-dev")]
            "http://localhost:3000",
        ]
    }

    /// Falls back to the legacy default if the OS random source fails, so that the next load retries.
    fn generate_secret() -> String {
        let mut bytes = [0u8; 32];
        match getrandom::fill(&mut bytes) {
            Ok(()) => bytes.iter().map(|byte| format!("{byte:02x}")).collect(),
            Err(err) => {
                logging!(error, Type::Config, "failed to generate the controller secret: {err}");
                LEGACY_DEFAULT_SECRET.into()
            }
        }
    }

    pub fn template() -> Self {
        let mut map = Mapping::new();
        let mut tun_config = Mapping::new();
        let mut cors_map = Mapping::new();

        tun_config.insert("enable".into(), false.into());
        #[cfg(target_os = "windows")]
        tun_config.insert("device".into(), if cfg!(feature = "abysse-alpha") { "AbysseAlpha" } else { "Abysse" }.into());
        tun_config.insert("stack".into(), tun_const::DEFAULT_STACK.into());
        tun_config.insert("auto-route".into(), true.into());
        tun_config.insert("strict-route".into(), tun_const::DEFAULT_STRICT_ROUTE.into());
        tun_config.insert("auto-detect-interface".into(), true.into());
        tun_config.insert("dns-hijack".into(), tun_const::DNS_HIJACK.into());
        if !tun_const::DEFAULT_DNS_MODE.is_empty() {
            tun_config.insert("dns-mode".into(), tun_const::DEFAULT_DNS_MODE.into());
        }

        #[cfg(not(target_os = "windows"))]
        map.insert("redir-port".into(), network::ports::DEFAULT_REDIR.into());
        #[cfg(target_os = "linux")]
        map.insert("tproxy-port".into(), network::ports::DEFAULT_TPROXY.into());

        map.insert("mixed-port".into(), network::ports::DEFAULT_MIXED.into());
        map.insert("socks-port".into(), network::ports::DEFAULT_SOCKS.into());
        map.insert("port".into(), network::ports::DEFAULT_HTTP.into());
        map.insert("log-level".into(), "info".into());
        map.insert("allow-lan".into(), false.into());
        map.insert("ipv6".into(), false.into());
        map.insert("mode".into(), "rule".into());
        map.insert(
            "external-controller".into(),
            network::DEFAULT_EXTERNAL_CONTROLLER.into(),
        );
        #[cfg(unix)]
        map.insert(
            "external-controller-unix".into(),
            Self::guard_external_controller_ipc().into(),
        );
        #[cfg(windows)]
        map.insert(
            "external-controller-pipe".into(),
            Self::guard_external_controller_ipc().into(),
        );
        map.insert("tun".into(), tun_config.into());
        map.insert(tun_const::DEFAULTS_KEY.into(), tun_const::DEFAULTS_GENERATION.into());
        cors_map.insert("allow-private-network".into(), true.into());
        cors_map.insert("allow-origins".into(), Self::app_origins().into());
        map.insert("secret".into(), Self::generate_secret().into());
        map.insert("external-controller-cors".into(), cors_map.into());
        map.insert("unified-delay".into(), true.into());
        Self(map)
    }

    fn guard(mut config: Mapping) -> Mapping {
        #[cfg(not(target_os = "windows"))]
        let redir_port = Self::guard_redir_port(&config);
        #[cfg(target_os = "linux")]
        let tproxy_port = Self::guard_tproxy_port(&config);
        let mixed_port = Self::guard_mixed_port(&config);
        let socks_port = Self::guard_socks_port(&config);
        let port = Self::guard_port(&config);
        let ctrl = Self::guard_server_ctrl(&config);
        #[cfg(unix)]
        let external_controller_unix = Self::guard_external_controller_ipc();
        #[cfg(windows)]
        let external_controller_pipe = Self::guard_external_controller_ipc();

        #[cfg(not(target_os = "windows"))]
        config.insert("redir-port".into(), redir_port.into());
        #[cfg(target_os = "linux")]
        config.insert("tproxy-port".into(), tproxy_port.into());
        config.insert("mixed-port".into(), mixed_port.into());
        config.insert("socks-port".into(), socks_port.into());
        config.insert("port".into(), port.into());
        config.insert("external-controller".into(), ctrl.into());

        #[cfg(unix)]
        config.insert("external-controller-unix".into(), external_controller_unix.into());
        #[cfg(windows)]
        config.insert("external-controller-pipe".into(), external_controller_pipe.into());
        config
    }

    pub fn patch_config(&mut self, patch: &Mapping) {
        for (key, value) in patch.iter() {
            self.0.insert(key.to_owned(), value.to_owned());
        }
    }

    pub async fn save_config(&self) -> Result<()> {
        help::save_yaml(&dirs::clash_path()?, &self.0, Some("# Generated by Abysse")).await
    }

    pub fn get_mixed_port(&self) -> u16 {
        Self::guard_mixed_port(&self.0)
    }

    pub fn get_client_info(&self) -> ClashInfo {
        let config = &self.0;

        ClashInfo {
            mixed_port: Self::guard_mixed_port(config),
            socks_port: Self::guard_socks_port(config),
            port: Self::guard_port(config),
            server: Self::guard_client_ctrl(config),
            secret: config.get("secret").and_then(|value| match value {
                Value::String(val_str) => Some(val_str.clone()),
                Value::Bool(val_bool) => Some(val_bool.to_string()),
                Value::Number(val_num) => Some(val_num.to_string()),
                _ => None,
            }),
        }
    }

    /// 容错读取当前代理模式。
    ///
    /// 仅从已保存的 clash 配置 Mapping 中提取 `mode` 字段，不依赖 mihomo `/configs`
    /// 的严格 `BaseConfig` 反序列化，因此即使核心返回的字段与插件结构体不匹配也能取到。
    pub fn get_mode(&self) -> Option<String> {
        self.0.get("mode").and_then(|value| match value {
            Value::String(val_str) => Some(val_str.clone()),
            _ => None,
        })
    }
    #[cfg(not(target_os = "windows"))]
    fn guard_redir_port(config: &Mapping) -> u16 {
        let mut port = config
            .get("redir-port")
            .and_then(|value| match value {
                Value::String(val_str) => val_str.parse().ok(),
                Value::Number(val_num) => val_num.as_u64().map(|u| u as u16),
                _ => None,
            })
            .unwrap_or(17895);
        if port == 0 {
            port = 17895;
        }
        port
    }

    #[cfg(target_os = "linux")]
    fn guard_tproxy_port(config: &Mapping) -> u16 {
        let mut port = config
            .get("tproxy-port")
            .and_then(|value| match value {
                Value::String(val_str) => val_str.parse().ok(),
                Value::Number(val_num) => val_num.as_u64().map(|u| u as u16),
                _ => None,
            })
            .unwrap_or(network::ports::DEFAULT_TPROXY);
        if port == 0 {
            port = network::ports::DEFAULT_TPROXY;
        }
        port
    }

    fn guard_mixed_port(config: &Mapping) -> u16 {
        let raw_value = config.get("mixed-port");

        let mut port = raw_value
            .and_then(|value| match value {
                Value::String(val_str) => val_str.parse().ok(),
                Value::Number(val_num) => val_num.as_u64().map(|u| u as u16),
                _ => None,
            })
            .unwrap_or(network::ports::DEFAULT_MIXED);

        if port == 0 {
            port = network::ports::DEFAULT_MIXED;
        }

        port
    }

    fn guard_socks_port(config: &Mapping) -> u16 {
        let mut port = config
            .get("socks-port")
            .and_then(|value| match value {
                Value::String(val_str) => val_str.parse().ok(),
                Value::Number(val_num) => val_num.as_u64().map(|u| u as u16),
                _ => None,
            })
            .unwrap_or(17898);
        if port == 0 {
            port = 17898;
        }
        port
    }

    fn guard_port(config: &Mapping) -> u16 {
        let mut port = config
            .get("port")
            .and_then(|value| match value {
                Value::String(val_str) => val_str.parse().ok(),
                Value::Number(val_num) => val_num.as_u64().map(|u| u as u16),
                _ => None,
            })
            .unwrap_or(17899);
        if port == 0 {
            port = 17899;
        }
        port
    }

    pub(super) fn guard_server_ctrl(config: &Mapping) -> String {
        config
            .get("external-controller")
            .and_then(|value| match value.as_str() {
                Some(val_str) => {
                    let val_str = val_str.trim();

                    let val = match val_str.starts_with(':') {
                        true => Cow::Owned(format!("127.0.0.1{val_str}")),
                        false => Cow::Borrowed(val_str),
                    };

                    SocketAddr::from_str(&val).ok().map(|s| s.to_string())
                }
                None => None,
            })
            .unwrap_or_else(|| "127.0.0.1:19097".into())
    }

    fn guard_client_ctrl(config: &Mapping) -> String {
        let value = Self::guard_server_ctrl(config);
        match SocketAddr::from_str(value.as_str()) {
            Ok(mut socket) => {
                if socket.ip().is_unspecified() {
                    socket.set_ip(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1)));
                }
                socket.to_string()
            }
            Err(_) => "127.0.0.1:19097".into(),
        }
    }

    pub(crate) fn guard_external_controller_ipc() -> String {
        // 总是使用当前的 IPC 路径，确保配置文件与运行时路径一致
        sidecar_ipc_path()
            .ok()
            .and_then(|path| path_to_str(&path).ok().map(|s| s.into()))
            .unwrap_or_else(|| {
                logging!(error, Type::Config, "Failed to get IPC path");
                crate::constants::network::DEFAULT_EXTERNAL_CONTROLLER.into()
            })
    }
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
pub struct ClashInfo {
    /// clash core port
    pub mixed_port: u16,
    pub socks_port: u16,
    pub port: u16,
    /// same as `external-controller`
    pub server: String,
    /// clash secret
    pub secret: Option<String>,
}

#[test]
fn test_clash_info() {
    fn get_case<T: Into<Value>, D: Into<Value>>(mp: T, ec: D) -> ClashInfo {
        let mut map = Mapping::new();
        map.insert("mixed-port".into(), mp.into());
        map.insert("external-controller".into(), ec.into());

        IClashTemp(IClashTemp::guard(map)).get_client_info()
    }

    fn get_result<S: Into<String>>(port: u16, server: S) -> ClashInfo {
        ClashInfo {
            mixed_port: port,
            socks_port: 17898,
            port: 17899,
            server: server.into(),
            secret: None,
        }
    }

    assert_eq!(
        IClashTemp(IClashTemp::guard(Mapping::new())).get_client_info(),
        get_result(17897, "127.0.0.1:19097")
    );

    assert_eq!(get_case("", ""), get_result(17897, "127.0.0.1:19097"));

    assert_eq!(get_case(65537, ""), get_result(1, "127.0.0.1:19097"));

    assert_eq!(get_case(8888, "127.0.0.1:8888"), get_result(8888, "127.0.0.1:8888"));

    assert_eq!(get_case(8888, "   :98888 "), get_result(8888, "127.0.0.1:19097"));

    assert_eq!(get_case(8888, "0.0.0.0:8080  "), get_result(8888, "127.0.0.1:8080"));

    assert_eq!(get_case(8888, "0.0.0.0:8080"), get_result(8888, "127.0.0.1:8080"));

    assert_eq!(get_case(8888, "[::]:8080"), get_result(8888, "127.0.0.1:8080"));

    assert_eq!(get_case(8888, "192.168.1.1:8080"), get_result(8888, "192.168.1.1:8080"));

    assert_eq!(get_case(8888, "192.168.1.1:80800"), get_result(8888, "127.0.0.1:19097"));
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub struct IClashExternalControllerCors {
    pub allow_origins: Option<Vec<String>>,
    pub allow_private_network: Option<bool>,
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub struct IClash {
    pub mixed_port: Option<u16>,
    pub allow_lan: Option<bool>,
    pub log_level: Option<String>,
    pub ipv6: Option<bool>,
    pub mode: Option<String>,
    pub external_controller: Option<String>,
    pub secret: Option<String>,
    pub dns: Option<IClashDNS>,
    pub tun: Option<IClashTUN>,
    pub interface_name: Option<String>,
    pub external_controller_cors: Option<IClashExternalControllerCors>,
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub struct IClashTUN {
    pub enable: Option<bool>,
    pub stack: Option<String>,
    pub auto_route: Option<bool>,
    pub auto_detect_interface: Option<bool>,
    pub dns_hijack: Option<Vec<String>>,
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub struct IClashDNS {
    pub enable: Option<bool>,
    pub listen: Option<String>,
    pub default_nameserver: Option<Vec<String>>,
    pub enhanced_mode: Option<String>,
    pub fake_ip_range: Option<String>,
    pub fake_ip_range6: Option<String>,
    pub use_hosts: Option<bool>,
    pub fake_ip_filter: Option<Vec<String>>,
    pub nameserver: Option<Vec<String>>,
    pub fallback: Option<Vec<String>>,
    pub fallback_filter: Option<IClashFallbackFilter>,
    pub nameserver_policy: Option<Vec<String>>,
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub struct IClashFallbackFilter {
    pub geoip: Option<bool>,
    pub geoip_code: Option<String>,
    pub ipcidr: Option<Vec<String>>,
    pub domain: Option<Vec<String>>,
}

#[cfg(test)]
#[allow(clippy::expect_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    fn saved(yaml: &str) -> Mapping {
        serde_yaml_ng::from_str(yaml).expect("the synthetic config must parse")
    }

    fn with_origins(origins: &[&str]) -> Mapping {
        let mut cors = Mapping::new();
        cors.insert("allow-private-network".into(), false.into());
        cors.insert("allow-origins".into(), origins.to_vec().into());
        let mut config = saved("secret: my-own-secret");
        config.insert("external-controller-cors".into(), cors.into());
        config
    }

    fn secret(config: &IClashTemp) -> String {
        config.get_client_info().secret.unwrap_or_default()
    }

    fn origins(config: &IClashTemp) -> Vec<String> {
        config
            .0
            .get("external-controller-cors")
            .and_then(|cors| cors.get("allow-origins"))
            .and_then(Value::as_sequence)
            .map(|origins| origins.iter().filter_map(Value::as_str).map(Into::into).collect())
            .unwrap_or_default()
    }

    fn is_generated(secret: &str) -> bool {
        secret.len() == 64 && secret.bytes().all(|byte| byte.is_ascii_hexdigit())
    }

    #[test]
    fn a_new_config_gets_a_random_secret() {
        let (first, second) = (secret(&IClashTemp::template()), secret(&IClashTemp::template()));
        assert!(is_generated(&first));
        assert_ne!(first, second);
    }

    #[test]
    fn a_missing_empty_or_legacy_secret_is_replaced_once() {
        let weak = ["{}", "secret:", "secret: ''", "secret: set-your-secret"];
        let outcomes = weak.map(|yaml| {
            let (config, repaired) = IClashTemp::from_saved(saved(yaml));
            let (reloaded, repaired_again) = IClashTemp::from_saved(config.0.clone());
            (
                is_generated(&secret(&config)),
                repaired,
                repaired_again,
                secret(&reloaded) == secret(&config),
            )
        });
        // Generated, reported for saving, and left alone by the next load.
        assert_eq!(outcomes, [(true, true, false, true); 4], "{weak:?}");
    }

    #[test]
    fn a_secret_chosen_by_the_user_is_kept() {
        for (yaml, expected) in [("secret: my-own-secret", "my-own-secret"), ("secret: 123456", "123456")] {
            let (config, repaired) = IClashTemp::from_saved(saved(yaml));
            assert!(!repaired, "{yaml}");
            assert_eq!(secret(&config), expected);
        }
    }

    fn tun(config: &IClashTemp, key: &str) -> Option<Value> {
        config.0.get("tun").and_then(|tun| tun.get(key)).cloned()
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_tun_uses_strict_route_and_dns_hijack() {
        let fresh = IClashTemp::template();
        assert_eq!(tun(&fresh, "strict-route"), Some(true.into()));
        assert_eq!(tun(&fresh, "dns-mode"), Some("hijack".into()));
        // A section the dialog never saved also takes strict route, and keeps everything else.
        let (adopted, repaired) =
            IClashTemp::from_saved(saved("secret: mine\ntun: {enable: true, stack: gvisor, strict-route: false}"));
        assert!(repaired);
        assert_eq!(tun(&adopted, "strict-route"), Some(true.into()));
        assert_eq!(tun(&adopted, "dns-mode"), Some("hijack".into()));
        assert_eq!(tun(&adopted, "enable"), Some(true.into()));
        assert!(!IClashTemp::from_saved(adopted.0).1, "the next load changes nothing");
        // A saved section is moved to hijack once, but keeps the user's strict route.
        let (chosen, repaired) =
            IClashTemp::from_saved(saved("secret: mine\ntun: {strict-route: false, dns-mode: ''}"));
        assert!(repaired);
        assert_eq!(tun(&chosen, "strict-route"), Some(false.into()));
        assert_eq!(tun(&chosen, "dns-mode"), Some("hijack".into()));
    }

    #[test]
    fn saved_tun_sections_move_to_the_defaults_once_and_later_choices_stand() {
        let forced_dns_mode = |chosen: &str| {
            Value::from(if tun_const::DEFAULT_DNS_MODE.is_empty() {
                chosen
            } else {
                tun_const::DEFAULT_DNS_MODE
            })
        };
        for (stack, dns_mode) in [("gvisor", ""), ("system", "native"), ("mixed", "disabled")] {
            let yaml = format!("secret: mine\ntun: {{enable: true, stack: {stack}, dns-mode: '{dns_mode}'}}");
            let (moved, repaired) = IClashTemp::from_saved(saved(&yaml));
            assert!(repaired, "{yaml}");
            assert_eq!(tun(&moved, "stack"), Some("mips".into()));
            assert_eq!(tun(&moved, "dns-mode"), Some(forced_dns_mode(dns_mode)));
            assert_eq!(tun(&moved, "enable"), Some(true.into()));

            let mut later = moved.0.clone();
            let section = later
                .get_mut("tun")
                .and_then(Value::as_mapping_mut)
                .expect("the moved config keeps its TUN section");
            section.insert("stack".into(), stack.into());
            section.insert("dns-mode".into(), dns_mode.into());
            let (kept, repaired) = IClashTemp::from_saved(later);
            assert!(!repaired, "{yaml}");
            assert_eq!(tun(&kept, "stack"), Some(stack.into()));
            assert_eq!(tun(&kept, "dns-mode"), Some(dns_mode.into()));
        }

        let fresh = IClashTemp::template();
        assert_eq!(tun(&fresh, "stack"), Some("mips".into()));
        assert!(!IClashTemp::from_saved(fresh.0).1, "a new installation counts as moved");
    }

    #[test]
    fn a_new_config_allows_only_the_app_origins() {
        let allowed = origins(&IClashTemp::template());
        assert!(
            allowed.iter().any(|origin| origin == "http://tauri.localhost"),
            "{allowed:?}"
        );
        assert!(
            allowed.iter().all(|origin| !origin.starts_with("https://")),
            "{allowed:?}"
        );
    }

    #[test]
    fn the_dashboards_of_the_old_default_are_dropped() {
        let old_default = [
            "tauri://localhost",
            "http://tauri.localhost",
            #[cfg(feature = "verge-dev")]
            "http://localhost:3000",
            "https://yacd.metacubex.one",
            "https://metacubex.github.io",
            "https://board.zash.run.place",
        ];
        let (config, repaired) = IClashTemp::from_saved(with_origins(&old_default));
        assert_eq!(origins(&config), origins(&IClashTemp::template()));
        assert!(repaired);
        assert_eq!(
            config
                .0
                .get("external-controller-cors")
                .and_then(|cors| cors.get("allow-private-network")),
            Some(&Value::Bool(false))
        );
    }

    #[test]
    fn origins_saved_by_the_user_are_kept() {
        // The settings dialog saves the user's entries first and the app's own origins after them.
        let own = [
            "https://yacd.metacubex.one",
            "https://metacubex.github.io",
            "https://board.zash.run.place",
            "tauri://localhost",
            "http://tauri.localhost",
            "http://localhost:3000",
        ];
        let (config, repaired) = IClashTemp::from_saved(with_origins(&own));
        assert_eq!(origins(&config), own);
        assert!(!repaired);
    }
}
