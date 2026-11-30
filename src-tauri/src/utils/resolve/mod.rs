use crate::core::notify::NoticeStatus;
use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::Result;

use crate::{
    config::Config,
    core::{
        CoreManager, Timer,
        handle::Handle,
        hotkey::Hotkey,
        logger,
        manager::CoreFailure,
        service::{SERVICE_MANAGER, ServiceManager},
        tray::Tray,
    },
    core::{auto_backup::AutoBackupManager, lightweight::auto_lightweight_boot},
    feat,
    process::AsyncHandler,
    utils::{init, server, window_manager::WindowManager},
};
use clash_verge_logging::{Type, logging, logging_error};

#[cfg(target_os = "macos")]
pub mod dns;
mod first_launch;
mod scheme;
pub(crate) mod window;
mod window_script;

pub(crate) use scheme::DeepLinkImportRequest;

static RESOLVE_DONE: AtomicBool = AtomicBool::new(false);

pub(crate) fn init_work_dir_and_logger() -> anyhow::Result<()> {
    AsyncHandler::block_on(async {
        init_work_config().await;
        logging!(info, Type::Setup, "Initializing logger");
        logger::init().await?;
        Ok(())
    })
}

pub(crate) fn resolve_setup_sync() {
    AsyncHandler::spawn(|| async {
        AsyncHandler::spawn_blocking(init_scheme);
        AsyncHandler::spawn_blocking(server::embed_server);
        #[cfg(target_os = "linux")]
        AsyncHandler::spawn_blocking(watch_linux_theme_changed);
    });
}

pub(crate) fn resolve_setup_async() {
    AsyncHandler::spawn(resolve_setup);
}

#[tracing::instrument(skip_all, level = "info")]
async fn resolve_setup() {
    logging!(info, Type::ClashVergeRev, "Version: {}", env!("CARGO_PKG_VERSION"));
    let installation = first_launch::installation();
    let shown = first_launch::shown();

    #[cfg(target_os = "macos")]
    resolve_dock_show(&installation, shown.as_deref()).await;
    init_startup_script().await;
    #[cfg(target_os = "windows")]
    logging_error!(Type::Setup, crate::core::autostart::initialize_launch().await);
    init_service_manager().await;
    let config_initialized = init_verge_config_before_window().await;
    let silent = silent_start(&installation, shown.as_deref()).await;
    init_window(silent).await;
    if shown.as_deref() != Some(installation.as_str()) {
        logging_error!(Type::Setup, first_launch::remember(&installation));
    }
    feat::reconcile_startup_tun_availability().await;
    init_resources().await;
    if let Err(e) = init::init_dns_config().await {
        logging!(warn, Type::Setup, "DNS config initialization failed: {}", e);
    }
    if config_initialized {
        init_verge_config().await;
    }
    Config::verify_config_initialization().await;

    // Live before the core starts, so a service appearing mid-start is not missed.
    #[cfg(target_os = "macos")]
    crate::core::network_watch::start();

    let core_init = AsyncHandler::spawn(move || async move {
        init_core_manager().await;
        // The scheduler waits for the API, including recovery after a failed core start.
        feat::start_geodata_scheduler();
    });

    let _ = futures::join!(
        core_init,
        init_tray(),
        init_timer(),
        init_hotkey(),
        init_auto_lightweight_boot(silent),
        init_auto_backup(),
    );
    crate::core::AppUpdater::start_schedule();

    Handle::refresh_clash();
    refresh_tray_menu().await;
    logging_error!(Type::Setup, crate::core::network_icon::initialize().await);
    resolve_done();
}

pub async fn resolve_reset_async() -> Result<(), anyhow::Error> {
    CoreManager::global().stop_core().await?;

    #[cfg(target_os = "macos")]
    {
        use dns::restore_public_dns;
        restore_public_dns().await?;
    }

    Ok(())
}

fn init_scheme() {
    logging_error!(Type::Setup, init::init_scheme());
}

pub(crate) async fn resolve_scheme(param: &str) {
    logging_error!(Type::Setup, scheme::resolve_scheme(param).await);
}

pub(crate) fn pending_deep_link_import() -> Option<DeepLinkImportRequest> {
    scheme::pending_import()
}

pub(crate) fn answer_deep_link_import(id: u32, accept: bool) {
    scheme::answer_import(id, accept);
}

#[cfg(target_os = "linux")]
fn watch_linux_theme_changed() {
    match dark_light::subscribe() {
        Ok(watcher) => {
            for mode in watcher.iter() {
                use crate::core::notification;

                let theme = match mode {
                    dark_light::Mode::Light => tauri::Theme::Light,
                    dark_light::Mode::Dark => tauri::Theme::Dark,
                    dark_light::Mode::Unspecified => tauri::Theme::Light, // fallback to light
                };
                notification::NotificationSystem::send_event(
                    Handle::app_handle().clone(),
                    notification::FrontendEvent::ThemeChanged { theme },
                );
            }
        }
        Err(e) => {
            logging_error!(Type::Setup, "Fail to watch linux theme changed: {}", e);
        }
    }
}

async fn init_resources() {
    logging_error!(Type::Setup, init::init_resources().await);
}

async fn init_startup_script() {
    logging_error!(Type::Setup, init::startup_script().await);
}

async fn init_timer() {
    logging_error!(Type::Setup, Timer::global().init().await);
}

async fn init_hotkey() {
    let skip_register_hotkeys = !Config::verge().await.latest_arc().enable_global_hotkey.unwrap_or(true);
    logging_error!(Type::Setup, Hotkey::global().init(skip_register_hotkeys).await);
}

async fn init_auto_lightweight_boot(silent: bool) {
    logging_error!(Type::Setup, auto_lightweight_boot(silent).await);
}

async fn init_auto_backup() {
    logging_error!(Type::Setup, AutoBackupManager::global().init().await);
}

// Upstream has no session-end signal support on Linux; see crates/clash-verge-signal.
#[cfg(target_os = "linux")]
pub(crate) fn init_signal() {
    logging!(debug, Type::Setup, "Initializing signal handlers...");
    clash_verge_signal::register(feat::quit);
}

async fn init_work_config() {
    logging_error!(Type::Setup, init::init_config().await);
}

async fn init_tray() {
    logging_error!(Type::Setup, Tray::global().init().await);
}

async fn init_verge_config() {
    logging_error!(Type::Setup, Config::init_runtime_config().await);
}

async fn init_verge_config_before_window() -> bool {
    let result = Config::init_config_before_window().await;
    if let Err(error) = &result {
        Config::block_unverified_routing_startup(error).await;
    }
    let success = result.is_ok();
    logging_error!(Type::Setup, result);
    success
}

async fn init_service_manager() {
    clash_verge_service_ipc::set_config(Some(ServiceManager::config())).await;

    SERVICE_MANAGER.detect_startup_status().await;
}

async fn init_core_manager() -> bool {
    match CoreManager::global().init().await {
        Ok(initialized) => initialized,
        // The service setup that replaces Home asks for the missing service and says what it is
        // for; a raw start failure on top of it would only repeat that.
        Err(error)
            if error.is::<crate::core::service::KillSwitchNeedsService>()
                && matches!(
                    crate::core::runstate::RUN_STATE.state().health,
                    crate::core::runstate::ServiceHealth::NotInstalled
                ) =>
        {
            logging!(
                info,
                Type::Setup,
                "core waits for the service to be installed: {error:#}"
            );
            false
        }
        Err(error) => {
            logging!(error, Type::Setup, "core manager initialization failed: {error:#}");
            CoreManager::global().record_startup_error(CoreFailure::StartFailed(format!("{error:#}")));
            Handle::notice(NoticeStatus::CoreStartError, "");
            false
        }
    }
}

async fn refresh_tray_menu() {
    logging_error!(Type::Setup, Tray::global().update_part().await);
}

/// Silent start holds once this installation has shown the window: the first launch after an install or an update
/// shows it.
async fn silent_start(installation: &str, shown: Option<&str>) -> bool {
    let enabled = Config::verge().await.data_arc().enable_silent_start.unwrap_or(false);
    first_launch::starts_silently(enabled, shown, installation)
}

async fn init_window(silent: bool) {
    WindowManager::create_window(!silent).await;
}

#[cfg(target_os = "macos")]
async fn resolve_dock_show(installation: &str, shown: Option<&str>) {
    if silent_start(installation, shown).await {
        Handle::global().set_activation_policy_accessory();
    }
}

fn resolve_done() {
    RESOLVE_DONE.store(true, Ordering::Release);
}

pub(crate) fn is_resolve_done() -> bool {
    RESOLVE_DONE.load(Ordering::Acquire)
}
