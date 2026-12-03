use crate::config::IVerge;
use std::collections::BTreeSet;

/// Variant order defines execution dependency order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Effect {
    ReleaseKillSwitch,
    RestartCore,
    ClashConfig,
    /// Returns TUN settings the kill switch held back to a running core; never starts one.
    ReleasedTun,
    Autostart,
    Language,
    SystemProxy,
    Hotkey,
    TrayMenu,
    TrayIcon,
    TrayTooltip,
    TrayClick,
    Lightweight,
    LogLevel,
    LogFile,
    NetworkIcon,
}

pub(super) type Effects = BTreeSet<Effect>;

macro_rules! select_field {
    ($effects:ident, $field:ident, TunMode) => {
        select_field!($effects, $field, Tun);
        if *$field == Some(false) { $effects.insert(Effect::ReleaseKillSwitch); }
    };
    ($effects:ident, $field:ident, KillSwitch) => {
        if *$field == Some(true) { select_field!($effects, $field, Tun); }
        if *$field == Some(false) { $effects.extend([Effect::ReleaseKillSwitch, Effect::ReleasedTun]); }
    };
    ($effects:ident, $field:ident, NoEffect) => { let _ = $field; };
    ($effects:ident, $field:ident, [$($effect:ident),*]) => {
        if $field.is_some() { $effects.extend([$(Effect::$effect),*]); }
    };
    ($effects:ident, $field:ident, Tun) => {
        select_field!($effects, $field, [ClashConfig, TrayMenu, TrayTooltip, TrayIcon]);
        #[cfg(target_os = "linux")]
        if *$field == Some(true) { $effects.insert(Effect::RestartCore); }
    };
}

macro_rules! verge_registry {
    ($( $(#[$cfg:meta])* $field:ident => $rule:tt; )*) => {
        pub(super) fn verge_effects(patch: &IVerge) -> Effects {
            // No rest pattern: even fields omitted by serde must be classified at compile time.
            let IVerge { $( $(#[$cfg])* $field, )* } = patch;
            let mut effects = Effects::new();
            $( $(#[$cfg])* { select_field!(effects, $field, $rule); } )*
            if effects.contains(&Effect::ClashConfig) {
                effects.remove(&Effect::ReleasedTun);
            }
            effects
        }
    };
}

verge_registry! {
    abysse_ui_version => NoEffect;
    abysse_autostart_initialized => NoEffect;
    abysse_service_setup_pending => NoEffect;
    abysse_kill_switch => KillSwitch;
    abysse_kill_switch_lan => [ClashConfig];
    abysse_physical_network_icon => [NetworkIcon];
    abysse_taskbar_clock => [NetworkIcon];
    abysse_taskbar_clock_zone => [NetworkIcon];
    abysse_theme_hue => NoEffect;
    abysse_theme_lightness => NoEffect;
    abysse_cosmic_enabled => NoEffect;
    abysse_cosmic_depth => NoEffect;
    abysse_globe_country => NoEffect;
    abysse_planet_style => NoEffect;
    abysse_network_lookup_on_connect => NoEffect;
    abysse_custom_cursor => NoEffect;
    abysse_simple_mode => NoEffect;
    abysse_style => NoEffect;
    abysse_scene_brightness => NoEffect;
    abysse_ping => Tun;
    abysse_ping_expected_status => NoEffect;
    abysse_deep_check => NoEffect;
    abysse_server_advanced => NoEffect;
    abysse_geodata_auto_update => NoEffect;
    abysse_geodata_interval_minutes => NoEffect;
    abysse_log_protection => [LogFile];
    abysse_hwid => NoEffect;
    abysse_subscription_proxy_only => Tun;
    abysse_subscription_route => Tun;
    abysse_subscription_auto_update => Tun;
    abysse_subscription_interval_hours => Tun;
    abysse_subscription_interval_minutes => Tun;
    app_log_level => [LogLevel];
    app_log_max_size => [LogFile];
    app_log_max_count => [LogFile];
    language => [Language, TrayMenu, TrayTooltip];
    theme_mode => NoEffect;
    tray_event => [TrayClick];
    env_type => NoEffect;
    start_page => NoEffect;
    startup_script => NoEffect;
    traffic_graph => NoEffect;
    enable_memory_usage => NoEffect;
    enable_group_icon => NoEffect;
    pause_render_traffic_stats_on_blur => NoEffect;
    common_tray_icon => [TrayIcon];
    #[cfg(target_os = "macos")]
    tray_icon => [TrayIcon];
    menu_icon => NoEffect;
    menu_order => NoEffect;
    proxy_group_tools_position => NoEffect;
    notice_position => NoEffect;
    collapse_navbar => NoEffect;
    sysproxy_tray_icon => [TrayIcon];
    tun_tray_icon => [TrayIcon];
    enable_tun_mode => TunMode;
    enable_auto_launch => [Autostart];
    enable_silent_start => NoEffect;
    // Under TUN the local port opens for a system proxy and closes again without one.
    enable_system_proxy => [ClashConfig, SystemProxy, TrayMenu, TrayTooltip, TrayIcon];
    abysse_local_port_open => [ClashConfig];
    abysse_local_port_password => [ClashConfig];
    abysse_reality_mlkem => [ClashConfig];
    abysse_main_switch => NoEffect;
    abysse_provider_settings => NoEffect;
    abysse_ru_browser => [ClashConfig];
    enable_proxy_guard => [SystemProxy];
    enable_bypass_check => NoEffect;
    enable_dns_settings => NoEffect;
    profile_dns_settings => NoEffect;
    use_default_bypass => [SystemProxy];
    system_proxy_bypass => [SystemProxy];
    proxy_guard_duration => [SystemProxy];
    proxy_auto_config => [SystemProxy];
    pac_file_content => [SystemProxy];
    proxy_host => NoEffect;
    theme_setting => NoEffect;
    web_ui_list => NoEffect;
    clash_core => NoEffect;
    hotkeys => [Hotkey, TrayMenu];
    enable_global_hotkey => NoEffect;
    home_cards => NoEffect;
    auto_close_connection => NoEffect;
    abysse_update_check => NoEffect;
    default_latency_test => NoEffect;
    default_latency_timeout => NoEffect;
    enable_auto_delay_detection => NoEffect;
    auto_delay_detection_interval_minutes => NoEffect;
    enable_builtin_enhanced => NoEffect;
    proxy_layout_column => NoEffect;
    test_list => NoEffect;
    auto_log_clean => NoEffect;
    enable_auto_backup_schedule => NoEffect;
    auto_backup_interval_hours => NoEffect;
    auto_backup_on_change => NoEffect;
    #[cfg(not(target_os = "windows"))]
    verge_redir_port => [RestartCore];
    #[cfg(not(target_os = "windows"))]
    verge_redir_enabled => [RestartCore];
    #[cfg(target_os = "linux")]
    verge_tproxy_port => [RestartCore];
    #[cfg(target_os = "linux")]
    verge_tproxy_enabled => [RestartCore];
    verge_mixed_port => [RestartCore];
    verge_socks_port => [RestartCore];
    verge_socks_enabled => [RestartCore];
    verge_port => [RestartCore];
    verge_http_enabled => [RestartCore];
    webdav_url => NoEffect;
    webdav_username => NoEffect;
    webdav_password => NoEffect;
    #[cfg(target_os = "macos")]
    enable_tray_speed => [TrayIcon];
    tray_proxy_groups_display_mode => [TrayMenu];
    tray_inline_outbound_modes => [TrayMenu];
    enable_auto_light_weight_mode => [Lightweight];
    auto_light_weight_minutes => NoEffect;
    enable_hover_jump_navigator => NoEffect;
    hover_jump_navigator_delay => NoEffect;
    enable_external_controller => NoEffect;
}

/// The password port takes over the number the system proxy port holds. On a reload the core
/// opens the new listener before it closes the global one, the bind fails and nothing listens;
/// a restart is the only order that works.
pub(super) fn password_port_replaces_open_port(committed: &IVerge, patch: &IVerge) -> bool {
    use crate::utils::local_port::{Mode, mode};
    let mut next = committed.clone();
    next.patch_config(patch);
    mode(committed) == Mode::Open && matches!(mode(&next), Mode::Password(_))
}

pub(super) fn clash_effects(patch: &serde_yaml_ng::Mapping) -> Effects {
    use clash_verge_logging::{Type, logging};
    let mut effects = Effects::new();
    for key in patch.keys() {
        effects.extend(match key.as_str() {
            Some("secret" | "external-controller") => &[Effect::RestartCore][..],
            Some("allow-lan") => &[Effect::ClashConfig][..],
            Some("mode") => &[Effect::ClashConfig, Effect::TrayMenu, Effect::TrayIcon][..],
            _ => {
                logging!(
                    warn,
                    Type::Config,
                    "Unregistered Clash configuration key {key:?}; reloading configuration"
                );
                &[Effect::ClashConfig][..]
            }
        });
    }
    // These branches were exclusive: restart supersedes reload, and allow-lan precedes mode.
    if effects.contains(&Effect::RestartCore) {
        effects.retain(|effect| *effect == Effect::RestartCore);
    } else if patch.contains_key("allow-lan") {
        effects.retain(|effect| *effect == Effect::ClashConfig);
    }
    if patch.is_empty() {
        effects.insert(Effect::ClashConfig);
    }
    effects
}

#[cfg(test)]
mod tests {
    use super::*;

    fn verge_patch(mutate: impl FnOnce(&mut IVerge)) -> IVerge {
        let mut patch = IVerge::default();
        mutate(&mut patch);
        patch
    }

    #[test]
    fn representative_verge_patches_map_to_frozen_effects() {
        assert_eq!(verge_effects(&IVerge::default()), Effects::new());

        let cases: [(IVerge, &[Effect]); 9] = [
            (
                verge_patch(|p| p.verge_mixed_port = Some(27899)),
                &[Effect::RestartCore],
            ),
            (
                verge_patch(|p| p.language = Some("zh".into())),
                &[Effect::TrayMenu, Effect::TrayTooltip, Effect::Language],
            ),
            (
                verge_patch(|p| p.hotkeys = Some(vec!["CmdOrCtrl+K".into()])),
                &[Effect::Hotkey, Effect::TrayMenu],
            ),
            (
                verge_patch(|p| p.enable_system_proxy = Some(true)),
                &[
                    Effect::ClashConfig,
                    Effect::SystemProxy,
                    Effect::TrayIcon,
                    Effect::TrayMenu,
                    Effect::TrayTooltip,
                ],
            ),
            (
                verge_patch(|p| p.system_proxy_bypass = Some("localhost".into())),
                &[Effect::SystemProxy],
            ),
            (
                verge_patch(|p| p.use_default_bypass = Some(false)),
                &[Effect::SystemProxy],
            ),
            (verge_patch(|p| p.proxy_host = Some("192.0.2.1".into())), &[]),
            (
                verge_patch(|p| p.tray_event = Some("show_main_window".into())),
                &[Effect::TrayClick],
            ),
            (verge_patch(|p| p.theme_mode = Some("dark".into())), &[]),
        ];
        for (patch, expected) in cases {
            assert_eq!(
                verge_effects(&patch),
                expected.iter().copied().collect::<Effects>(),
                "patch mapping drifted for {expected:?}"
            );
        }

        let tun = verge_patch(|p| p.enable_tun_mode = Some(true));
        #[cfg(target_os = "linux")]
        assert_eq!(
            verge_effects(&tun),
            [
                Effect::RestartCore,
                Effect::ClashConfig,
                Effect::TrayIcon,
                Effect::TrayMenu,
                Effect::TrayTooltip,
            ]
            .into_iter()
            .collect::<Effects>()
        );
        #[cfg(not(target_os = "linux"))]
        assert_eq!(
            verge_effects(&tun),
            [
                Effect::ClashConfig,
                Effect::TrayIcon,
                Effect::TrayMenu,
                Effect::TrayTooltip,
            ]
            .into_iter()
            .collect::<Effects>()
        );
    }

    // With the system proxy turned off, nothing used to listen on the password port.
    #[test]
    fn only_the_password_port_taking_over_the_open_one_needs_a_restart() {
        let saved = |system_proxy: bool, open: bool| IVerge {
            enable_system_proxy: Some(system_proxy),
            abysse_local_port_open: Some(open),
            abysse_local_port_password: Some("secret".into()),
            ..IVerge::default()
        };
        let proxy = |on: bool| verge_patch(|p| p.enable_system_proxy = Some(on));
        assert!(password_port_replaces_open_port(&saved(true, true), &proxy(false)));
        assert!(!password_port_replaces_open_port(&saved(true, false), &proxy(false)));
        assert!(!password_port_replaces_open_port(&saved(false, true), &proxy(true)));
        assert!(!password_port_replaces_open_port(
            &saved(false, true),
            &verge_patch(|p| p.abysse_local_port_password = Some("other".into()))
        ));
    }

    fn clash_mapping(pairs: &[(&str, &str)]) -> serde_yaml_ng::Mapping {
        let mut mapping = serde_yaml_ng::Mapping::new();
        for (key, value) in pairs {
            mapping.insert((*key).into(), (*value).into());
        }
        mapping
    }

    #[test]
    fn clash_keys_map_to_frozen_effects() {
        let cases: [(serde_yaml_ng::Mapping, &[Effect]); 7] = [
            (clash_mapping(&[]), &[Effect::ClashConfig]),
            (clash_mapping(&[("secret", "s")]), &[Effect::RestartCore]),
            (
                clash_mapping(&[("mode", "rule")]),
                &[Effect::ClashConfig, Effect::TrayIcon, Effect::TrayMenu],
            ),
            (clash_mapping(&[("allow-lan", "true")]), &[Effect::ClashConfig]),
            (clash_mapping(&[("not-a-known-key", "1")]), &[Effect::ClashConfig]),
            // Restart supersedes reload; allow-lan precedes mode.
            (
                clash_mapping(&[("secret", "s"), ("mode", "rule")]),
                &[Effect::RestartCore],
            ),
            (
                clash_mapping(&[("allow-lan", "true"), ("mode", "rule")]),
                &[Effect::ClashConfig],
            ),
        ];
        for (patch, expected) in cases {
            assert_eq!(
                clash_effects(&patch),
                expected.iter().copied().collect::<Effects>(),
                "clash mapping drifted for {expected:?}"
            );
        }
    }
}
#[cfg(test)]
mod kill_switch_tests {
    use super::*;

    #[test]
    fn disabling_kill_switch_does_not_need_a_running_core() {
        let flags = verge_effects(&IVerge { abysse_kill_switch: Some(false), ..IVerge::default() });
        assert!(!flags.contains(&Effect::ClashConfig) && !flags.contains(&Effect::RestartCore));
        // Strict route returns to a running core after the release, which stays first.
        assert_eq!(
            flags.iter().copied().collect::<Vec<_>>(),
            [Effect::ReleaseKillSwitch, Effect::ReleasedTun]
        );
        let flags = verge_effects(&IVerge { abysse_kill_switch: Some(true), ..IVerge::default() });
        assert!(flags.contains(&Effect::ClashConfig) && !flags.contains(&Effect::ReleasedTun));
        let flags = verge_effects(&IVerge {
            abysse_kill_switch: Some(false),
            enable_tun_mode: Some(false),
            ..IVerge::default()
        });
        assert!(flags.contains(&Effect::ClashConfig) && !flags.contains(&Effect::ReleasedTun));
        let flags = verge_effects(&IVerge { enable_tun_mode: Some(false), ..IVerge::default() });
        assert_eq!(flags.first(), Some(&Effect::ReleaseKillSwitch));
        assert!(flags.contains(&Effect::ClashConfig));
    }
}
