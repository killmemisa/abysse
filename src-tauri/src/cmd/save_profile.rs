use super::CmdResult;
use crate::{
    cmd::StringifyErr as _,
    cmd::validate::{ValidationNoticeTarget, handle_validation_notice},
    config::{Config, IProfiles, PrfItem, profiles::PROFILE_WRITE_LOCK},
    core::auto_backup::{AutoBackupManager, AutoBackupTrigger},
    core::{
        CoreManager, handle,
        validate::{CoreConfigValidator, ValidationOutcome},
    },
    utils::{dirs, help},
};
use anyhow::Context as _;
use clash_verge_logging::{Type, logging, logging_error};
use nanoid::nanoid;
use scopeguard::guard;
use smartstring::alias::String;
use tokio::fs;

/// 保存profiles的配置
#[tauri::command]
#[specta::specta]
pub async fn save_profile_file(
    index: std::string::String,
    file_data: Option<std::string::String>,
) -> CmdResult<ValidationOutcome> {
    let index: String = index.into();
    let file_data = file_data.map(String::from);
    let file_data = match file_data {
        Some(d) => d,
        None => return Ok(ValidationOutcome::Valid),
    };

    let backup_trigger = match index.as_str() {
        "Merge" => Some(AutoBackupTrigger::GlobalMerge),
        "Script" => Some(AutoBackupTrigger::GlobalScript),
        _ => None,
    };

    let profile_write_guard = PROFILE_WRITE_LOCK.lock().await;

    // 在异步操作前获取必要元数据并释放锁
    let (rel_path, is_merge_file, is_script_file, affects_runtime) = {
        let profiles = Config::profiles().await;
        let profiles_guard = profiles.latest_arc();
        let item = profiles_guard.get_item(&index).stringify_err()?;
        let is_merge = item.itype.as_ref().is_some_and(|t| t == "merge");
        let path = item.file.clone().ok_or("file field is null")?;
        let is_script = item.itype.as_ref().is_some_and(|t| t == "script") || path.ends_with(".js");
        let affects_runtime = profile_affects_runtime(&profiles_guard, &index);
        (path, is_merge, is_script, affects_runtime)
    };

    let profiles_dir = dirs::app_profiles_dir().stringify_err()?;
    let file_path = profiles_dir.join(rel_path.as_str());

    // 读取原始内容（在释放profiles_guard后进行）
    let original_existed = fs::try_exists(&file_path).await.map_err(|err| {
        String::from(format!(
            "failed to check profile file \"{}\": {err}",
            file_path.display()
        ))
    })?;
    let original_content = if original_existed {
        PrfItem {
            file: Some(rel_path.clone()),
            ..Default::default()
        }
        .read_file()
        .await
        .stringify_err()?
    } else {
        String::new()
    };

    let (target, file_type) = if is_script_file {
        (ValidationNoticeTarget::Script, "脚本文件")
    } else if is_merge_file {
        (ValidationNoticeTarget::Merge, "合并配置文件")
    } else {
        (ValidationNoticeTarget::Runtime, "YAML配置文件")
    };

    let written = write_validated(&file_path, &file_data, |path| async move {
        CoreConfigValidator::validate_config_file_outcome(&path, Some(is_merge_file)).await
    })
    .await;
    let changes_applied = match written {
        Ok(outcome) if outcome.is_valid() => {
            handle_saved_profile_file(&file_path, &original_content, original_existed, affects_runtime).await?
        }
        Ok(outcome) => {
            logging!(warn, Type::Config, "[cmd配置save] 文件验证失败: {}", outcome);
            handle_validation_notice(&outcome, target, file_type);
            outcome
        }
        Err(e) => {
            logging!(error, Type::Config, "[cmd配置save] 保存或验证过程发生错误: {e:#}");
            return Err(e.to_string().into());
        }
    };
    drop(profile_write_guard);

    if changes_applied.is_valid()
        && let Some(trigger) = backup_trigger
    {
        AutoBackupManager::trigger_backup(trigger);
    }

    Ok(changes_applied)
}

/// The validator picks the file type from the extension, so the candidate is staged next to the
/// target under the same file name suffix; the live file is replaced only after it is accepted.
async fn write_validated<F, Fut>(
    file_path: &std::path::Path,
    file_data: &str,
    validate: F,
) -> anyhow::Result<ValidationOutcome>
where
    F: FnOnce(std::string::String) -> Fut,
    Fut: std::future::Future<Output = anyhow::Result<ValidationOutcome>>,
{
    let file_name = file_path
        .file_name()
        .and_then(|name| name.to_str())
        .with_context(|| format!("invalid profile file path \"{}\"", file_path.display()))?;
    let staged = guard(
        file_path.with_file_name(format!(".tmp-{}-{file_name}", nanoid!(8))),
        |path| {
            let _ = std::fs::remove_file(path);
        },
    );
    fs::write(staged.as_path(), file_data)
        .await
        .with_context(|| format!("failed to stage profile file \"{}\"", file_path.display()))?;

    let outcome = validate(staged.to_string_lossy().to_string()).await?;
    if outcome.is_valid() {
        help::save_yaml_str(file_path, file_data).await?;
    }
    Ok(outcome)
}

async fn restore_original(
    file_path: &std::path::Path,
    original_content: &str,
    original_existed: bool,
) -> CmdResult<()> {
    if original_existed {
        help::save_yaml_str(file_path, original_content).await.stringify_err()
    } else {
        fs::remove_file(file_path).await.stringify_err()
    }
}

fn profile_affects_runtime(profiles: &IProfiles, index: &str) -> bool {
    let Some(current_uid) = profiles.current.as_ref() else {
        return false;
    };
    if current_uid == index {
        return true;
    }

    let Ok(item) = profiles.get_item(current_uid) else {
        return false;
    };
    [
        item.current_merge().map_or("Merge", String::as_str),
        item.current_script().map_or("Script", String::as_str),
        item.current_rules().map_or("Rules", String::as_str),
        item.current_proxies().map_or("Proxies", String::as_str),
        item.current_groups().map_or("Groups", String::as_str),
    ]
    .contains(&index)
}

async fn handle_saved_profile_file(
    file_path: &std::path::Path,
    original_content: &str,
    original_existed: bool,
    affects_runtime: bool,
) -> CmdResult<ValidationOutcome> {
    if !affects_runtime {
        return Ok(ValidationOutcome::Valid);
    }

    logging!(
        info,
        Type::Config,
        "[cmd配置save] 保存项影响当前运行时配置，开始统一应用"
    );
    match CoreManager::global().update_config_forced().await {
        Ok(outcome) if outcome.is_valid() => {
            logging_error!(Type::Config, Config::sync_dns_override().await);
            handle::Handle::refresh_clash();
            Ok(ValidationOutcome::Valid)
        }
        Ok(outcome) => {
            logging!(warn, Type::Config, "[cmd配置save] 运行时配置应用失败: {}", outcome);
            restore_original(file_path, original_content, original_existed).await?;
            handle_validation_notice(&outcome, ValidationNoticeTarget::Runtime, "运行时配置");
            Ok(outcome)
        }
        Err(err) => {
            logging!(error, Type::Config, "[cmd配置save] 运行时配置应用错误: {err:#}");
            restore_original(file_path, original_content, original_existed).await?;
            Err(err.to_string().into())
        }
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    fn fixture_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("abysse-save-profile-{}", nanoid::nanoid!(8)));
        std::fs::create_dir_all(&dir).expect("create fixture dir");
        dir
    }

    fn entries(dir: &std::path::Path) -> Vec<std::string::String> {
        std::fs::read_dir(dir)
            .expect("read dir")
            .map(|e| e.expect("entry").file_name().to_string_lossy().to_string())
            .collect()
    }

    #[tokio::test]
    async fn rejected_content_never_replaces_live_file() {
        let dir = fixture_dir();
        let live = dir.join("merge.yaml");
        let original = b"# original\r\nrules: []\r\n";
        std::fs::write(&live, original).expect("seed");

        let live_probe = live.clone();
        let outcome = write_validated(&live, "broken: [", move |_staged| async move {
            assert_eq!(
                std::fs::read(&live_probe).expect("live readable during validation"),
                original,
                "live file must stay untouched while the candidate is validated"
            );
            Ok(ValidationOutcome::invalid_from_message("bad yaml"))
        })
        .await
        .expect("write");

        assert!(!outcome.is_valid());
        assert_eq!(std::fs::read(&live).expect("read"), original);
        assert_eq!(entries(&dir), vec!["merge.yaml".to_string()]);
        std::fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[tokio::test]
    async fn validation_error_keeps_live_file_and_leaves_no_staging_file() {
        let dir = fixture_dir();
        let live = dir.join("script.js");
        let original = b"function main(c) { return c; }\n";
        std::fs::write(&live, original).expect("seed");

        let live_probe = live.clone();
        let result = write_validated(&live, "new", move |staged| async move {
            assert!(staged.ends_with("script.js"), "staged file must keep the extension");
            assert_eq!(std::fs::read(&live_probe).expect("live readable"), original);
            Err(anyhow::anyhow!("validator crashed"))
        })
        .await;

        assert!(result.is_err());
        assert_eq!(std::fs::read(&live).expect("read"), original);
        assert_eq!(entries(&dir), vec!["script.js".to_string()]);
        std::fs::remove_dir_all(&dir).expect("cleanup");
    }

    #[tokio::test]
    async fn accepted_content_replaces_live_file_and_creates_missing_file() {
        let dir = fixture_dir();
        let live = dir.join("rules.yaml");
        std::fs::write(&live, "old: 1\n").expect("seed");

        let outcome = write_validated(&live, "new: 2\n", |_staged| async { Ok(ValidationOutcome::Valid) })
            .await
            .expect("write");
        assert!(outcome.is_valid());
        assert_eq!(std::fs::read_to_string(&live).expect("read"), "new: 2\n");

        let fresh = dir.join("fresh.yaml");
        write_validated(&fresh, "a: 1\n", |_staged| async { Ok(ValidationOutcome::Valid) })
            .await
            .expect("write");
        assert_eq!(std::fs::read_to_string(&fresh).expect("read"), "a: 1\n");

        let mut names = entries(&dir);
        names.sort();
        assert_eq!(names, vec!["fresh.yaml".to_string(), "rules.yaml".to_string()]);
        std::fs::remove_dir_all(&dir).expect("cleanup");
    }
}
