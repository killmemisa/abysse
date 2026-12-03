use crate::constants::files::DNS_CONFIG;
use crate::{
    config::{Config, IVerge, parse_encrypted_yaml},
    utils::dirs,
};
use anyhow::{Context as _, Error, ensure};
use arc_swap::{ArcSwap, ArcSwapOption};
use backon::{ConstantBuilder, Retryable as _};
use clash_verge_logging::{Type, logging};
use reqwest_dav::list_cmd::{ListEntity, ListFile, ListMultiStatus};
use smartstring::alias::String;
use std::{
    collections::HashMap,
    env::consts::OS,
    io::{Cursor, ErrorKind, Read, Seek, Write},
    path::Path,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tempfile::{NamedTempFile, TempDir};
use tokio::{fs, time::timeout};
use zip::{
    ZipArchive,
    read::{ExtractOptions, SymlinkExtractAction},
    write::SimpleFileOptions,
};

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod local_tests;
mod name;
mod paths;
mod publish;
#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod restore_tests;
mod startup_target;
#[cfg(test)]
mod upload_tests;

pub(crate) use name::{validate_local_backup_name, validate_webdav_backup_name};

const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

const TIMEOUT_UPLOAD: u64 = 300;
const TIMEOUT_DOWNLOAD: u64 = 300;
const TIMEOUT_LIST: u64 = 30;
const TIMEOUT_DELETE: u64 = 30;

#[derive(Clone)]
struct WebDavConfig {
    url: String,
    username: String,
    password: String,
}

#[derive(Debug, Clone, Copy, Hash, Eq, PartialEq)]
enum Operation {
    Upload,
    Download,
    List,
    Delete,
}

impl Operation {
    const fn timeout(&self) -> u64 {
        match self {
            Self::Upload => TIMEOUT_UPLOAD,
            Self::Download => TIMEOUT_DOWNLOAD,
            Self::List => TIMEOUT_LIST,
            Self::Delete => TIMEOUT_DELETE,
        }
    }
}

pub struct WebDavClient {
    config: ArcSwapOption<WebDavConfig>,
    clients: ArcSwap<HashMap<Operation, reqwest_dav::Client>>,
}

impl WebDavClient {
    pub fn global() -> &'static Self {
        static WEBDAV_CLIENT: OnceLock<WebDavClient> = OnceLock::new();
        WEBDAV_CLIENT.get_or_init(|| Self {
            config: ArcSwapOption::new(None),
            clients: ArcSwap::new(Arc::new(HashMap::new())),
        })
    }

    async fn get_client(&self, op: Operation) -> Result<reqwest_dav::Client, Error> {
        {
            let clients_map = self.clients.load();
            if let Some(client) = clients_map.get(&op) {
                return Ok(client.clone());
            }
        }

        let config = {
            let existing_config = self.config.load();

            if let Some(cfg_arc) = existing_config.clone() {
                (*cfg_arc).clone()
            } else {
                let verge = Config::verge().await.data_arc();
                if verge.webdav_url.is_none() || verge.webdav_username.is_none() || verge.webdav_password.is_none() {
                    let msg: String =
                        "Unable to create web dav client, please make sure the webdav config is correct".into();
                    return Err(anyhow::Error::msg(msg));
                }

                let config = WebDavConfig {
                    url: verge
                        .webdav_url
                        .clone()
                        .unwrap_or_default()
                        .trim_end_matches('/')
                        .into(),
                    username: verge.webdav_username.clone().unwrap_or_default(),
                    password: verge.webdav_password.clone().unwrap_or_default(),
                };

                self.config.store(Some(Arc::new(config.clone())));
                config
            }
        };

        let client = reqwest_dav::ClientBuilder::new()
            .set_agent(
                reqwest::Client::builder()
                    .use_rustls_tls()
                    .timeout(Duration::from_secs(op.timeout()))
                    .user_agent(format!("abysse/{APP_VERSION} ({OS} WebDAV-Client)"))
                    .redirect(reqwest::redirect::Policy::custom(|attempt| {
                        if attempt.previous().len() >= 5 {
                            attempt.error("重定向次数过多")
                        } else {
                            attempt.follow()
                        }
                    }))
                    .build()?,
            )
            .set_host(config.url.into())
            .set_auth(reqwest_dav::Auth::Basic(config.username.into(), config.password.into()))
            .build()?;

        // 直接使用 MKCOL；部分服务器的 depth-0 PROPFIND 会误报解码错误。
        if let Err(e) = client.mkcol(dirs::BACKUP_DIR).await {
            let (status_code, message) = match &e {
                reqwest_dav::Error::Decode(reqwest_dav::DecodeError::Server(server_err)) => {
                    (Some(server_err.response_code), Some(server_err.message.as_str()))
                }
                reqwest_dav::Error::Decode(reqwest_dav::DecodeError::StatusMismatched(status_err)) => {
                    (Some(status_err.response_code), None)
                }
                reqwest_dav::Error::Reqwest(http_err) => (http_err.status().map(|s| s.as_u16()), None),
                _ => (None, None),
            };

            // 409 表示父目录不存在，不能按消息启发式处理。
            if status_code == Some(409) {
                logging!(
                    warn,
                    Type::Backup,
                    "Backup directory cannot be created because its parent folder does not exist"
                );
                self.reset();
                return Err(anyhow::Error::msg(
                    "Failed to create backup directory: parent directory does not exist",
                ));
            }

            // 405 是标准的已存在响应；部分服务器只在消息里说明。
            let already_exists = status_code == Some(405)
                || message.is_some_and(|m| {
                    let m = m.to_ascii_lowercase();
                    m.contains("already exist") || m.contains("already taken")
                });

            if already_exists {
                logging!(info, Type::Backup, "Backup directory already exists");
            } else {
                logging!(warn, Type::Backup, "Failed to create backup directory: {}", e);
                self.reset();
                return Err(anyhow::Error::msg(format!("Failed to create backup directory: {}", e)));
            }
        } else {
            logging!(info, Type::Backup, "Successfully created backup directory");
        }

        {
            self.clients.rcu(|clients_map| {
                let mut new_map = (**clients_map).clone();
                new_map.insert(op, client.clone());
                Arc::new(new_map)
            });
        }

        Ok(client)
    }

    pub fn reset(&self) {
        self.config.store(None);
        self.clients.store(Arc::new(HashMap::new()));
    }

    pub async fn upload(&self, file_content: bytes::Bytes, file_name: String) -> Result<(), Error> {
        validate_webdav_backup_name(file_name.as_str())?;
        let client = self.get_client(Operation::Upload).await?;
        let webdav_path: String = format!("{}/{}", dirs::BACKUP_DIR, file_name).into();

        let backoff = ConstantBuilder::default()
            .with_delay(Duration::from_millis(500))
            .with_max_times(1);

        (|| async {
            timeout(
                Duration::from_secs(TIMEOUT_UPLOAD),
                client.put(&webdav_path, file_content.clone()),
            )
            .await??;
            Ok::<(), Error>(())
        })
        .retry(backoff)
        .notify(|err, dur| {
            logging!(warn, Type::Backup, "Upload failed: {err}, retrying in {dur:?}");
        })
        .await
    }

    pub async fn download(&self, filename: String) -> Result<bytes::Bytes, Error> {
        validate_webdav_backup_name(filename.as_str())?;
        let client = self.get_client(Operation::Download).await?;
        let path = format!("{}/{}", dirs::BACKUP_DIR, filename);

        let fut = async {
            let response = client.get(path.as_str()).await?;
            Ok::<_, Error>(response.bytes().await?)
        };

        timeout(Duration::from_secs(TIMEOUT_DOWNLOAD), fut).await?
    }

    pub async fn list(&self) -> Result<Vec<ListFile>, Error> {
        let client = self.get_client(Operation::List).await?;
        let path = format!("{}/", dirs::BACKUP_DIR);

        let fut = async {
            let response = client.list_raw(path.as_str(), reqwest_dav::Depth::Number(1)).await?;
            let status = response.status();
            if !status.is_success() {
                return Err(reqwest_dav::Error::Decode(reqwest_dav::DecodeError::StatusMismatched(
                    reqwest_dav::StatusMismatchedError {
                        response_code: status.as_u16(),
                        expected_code: 207,
                    },
                )));
            }

            let xml = response.text().await?;
            let files = parse_webdav_list(&xml)?;
            let mut final_files = Vec::new();
            for file in files {
                if let ListEntity::File(file) = file {
                    final_files.push(file);
                }
            }
            Ok::<Vec<ListFile>, reqwest_dav::Error>(final_files)
        };

        Ok(timeout(Duration::from_secs(TIMEOUT_LIST), fut).await??)
    }

    pub async fn delete(&self, file_name: String) -> Result<(), Error> {
        validate_webdav_backup_name(file_name.as_str())?;
        let client = self.get_client(Operation::Delete).await?;
        let path = format!("{}/{}", dirs::BACKUP_DIR, file_name);

        let fut = client.delete(&path);
        timeout(Duration::from_secs(TIMEOUT_DELETE), fut).await??;
        Ok(())
    }
}

fn parse_webdav_list(xml: &str) -> Result<Vec<ListEntity>, reqwest_dav::Error> {
    // Some WebDAV servers emit RFC 2822's numeric UTC offset instead of HTTP-date's `GMT`.
    let normalized_xml = xml.replace(" +0000</", " GMT</");
    let multi_status: ListMultiStatus = reqwest_dav::re_exports::serde_xml_rs::from_str(&normalized_xml)?;
    multi_status.responses.into_iter().map(ListEntity::try_from).collect()
}

#[derive(Default, serde::Deserialize)]
pub(crate) struct LocalRestoreSettings {
    startup_script: Option<String>,
    abysse_kill_switch: Option<bool>,
    enable_tun_mode: Option<bool>,
}

impl From<&IVerge> for LocalRestoreSettings {
    fn from(settings: &IVerge) -> Self {
        Self {
            startup_script: settings.startup_script.clone(),
            abysse_kill_switch: settings.abysse_kill_switch,
            enable_tun_mode: settings.enable_tun_mode,
        }
    }
}

fn saved_local_settings(destination: &Path) -> Result<LocalRestoreSettings, Error> {
    let path = destination.join(dirs::VERGE_CONFIG);
    let Some(metadata) = publish::metadata(&path)? else {
        return Ok(LocalRestoreSettings::default());
    };
    ensure!(metadata.is_file(), "Expected a regular local verge.yaml");
    let yaml = std::fs::read(&path)?;
    let document: serde_yaml_ng::Mapping =
        serde_yaml_ng::from_slice(&yaml).context("Cannot read the local startup script setting")?;
    serde_yaml_ng::from_value(serde_yaml_ng::Value::Mapping(document)).context("Cannot read the local restore settings")
}

/// The settings `verge.yaml` keeps encrypted with the key of the installation that wrote them. The
/// key never goes into a backup, which may leave the machine over WebDAV.
const ENCRYPTED_SETTINGS: [&str; 4] = [LOCAL_PORT_PASSWORD, "webdav_url", "webdav_username", "webdav_password"];
const LOCAL_PORT_PASSWORD: &str = "abysse_local_port_password";

/// Removes the encrypted settings the key at `key_path` cannot open, and reports their names.
fn drop_unreadable_secrets(document: &mut serde_yaml_ng::Mapping, key_path: &Path) -> Result<Vec<&'static str>, Error> {
    let mut dropped = Vec::new();
    for name in ENCRYPTED_SETTINGS {
        let Some(serde_yaml_ng::Value::String(encrypted)) = document.get(name) else {
            continue;
        };
        if !encrypted.is_empty() && !crate::config::opens_with(encrypted, key_path)? {
            document.remove(name);
            dropped.push(name);
        }
    }
    // Without its password the port stays closed; opening it again makes a new one.
    if dropped.contains(&LOCAL_PORT_PASSWORD) {
        document.insert("abysse_local_port_open".into(), false.into());
    }
    Ok(dropped)
}

fn prepare_restored_verge(
    path: &Path,
    local: &LocalRestoreSettings,
    keep_tun: bool,
    key_path: &Path,
) -> Result<(), Error> {
    const INVALID: &str = "Invalid settings in verge.yaml";
    let bytes = std::fs::read(path)?;
    let yaml = std::str::from_utf8(&bytes).map_err(|_| Error::msg(INVALID))?;
    // Edit the on-disk representation so existing credential ciphertext and unknown settings survive.
    let mut document: serde_yaml_ng::Mapping = serde_yaml_ng::from_str(yaml).map_err(|_| Error::msg(INVALID))?;
    let dropped = drop_unreadable_secrets(&mut document, key_path)?;
    let settings =
        parse_encrypted_yaml::<IVerge>(&serde_yaml_ng::to_string(&document)?).map_err(|_| Error::msg(INVALID))?;
    let selected = local.startup_script.as_deref();
    if dropped.is_empty()
        && settings.startup_script.as_deref() == selected
        && settings.abysse_kill_switch == local.abysse_kill_switch
        && (!keep_tun || settings.enable_tun_mode == local.enable_tun_mode)
    {
        return Ok(());
    }
    if !dropped.is_empty() {
        let port = if dropped.contains(&LOCAL_PORT_PASSWORD) {
            "; the local port is closed"
        } else {
            ""
        };
        logging!(
            warn,
            Type::Backup,
            "Restoring without {}, encrypted with another installation's key{port}",
            dropped.join(", ")
        );
    }

    let key = serde_yaml_ng::Value::from("startup_script");
    if let Some(script) = selected {
        document.insert(key, serde_yaml_ng::Value::from(script));
    } else {
        document.remove(&key);
    }
    let mut keep_local = |name: &str, value: Option<bool>| {
        let key = serde_yaml_ng::Value::from(name);
        if let Some(value) = value {
            document.insert(key, value.into());
        } else {
            document.remove(&key);
        }
    };
    keep_local("abysse_kill_switch", local.abysse_kill_switch);
    if keep_tun {
        keep_local("enable_tun_mode", local.enable_tun_mode);
    }
    let yaml = serde_yaml_ng::to_string(&document)?;
    let verified = parse_encrypted_yaml::<IVerge>(&yaml).map_err(|_| Error::msg(INVALID))?;
    ensure!(
        verified.startup_script.as_deref() == selected
            && verified.abysse_kill_switch == local.abysse_kill_switch
            && (!keep_tun || verified.enable_tun_mode == local.enable_tun_mode),
        "Cannot preserve local startup or protection settings"
    );
    std::fs::write(path, yaml)?;
    Ok(())
}

/// A backup from 1.1.2 or earlier holds the DNS preset that startup replaces; replacing it here keeps
/// it out of the session that restores the backup.
fn prepare_restored_dns(path: &Path) -> Result<(), Error> {
    let bytes = std::fs::read(path)?;
    if let Ok(saved) = std::str::from_utf8(&bytes)
        && let Some(file) = crate::utils::init::replace_earlier_dns_config(saved)?
    {
        std::fs::write(path, file)?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn extract_backup<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    destination: &Path,
    active_startup_script: Option<&str>,
) -> Result<(), Error> {
    let mut local = saved_local_settings(destination)?;
    local.startup_script = active_startup_script.map(Into::into);
    extract_backup_with_protection(archive, destination, &local, false)
}

pub(crate) fn extract_backup_with_protection<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    destination: &Path,
    local: &LocalRestoreSettings,
    pending_protection: bool,
) -> Result<(), Error> {
    let entries = paths::validate_backup_paths(archive)?;
    archive
        .validate_header_consistency()
        .map_err(|_| Error::msg("Inconsistent backup archive headers"))?;

    let workspace = publish::workspace(destination)?;
    let staged = workspace.path().join("staged");
    let options = ExtractOptions::default()
        .enforce_header_consistency(true)
        .symlink_action(SymlinkExtractAction::NoExtract);
    archive.extract_with_options(&staged, options)?;

    let saved = saved_local_settings(destination)?;
    ensure!(saved.startup_script == local.startup_script, "Active and saved startup script settings differ");
    if let Some(script) = local.startup_script.as_deref() {
        startup_target::check(destination, &entries, script)?;
    }
    for (path, _) in &entries {
        if path.to_str().is_some_and(|name| paths::matches_component(name, dirs::VERGE_CONFIG)) {
            prepare_restored_verge(
                &staged.join(path),
                local,
                pending_protection || local.abysse_kill_switch == Some(true),
                &destination.join(dirs::ENCRYPTION_KEY),
            )?;
        } else if path.to_str().is_some_and(|name| paths::matches_component(name, DNS_CONFIG)) {
            prepare_restored_dns(&staged.join(path))?;
        }
    }

    publish::publish(workspace, destination, entries)
}

pub(crate) fn backup_file_name() -> String {
    let now = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S").to_string();
    format!("{OS}-backup-{now}.zip").into()
}

pub(crate) async fn create_backup_for_upload() -> Result<(String, bytes::Bytes), Error> {
    let name = backup_file_name();
    let content = create_webdav_backup(&dirs::app_home_dir()?).await?;
    Ok((name, content))
}

async fn create_webdav_backup(root: &Path) -> Result<bytes::Bytes, Error> {
    let writer = write_backup(Cursor::new(Vec::new()), root).await?;
    Ok(bytes::Bytes::from(writer.into_inner()))
}

pub(crate) async fn publish_local_backup(root: &Path, backup_dir: &Path, name: &str) -> Result<String, Error> {
    validate_local_backup_name(name)?;
    let staging = TempDir::new_in(backup_dir)?;
    let result = async {
        let mut archive = NamedTempFile::new_in(staging.path())?;
        write_backup(archive.as_file_mut(), root).await?;
        persist_local_backup(archive, backup_dir, name)
    }
    .await;

    if let Err(err) = staging.close() {
        logging!(warn, Type::Backup, "Failed to remove local backup staging directory: {err}");
    }
    result
}

fn persist_local_backup(mut archive: NamedTempFile, backup_dir: &Path, name: &str) -> Result<String, Error> {
    let (stem, extension) = name.rsplit_once('.').ok_or_else(|| Error::msg("Missing backup extension"))?;
    let mut candidate = String::from(name);
    let mut suffix = 2u64;
    loop {
        match archive.persist_noclobber(backup_dir.join(candidate.as_str())) {
            Ok(_) => return Ok(candidate),
            Err(err) if err.error.kind() == ErrorKind::AlreadyExists => {
                archive = err.file;
                candidate = format!("{stem}-{suffix}.{extension}").into();
                suffix += 1;
            }
            Err(err) => return Err(err.error.into()),
        }
    }
}

async fn write_backup<W: Write + Seek>(writer: W, root: &Path) -> Result<W, Error> {
    let mut zip = zip::ZipWriter::new(writer);
    zip.add_directory("profiles/", SimpleFileOptions::default())?;
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);

    if let Ok(mut entries) = fs::read_dir(root.join("profiles")).await {
        while let Some(entry) = entries.next_entry().await? {
            let path = entry.path();
            if path.is_file() {
                let file_name_os = entry.file_name();
                let file_name = file_name_os
                    .to_str()
                    .ok_or_else(|| anyhow::Error::msg("Invalid file name encoding"))?;
                let backup_path = format!("profiles/{}", file_name);
                zip.start_file(backup_path, options)?;
                let file_content = fs::read(&path).await?;
                zip.write_all(&file_content)?;
            }
        }
    }
    zip.start_file(dirs::CLASH_CONFIG, options)?;
    zip.write_all(fs::read(root.join(dirs::CLASH_CONFIG)).await?.as_slice())?;

    let verge_text = fs::read_to_string(root.join(dirs::VERGE_CONFIG)).await?;
    let mut verge_config: serde_json::Value = serde_yaml_ng::from_str(&verge_text)?;
    if let Some(obj) = verge_config.as_object_mut() {
        obj.remove("webdav_username");
        obj.remove("webdav_password");
        obj.remove("webdav_url");
    }
    zip.start_file(dirs::VERGE_CONFIG, options)?;
    zip.write_all(serde_yaml_ng::to_string(&verge_config)?.as_bytes())?;

    let dns_config_path = root.join(DNS_CONFIG);
    if dns_config_path.exists() {
        zip.start_file(DNS_CONFIG, options)?;
        zip.write_all(fs::read(&dns_config_path).await?.as_slice())?;
    }

    zip.start_file(dirs::PROFILE_YAML, options)?;
    zip.write_all(fs::read(root.join(dirs::PROFILE_YAML)).await?.as_slice())?;
    Ok(zip.finish()?)
}
