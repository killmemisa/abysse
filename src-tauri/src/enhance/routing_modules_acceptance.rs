#![allow(clippy::expect_used, clippy::panic, reason = "fixture assertions")]

use std::path::Path;

use anyhow::Result;
use serde_yaml_ng::Mapping;

use super::{ChainItem, ConfigValues, ProfileItems, build_profile, routing::RouteStatus, routing::RoutingInventory};
use crate::config::routing_modules::{
    CustomModule, RouteAction, RoutingModule, RoutingSettings, TargetKind, catalog::BUILTINS, load_settings, save_settings,
};
use crate::utils::{help::read_mapping, subscription_proxy::GROUP};

const SUBSCRIPTION: &str = r"
find-process-mode: off
proxies:
  - {name: LV, type: socks5, server: 192.0.2.10, port: 1080}
  - {name: DE, type: socks5, server: 192.0.2.20, port: 1080}
  - {name: US, type: socks5, server: 192.0.2.30, port: 1080}
proxy-groups:
  - {name: Manual, type: select, proxies: [LV, DE, US]}
rules:
  - MATCH,LV
";
const SCRIPT_RULE: &str = "DOMAIN,manual.test,LV";
const REFRESH_RULE: &str = "DOMAIN-SUFFIX,youtube.com,LV";

fn target(name: &str, target_kind: TargetKind) -> RouteAction {
    RouteAction::Target {
        name: name.into(),
        target_kind,
        provider: None,
    }
}

fn row<'a>(settings: &'a mut RoutingSettings, id: &str) -> &'a mut RoutingModule {
    settings.modules.iter_mut().find(|m| m.id == id).expect("module exists")
}

fn rules(config: &Mapping) -> Vec<&str> {
    config["rules"]
        .as_sequence()
        .expect("rules")
        .iter()
        .map(|r| r.as_str().expect("rule"))
        .collect()
}

fn assert_order(actual: &[&str], expected: &[&str]) {
    let mut tail = actual;
    for rule in expected {
        let index = tail
            .iter()
            .position(|item| item.eq_ignore_ascii_case(rule))
            .unwrap_or_else(|| panic!("missing or out of order: {rule} in {actual:?}"));
        tail = &tail[index + 1..];
    }
}

async fn assemble(
    home: &Path,
    uid: &str,
    source: &Path,
    strict_subscription: bool,
) -> Result<(Mapping, RoutingInventory)> {
    let settings = load_settings(home, uid).await?;
    let cfg = ConfigValues {
        clash_config: serde_yaml_ng::from_str("mode: rule")?,
        clash_core: Some("abysse-mihomo".into()),
        enable_tun: false,
        abysse_ping: true,
        subscription_interval: None,
        subscription_route: if strict_subscription {
            crate::config::SubscriptionRoute::VpnOnly
        } else {
            crate::config::SubscriptionRoute::Direct
        },
        enable_builtin: true,
        socks_enabled: false,
        http_enabled: false,
        enable_dns_settings: false,
        dns_override_confirmation: None,
        enable_external_controller: false,
        kill_switch: false,
        local_port: crate::utils::local_port::Mode::Open,
        reality_mlkem: true,
        ru_browser: crate::config::routing_modules::browsers::DEFAULT_BROWSER.into(),
        #[cfg(not(target_os = "windows"))]
        redir_enabled: false,
        #[cfg(target_os = "linux")]
        tproxy_enabled: false,
    };
    let profile = ProfileItems {
        config: read_mapping(source).await?,
        script_item: ChainItem::to_script(
            "fixture-script",
            format!("function main(c) {{ c.rules.unshift('{SCRIPT_RULE}'); return c; }}"),
        ),
        ..ProfileItems::default()
    };
    let (runtime, inventory) = build_profile(uid, cfg, profile, &settings, false).await?;
    Ok((runtime.config.expect("enhanced config"), inventory))
}

#[tokio::test]
async fn assignments_survive_reload_refresh_and_switch_and_reset_individually() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = temp.path();
    let source = home.join("subscription.yaml");
    tokio::fs::write(&source, SUBSCRIPTION).await?;
    let defaults = load_settings(home, "profile-a").await?;
    assert_eq!(defaults.modules.len(), BUILTINS.len());
    let default_route = |id: &str| {
        BUILTINS
            .iter()
            .find(|builtin| builtin.id == id)
            .map(|builtin| builtin.default_route())
    };
    assert!(
        defaults
            .modules
            .iter()
            .all(|m| default_route(&m.id) == Some((m.action.clone(), m.pin.clone())))
    );
    // The rest is about routes the user sets, so both profiles start without the default ones.
    for uid in ["profile-a", "profile-b"] {
        let current = load_settings(home, uid).await?;
        let mut quiet = current.clone();
        for module in &mut quiet.modules {
            module.action = RouteAction::Subscription;
        }
        save_settings(home, uid, &current.next_revision(quiet)?).await?;
    }
    let empty = load_settings(home, "profile-a").await?;
    let (baseline, _) = assemble(home, "profile-a", &source, false).await?;
    assert_eq!(rules(&baseline), [SCRIPT_RULE, "MATCH,LV"]);
    assert_eq!(baseline["find-process-mode"].as_str(), Some("off"));
    assert!(baseline.get("sniffer").is_none());

    let mut edited = empty.clone();
    row(&mut edited, "youtube").action = target("DE", TargetKind::Node);
    row(&mut edited, "telegram").action = RouteAction::Block;
    row(&mut edited, "chatgpt").action = target("Manual", TargetKind::Group);
    edited.modules.push(RoutingModule {
        id: "custom-work".into(),
        action: target("US", TargetKind::Node),
        pin: None,
        custom: Some(CustomModule {
            name: "Work".into(),
            enabled: true,
            domains: vec!["work.test".into()],
            domain_suffixes: vec!["team.test".into()],
            processes: vec!["Work.exe".into()],
        }),
    });
    let saved = empty.next_revision(edited)?;
    save_settings(home, "profile-a", &saved).await?;
    assert_eq!(load_settings(home, "profile-a").await?, saved);
    assert_eq!(tokio::fs::read_to_string(&source).await?, SUBSCRIPTION);

    let (before, inventory) = assemble(home, "profile-a", &source, false).await?;
    assert_eq!(before["find-process-mode"].as_str(), Some("strict"));
    assert_eq!(before["sniffer"]["enable"].as_bool(), Some(true));
    assert!(matches!(
        inventory.status(&target("Manual", TargetKind::Group)),
        RouteStatus::Ready
    ));
    let before_rules = rules(&before);
    for rule in [
        "GEOSITE,youtube,DE",
        "GEOSITE,telegram,REJECT",
        "PROCESS-NAME,Telegram.exe,REJECT",
        "IP-CIDR,149.154.160.0/20,REJECT,no-resolve",
        "IP-CIDR6,2001:b28:f23f::/48,REJECT,no-resolve",
        "GEOSITE,openai,Manual",
        "PROCESS-NAME,ChatGPT.exe,Manual",
        "PROCESS-NAME,codex.exe,Manual",
        "DOMAIN,work.test,US",
        "DOMAIN-SUFFIX,team.test,US",
        "PROCESS-NAME,Work.exe,US",
    ] {
        assert_order(&before_rules, &[rule, SCRIPT_RULE, "MATCH,LV"]);
    }
    assert!(
        before_rules
            .windows(2)
            .any(|pair| pair == ["GEOSITE,youtube,DE", "GEOSITE,youtube,REJECT"]),
        "an outbound skipping UDP must hit the same module's guard"
    );

    let refreshed = SUBSCRIPTION.replace("  - MATCH,LV", &format!("  - {REFRESH_RULE}\n  - MATCH,LV"));
    tokio::fs::write(&source, &refreshed).await?;
    let (after, _) = assemble(home, "profile-a", &source, false).await?;
    let after_rules = rules(&after);
    assert_eq!(
        &after_rules[..after_rules.len() - 3],
        &before_rules[..before_rules.len() - 2]
    );
    assert_eq!(
        &after_rules[after_rules.len() - 3..],
        &[SCRIPT_RULE, REFRESH_RULE, "MATCH,LV"]
    );

    let (other, _) = assemble(home, "profile-b", &source, false).await?;
    assert_eq!(rules(&other), [SCRIPT_RULE, REFRESH_RULE, "MATCH,LV"]);
    let mut reset = saved.clone();
    row(&mut reset, "youtube").action = RouteAction::Subscription;
    save_settings(home, "profile-a", &saved.next_revision(reset)?).await?;
    let (reset_config, _) = assemble(home, "profile-a", &source, false).await?;
    let reset_rules = rules(&reset_config);
    assert!(!reset_rules.iter().any(|r| r.starts_with("GEOSITE,youtube,")));
    assert_order(
        &reset_rules,
        &[
            "GEOSITE,telegram,REJECT",
            "DOMAIN,work.test,US",
            REFRESH_RULE,
            "MATCH,LV",
        ],
    );
    Ok(())
}

#[tokio::test]
async fn removal_recovery_order_and_system_subscription_exception() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = temp.path();
    let source = home.join("subscription.yaml");
    let empty = load_settings(home, "a").await?;
    let mut edits = empty.clone();
    row(&mut edits, "youtube").action = target("DE", TargetKind::Node);
    row(&mut edits, "telegram").action = RouteAction::Block;
    let custom = RoutingModule {
        id: "custom-overlap".into(),
        action: RouteAction::Direct,
        pin: None,
        custom: Some(CustomModule {
            name: "One video host".into(),
            enabled: true,
            domains: vec!["www.youtube.com".into()],
            domain_suffixes: vec![],
            processes: vec![],
        }),
    };
    edits.modules.insert(0, custom);
    let first = empty.next_revision(edits)?;
    save_settings(home, "a", &first).await?;
    let removed = SUBSCRIPTION
        .lines()
        .filter(|l| !l.contains("name: DE"))
        .collect::<Vec<_>>()
        .join("\n");
    let group_replacement = removed.replace(
        "proxy-groups:",
        "proxy-groups:\n  - {name: DE, type: select, proxies: [US]}",
    );
    tokio::fs::write(&source, group_replacement).await?;
    let (blocked, inventory) = assemble(home, "a", &source, false).await?;
    assert!(matches!(
        inventory.status(&target("DE", TargetKind::Node)),
        RouteStatus::Missing
    ));
    assert!(matches!(
        inventory.status(&target("DE", TargetKind::Group)),
        RouteStatus::Ready
    ));
    assert!(!rules(&blocked).contains(&"GEOSITE,youtube,DE"));
    assert_order(
        &rules(&blocked),
        &[
            "DOMAIN,www.youtube.com,DIRECT",
            "GEOSITE,youtube,REJECT",
            "GEOSITE,telegram,REJECT",
            "MATCH,LV",
        ],
    );
    assert_eq!(load_settings(home, "a").await?, first);

    let mut reordered = first.clone();
    let custom = reordered.modules.remove(0);
    reordered.modules.push(custom);
    let last = first.next_revision(reordered)?;
    save_settings(home, "a", &last).await?;
    let download = "proxy-providers:\n  updates: {type: http, url: 'https://www.youtube.com/sub.yaml', interval: 1000}";
    tokio::fs::write(&source, format!("geodata-mode: true\n{SUBSCRIPTION}\n{download}\n")).await?;
    let (restored, inventory) = assemble(home, "a", &source, true).await?;
    assert!(matches!(
        inventory.status(&target("DE", TargetKind::Node)),
        RouteStatus::Ready
    ));
    assert_order(
        &rules(&restored),
        &[
            "GEOSITE,youtube,DE",
            "GEOSITE,telegram,REJECT",
            "GEOIP,telegram,REJECT,no-resolve",
            "DOMAIN,www.youtube.com,DIRECT",
            "MATCH,LV",
        ],
    );
    assert_eq!(restored["proxy-providers"]["updates"]["proxy"].as_str(), Some(GROUP));
    let listeners = restored["listeners"]
        .as_sequence()
        .expect("protected subscription listeners");
    for (name, outbound) in [(GROUP.to_owned(), GROUP), (format!("{GROUP}_DIRECT"), "DIRECT")] {
        let listener = listeners
            .iter()
            .find(|l| l["name"].as_str() == Some(name.as_str()))
            .expect("app-owned inbound");
        assert_eq!(listener["proxy"].as_str(), Some(outbound));
    }

    let mut edits = last.clone();
    row(&mut edits, "custom-overlap")
        .custom
        .as_mut()
        .expect("custom")
        .enabled = false;
    let disabled = last.next_revision(edits)?;
    save_settings(home, "a", &disabled).await?;
    let (without, _) = assemble(home, "a", &source, false).await?;
    assert!(!rules(&without).contains(&"DOMAIN,www.youtube.com,DIRECT"));
    let mut delete = disabled.clone();
    delete.modules.retain(|m| m.id != "custom-overlap");
    save_settings(home, "a", &disabled.next_revision(delete)?).await?;
    assert_eq!(load_settings(home, "a").await?.modules.len(), BUILTINS.len());
    Ok(())
}

#[tokio::test]
async fn unavailable_provider_members_are_distinct_from_a_removed_provider() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let home = temp.path();
    let source = home.join("subscription.yaml");
    let provider_target = RouteAction::Target {
        name: "DE".into(),
        target_kind: TargetKind::Node,
        provider: Some("remote".into()),
    };
    let original = load_settings(home, "a").await?;
    let mut settings = original.clone();
    row(&mut settings, "youtube").action = provider_target.clone();
    let saved = original.next_revision(settings)?;
    save_settings(home, "a", &saved).await?;
    let remote = "proxy-providers:\n  remote: {type: http, url: 'https://provider.invalid/list', interval: 1000}";
    tokio::fs::write(&source, format!("{SUBSCRIPTION}\n{remote}\n")).await?;
    let (waiting, mut inventory) = assemble(home, "a", &source, false).await?;
    assert!(matches!(inventory.status(&provider_target), RouteStatus::Unavailable));
    assert!(
        !rules(&waiting).contains(&"GEOSITE,youtube,DE"),
        "an inline namesake is a different target"
    );
    let alias = waiting["proxy-groups"]
        .as_sequence()
        .expect("groups")
        .iter()
        .find(|g| {
            g["use"]
                .as_sequence()
                .is_some_and(|p| p.iter().any(|v| v.as_str() == Some("remote")))
        })
        .expect("a selector bound to the unavailable provider");
    assert_eq!(alias["empty-fallback"].as_str(), Some("REJECT"));
    assert_order(
        &rules(&waiting),
        &[
            &format!("GEOSITE,youtube,{}", alias["name"].as_str().expect("alias")),
            "GEOSITE,youtube,REJECT",
            "MATCH,LV",
        ],
    );
    inventory.note_provider_members("remote", ["DE".to_owned()]);
    assert!(matches!(inventory.status(&provider_target), RouteStatus::Ready));
    inventory.note_provider_members("remote", []);
    assert!(matches!(inventory.status(&provider_target), RouteStatus::Missing));

    tokio::fs::write(&source, SUBSCRIPTION).await?;
    let (removed, inventory) = assemble(home, "a", &source, false).await?;
    assert!(matches!(inventory.status(&provider_target), RouteStatus::Missing));
    assert_order(&rules(&removed), &["GEOSITE,youtube,REJECT", "MATCH,LV"]);
    assert_eq!(load_settings(home, "a").await?, saved);
    Ok(())
}

#[tokio::test]
async fn reality_nodes_of_a_subscription_offer_the_hybrid_key_share_unless_it_chose() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let source = temp.path().join("reality.yaml");
    tokio::fs::write(
        &source,
        "proxies:
  - {name: plain, type: vless, server: 192.0.2.40, port: 443, uuid: 0b6e7f0e-6d8b-4cf0-9a2c-4a1c55f0b001, tls: true, servername: a.test, client-fingerprint: firefox, reality-opts: {public-key: k, short-id: ab}}
  - {name: chosen, type: vless, server: 192.0.2.41, port: 443, uuid: 0b6e7f0e-6d8b-4cf0-9a2c-4a1c55f0b001, tls: true, servername: b.test, client-fingerprint: firefox, reality-opts: {public-key: k, support-x25519mlkem768: false}}
rules:
  - MATCH,plain
",
    )
    .await?;
    let (config, _) = assemble(temp.path(), "profile-r", &source, false).await?;
    let option = |name: &str| {
        config["proxies"]
            .as_sequence()
            .and_then(|proxies| proxies.iter().find(|proxy| proxy["name"].as_str() == Some(name)))
            .and_then(|proxy| proxy["reality-opts"].get("support-x25519mlkem768"))
            .and_then(serde_yaml_ng::Value::as_bool)
    };
    assert_eq!((option("plain"), option("chosen")), (Some(true), Some(false)));
    Ok(())
}
