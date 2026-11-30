use super::effects::{Effect, Effects};
use crate::core::notify::{Refresh, announce};
use crate::{
    config::{
        Config, IVerge,
        snapshot::{capture_config_files, restore_files},
    },
    core::auto_backup::AutoBackupManager,
    core::{
        CoreManager, autostart, hotkey, lightweight, logger,
        manager::{ConfigUpdateGuard, PatchCoreTarget},
        proxy_control, tray,
    },
};
use anyhow::Result;
use clash_verge_draft::DraftTransaction;
use clash_verge_logging::{Type, logging, logging_error};
use serde_yaml_ng::Mapping;
use std::sync::Arc;
use tokio::sync::MutexGuard;

pub(super) enum Patch<'a> {
    Verge { patch: &'a IVerge, persist: bool },
    Clash(&'a Mapping),
}

async fn ensure_restart(manager: &CoreManager, target: PatchCoreTarget) -> Result<()> {
    Config::generate().await?;
    let _lifecycle = manager.lifecycle_lock.lock().await;
    let mode = *manager.get_running_mode();
    target.check_mode(mode)?;
    if target == PatchCoreTarget::KeepStopped && mode == crate::core::manager::RunningMode::NotRunning {
        Config::generate_file().await?;
        return Ok(());
    }
    if target == PatchCoreTarget::RunningService {
        crate::core::kill_switch::confirm_enabled().await?;
    }
    let previous = manager.current_core_readiness_generation();
    let result = manager.restart_core_locked().await;
    if result.is_ok()
        || manager
            .current_core_readiness_generation()
            .is_some_and(|current| Some(current) != previous)
    {
        Config::runtime().await.apply();
    }
    result?;
    Ok(())
}

async fn ensure_effect(
    effect: Effect,
    patch: &IVerge,
    manager: &CoreManager,
    update: &ConfigUpdateGuard<'_>,
    target: PatchCoreTarget,
) -> Result<()> {
    match effect {
        Effect::RestartCore => {
            ensure_restart(manager, target).await?;
        }
        Effect::ClashConfig => {
            manager.update_config_in_patch(update, target).await?;
        }
        Effect::ReleasedTun => {
            // Protection is already released and must stay so; a core that cannot take the
            // restored TUN settings now gets them from its next start.
            if let Err(error) = manager
                .update_config_in_patch(update, PatchCoreTarget::KeepStopped)
                .await
            {
                Config::runtime().await.discard();
                logging!(
                    warn,
                    Type::Core,
                    "TUN settings held by the kill switch return on the next core start: {error:#}"
                );
            }
        }
        Effect::Autostart => autostart::update_launch().await?,
        Effect::Language => {
            if let Some(language) = &patch.language {
                clash_verge_i18n::set_locale(language.as_str());
            }
        }
        Effect::SystemProxy => {
            let _lifecycle = manager.lifecycle_lock.lock().await;
            // Disabling only writes OS state and must remain available when the Core is stopped.
            if Config::verge()
                .await
                .latest_arc()
                .enable_system_proxy
                .unwrap_or_default()
            {
                manager.apply_proxy_after_start().await?;
            } else {
                proxy_control::apply().await?;
                proxy_control::refresh_guard().await?;
            }
        }
        Effect::Hotkey => {
            if let Some(hotkeys) = &patch.hotkeys {
                hotkey::Hotkey::global().update(hotkeys.to_owned()).await?;
            }
        }
        Effect::TrayMenu => tray::Tray::global().update_menu().await?,
        Effect::TrayIcon => {
            tray::Tray::global()
                .update_icon(&Config::verge().await.latest_arc())
                .await?;
            #[cfg(target_os = "macos")]
            if let Some(enabled) = patch.enable_tray_speed {
                tray::Tray::global().update_speed_task(enabled);
            }
        }
        Effect::TrayTooltip => tray::Tray::global().update_tooltip().await?,
        Effect::TrayClick => tray::Tray::global().update_click_behavior().await?,
        Effect::Lightweight => {
            if patch.enable_auto_light_weight_mode.unwrap_or(false) {
                lightweight::enable_auto_light_weight_mode().await;
            } else {
                lightweight::disable_auto_light_weight_mode();
            }
        }
        Effect::LogLevel => logger::Logger::global().update_log_level(patch.get_log_level())?,
        Effect::LogFile => logger::update_log_config().await?,
        Effect::ReleaseKillSwitch => {
            let _lifecycle = manager.lifecycle_lock.lock().await;
            if patch.abysse_kill_switch == Some(false) {
                crate::core::kill_switch::release_explicit().await?;
            } else {
                crate::core::kill_switch::release().await?;
            }
        }
        Effect::NetworkIcon => {
            if let Some(enabled) = patch.abysse_physical_network_icon {
                crate::core::network_icon::set_enabled(enabled).await?;
            }
            if patch.abysse_taskbar_clock.is_some() || patch.abysse_taskbar_clock_zone.is_some() {
                let zone = Config::verge().await.latest_arc().taskbar_clock_zone();
                crate::core::network_icon::set_clock(zone).await?;
            }
        }
    }
    Ok(())
}

pub(super) async fn apply(config_write: &MutexGuard<'_, ()>, patch: Patch<'_>, effects: Effects) -> Result<()> {
    let manager = CoreManager::global();
    anyhow::ensure!(
        !crate::core::handle::Handle::global().is_exiting(),
        "application is exiting"
    );
    let update = manager.claim_config_update(config_write)?;
    let clash = Config::clash().await;
    let verge = Config::verge().await;
    let runtime = Config::runtime().await;
    let transaction = match patch {
        Patch::Verge { .. } => DraftTransaction::begin(vec![&verge, &runtime])?,
        Patch::Clash(_) => DraftTransaction::begin(vec![&clash, &runtime])?,
    };
    let original_runtime = runtime.data_arc();
    let mut snapshots = capture_config_files().await?;
    let empty = IVerge::default();
    let verge_patch = match &patch {
        Patch::Verge { patch, .. } => patch,
        Patch::Clash(_) => &empty,
    };
    let committed = verge.data_arc();
    let enabling = verge_patch.abysse_kill_switch == Some(true);
    if enabling {
        anyhow::ensure!(
            committed.enable_tun_mode.unwrap_or(false) && verge_patch.enable_tun_mode != Some(false),
            "Enable TUN on the running VPN before enabling the kill switch"
        );
        let (_, interface) = crate::core::kill_switch_status::assess_tun(original_runtime.config.as_ref());
        anyhow::ensure!(interface.is_some(), "The running VPN requires TUN with auto-route and a named interface");
        crate::core::kill_switch::check_enable_prerequisites().await?;
    }
    let target = if enabling {
        PatchCoreTarget::RunningService
    } else if verge_patch.enable_tun_mode == Some(false)
        && crate::core::kill_switch::SUPPORTED
        && (verge_patch.abysse_kill_switch == Some(false)
            || committed.abysse_kill_switch.unwrap_or(false)
            || crate::core::kill_switch::recovery_pending()?)
    {
        PatchCoreTarget::KeepStopped
    } else {
        PatchCoreTarget::Normal
    };
    match &patch {
        Patch::Verge { patch, .. } => verge.edit_draft(|draft| draft.patch_config(patch)),
        Patch::Clash(patch) => clash.edit_draft(|draft| draft.patch_config(patch)),
    }
    let result: Result<()> = async {
        for effect in ordered_effects(&effects, enabling) {
            let result = Box::pin(ensure_effect(effect, verge_patch, manager, &update, target)).await;
            if matches!(patch, Patch::Clash(_)) && matches!(effect, Effect::TrayMenu | Effect::TrayIcon) {
                // Tray failures must not reject an applied Clash mode change.
                logging_error!(Type::Tray, result);
            } else {
                result?;
            }
        }
        finish_patch(enabling, crate::core::kill_switch::confirm_enabled, || async {
            match patch {
                Patch::Verge { persist: true, .. } => verge.latest_arc().save_file().await?,
                Patch::Verge { persist: false, .. } => {}
                Patch::Clash(_) => clash.latest_arc().save_config().await?,
            }
            Ok(())
        })
        .await
    }
    .await;
    if let Err(error) = result {
        transaction.rollback();
        if !Arc::ptr_eq(&original_runtime, &runtime.data_arc()) {
            announce(Refresh::Clash);
            // The Core already loaded this runtime; restoring its file would only hide that state.
            let runtime_path = crate::utils::dirs::app_home_dir()?.join(crate::constants::files::RUNTIME_CONFIG);
            snapshots.retain(|snapshot| snapshot.path != runtime_path);
        }
        return match restore_files(&snapshots).await {
            Ok(()) => Err(error),
            Err(rollback_error) => Err(proxy_control::rollback_failure(error, rollback_error)),
        };
    }
    transaction.commit();
    match patch {
        Patch::Verge { .. } => {
            if effects.contains(&Effect::ClashConfig) || effects.contains(&Effect::ReleasedTun) {
                announce(Refresh::Clash);
            }
            logging_error!(Type::Backup, AutoBackupManager::global().refresh_settings().await);
            announce(Refresh::Verge);
        }
        Patch::Clash(_) => announce(Refresh::Clash),
    }
    Ok(())
}

fn ordered_effects(effects: &Effects, enabling: bool) -> impl Iterator<Item = Effect> + '_ {
    // Initial activation must reach the running service before any bundled restart.
    let first = enabling.then_some(Effect::ClashConfig);
    first
        .into_iter()
        .chain(effects.iter().copied().filter(move |effect| Some(*effect) != first))
}

async fn finish_patch<Confirm: Future<Output = Result<()>>, Persist: Future<Output = Result<()>>>(
    enabling: bool,
    confirm: impl FnOnce() -> Confirm,
    persist: impl FnOnce() -> Persist,
) -> Result<()> {
    if enabling {
        confirm().await?;
    }
    persist().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kill_switch_compound_patch_arms_before_any_restart_and_releases_before_tun_off() {
        use super::super::effects::verge_effects;
        for enable in [true, false] {
            let patch = IVerge {
                abysse_kill_switch: Some(enable),
                enable_tun_mode: Some(enable),
                verge_mixed_port: Some(7890),
                ..IVerge::default()
            };
            let plan = verge_effects(&patch);
            let order: Vec<_> = ordered_effects(&plan, enable).collect();
            assert_eq!(order.len(), plan.len());
            assert_eq!(
                order[0],
                if enable {
                    Effect::ClashConfig
                } else {
                    Effect::ReleaseKillSwitch
                }
            );
            assert_eq!(order[1], Effect::RestartCore);
        }
    }

    #[tokio::test]
    async fn kill_switch_confirmation_precedes_persistence_and_save_failure_does_not_undo_the_service() -> Result<()> {
        use std::cell::Cell;
        let selected = Cell::new(false);
        let last_applied = Cell::new(None);
        let save = || async {
            selected.set(true);
            Ok(())
        };
        let no_receipt = || async { anyhow::bail!("service outcome unknown") };
        assert!(finish_patch(true, no_receipt, save).await.is_err());
        assert!(!selected.get());
        let confirmed = || async {
            last_applied.set(Some(true));
            Ok(())
        };
        assert!(
            finish_patch(true, confirmed, || async { anyhow::bail!("file busy") })
                .await
                .is_err()
        );
        assert_eq!(last_applied.get(), Some(true));
        assert!(!selected.get());
        finish_patch(true, confirmed, save).await?;
        assert!(selected.get());

        // A confirmed release is independent of whether the local choice can still be saved.
        last_applied.set(Some(false));
        assert!(
            finish_patch(false, no_receipt, || async { anyhow::bail!("file busy") })
                .await
                .is_err()
        );
        assert!(selected.get());
        assert_eq!(last_applied.get(), Some(false));
        finish_patch(false, no_receipt, || async {
            selected.set(false);
            Ok(())
        })
        .await?;
        assert!(!selected.get());
        Ok(())
    }

    #[tokio::test]
    async fn config_claim_is_exclusive_and_released_on_drop() -> Result<()> {
        let write_lock = tokio::sync::Mutex::new(());
        let write = write_lock.lock().await;
        let manager = CoreManager::default();
        let first = manager.claim_config_update(&write)?;
        // The interface names this refusal in plain words instead of passing the text on.
        let busy = manager.claim_config_update(&write).err();
        assert_eq!(
            busy.as_ref()
                .and_then(|error| crate::cmd::proxy_aware_error(error).code),
            Some("CONFIG_UPDATE_BUSY".to_owned())
        );
        drop(first);
        assert!(manager.claim_config_update(&write).is_ok());
        drop(write);
        Ok(())
    }
}
