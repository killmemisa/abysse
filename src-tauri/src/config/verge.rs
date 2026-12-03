use crate::config::Config;
use crate::{
    config::{DEFAULT_PAC, deserialize_encrypted, serialize_encrypted},
    constants::network,
    utils::{dirs, help},
};
use anyhow::Result;
use clash_verge_logging::{Type, logging};
use log::LevelFilter;
use serde::{Deserialize, Serialize};
use smartstring::alias::String;

/// ### `verge.yaml` schema
#[derive(Default, Debug, Clone, Deserialize, Serialize, specta::Type)]
#[serde(default)]
pub struct IVerge {
    /// silent | error | warn | info | debug | trace
    #[specta(type = Option<std::string::String>)]
    pub app_log_level: Option<String>,

    /// Maximum app log size in KiB.
    pub app_log_max_size: Option<u64>,

    pub app_log_max_count: Option<usize>,
    #[specta(type = Option<std::string::String>)]
    pub language: Option<String>,

    /// `light` or `dark` or `system`
    #[specta(type = Option<std::string::String>)]
    pub theme_mode: Option<String>,
    pub abysse_ui_version: Option<u32>,
    pub abysse_autostart_initialized: Option<bool>,
    pub abysse_service_setup_pending: Option<bool>,

    #[specta(type = Option<std::string::String>)]
    pub tray_event: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub env_type: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub start_page: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub startup_script: Option<String>,

    pub traffic_graph: Option<bool>,

    /// show memory info (only for Clash Meta)
    pub enable_memory_usage: Option<bool>,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub enable_group_icon: Option<bool>,

    pub pause_render_traffic_stats_on_blur: Option<bool>,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub common_tray_icon: Option<bool>,

    #[cfg(target_os = "macos")]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub tray_icon: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub menu_icon: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<Vec<std::string::String>>)]
    pub menu_order: Option<Vec<String>>,

    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub proxy_group_tools_position: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub notice_position: Option<String>,

    pub collapse_navbar: Option<bool>,

    pub sysproxy_tray_icon: Option<bool>,

    pub tun_tray_icon: Option<bool>,

    pub enable_tun_mode: Option<bool>,
    pub abysse_kill_switch: Option<bool>,
    /// Missing means allowed: the kill switch keeps local network devices reachable.
    pub abysse_kill_switch_lan: Option<bool>,
    /// Experimental Windows 11 taskbar network glyph; disabled unless explicitly enabled.
    pub abysse_physical_network_icon: Option<bool>,
    /// Experimental Windows 11 taskbar clock in another time zone; disabled unless explicitly enabled.
    pub abysse_taskbar_clock: Option<bool>,
    /// The Windows time zone key (`TimeZoneKeyName`) the taskbar clock shows.
    #[specta(type = Option<std::string::String>)]
    pub abysse_taskbar_clock_zone: Option<String>,

    pub enable_auto_launch: Option<bool>,

    pub enable_silent_start: Option<bool>,

    pub enable_system_proxy: Option<bool>,

    pub enable_proxy_guard: Option<bool>,

    pub enable_bypass_check: Option<bool>,

    /// Initial DNS override preference for profiles without a saved setting.
    pub enable_dns_settings: Option<bool>,

    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    #[specta(type = std::collections::BTreeMap<std::string::String, super::dns::ProfileDnsSettings>)]
    pub profile_dns_settings: std::collections::BTreeMap<String, super::dns::ProfileDnsSettings>,

    pub use_default_bypass: Option<bool>,
    #[specta(type = Option<std::string::String>)]
    pub system_proxy_bypass: Option<String>,

    pub proxy_guard_duration: Option<u64>,

    pub proxy_auto_config: Option<bool>,
    #[specta(type = Option<std::string::String>)]
    pub pac_file_content: Option<String>,
    /// Not read: the system proxy and the copied terminal proxy name 127.0.0.1, the only address
    /// the core listens on for them.
    #[specta(type = Option<std::string::String>)]
    pub proxy_host: Option<String>,

    pub theme_setting: Option<IVergeTheme>,
    pub abysse_theme_hue: Option<f64>,
    pub abysse_theme_lightness: Option<f64>,
    pub abysse_cosmic_enabled: Option<bool>,
    pub abysse_cosmic_depth: Option<f64>,
    pub abysse_custom_cursor: Option<bool>,
    /// Hides the advanced places of the interface; what they set keeps working. A new installation
    /// starts with it on (the template); a settings file from before it has none, read as off.
    pub abysse_simple_mode: Option<bool>,
    /// The interface style: `standard` (also when unset) or `monochrome`, shown as Dreamcore. The
    /// `monochrome-light` of earlier versions reads as `monochrome`.
    #[specta(type = Option<std::string::String>)]
    pub abysse_style: Option<String>,
    /// How bright the light of the Dreamcore scene is, from 0.4 to 1 (also when unset). The
    /// interface itself is not dimmed.
    pub abysse_scene_brightness: Option<f64>,
    /// ISO 3166-1 alpha-2 country the globe draws the user in, or `auto` (also when unset) for the
    /// place of the user's own address.
    #[specta(type = Option<std::string::String>)]
    pub abysse_globe_country: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub abysse_planet_style: Option<String>,
    /// Ask the user's own address again each time the proxy starts; otherwise it is asked once,
    /// when the first subscription is added.
    pub abysse_network_lookup_on_connect: Option<bool>,

    #[specta(type = Option<Vec<std::string::String>>)]
    pub web_ui_list: Option<Vec<String>>,

    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub clash_core: Option<String>,

    /// format: {func},{key}
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<Vec<std::string::String>>)]
    pub hotkeys: Option<Vec<String>>,

    pub enable_global_hotkey: Option<bool>,

    #[specta(type = Option<crate::ipc::JsonValue>)]
    pub home_cards: Option<serde_json::Value>,

    pub auto_close_connection: Option<bool>,

    /// Abysse looks for its own updates by itself; on unless turned off. The switch it replaced,
    /// `auto_check_update`, was saved off everywhere.
    pub abysse_update_check: Option<bool>,

    pub abysse_ping: Option<bool>,
    pub abysse_ping_expected_status: Option<u16>,
    /// The server list offers the deep check of a node. Read only while
    /// `abysse_server_advanced` was never set, which took its place.
    pub abysse_deep_check: Option<bool>,
    /// Shows the advanced server tools: the deep check, the TLS fingerprint of a subscription and
    /// the settings of single servers. Hiding them leaves what they set in effect.
    pub abysse_server_advanced: Option<bool>,
    pub abysse_geodata_auto_update: Option<bool>,
    pub abysse_geodata_interval_minutes: Option<u64>,
    pub abysse_log_protection: Option<bool>,
    pub abysse_hwid: Option<bool>,
    /// The switch `abysse_subscription_route` replaced: cleared when the settings are read, see
    /// [`IVerge::name_subscription_route`].
    pub abysse_subscription_proxy_only: Option<bool>,
    /// `vpn_first`, `vpn_only` or `direct`: see [`SubscriptionRoute`].
    #[specta(type = Option<std::string::String>)]
    pub abysse_subscription_route: Option<String>,
    pub abysse_subscription_auto_update: Option<bool>,
    pub abysse_subscription_interval_hours: Option<u64>,
    /// Zero inherits the subscription/provider interval; the hours field is kept for older configs.
    pub abysse_subscription_interval_minutes: Option<u64>,

    #[specta(type = Option<std::string::String>)]
    pub default_latency_test: Option<String>,

    pub default_latency_timeout: Option<i16>,

    pub enable_auto_delay_detection: Option<bool>,

    /// 自动检测当前节点延迟的间隔（分钟）
    pub auto_delay_detection_interval_minutes: Option<u64>,

    pub enable_builtin_enhanced: Option<bool>,

    pub proxy_layout_column: Option<u8>,

    pub test_list: Option<Vec<IVergeTestItem>>,

    /// Not read: logs are bounded by size and count. Kept for settings files that still hold it.
    pub auto_log_clean: Option<i32>,

    pub enable_auto_backup_schedule: Option<bool>,

    /// Automatic backup interval in hours
    pub auto_backup_interval_hours: Option<u64>,

    pub auto_backup_on_change: Option<bool>,

    /// verge 的各种 port 用于覆盖 clash 的各种 port
    #[cfg(not(target_os = "windows"))]
    pub verge_redir_port: Option<u16>,

    #[cfg(not(target_os = "windows"))]
    pub verge_redir_enabled: Option<bool>,

    #[cfg(target_os = "linux")]
    pub verge_tproxy_port: Option<u16>,

    #[cfg(target_os = "linux")]
    pub verge_tproxy_enabled: Option<bool>,

    pub verge_mixed_port: Option<u16>,

    pub verge_socks_port: Option<u16>,

    pub verge_socks_enabled: Option<bool>,

    pub verge_port: Option<u16>,

    pub verge_http_enabled: Option<bool>,

    /// While TUN carries the traffic and no system proxy needs it, the local port stays closed
    /// unless this opens it, with a password and without UDP.
    pub abysse_local_port_open: Option<bool>,

    /// Reality nodes without their own choice offer the X25519MLKEM768 key exchange.
    pub abysse_reality_mlkem: Option<bool>,

    /// What the Home button turns on: `tun_mode` (the default) or `system_proxy`.
    #[specta(type = Option<std::string::String>)]
    pub abysse_main_switch: Option<String>,

    /// The active subscription may choose settings the person has not changed (on by default).
    pub abysse_provider_settings: Option<bool>,

    /// The browser the «Browser for Russian sites» module sends past the VPN, by its ID in
    /// `routing_modules::browsers`; Yandex Browser when unset.
    #[specta(type = Option<std::string::String>)]
    pub abysse_ru_browser: Option<String>,

    #[serde(
        serialize_with = "serialize_encrypted",
        deserialize_with = "deserialize_encrypted",
        skip_serializing_if = "Option::is_none",
        default
    )]
    #[specta(type = Option<std::string::String>)]
    pub abysse_local_port_password: Option<String>,

    #[serde(
        serialize_with = "serialize_encrypted",
        deserialize_with = "deserialize_encrypted",
        skip_serializing_if = "Option::is_none",
        default
    )]
    #[specta(type = Option<std::string::String>)]
    pub webdav_url: Option<String>,

    #[serde(
        serialize_with = "serialize_encrypted",
        deserialize_with = "deserialize_encrypted",
        skip_serializing_if = "Option::is_none",
        default
    )]
    #[specta(type = Option<std::string::String>)]
    pub webdav_username: Option<String>,

    #[serde(
        serialize_with = "serialize_encrypted",
        deserialize_with = "deserialize_encrypted",
        skip_serializing_if = "Option::is_none",
        default
    )]
    #[specta(type = Option<std::string::String>)]
    pub webdav_password: Option<String>,

    #[cfg(target_os = "macos")]
    pub enable_tray_speed: Option<bool>,

    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub tray_proxy_groups_display_mode: Option<String>,
    pub tray_inline_outbound_modes: Option<bool>,

    pub enable_auto_light_weight_mode: Option<bool>,

    /// 自动进入轻量模式的延迟（分钟）
    pub auto_light_weight_minutes: Option<u64>,

    pub enable_hover_jump_navigator: Option<bool>,

    /// 代理页面自动滚动延迟（毫秒）
    pub hover_jump_navigator_delay: Option<u64>,

    /// Not read: the core never opens its TCP controller; Abysse talks to it over the local socket.
    pub enable_external_controller: Option<bool>,
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, specta::Type)]
#[serde(default)]
pub struct IVergeTestItem {
    #[specta(type = Option<std::string::String>)]
    pub uid: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub name: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub icon: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub url: Option<String>,
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, specta::Type)]
#[serde(default)]
pub struct IVergeTheme {
    #[specta(type = Option<std::string::String>)]
    pub primary_color: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub secondary_color: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub primary_text: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub secondary_text: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub info_color: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub error_color: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub warning_color: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub success_color: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub font_family: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub css_injection: Option<String>,
}

/// How subscriptions and the providers inside them are fetched.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubscriptionRoute {
    /// Through the VPN; one direct attempt when that brings nothing.
    VpnFirst,
    /// Through the VPN only: a failure is reported and nothing is asked directly.
    VpnOnly,
    /// Past the VPN, the way each subscription is set to be fetched.
    Direct,
}

impl SubscriptionRoute {
    /// What every installation gets until its user chooses, existing ones included.
    pub const DEFAULT: Self = Self::VpnFirst;

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::VpnFirst => "vpn_first",
            Self::VpnOnly => "vpn_only",
            Self::Direct => "direct",
        }
    }

    fn saved(value: &str) -> Option<Self> {
        [Self::VpnFirst, Self::VpnOnly, Self::Direct]
            .into_iter()
            .find(|route| route.as_str() == value)
    }
}

impl IVerge {
    pub const VALID_CLASH_CORES: &'static [&'static str] = &["abysse-mihomo", "abysse-mihomo-alpha"];

    pub fn ru_browser(&self) -> &str {
        self.abysse_ru_browser
            .as_deref()
            .unwrap_or(super::routing_modules::browsers::DEFAULT_BROWSER)
    }

    /// The zone the taskbar clock shows, while the clock is turned on and a zone is chosen.
    pub fn taskbar_clock_zone(&self) -> Option<std::string::String> {
        self.abysse_taskbar_clock
            .unwrap_or(false)
            .then_some(self.abysse_taskbar_clock_zone.as_deref())
            .flatten()
            .filter(|zone| !zone.is_empty())
            .map(str::to_owned)
    }

    pub fn subscription_route(&self) -> SubscriptionRoute {
        self.abysse_subscription_route
            .as_deref()
            .and_then(SubscriptionRoute::saved)
            .unwrap_or(SubscriptionRoute::DEFAULT)
    }

    /// Writes the route in force into settings read from a file, whatever version saved them:
    /// the interface shows it and never has to know the default.
    ///
    /// The earlier «only through a proxy» switch moves to the default once, and so does the «VPN
    /// only» that 1.0.13 named from it: everyone is meant to be on the default. The switch is
    /// cleared, and choosing «VPN only» in the list no longer sets it, so that choice stays.
    pub fn name_subscription_route(&mut self) {
        if self.abysse_subscription_proxy_only.take() == Some(true)
            && matches!(
                self.abysse_subscription_route
                    .as_deref()
                    .and_then(SubscriptionRoute::saved),
                None | Some(SubscriptionRoute::VpnOnly)
            )
        {
            self.abysse_subscription_route = None;
        }
        self.abysse_subscription_route = Some(self.subscription_route().as_str().into());
    }

    pub async fn validate_and_fix_config() -> Result<()> {
        let config_path = dirs::verge_path()?;
        let mut config = match help::read_yaml::<Self>(&config_path).await {
            Ok(config) => config,
            Err(_) => Self::template(),
        };

        let mut needs_fix = false;

        if let Some(ref core) = config.clash_core {
            let core_str = core.trim();
            if core_str.is_empty() || !Self::VALID_CLASH_CORES.contains(&core_str) {
                logging!(
                    warn,
                    Type::Config,
                    "启动时发现无效的clash_core配置: '{}', 将自动修正为 'abysse-mihomo'",
                    core
                );
                config.clash_core = Some("abysse-mihomo".into());
                needs_fix = true;
            }
        } else {
            logging!(
                info,
                Type::Config,
                "启动时发现未配置clash_core, 将设置为默认值 'abysse-mihomo'"
            );
            config.clash_core = Some("abysse-mihomo".into());
            needs_fix = true;
        }

        if needs_fix {
            logging!(debug, Type::Config, "正在保存修正后的配置文件...");
            help::save_yaml(&config_path, &config, Some("# Abysse Config")).await?;
            logging!(info, Type::Config, "配置文件修正完成，需要重新加载配置");

            Self::reload_config_after_fix(config).await;
        } else {
            logging!(debug, Type::Config, "clash_core配置验证通过: {:?}", config.clash_core);
        }

        Ok(())
    }

    async fn reload_config_after_fix(updated_config: Self) {
        logging!(
            info,
            Type::Config,
            "内存配置已强制更新，新的clash_core: {:?}",
            &updated_config.clash_core
        );

        let config_draft = Config::verge().await;
        config_draft.edit_draft(|d| {
            *d = updated_config;
        });
        config_draft.apply();
    }

    pub fn get_valid_clash_core(&self) -> String {
        self.clash_core.clone().unwrap_or_else(|| "abysse-mihomo".into())
    }

    pub fn subscription_interval_minutes(&self) -> Option<u64> {
        self.abysse_subscription_interval_minutes
            .or_else(|| {
                self.abysse_subscription_interval_hours
                    .map(|hours| hours.clamp(1, 168) * 60)
            })
            .filter(|minutes| *minutes > 0)
            .map(|minutes| minutes.min(10080))
    }

    pub const fn geodata_interval_minutes(&self) -> u64 {
        match self.abysse_geodata_interval_minutes {
            Some(minutes @ (30 | 60 | 120 | 360 | 720 | 1440)) => minutes,
            _ => 1440,
        }
    }

    pub async fn new() -> Self {
        match dirs::verge_path() {
            Ok(path) => match help::read_yaml::<Self>(&path).await {
                Ok(mut config) => {
                    config.abysse_ping.get_or_insert(true);
                    config.name_subscription_route();
                    if config.abysse_ui_version.is_none() {
                        config.theme_mode = Some("dark".into());
                        config.abysse_ui_version = Some(2);
                        if let Err(err) = config.save_file().await {
                            logging!(warn, Type::Config, "failed to save Abysse UI preference: {err:#}");
                        }
                    }
                    if let Some(start_page) = config.start_page.clone()
                        && start_page == "/home"
                    {
                        config.start_page = Some(String::from("/"));
                    }
                    config
                }
                Err(err) => {
                    logging!(error, Type::Config, "failed to read verge config: {err:#}");
                    Self::template()
                }
            },
            Err(err) => {
                logging!(error, Type::Config, "failed to get verge config path: {err:#}");
                Self::template()
            }
        }
    }

    pub fn template() -> Self {
        Self {
            app_log_max_size: Some(128),
            app_log_max_count: Some(8),
            clash_core: Some("abysse-mihomo".into()),
            language: Some(clash_verge_i18n::system_language().into()),
            theme_mode: Some("dark".into()),
            abysse_ui_version: Some(2),
            #[cfg(not(target_os = "windows"))]
            env_type: Some("bash".into()),
            #[cfg(target_os = "windows")]
            env_type: Some("powershell".into()),
            start_page: Some("/".into()),
            traffic_graph: Some(true),
            enable_memory_usage: Some(true),
            enable_group_icon: Some(true),
            pause_render_traffic_stats_on_blur: Some(true),
            #[cfg(target_os = "macos")]
            tray_icon: Some("monochrome".into()),
            menu_icon: Some("monochrome".into()),
            notice_position: Some("top-right".into()),
            collapse_navbar: Some(false),
            common_tray_icon: Some(false),
            sysproxy_tray_icon: Some(false),
            tun_tray_icon: Some(false),
            enable_auto_launch: Some(!cfg!(feature = "abysse-alpha")),
            enable_silent_start: Some(false),
            enable_hover_jump_navigator: Some(true),
            hover_jump_navigator_delay: Some(280),
            enable_system_proxy: Some(false),
            proxy_auto_config: Some(false),
            pac_file_content: Some(DEFAULT_PAC.into()),
            proxy_host: Some("127.0.0.1".into()),
            #[cfg(not(target_os = "windows"))]
            verge_redir_port: Some(network::ports::DEFAULT_REDIR),
            #[cfg(not(target_os = "windows"))]
            verge_redir_enabled: Some(false),
            #[cfg(target_os = "linux")]
            verge_tproxy_port: Some(network::ports::DEFAULT_TPROXY),
            #[cfg(target_os = "linux")]
            verge_tproxy_enabled: Some(false),
            verge_mixed_port: Some(network::ports::DEFAULT_MIXED),
            verge_socks_port: Some(network::ports::DEFAULT_SOCKS),
            verge_socks_enabled: Some(false),
            verge_port: Some(network::ports::DEFAULT_HTTP),
            verge_http_enabled: Some(false),
            enable_proxy_guard: Some(false),
            enable_bypass_check: Some(true),
            use_default_bypass: Some(true),
            proxy_guard_duration: Some(30),
            auto_close_connection: Some(true),
            abysse_update_check: Some(true),
            abysse_ping: Some(true),
            abysse_ping_expected_status: Some(200),
            abysse_geodata_auto_update: Some(true),
            abysse_geodata_interval_minutes: Some(1440),
            abysse_log_protection: Some(true),
            abysse_hwid: Some(true),
            abysse_subscription_route: Some(SubscriptionRoute::DEFAULT.as_str().into()),
            abysse_kill_switch: Some(false),
            abysse_kill_switch_lan: Some(true),
            abysse_local_port_open: Some(false),
            abysse_reality_mlkem: Some(true),
            abysse_physical_network_icon: Some(false),
            abysse_taskbar_clock: Some(false),
            abysse_subscription_auto_update: Some(true),
            abysse_subscription_interval_minutes: Some(0),
            abysse_provider_settings: Some(true),
            abysse_simple_mode: Some(true),
            enable_builtin_enhanced: Some(true),
            enable_auto_backup_schedule: Some(false),
            auto_backup_interval_hours: Some(24),
            auto_backup_on_change: Some(true),
            webdav_url: None,
            webdav_username: None,
            webdav_password: None,
            #[cfg(target_os = "macos")]
            enable_tray_speed: Some(false),
            tray_proxy_groups_display_mode: Some("default".into()),
            tray_inline_outbound_modes: Some(false),
            enable_global_hotkey: Some(true),
            enable_auto_light_weight_mode: Some(false),
            auto_light_weight_minutes: Some(10),
            enable_dns_settings: Some(false),
            home_cards: None,
            enable_external_controller: Some(false),
            ..Self::default()
        }
    }

    pub async fn save_file(&self) -> Result<()> {
        help::save_yaml(&dirs::verge_path()?, &self, Some("# Abysse Config")).await
    }

    #[allow(clippy::cognitive_complexity)]
    pub fn patch_config(&mut self, patch: &Self) {
        macro_rules! patch {
            ($key: tt) => {
                if patch.$key.is_some() {
                    self.$key = patch.$key.clone();
                }
            };
        }

        patch!(app_log_level);
        patch!(app_log_max_size);
        patch!(app_log_max_count);

        patch!(language);
        patch!(theme_mode);
        patch!(tray_event);
        patch!(env_type);
        patch!(start_page);
        patch!(startup_script);
        patch!(traffic_graph);
        patch!(enable_memory_usage);
        patch!(enable_group_icon);
        patch!(pause_render_traffic_stats_on_blur);
        #[cfg(target_os = "macos")]
        patch!(tray_icon);
        patch!(menu_icon);
        patch!(menu_order);
        patch!(proxy_group_tools_position);
        patch!(notice_position);
        patch!(collapse_navbar);
        patch!(common_tray_icon);
        patch!(sysproxy_tray_icon);
        patch!(tun_tray_icon);

        patch!(enable_tun_mode);
        patch!(abysse_kill_switch);
        patch!(abysse_kill_switch_lan);
        patch!(abysse_physical_network_icon);
        patch!(abysse_taskbar_clock);
        patch!(abysse_taskbar_clock_zone);
        patch!(abysse_service_setup_pending);
        patch!(enable_auto_launch);
        patch!(enable_silent_start);
        patch!(enable_hover_jump_navigator);
        patch!(hover_jump_navigator_delay);
        #[cfg(not(target_os = "windows"))]
        patch!(verge_redir_port);
        #[cfg(not(target_os = "windows"))]
        patch!(verge_redir_enabled);
        #[cfg(target_os = "linux")]
        patch!(verge_tproxy_port);
        #[cfg(target_os = "linux")]
        patch!(verge_tproxy_enabled);
        patch!(verge_mixed_port);
        patch!(verge_socks_port);
        patch!(verge_socks_enabled);
        patch!(verge_port);
        patch!(verge_http_enabled);
        patch!(enable_system_proxy);
        patch!(enable_proxy_guard);
        patch!(enable_bypass_check);
        patch!(use_default_bypass);
        patch!(system_proxy_bypass);
        patch!(proxy_guard_duration);
        patch!(proxy_auto_config);
        patch!(pac_file_content);
        patch!(proxy_host);
        patch!(theme_setting);
        patch!(abysse_theme_hue);
        patch!(abysse_theme_lightness);
        patch!(abysse_cosmic_enabled);
        patch!(abysse_cosmic_depth);
        patch!(abysse_style);
        patch!(abysse_scene_brightness);
        patch!(abysse_globe_country);
        patch!(abysse_planet_style);
        patch!(abysse_network_lookup_on_connect);
        patch!(abysse_custom_cursor);
        patch!(abysse_simple_mode);
        patch!(web_ui_list);
        patch!(clash_core);
        patch!(hotkeys);
        patch!(enable_global_hotkey);

        patch!(auto_close_connection);
        patch!(abysse_update_check);
        patch!(abysse_ping);
        patch!(abysse_ping_expected_status);
        patch!(abysse_deep_check);
        patch!(abysse_server_advanced);
        patch!(abysse_geodata_auto_update);
        patch!(abysse_geodata_interval_minutes);
        patch!(abysse_log_protection);
        patch!(abysse_hwid);
        patch!(abysse_subscription_proxy_only);
        patch!(abysse_subscription_route);
        patch!(abysse_subscription_auto_update);
        patch!(abysse_subscription_interval_hours);
        patch!(abysse_subscription_interval_minutes);
        patch!(default_latency_test);
        patch!(default_latency_timeout);
        patch!(enable_auto_delay_detection);
        patch!(auto_delay_detection_interval_minutes);
        patch!(enable_builtin_enhanced);
        patch!(proxy_layout_column);
        patch!(test_list);
        patch!(auto_log_clean);
        patch!(enable_auto_backup_schedule);
        patch!(auto_backup_interval_hours);
        patch!(auto_backup_on_change);

        patch!(webdav_url);
        patch!(webdav_username);
        patch!(webdav_password);
        #[cfg(target_os = "macos")]
        patch!(enable_tray_speed);
        patch!(tray_proxy_groups_display_mode);
        patch!(tray_inline_outbound_modes);
        patch!(enable_auto_light_weight_mode);
        patch!(auto_light_weight_minutes);
        patch!(enable_dns_settings);
        patch!(home_cards);
        patch!(enable_external_controller);
        patch!(abysse_local_port_open);
        patch!(abysse_local_port_password);
        patch!(abysse_reality_mlkem);
        patch!(abysse_main_switch);
        patch!(abysse_provider_settings);
        patch!(abysse_ru_browser);
        // Opening the port without a saved password would leave it unusable; one is made once.
        if self.abysse_local_port_open == Some(true) && self.abysse_local_port_password.as_deref().is_none_or(str::is_empty) {
            self.abysse_local_port_password = Some(nanoid::nanoid!(24).into());
        }
    }

    pub fn get_log_level(&self) -> LevelFilter {
        if let Some(level) = self.app_log_level.as_ref() {
            match level.to_lowercase().as_str() {
                "silent" => LevelFilter::Off,
                "error" => LevelFilter::Error,
                "warn" => LevelFilter::Warn,
                "info" => LevelFilter::Info,
                "debug" => LevelFilter::Debug,
                "trace" => LevelFilter::Trace,
                _ => LevelFilter::Info,
            }
        } else {
            LevelFilter::Info
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{IVerge, SubscriptionRoute};

    #[test]
    fn reading_the_settings_moves_the_earlier_switch_to_the_default_once() -> anyhow::Result<()> {
        // What reading `verge.yaml` makes of it: the route in force, and the switch left behind.
        let read = |yaml: &str| {
            serde_yaml_ng::from_str::<IVerge>(yaml).map(|mut config| {
                config.name_subscription_route();
                (config.subscription_route(), config.abysse_subscription_proxy_only)
            })
        };
        let vpn_first = (SubscriptionRoute::VpnFirst, None);
        // Switched on before the routes existed, and the «VPN only» 1.0.13 named from it.
        assert_eq!(read("abysse_subscription_proxy_only: true")?, vpn_first);
        assert_eq!(
            read("abysse_subscription_proxy_only: true\nabysse_subscription_route: vpn_only")?,
            vpn_first
        );
        // «VPN only» chosen in the list after that, and the other routes, stay.
        assert_eq!(
            read("abysse_subscription_route: vpn_only")?,
            (SubscriptionRoute::VpnOnly, None)
        );
        for yaml in [
            "abysse_subscription_route: direct",
            "abysse_subscription_proxy_only: true\nabysse_subscription_route: direct",
        ] {
            assert_eq!(read(yaml)?, (SubscriptionRoute::Direct, None));
        }
        assert_eq!(read("abysse_subscription_proxy_only: false")?, vpn_first);
        assert_eq!(read("{}")?, vpn_first);
        assert_eq!(read("abysse_subscription_route: later")?, vpn_first);
        assert_eq!(IVerge::template().subscription_route(), SubscriptionRoute::DEFAULT);
        Ok(())
    }

    #[test]
    fn subscription_presets_preserve_legacy_hours_and_persist_provider_default() -> anyhow::Result<()> {
        assert_eq!(IVerge::template().subscription_interval_minutes(), None);
        let mut config: IVerge = serde_yaml_ng::from_str("abysse_subscription_interval_hours: 3")?;
        assert_eq!(config.subscription_interval_minutes(), Some(180));
        for minutes in [30, 60, 120, 360, 720, 1440, 0] {
            config.patch_config(&IVerge {
                abysse_subscription_interval_minutes: Some(minutes),
                ..IVerge::default()
            });
            config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
            assert_eq!(config.subscription_interval_minutes(), (minutes > 0).then_some(minutes));
        }
        Ok(())
    }

    #[test]
    fn log_protection_defaults_on_and_preserves_the_saved_choice() -> anyhow::Result<()> {
        assert_eq!(IVerge::template().abysse_log_protection, Some(true));
        let mut config: IVerge = serde_yaml_ng::from_str("{}")?;
        assert!(config.abysse_log_protection.unwrap_or(true));
        for enabled in [false, true] {
            config.patch_config(&IVerge {
                abysse_log_protection: Some(enabled),
                ..IVerge::default()
            });
            config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
            assert_eq!(config.abysse_log_protection, Some(enabled));
        }
        Ok(())
    }

    #[test]
    fn simple_mode_starts_on_only_in_a_new_settings_file() -> anyhow::Result<()> {
        // Only a new installation is written from the template; a file from an earlier version
        // keeps no field, which the interface reads as off.
        assert_eq!(IVerge::template().abysse_simple_mode, Some(true));
        let mut config: IVerge = serde_yaml_ng::from_str("abysse_ui_version: 2")?;
        assert_eq!(config.abysse_simple_mode, None);
        config.patch_config(&IVerge {
            abysse_simple_mode: Some(false),
            ..IVerge::default()
        });
        config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
        assert_eq!(config.abysse_simple_mode, Some(false));
        Ok(())
    }

    #[test]
    fn hwid_defaults_on_and_can_be_disabled_persistently() -> anyhow::Result<()> {
        assert_eq!(IVerge::template().abysse_hwid, Some(true));
        let mut config: IVerge = serde_yaml_ng::from_str("{}")?;
        assert!(config.abysse_hwid.unwrap_or(true));
        config.patch_config(&IVerge {
            abysse_hwid: Some(false),
            ..IVerge::default()
        });
        config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
        assert_eq!(config.abysse_hwid, Some(false));
        Ok(())
    }

    #[test]
    fn geodata_schedule_defaults_to_daily_and_preserves_the_saved_choice() -> anyhow::Result<()> {
        assert_eq!(IVerge::template().abysse_geodata_auto_update, Some(true));
        assert_eq!(IVerge::template().abysse_geodata_interval_minutes, Some(1440));
        let mut config: IVerge = serde_yaml_ng::from_str("abysse_geodata_update_on_start: false")?;
        assert!(config.abysse_geodata_auto_update.unwrap_or(true));
        assert_eq!(config.geodata_interval_minutes(), 1440);
        for enabled in [true, false] {
            config.patch_config(&IVerge {
                abysse_geodata_auto_update: Some(enabled),
                ..IVerge::default()
            });
            config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
            assert_eq!(config.abysse_geodata_auto_update, Some(enabled));
        }
        for minutes in [30, 60, 120, 360, 720, 1440, 0] {
            config.patch_config(&IVerge {
                abysse_geodata_interval_minutes: Some(minutes),
                ..IVerge::default()
            });
            config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
            assert_eq!(
                config.geodata_interval_minutes(),
                if minutes == 0 { 1440 } else { minutes }
            );
        }
        Ok(())
    }

    #[test]
    fn interrupted_service_setup_survives_a_config_round_trip() -> anyhow::Result<()> {
        let mut config = IVerge::default();
        for pending in [true, false] {
            config.patch_config(&IVerge {
                abysse_service_setup_pending: Some(pending),
                ..IVerge::default()
            });
            config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
            assert_eq!(config.abysse_service_setup_pending, Some(pending));
            assert_eq!(config.enable_tun_mode, None);
        }
        Ok(())
    }

    #[test]
    fn network_icon_defaults_off_and_preserves_the_explicit_choice() -> anyhow::Result<()> {
        let legacy: IVerge = serde_yaml_ng::from_str("{}")?;
        assert!(!legacy.abysse_physical_network_icon.unwrap_or(false));
        let mut config = IVerge::template();
        assert_eq!(config.abysse_physical_network_icon, Some(false));
        for enabled in [true, false] {
            config.patch_config(&IVerge { abysse_physical_network_icon: Some(enabled), ..IVerge::default() });
            config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
            assert_eq!(config.abysse_physical_network_icon, Some(enabled));
        }
        Ok(())
    }

    #[test]
    fn taskbar_clock_defaults_off_and_shows_a_zone_only_when_on() -> anyhow::Result<()> {
        let legacy: IVerge = serde_yaml_ng::from_str("{}")?;
        assert_eq!(legacy.taskbar_clock_zone(), None);
        let mut config = IVerge::template();
        assert_eq!(config.abysse_taskbar_clock, Some(false));
        let paris = "Romance Standard Time";
        config.patch_config(&IVerge {
            abysse_taskbar_clock_zone: Some(paris.into()),
            ..IVerge::default()
        });
        assert_eq!(config.taskbar_clock_zone(), None);
        config.patch_config(&IVerge {
            abysse_taskbar_clock: Some(true),
            ..IVerge::default()
        });
        config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
        assert_eq!(config.taskbar_clock_zone().as_deref(), Some(paris));
        config.patch_config(&IVerge {
            abysse_taskbar_clock: Some(false),
            ..IVerge::default()
        });
        assert_eq!(config.taskbar_clock_zone(), None);
        assert_eq!(config.abysse_taskbar_clock_zone.as_deref(), Some(paris));
        Ok(())
    }

    #[test]
    fn kill_switch_defaults_off_and_preserves_the_explicit_choice() -> anyhow::Result<()> {
        let legacy: IVerge = serde_yaml_ng::from_str("{}")?;
        assert!(!legacy.abysse_kill_switch.unwrap_or(false));
        let mut config = IVerge::template();
        assert_eq!(config.abysse_kill_switch, Some(false));
        for enabled in [true, false] {
            config.patch_config(&IVerge { abysse_kill_switch: Some(enabled), ..IVerge::default() });
            config = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&config)?)?;
            assert_eq!(config.abysse_kill_switch, Some(enabled));
        }
        Ok(())
    }
}
