use crate::core::notify::NoticeStatus;
use crate::core::notify::{Refresh, announce};
use crate::{
    cmd,
    config::{Config, PrfItem, PrfOption, profiles::profiles_update_item_safe},
    core::{CoreManager, handle, tray, validate::ValidationOutcome},
    utils::{
        help::{mask_err, mask_url},
        subscription_proxy::DirectRequest,
    },
};
use anyhow::{Result, bail};
use clash_verge_logging::{Type, logging, logging_error};
use smartstring::alias::String;

/// Toggle proxy profile
pub async fn toggle_proxy_profile(profile_index: String) {
    if let Err(err) = cmd::patch_profiles_config_by_profile_index(profile_index.clone()).await {
        logging!(
            error,
            Type::Config,
            "toggle proxy profile {profile_index} failed: {err}"
        );
    }
}

/// Tell the profile which node this group is on now.
///
/// The core is already switched by the time this runs, so failing to record is not a reason to
/// report the switch as failed — but it is worth a log line, because what the profile holds is
/// what gets re-applied the next time a core starts.
async fn record_switched_node(group_name: &str, proxy_name: &str) {
    if let Err(error) = crate::config::profiles::record_selected_node(group_name, proxy_name).await {
        logging!(
            warn,
            Type::Config,
            "切换代理成功但未能记录到配置: {} -> {}, 错误: {error:#}",
            group_name,
            proxy_name
        );
    }
}

pub async fn switch_proxy_node(group_name: &str, proxy_name: &str) {
    match handle::Handle::mihomo()
        .select_node_for_group(group_name, proxy_name)
        .await
    {
        Ok(_) => {
            record_switched_node(group_name, proxy_name).await;
            announce(Refresh::Proxies);
            let _ = tray::Tray::global().update_menu().await;
            return;
        }
        Err(err) => {
            logging!(error, Type::Tray, "切换代理失败: {err:?}");
        }
    }

    match handle::Handle::mihomo()
        .select_node_for_group(group_name, proxy_name)
        .await
    {
        Ok(_) => {
            logging!(info, Type::Tray, "代理切换回退成功: {} -> {}", group_name, proxy_name);
            record_switched_node(group_name, proxy_name).await;
            let _ = tray::Tray::global().update_menu().await;
        }
        Err(err) => {
            logging!(error, Type::Tray, "代理切换最终失败: {err:?}");
        }
    }
}

async fn should_update_profile(uid: &String, ignore_auto_update: bool) -> Result<Option<(String, Option<PrfOption>)>> {
    let profiles = Config::profiles().await;
    let profiles = profiles.latest_arc();
    let item = profiles.get_item(uid)?;
    let is_remote = item.itype.as_ref().is_some_and(|s| s == "remote");

    if !is_remote {
        logging!(info, Type::Config, "[订阅更新] 不是远程订阅，跳过更新");
        Ok(None)
    } else if item.url.is_none() {
        logging!(warn, Type::Config, "[订阅更新] 缺少URL，无法更新");
        bail!("failed to get the profile item url");
    } else if !ignore_auto_update && !item.option.as_ref().and_then(|o| o.allow_auto_update).unwrap_or(true) {
        logging!(info, Type::Config, "[订阅更新] 禁止自动更新，跳过更新");
        Ok(None)
    } else {
        logging!(
            info,
            Type::Config,
            "[订阅更新] 远程订阅，URL: {}",
            mask_url(
                item.url
                    .as_ref()
                    .ok_or_else(|| anyhow::anyhow!("Profile URL is None"))?
            )
        );
        Ok(Some((
            item.url.clone().ok_or_else(|| anyhow::anyhow!("Profile URL is None"))?,
            item.option.clone(),
        )))
    }
}

#[tracing::instrument(skip_all, level = "info", fields(uid = %uid, elapsed = tracing::field::Empty))]
async fn perform_profile_update(
    uid: &String,
    url: &String,
    opt: Option<&PrfOption>,
    option: Option<&PrfOption>,
    direct: DirectRequest,
) -> Result<bool> {
    let merged_opt = PrfOption::merge(opt, option);
    let started = std::time::Instant::now();
    let result = PrfItem::from_url_with_route(url, None, None, merged_opt.as_ref(), direct).await;
    tracing::Span::current().record("elapsed", tracing::field::debug(started.elapsed()));
    let error = match result {
        Ok(mut item) => {
            logging!(info, Type::Config, "[订阅更新] 更新订阅配置成功");
            profiles_update_item_safe(uid, &mut item).await?;
            return Ok(item.updated_direct == Some(true));
        }
        Err(error) => error,
    };
    logging!(
        warn,
        Type::Config,
        "subscription update failed: {}",
        mask_err(&format!("{error:#}"))
    );
    if direct == DirectRequest::Once
        || error.is::<crate::utils::subscription_proxy::SubscriptionProxyError>()
        || error.is::<crate::utils::subscription_proxy::SubscriptionUnreachable>()
        || error.is::<crate::utils::subscription_device::HwidError>()
        || error.is::<crate::utils::subscription::ProfileFormatError>()
    {
        return Err(error);
    }
    bail!(mask_err(&error.to_string()))
}

#[tracing::instrument(skip_all, level = "info", fields(uid = %uid, manual = is_mannual_trigger))]
pub async fn update_profile(
    uid: &String,
    option: Option<&PrfOption>,
    is_mannual_trigger: bool,
    direct: DirectRequest,
) -> Result<()> {
    update_profile_with_route(uid, option, is_mannual_trigger, direct).await
}

pub async fn update_profile_with_route(
    uid: &String,
    option: Option<&PrfOption>,
    is_mannual_trigger: bool,
    direct: DirectRequest,
) -> Result<()> {
    let url_opt = should_update_profile(uid, is_mannual_trigger).await?;

    let past_vpn = match url_opt {
        Some((url, opt)) => {
            Some(perform_profile_update(uid, &url, opt.as_ref(), option, direct).await?)
        }
        None => None,
    };
    let profile_persisted = past_vpn.is_some();
    if profile_persisted && Config::profiles().await.latest_arc().current.as_ref() == Some(uid) {
        logging_error!(Type::Config, super::provider_settings::apply().await);
    }
    if profile_persisted {
        logging_error!(Type::Timer, crate::core::Timer::global().refresh().await);
        handle::Handle::notify_profile_changed(uid);
    }
    let profiles = Config::profiles().await;
    let is_current = profiles.latest_arc().current.as_ref() == Some(uid);
    let should_refresh = is_current || (!profile_persisted && is_mannual_trigger);

    let refreshed = if should_refresh {
        refresh_profile_runtime(uid, is_mannual_trigger, profile_persisted).await
    } else {
        Ok(())
    };
    // A request the user sent past the VPN says nothing about the VPN.
    if let Some(past_vpn) = past_vpn
        && direct != DirectRequest::Once
    {
        crate::utils::subscription_proxy::route_providers(!past_vpn).await;
    }
    refreshed
}

async fn refresh_profile_runtime(uid: &str, manual: bool, profile_persisted: bool) -> Result<()> {
    let previous = if profile_persisted {
        Some(Config::runtime().await.data_arc())
    } else {
        None
    };
    logging!(debug, Type::Config, "[订阅更新] 更新内核配置");
    match CoreManager::global().update_config_with_force(manual).await {
        Ok(outcome) if outcome.is_valid() => {
            logging_error!(Type::Config, Config::sync_dns_override().await);
            announce(Refresh::Clash);
        }
        Ok(outcome @ (ValidationOutcome::Skipped { .. } | ValidationOutcome::Busy)) if !manual => {
            logging!(info, Type::Config, "[订阅更新] 本次配置刷新已跳过: {}", outcome);
            if let Some(previous) = &previous {
                super::routing_modules::remember_subscription_apply_error(uid, previous, outcome.to_string()).await;
            }
        }
        result => {
            let message = match result {
                Ok(outcome) => outcome.to_string(),
                Err(err) => err.to_string(),
            };
            let message = mask_err(&message);
            let message = if profile_persisted {
                format!("订阅已保存，但未能确认已应用到内核: {message}")
            } else {
                message
            };
            if let Some(previous) = &previous {
                super::routing_modules::remember_subscription_apply_error(uid, previous, message.clone()).await;
            }
            logging!(error, Type::Config, "[订阅更新] 更新失败: {}", message);
            if !manual {
                handle::Handle::notice(NoticeStatus::UpdateFailed, message.as_str());
            }
            bail!(message);
        }
    }

    Ok(())
}

/// 增强配置
pub async fn enhance_profiles() -> Result<ValidationOutcome> {
    let outcome = CoreManager::global().update_config_forced().await?;
    if outcome.is_valid() {
        logging_error!(Type::Config, Config::sync_dns_override().await);
    }
    Ok(outcome)
}
