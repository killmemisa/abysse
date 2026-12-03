//! The servers of a subscription as the person tuned them: one TLS fingerprint for all, and edits
//! of single servers. For the running subscription a change takes effect only once the core has
//! accepted the config it makes; otherwise the previous choice stays.

use std::collections::BTreeMap;

use clash_verge_logging::{Type, logging_error};
use serde_json::Value as Json;
use serde_yaml_ng::{Mapping, Value};

use super::{CmdResult, coded_error};
use crate::{
    config::{
        Config, PrfItem, ProfileFingerprint, ServerEdit,
        profiles::{self, PROFILE_WRITE_LOCK},
    },
    core::{
        CoreManager,
        notify::{Refresh, announce},
        validate::ValidationOutcome,
    },
};

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, specta::Type)]
pub struct ServerMark {
    /// Shown in place of the name.
    pub label: Option<std::string::String>,
    /// Some keys of the server differ from the subscription's.
    pub edited: bool,
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
pub struct ServerSettings {
    /// The server as the core runs it.
    #[specta(type = std::collections::HashMap<std::string::String, crate::ipc::JsonValue>)]
    pub current: BTreeMap<std::string::String, Json>,
    /// The server as the subscription gives it, before the person's choices and Abysse's fixes.
    #[specta(type = std::collections::HashMap<std::string::String, crate::ipc::JsonValue>)]
    pub base: BTreeMap<std::string::String, Json>,
    pub edit: Option<ServerEdit>,
    /// The fingerprint chosen for the whole subscription.
    pub fingerprint: Option<ProfileFingerprint>,
}

/// The names shown in place of server names, and the servers with edits, in the running config.
#[tauri::command]
#[specta::specta]
pub async fn get_server_marks() -> BTreeMap<std::string::String, ServerMark> {
    let runtime = Config::runtime().await.latest_arc();
    marks(&runtime.servers)
}

/// One server of the running subscription, for its settings.
#[tauri::command]
#[specta::specta]
pub async fn get_server_settings(
    profile_uid: std::string::String,
    name: std::string::String,
) -> CmdResult<ServerSettings> {
    let profiles = Config::profiles().await.latest_arc();
    if profiles.current.as_deref() != Some(profile_uid.as_str()) {
        return Err(coded_error(
            "SERVER_NOT_RUNNING",
            "the subscription is not the running one",
        ));
    }
    let item = profiles
        .get_item(&profile_uid)
        .map_err(|error| coded_error("SERVER_NOT_RUNNING", error))?;
    let (current, base) = running_server(&name).await?;
    Ok(ServerSettings {
        current: to_json(&current),
        base: to_json(&base),
        edit: item.servers.as_ref().and_then(|servers| servers.get(&name)).cloned(),
        fingerprint: item.fingerprint,
    })
}

/// Keeps the person's edit of one server of the running subscription; none drops it.
#[tauri::command]
#[specta::specta]
pub async fn set_server_edit(
    profile_uid: std::string::String,
    name: std::string::String,
    edit: Option<ServerEdit>,
) -> CmdResult<ValidationOutcome> {
    let edit = edit.and_then(ServerEdit::normalized);
    if let Some(edit) = &edit {
        let running = Config::profiles().await.latest_arc().current.as_deref() == Some(profile_uid.as_str());
        if !running {
            return Err(coded_error(
                "SERVER_NOT_RUNNING",
                "the subscription is not the running one",
            ));
        }
        let (_, base) = running_server(&name).await?;
        edit.validate(&base)
            .map_err(|error| coded_error("SERVER_EDIT_INVALID", error))?;
    }
    tune(profile_uid, move |item| {
        let mut servers = item.servers.take().unwrap_or_default();
        match edit {
            Some(edit) => servers.insert(name, edit),
            None => servers.remove(&name),
        };
        item.servers = (!servers.is_empty()).then_some(servers);
    })
    .await
}

/// One TLS fingerprint for every node of a subscription; none leaves each node the subscription's.
#[tauri::command]
#[specta::specta]
pub async fn set_profile_fingerprint(
    profile_uid: std::string::String,
    fingerprint: Option<ProfileFingerprint>,
) -> CmdResult<ValidationOutcome> {
    tune(profile_uid, move |item| item.fingerprint = fingerprint).await
}

/// Drops every server edit of a subscription, including those of servers it no longer has.
#[tauri::command]
#[specta::specta]
pub async fn reset_server_edits(profile_uid: std::string::String) -> CmdResult<ValidationOutcome> {
    tune(profile_uid, |item| item.servers = None).await
}

async fn tune(uid: std::string::String, change: impl FnOnce(&mut PrfItem) + Send) -> CmdResult<ValidationOutcome> {
    let write = PROFILE_WRITE_LOCK.lock().await;
    let result = Config::profiles()
        .await
        .with_data_modify(|mut candidate| async move {
            let original = candidate.clone();
            candidate.tune_servers(&uid, change)?;
            if candidate.current.as_deref() != Some(uid.as_str()) {
                candidate.save_file().await?;
                return Ok((candidate, Ok(None)));
            }
            match CoreManager::global()
                .update_config_forced_with_profiles(&candidate, &original)
                .await?
            {
                Ok(guard) => Ok((candidate, Ok(Some(guard)))),
                Err(outcome) => Ok((original, Err(outcome))),
            }
        })
        .await
        .map_err(|error| coded_error("SERVER_TUNING_FAILED", error))?;
    let applied = match result {
        Ok(applied) => applied,
        Err(outcome) => return Ok(outcome),
    };
    if let Some(guard) = applied {
        profiles::activate_selected_nodes();
        drop(guard);
        logging_error!(Type::Config, Config::sync_dns_override().await);
        announce(Refresh::Proxies);
    }
    drop(write);
    announce(Refresh::Profiles);
    Ok(ValidationOutcome::Valid)
}

async fn running_server(name: &str) -> CmdResult<(Mapping, Mapping)> {
    Config::runtime().await.latest_arc().server(name).ok_or_else(|| {
        coded_error(
            "SERVER_NOT_EDITABLE",
            "the server comes from a proxy provider or is gone",
        )
    })
}

fn marks(servers: &crate::enhance::servers::ServerMarks) -> BTreeMap<std::string::String, ServerMark> {
    let mut marks: BTreeMap<_, _> = servers
        .labels
        .iter()
        .map(|(name, label)| {
            let mark = ServerMark {
                label: Some(label.clone()),
                edited: servers.edited.contains(name),
            };
            (name.clone(), mark)
        })
        .collect();
    for name in &servers.edited {
        marks.entry(name.clone()).or_insert(ServerMark {
            label: None,
            edited: true,
        });
    }
    marks
}

fn to_json(server: &Mapping) -> BTreeMap<std::string::String, Json> {
    server
        .iter()
        .filter_map(|(key, value)| {
            let key = key.as_str()?.to_owned();
            let value = match value {
                Value::Tagged(tagged) => serde_json::to_value(&tagged.value).ok()?,
                value => serde_json::to_value(value).ok()?,
            };
            Some((key, value))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::enhance::servers::ServerMarks;

    #[test]
    fn a_label_and_an_edit_are_one_mark() {
        let servers = ServerMarks {
            labels: BTreeMap::from([("a".to_owned(), "Работа".to_owned())]),
            edited: ["a".to_owned(), "b".to_owned()].into(),
            bases: Default::default(),
        };
        assert_eq!(
            marks(&servers),
            BTreeMap::from([
                (
                    "a".to_owned(),
                    ServerMark {
                        label: Some("Работа".to_owned()),
                        edited: true,
                    },
                ),
                (
                    "b".to_owned(),
                    ServerMark {
                        label: None,
                        edited: true,
                    },
                ),
            ])
        );
    }

    #[test]
    fn a_server_reaches_the_screen_with_its_keys_as_written() -> anyhow::Result<()> {
        let server: Mapping = serde_yaml_ng::from_str(
            "{name: a, type: vless, port: 443, tls: true, alpn: [h2], reality-opts: {public-key: k}}",
        )?;
        let json = to_json(&server);
        assert_eq!(json.get("port"), Some(&serde_json::json!(443)));
        assert_eq!(json.get("alpn"), Some(&serde_json::json!(["h2"])));
        assert_eq!(json["reality-opts"]["public-key"], "k");
        Ok(())
    }
}
