use crate::{
    config::{Config, IClashTemp, IProfiles, IVerge},
    core::{CoreManager, backup, proxy_control, proxy_control::SystemProxyStateUnknown},
    process::AsyncHandler,
    utils::{
        dirs::{PathBufExec as _, app_home_dir, local_backup_dir, verge_path},
        help,
    },
};
use anyhow::{Result, anyhow};
use chrono::Utc;
use clash_verge_logging::{Type, logging, logging_error};
use reqwest_dav::list_cmd::ListFile;
use serde::Serialize;
use smartstring::alias::String;
use std::{
    io::{Read, Seek},
    path::PathBuf,
};
use tokio::fs;

#[derive(Debug, Serialize, specta::Type)]
pub struct LocalBackupFile {
    #[specta(type = std::string::String)]
    pub filename: String,
    #[specta(type = std::string::String)]
    pub path: String,
    #[specta(type = std::string::String)]
    pub last_modified: String,
    pub content_length: u64,
}

async fn restore_archive<R: Read + Seek + Send + 'static>(mut archive: zip::ZipArchive<R>) -> Result<()> {
    let _profile_write = crate::config::profiles::PROFILE_WRITE_LOCK.lock().await;
    let config_write = Config::lock_config_write().await;
    let current = Config::verge().await.data_arc();
    let destination = app_home_dir()?;
    let local = backup::LocalRestoreSettings::from(&**current);
    let pending = crate::core::kill_switch::recovery_pending()?;
    let keep_tun = pending || current.abysse_kill_switch == Some(true);
    // Both write guards stay held here until the blocking extraction and publication finish.
    AsyncHandler::spawn_blocking(move || {
        backup::extract_backup_with_protection(&mut archive, &destination, &local, pending)
    })
    .await
    .map_err(|err| anyhow!("Backup restore task failed: {err}"))??;

    // A broken restored `verge.yaml` is a restore failure, not a reason to load defaults.
    let mut restored = help::read_yaml::<IVerge>(&verge_path()?).await?;
    restored.name_subscription_route();
    // A partial archive may not contain a settings file at all.
    restored.abysse_kill_switch = current.abysse_kill_switch;
    if keep_tun {
        restored.enable_tun_mode = current.enable_tun_mode;
    }
    restored.webdav_url = current.webdav_url.clone();
    restored.webdav_username = current.webdav_username.clone();
    restored.webdav_password = current.webdav_password.clone();
    restored.save_file().await?;

    let restored_clash = IClashTemp::new().await;
    let clash_draft = Config::clash().await;
    clash_draft.edit_draft(|d| {
        *d = restored_clash.clone();
    });
    clash_draft.apply();

    let restored_profiles = IProfiles::new().await;
    let profiles_draft = Config::profiles().await;
    profiles_draft.edit_draft(|d| {
        *d = restored_profiles.clone();
    });
    profiles_draft.apply();

    let verge_draft = Config::verge().await;
    {
        verge_draft.edit_draft(|d| {
            *d = restored.clone();
        });
        verge_draft.apply();

        // Turn it off here; a failing core side effect below would otherwise skip this step.
        if !restored.enable_system_proxy.unwrap_or_default() {
            let result = async {
                let _lifecycle = CoreManager::global().lifecycle_lock.lock().await;
                proxy_control::apply().await?;
                proxy_control::refresh_guard().await
            }
            .await;
            if let Err(err) = result {
                logging!(error, Type::Backup, "Failed to turn the system proxy off: {err:#}");
                if SystemProxyStateUnknown::is_in(&err) {
                    return Err(err);
                }
            }
        }
    }

    // Restoring a file is not a request to arm or release the local owner's policy.
    restored.startup_script = None;
    restored.abysse_kill_switch = None;
    if keep_tun {
        restored.enable_tun_mode = None;
    }
    // Run configuration side effects without rewriting the already-restored file.
    let applied = super::apply_verge_patch_locked(&config_write, &restored, true).await;
    drop(config_write);
    if let Err(err) = applied {
        logging!(error, Type::Backup, "Failed to apply restored verge config: {err:#}");
        if keep_tun || SystemProxyStateUnknown::is_in(&err) {
            return Err(err);
        }
    } else if restored.enable_tun_mode.is_some() {
        super::reconcile_tun_availability().await;
    }
    logging_error!(Type::Config, Config::sync_dns_override().await);
    Ok(())
}

#[tracing::instrument(skip_all, level = "info")]
pub async fn create_backup_and_upload_webdav() -> Result<()> {
    let (file_name, content) = backup::create_backup_for_upload().await.map_err(|err| {
        logging!(error, Type::Backup, "Failed to create backup: {err:#}");
        err
    })?;

    if let Err(err) = backup::WebDavClient::global().upload(content, file_name).await {
        logging!(error, Type::Backup, "Failed to upload to WebDAV: {err:#}");
        backup::WebDavClient::global().reset();
        return Err(err);
    }

    Ok(())
}

pub async fn list_wevdav_backup() -> Result<Vec<ListFile>> {
    backup::WebDavClient::global().list().await.map_err(|err| {
        logging!(error, Type::Backup, "Failed to list WebDAV backup files: {err:#}");
        err
    })
}

pub async fn delete_webdav_backup(filename: String) -> Result<()> {
    backup::validate_webdav_backup_name(filename.as_str())?;
    let name = filename.to_string();
    backup::WebDavClient::global().delete(filename).await.map_err(|err| {
        logging!(
            error,
            Type::Backup,
            "Failed to delete WebDAV backup file {name}: {err:#}"
        );
        err
    })
}

#[tracing::instrument(skip_all, level = "info", fields(filename = %filename))]
pub async fn restore_webdav_backup(filename: String) -> Result<()> {
    backup::validate_webdav_backup_name(filename.as_str())?;
    let name = filename.to_string();
    let content = backup::WebDavClient::global()
        .download(filename)
        .await
        .map_err(|err| {
            logging!(
                error,
                Type::Backup,
                "Failed to download WebDAV backup file {name}: {err:#}"
            );
            err
        })?;

    restore_archive(zip::ZipArchive::new(std::io::Cursor::new(content))?).await
}

pub async fn create_local_backup() -> Result<()> {
    create_local_backup_with_namer(|name| name.to_string().into())
        .await
        .map(|_| ())
}

pub async fn create_local_backup_with_namer<F>(namer: F) -> Result<String>
where
    F: FnOnce(&str) -> String,
{
    let final_name = namer(backup::backup_file_name().as_str());
    backup::publish_local_backup(&app_home_dir()?, &local_backup_dir()?, final_name.as_str())
        .await
        .map_err(|err| {
            logging!(error, Type::Backup, "Failed to create local backup: {err:#}");
            err
        })
}

#[tracing::instrument(skip_all, level = "info", fields(source = %source))]
pub async fn import_local_backup(source: String) -> Result<String> {
    let source_path = PathBuf::from(source.as_str());
    let file_name = source_path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| anyhow!("Invalid backup file name"))?;
    backup::validate_local_backup_name(file_name)?;

    if !source_path.exists() {
        return Err(anyhow!("Backup file not found: {source}"));
    }
    if !source_path.is_file() {
        return Err(anyhow!("Backup path is not a file: {source}"));
    }

    let backup_dir = local_backup_dir()?;
    let target_path = backup_dir.join(file_name);

    if target_path == source_path {
        return Ok(file_name.to_string().into());
    }

    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).await?;
    }

    if target_path.exists() {
        return Err(anyhow!("Backup file already exists: {file_name}"));
    }

    fs::copy(&source_path, &target_path)
        .await
        .map_err(|err| anyhow!("Failed to import backup file: {err:#}"))?;

    Ok(file_name.to_string().into())
}

pub async fn list_local_backup() -> Result<Vec<LocalBackupFile>> {
    let backup_dir = local_backup_dir()?;
    if !backup_dir.exists() {
        return Ok(vec![]);
    }

    let mut backups = Vec::new();
    let mut dir = fs::read_dir(&backup_dir).await?;
    while let Some(entry) = dir.next_entry().await? {
        let path = entry.path();
        let metadata = entry.metadata().await?;
        if !metadata.is_file() {
            continue;
        }

        let file_name = match path.file_name().and_then(|name| name.to_str()) {
            Some(name) => name,
            None => continue,
        };
        let last_modified = metadata
            .modified()
            .map(|time| chrono::DateTime::<Utc>::from(time).to_rfc3339())
            .unwrap_or_default();
        backups.push(LocalBackupFile {
            filename: file_name.into(),
            path: path.to_string_lossy().into(),
            last_modified: last_modified.into(),
            content_length: metadata.len(),
        });
    }

    backups.sort_by(|a, b| b.filename.cmp(&a.filename));
    Ok(backups)
}

pub async fn delete_local_backup(filename: String) -> Result<()> {
    backup::validate_local_backup_name(filename.as_str())?;
    let backup_dir = local_backup_dir()?;
    let target_path = backup_dir.join(filename.as_str());
    if !target_path.exists() {
        logging!(debug, Type::Backup, "Local backup file not found: {}", filename);
        return Ok(());
    }
    target_path.remove_if_exists().await?;
    Ok(())
}

#[tracing::instrument(skip_all, level = "info", fields(filename = %filename))]
pub async fn restore_local_backup(filename: String) -> Result<()> {
    backup::validate_local_backup_name(filename.as_str())?;
    let backup_dir = local_backup_dir()?;
    let target_path = backup_dir.join(filename.as_str());
    if !target_path.exists() {
        return Err(anyhow!("Backup file not found: {}", filename));
    }

    let file = AsyncHandler::spawn_blocking(move || std::fs::File::open(&target_path)).await??;
    restore_archive(zip::ZipArchive::new(file)?).await
}

#[tracing::instrument(skip_all, level = "info", fields(filename = %filename, destination = %destination))]
pub async fn export_local_backup(filename: String, destination: String) -> Result<()> {
    backup::validate_local_backup_name(filename.as_str())?;
    let backup_dir = local_backup_dir()?;
    let source_path = backup_dir.join(filename.as_str());
    if !source_path.exists() {
        return Err(anyhow!("Backup file not found: {}", filename));
    }

    let dest_path = PathBuf::from(destination.as_str());
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).await?;
    }

    fs::copy(&source_path, &dest_path)
        .await
        .map(|_| ())
        .map_err(|err| anyhow!("Failed to export backup file: {err:#}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Creating a future does not run it, so no restore is performed here.
    #[test]
    fn restore_futures_fit_the_project_future_size_limit() {
        const LIMIT: usize = 16 * 1024;
        let sizes = [
            (
                "feat::restore_local_backup",
                std::mem::size_of_val(&restore_local_backup(String::new())),
            ),
            (
                "feat::restore_webdav_backup",
                std::mem::size_of_val(&restore_webdav_backup(String::new())),
            ),
            (
                "cmd::restore_local_backup",
                std::mem::size_of_val(&crate::cmd::restore_local_backup(std::string::String::new())),
            ),
            (
                "cmd::restore_webdav_backup",
                std::mem::size_of_val(&crate::cmd::restore_webdav_backup(std::string::String::new())),
            ),
        ];
        for (name, size) in sizes {
            eprintln!("future size {name}: {size}");
        }
        assert!(sizes.iter().all(|(_, size)| *size <= LIMIT), "{sizes:?}");
    }
}
