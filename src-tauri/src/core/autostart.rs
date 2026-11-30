use crate::{config::Config, core::handle::Handle};
#[cfg(target_os = "windows")]
use crate::{process::AsyncHandler, utils::schtasks};
use anyhow::Result;
use clash_verge_logging::{Type, logging, logging_error};
#[cfg(not(target_os = "windows"))]
use tauri_plugin_autostart::ManagerExt as _;
#[cfg(target_os = "windows")]
use tauri_plugin_clash_verge_sysinfo::is_current_app_handle_admin;

pub async fn update_launch() -> Result<()> {
    let enable_auto_launch = { Config::verge().await.latest_arc().enable_auto_launch };
    let is_enable = enable_auto_launch.unwrap_or(true);
    logging!(info, Type::System, "Setting auto-launch enabled state to: {is_enable}");

    #[cfg(target_os = "windows")]
    {
        let is_admin = is_current_app_handle_admin(Handle::app_handle());
        schtasks::set_auto_launch(is_enable, is_admin).await?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let app_handle = Handle::app_handle();
        let autostart_manager = app_handle.autolaunch();
        if is_enable {
            logging_error!(Type::System, "{:?}", autostart_manager.enable());
        } else {
            logging_error!(Type::System, "{:?}", autostart_manager.disable());
        }
    }

    Ok(())
}

#[cfg(target_os = "windows")]
pub async fn initialize_launch() -> Result<()> {
    let verge = Config::verge().await;
    let config = verge.data_arc();
    let enabled = config.enable_auto_launch.unwrap_or(true);
    if config.abysse_autostart_initialized == Some(true) {
        // An update, a move or a reinstall can leave the task on an old path or remove it.
        // Checking that runs schtasks, so it must not hold up startup.
        AsyncHandler::spawn(move || async move {
            logging_error!(Type::Setup, register_if_needed(true, enabled).await);
        });
        return Ok(());
    }

    // Register the default once while respecting an explicitly disabled saved preference.
    register_if_needed(false, enabled).await?;
    verge
        .with_data_modify(|mut config| async move {
            config.enable_auto_launch.get_or_insert(true);
            config.abysse_autostart_initialized = Some(true);
            config.save_file().await?;
            Ok((config, ()))
        })
        .await
}

#[cfg(target_os = "windows")]
async fn register_if_needed(initialized: bool, enabled: bool) -> Result<()> {
    if schtasks::startup_needs_registration(initialized, enabled)? {
        if initialized {
            logging!(
                info,
                Type::Setup,
                "No auto-launch task starts this executable, registering it again"
            );
        }
        update_launch().await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::config::{IClashTemp, IVerge};

    #[test]
    fn initial_preferences_launch_the_app_without_enabling_network_modes() {
        let verge = IVerge::template();
        let core = IClashTemp::template();
        assert_eq!(verge.enable_auto_launch, Some(true));
        assert!(!verge.enable_tun_mode.unwrap_or(false));
        assert_eq!(verge.enable_system_proxy, Some(false));
        assert_eq!(core.0.get("ipv6").and_then(serde_yaml_ng::Value::as_bool), Some(false));
    }
}
