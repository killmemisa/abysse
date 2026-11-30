use crate::config::{Config, IVerge};
use anyhow::Result;
use clash_verge_draft::SharedDraft;
use clash_verge_logging::{Type, logging_error};
use serde_yaml_ng::Mapping;
use tokio::sync::MutexGuard;

pub async fn patch_clash(patch: &Mapping) -> Result<()> {
    let config_write = Config::try_lock_config_write()?;
    super::executor::apply(
        &config_write,
        super::executor::Patch::Clash(patch),
        super::effects::clash_effects(patch),
    )
    .await
}

/// Apply a patch, then reconcile TUN when its setting changes.
///
/// TUN patches do not always produce a Run State transition, so reconciliation is explicit.
pub async fn patch_verge(patch: &IVerge, not_save_file: bool) -> Result<()> {
    apply_verge_patch(patch, not_save_file).await?;
    if patch.enable_tun_mode.is_some() {
        super::reconcile_tun_availability().await;
    }
    Ok(())
}

/// Apply a patch without post-update reconciliation.
pub(super) async fn apply_verge_patch(patch: &IVerge, not_save_file: bool) -> Result<()> {
    let config_write = Config::lock_config_write().await;
    apply_verge_patch_locked(&config_write, patch, not_save_file).await
}

/// Apply a patch with the shared configuration write lock already held.
/// Callers must pass the guard returned by [`Config::lock_config_write`].
pub(super) async fn apply_verge_patch_locked(
    _config_write: &MutexGuard<'_, ()>,
    patch: &IVerge,
    not_save_file: bool,
) -> Result<()> {
    if let Some(minutes) = patch.abysse_geodata_interval_minutes {
        anyhow::ensure!(
            matches!(minutes, 0 | 30 | 60 | 120 | 360 | 720 | 1440),
            "Unsupported GEO update interval"
        );
    }
    if let Some(minutes) = patch.abysse_subscription_interval_minutes {
        anyhow::ensure!(
            minutes <= 10080,
            "Subscription update interval must be between 0 and 10080 minutes"
        );
    }
    if let Some(hours) = patch.abysse_subscription_interval_hours {
        anyhow::ensure!(
            (1..=168).contains(&hours),
            "Subscription update interval must be between 1 and 168 hours"
        );
    }
    let mut effects = super::effects::verge_effects(patch);
    if super::effects::password_port_replaces_open_port(&Config::verge().await.data_arc(), patch) {
        effects.insert(super::effects::Effect::RestartCore);
    }
    super::executor::apply(
        _config_write,
        super::executor::Patch::Verge {
            patch,
            persist: !not_save_file,
        },
        effects,
    )
    .await?;
    // A tunnel or system proxy switched without a Run State transition starts or ends the
    // connection here, not when Home next asks.
    if patch.enable_tun_mode.is_some() || patch.enable_system_proxy.is_some() {
        crate::core::connection_clock::refresh().await;
    }
    if patch.abysse_geodata_auto_update.is_some() || patch.abysse_geodata_interval_minutes.is_some() {
        super::refresh_geodata_schedule();
    }
    if patch.abysse_subscription_auto_update.is_some()
        || patch.abysse_subscription_interval_hours.is_some()
        || patch.abysse_subscription_interval_minutes.is_some()
    {
        logging_error!(Type::Timer, crate::core::Timer::global().refresh().await);
    }
    Ok(())
}

pub async fn fetch_verge_config() -> Result<SharedDraft<IVerge>> {
    let draft = Config::verge().await;
    let data = draft.data_arc();
    Ok(data)
}

