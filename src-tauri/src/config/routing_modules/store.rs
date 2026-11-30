use std::{
    io::ErrorKind,
    path::{Path, PathBuf},
};

use anyhow::{Context as _, Result, ensure};
use sha2::{Digest as _, Sha256};

use super::{RouteAction, RoutingSettings};
use crate::utils::help;

pub(crate) fn settings_filename(uid: &str) -> String {
    // Profile UIDs are case-sensitive even on a case-insensitive filesystem.
    let digest: String = Sha256::digest(uid.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("routing-modules-{digest}.json")
}

pub(crate) fn settings_path(app_home: &Path, uid: &str) -> PathBuf {
    app_home.join("profiles").join(settings_filename(uid))
}

pub(crate) async fn load_settings(app_home: &Path, uid: &str) -> Result<RoutingSettings> {
    ensure!(!uid.is_empty(), "Missing routing profile UID");
    let path = settings_path(app_home, uid);
    let bytes = match tokio::fs::read(&path).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(RoutingSettings::default()),
        Err(error) => return Err(error).with_context(|| format!("Cannot read routing settings for profile {uid}")),
    };
    let mut settings: RoutingSettings =
        serde_json::from_slice(&bytes).with_context(|| format!("Invalid routing settings file for profile {uid}"))?;
    settings.add_missing_builtins();
    settings.normalize_domains()?;
    settings.validate()?;
    Ok(settings)
}

/// Callers hold config-write ownership across revision checking, saving, and any rollback.
pub(crate) async fn save_settings(app_home: &Path, uid: &str, settings: &RoutingSettings) -> Result<()> {
    ensure!(!uid.is_empty(), "Missing routing profile UID");
    settings.validate()?;
    // Earlier versions reject unknown fields; a module's file stays readable to them until pinned.
    let mut value = serde_json::to_value(settings)?;
    for module in value
        .get_mut("modules")
        .and_then(serde_json::Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(serde_json::Value::as_object_mut)
    {
        if module.get("pin").is_some_and(serde_json::Value::is_null) {
            module.remove("pin");
        }
    }
    let contents = serde_json::to_string_pretty(&value)?;
    let profiles = app_home.join("profiles");
    tokio::fs::create_dir_all(&profiles).await?;
    help::save_yaml_str(&settings_path(app_home, uid), &contents).await
}

/// A subscription used for the first time starts from the routes of the one before it instead of
/// the built-in defaults: the switches, direct and blocked routes and the user's own modules do
/// not belong to a subscription. A route to a server or group does, and so does a pin on a rule,
/// so those are left behind. A subscription with saved settings keeps them.
pub(crate) async fn inherit_settings(app_home: &Path, from: &str, to: &str) -> Result<()> {
    if from.is_empty() || to.is_empty() || from == to || tokio::fs::try_exists(settings_path(app_home, to)).await? {
        return Ok(());
    }
    let defaults = RoutingSettings::default();
    let mut settings = load_settings(app_home, from).await?;
    for module in &mut settings.modules {
        let builtin = defaults.modules.iter().find(|builtin| builtin.id == module.id);
        if matches!(module.action, RouteAction::Target { .. }) {
            module.action = builtin.map(|builtin| builtin.action.clone()).unwrap_or_default();
        }
        // The catalog's own pin, such as telemetry's above the subscription, is no rule of one.
        module.pin = builtin.and_then(|builtin| builtin.pin.clone());
    }
    settings.revision = defaults.revision;
    if settings == defaults {
        return Ok(());
    }
    save_settings(app_home, to, &settings).await
}

/// Versions 1.0.7 and 1.0.8 sent Russian sites direct in every profile without saved settings,
/// and the runtime configuration such a version left on disk still carries that module's rule.
/// Saving the route keeps it on for that profile now that the module starts switched off.
pub(crate) async fn keep_former_default(app_home: &Path, uid: &str, runtime: &Path) -> Result<()> {
    const FORMER_RULE: &str = "AND,((GEOSITE,category-ru),(NOT,((GEOSITE,category-media-ru-blocked)))),DIRECT";
    if uid.is_empty() || tokio::fs::try_exists(settings_path(app_home, uid)).await? {
        return Ok(());
    }
    let Ok(text) = tokio::fs::read_to_string(runtime).await else {
        return Ok(());
    };
    let Ok(config) = serde_yaml_ng::from_str::<serde_yaml_ng::Mapping>(&text) else {
        return Ok(());
    };
    let was_on = config
        .get("rules")
        .and_then(serde_yaml_ng::Value::as_sequence)
        .is_some_and(|rules| rules.iter().any(|rule| rule.as_str() == Some(FORMER_RULE)));
    if !was_on {
        return Ok(());
    }
    let mut settings = RoutingSettings::default();
    for module in &mut settings.modules {
        if module.id == "russia" {
            module.action = RouteAction::Direct;
        }
    }
    save_settings(app_home, uid, &settings).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::routing_modules::{CustomModule, RouteAction, RoutingModule, RulePin};

    #[tokio::test]
    async fn a_file_from_before_a_new_builtin_gets_it_last_with_its_default_route() -> Result<()> {
        let root = tempfile::tempdir()?;
        let mut older = RoutingSettings::default();
        older.modules.retain(|module| module.id != "russia-apps");
        let path = settings_path(root.path(), "Rexample");
        tokio::fs::create_dir_all(path.parent().context("profiles")?).await?;
        tokio::fs::write(&path, serde_json::to_vec(&older)?).await?;
        let loaded = load_settings(root.path(), "Rexample").await?;
        let last = loaded.modules.last().context("modules")?;
        assert_eq!((last.id.as_str(), &last.action), ("russia-apps", &RouteAction::Direct));
        assert_eq!(loaded.modules.len(), older.modules.len() + 1);
        Ok(())
    }

    #[tokio::test]
    async fn roundtrip_rejects_stale_edits_and_keeps_case_distinct_profiles() -> Result<()> {
        let root = tempfile::tempdir()?;
        let original = load_settings(root.path(), "Rexample").await?;
        let mut draft = original.clone();
        draft.modules.insert(
            0,
            RoutingModule {
                id: "custom-media".into(),
                action: RouteAction::Direct,
                pin: None,
                custom: Some(CustomModule {
                    name: "Media team".into(),
                    enabled: true,
                    domains: vec!["bücher.example.".into()],
                    domain_suffixes: vec![],
                    processes: vec!["Media Client.exe".into()],
                }),
            },
        );
        let next = original.next_revision(draft)?;
        save_settings(root.path(), "Rexample", &next).await?;
        let saved = load_settings(root.path(), "Rexample").await?;
        assert_eq!(saved, next);
        assert_eq!(
            saved.modules[0]
                .custom
                .as_ref()
                .map(|custom| custom.domains[0].as_str()),
            Some("xn--bcher-kva.example")
        );
        assert_eq!(load_settings(root.path(), "RExample").await?, original);
        assert!(saved.next_revision(original).is_err());

        let file = tokio::fs::read_to_string(settings_path(root.path(), "Rexample")).await?;
        // Unpinned modules keep the shape earlier versions read; telemetry carries the catalog's pin.
        assert_eq!(file.matches("\"pin\"").count(), 1, "{file}");
        let mut pinned = saved.clone();
        pinned.modules[0].pin = Some(RulePin::After {
            rule: "MATCH,DIRECT".into(),
        });
        let pinned = saved.next_revision(pinned)?;
        save_settings(root.path(), "Rexample", &pinned).await?;
        assert_eq!(load_settings(root.path(), "Rexample").await?, pinned);
        Ok(())
    }

    #[tokio::test]
    async fn malformed_data_cannot_erase_an_existing_route() -> Result<()> {
        let root = tempfile::tempdir()?;
        let uid = "Rexample";
        let mut initial = RoutingSettings::default();
        initial.modules[0].action = RouteAction::Block;
        save_settings(root.path(), uid, &initial).await?;
        let mut invalid = initial.clone();
        invalid.modules.remove(0);
        assert!(save_settings(root.path(), uid, &invalid).await.is_err());
        assert_eq!(load_settings(root.path(), uid).await?, initial);

        let path = root.path().join("profiles").join(settings_filename(uid));
        tokio::fs::write(path, "{").await?;
        assert!(load_settings(root.path(), uid).await.is_err());
        Ok(())
    }

    fn route<'a>(settings: &'a RoutingSettings, id: &str) -> &'a RoutingModule {
        settings
            .modules
            .iter()
            .find(|module| module.id == id)
            .expect("module")
    }

    // A second subscription must not start with every card back at its default.
    #[tokio::test]
    async fn a_new_subscription_starts_from_the_routes_that_belong_to_no_subscription() -> Result<()> {
        use crate::config::routing_modules::TargetKind;
        let root = tempfile::tempdir()?;
        let mut first = RoutingSettings::default();
        for module in &mut first.modules {
            match module.id.as_str() {
                "telegram" => module.action = RouteAction::Direct,
                "russia" => module.action = RouteAction::Direct,
                "russia-apps" => module.action = RouteAction::Subscription,
                "spotify" => {
                    module.action = RouteAction::Target {
                        name: "Frankfurt".into(),
                        target_kind: TargetKind::Node,
                        provider: None,
                    };
                    module.pin = Some(RulePin::Top);
                }
                _ => {}
            }
        }
        first.modules.push(RoutingModule {
            id: "custom-work".into(),
            action: RouteAction::Block,
            pin: None,
            custom: Some(CustomModule {
                name: "Work".into(),
                enabled: true,
                domains: vec!["example.com".into()],
                domain_suffixes: vec![],
                processes: vec![],
            }),
        });
        save_settings(root.path(), "first", &first).await?;

        inherit_settings(root.path(), "first", "second").await?;
        let second = load_settings(root.path(), "second").await?;
        assert_eq!(route(&second, "telegram").action, RouteAction::Direct);
        assert_eq!(route(&second, "russia").action, RouteAction::Direct);
        assert_eq!(route(&second, "russia-apps").action, RouteAction::Subscription);
        assert_eq!(route(&second, "custom-work"), route(&first, "custom-work"));
        let spotify = route(&second, "spotify");
        assert_eq!((&spotify.action, &spotify.pin), (&RouteAction::Subscription, &None));

        // Settings a subscription already has are its own.
        let mut own = second.clone();
        own.modules.retain(|module| module.id != "custom-work");
        save_settings(root.path(), "second", &own).await?;
        inherit_settings(root.path(), "first", "second").await?;
        assert_eq!(load_settings(root.path(), "second").await?, own);
        // Nothing to carry over leaves no file behind.
        inherit_settings(root.path(), "untouched", "third").await?;
        assert!(!settings_path(root.path(), "third").exists());
        Ok(())
    }

    // Updating from 1.0.7 or 1.0.8 once silently switched «Russian sites» off.
    #[tokio::test]
    async fn the_russian_sites_route_of_an_earlier_default_survives_the_update() -> Result<()> {
        let root = tempfile::tempdir()?;
        let runtime = root.path().join("abysse.yaml");
        let rules = |rule: &str| format!("mode: rule\nrules:\n  - '{rule}'\n  - 'MATCH,VPN'\n");
        tokio::fs::write(&runtime, rules("GEOSITE,category-ru,DIRECT")).await?;
        keep_former_default(root.path(), "profile", &runtime).await?;
        assert!(!settings_path(root.path(), "profile").exists());

        tokio::fs::write(
            &runtime,
            rules("AND,((GEOSITE,category-ru),(NOT,((GEOSITE,category-media-ru-blocked)))),DIRECT"),
        )
        .await?;
        keep_former_default(root.path(), "profile", &runtime).await?;
        let kept = load_settings(root.path(), "profile").await?;
        assert_eq!(route(&kept, "russia").action, RouteAction::Direct);

        // A choice saved since then is not replaced.
        let mut off = kept.clone();
        for module in &mut off.modules {
            if module.id == "russia" {
                module.action = RouteAction::Subscription;
            }
        }
        save_settings(root.path(), "profile", &off).await?;
        keep_former_default(root.path(), "profile", &runtime).await?;
        assert_eq!(load_settings(root.path(), "profile").await?, off);
        Ok(())
    }
}
