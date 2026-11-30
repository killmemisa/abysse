//! Re-apply the system proxy when macOS gains or switches its primary network service, and
//! regenerate the core's config when the network's DNS servers it names have changed.
//!
//! Proxy settings live per network service. A write that found no service wrote nothing, and a
//! switch to another service leaves the proxy on the old one; both need the write repeated.

use std::time::Duration;

use crate::{
    config::Config,
    core::{CoreManager, manager::RunningMode, proxy_control},
    process::AsyncHandler,
};
use clash_verge_logging::{Type, logging};
use parking_lot::Mutex;
use sysproxy::NetworkServiceMonitor;

static MONITOR: Mutex<Option<NetworkServiceMonitor>> = Mutex::new(None);

/// A new network publishes its DNS servers about when it gets its address.
const DNS_SETTLE: Duration = Duration::from_secs(2);

pub fn is_armed() -> bool {
    MONITOR.lock().is_some()
}

/// Subscribe to the primary IPv4 service on the main run loop. Armed on return, so a service
/// appearing from here on is never missed.
pub fn start() {
    match NetworkServiceMonitor::start(|| {
        AsyncHandler::spawn(reapply);
        AsyncHandler::spawn(refresh_system_dns);
    }) {
        Ok(monitor) => {
            *MONITOR.lock() = Some(monitor);
            logging!(
                debug,
                Type::Core,
                "network watch armed; the system proxy is re-applied on network changes"
            );
        }
        Err(error) => logging!(
            warn,
            Type::Core,
            "could not watch the network; the proxy is not re-applied on changes: {error}"
        ),
    }
}

async fn reapply() {
    // Config lock first, then lifecycle: the repo's order. Holding both also means the config
    // read below is committed state, not a patch that may still roll back.
    let _config_write = Config::lock_config_write().await;
    let manager = CoreManager::global();
    let _life = manager.lifecycle_lock.lock().await;
    // Checked under the locks: a task that queued behind a restart may be stale by now.
    if !Config::verge()
        .await
        .latest_arc()
        .enable_system_proxy
        .unwrap_or_default()
    {
        return;
    }
    if !proxy_control::has_network_service().await {
        logging!(
            debug,
            Type::Core,
            "network changed without a service to write the proxy on; waiting for the next change"
        );
        return;
    }
    if let Err(error) = manager.apply_proxy_after_start().await {
        logging!(
            warn,
            Type::Core,
            "failed to re-apply the system proxy after a network change: {error:#}"
        );
    }
}

/// Under TUN the core's config names the network's DNS servers where a subscription says
/// `system` (see `enhance::system_dns`); on another network those servers are gone.
async fn refresh_system_dns() {
    tokio::time::sleep(DNS_SETTLE).await;
    let Some(used) = Config::runtime().await.data_arc().system_dns.clone() else {
        return;
    };
    // Unreadable while no network is up; the servers in use stay until one is.
    let Some(network) = crate::enhance::system_dns::current().await else {
        return;
    };
    if network == used {
        return;
    }
    let _config_write = Config::lock_config_write().await;
    // A generation that ran while this one waited has read the network already.
    if Config::runtime().await.data_arc().system_dns.as_ref() != Some(&used) {
        return;
    }
    let manager = CoreManager::global();
    if matches!(*manager.get_running_mode(), RunningMode::NotRunning) {
        return;
    }
    match Box::pin(manager.update_config_forced()).await {
        Ok(outcome) if outcome.is_valid() => logging!(
            info,
            Type::Core,
            "the network's DNS servers changed; the core's config names the new ones"
        ),
        Ok(outcome) => logging!(
            warn,
            Type::Core,
            "the network's DNS servers changed, but the config was not regenerated: {outcome}"
        ),
        Err(error) => logging!(
            warn,
            Type::Core,
            "the network's DNS servers changed, but the config was not regenerated: {error:#}"
        ),
    }
}
