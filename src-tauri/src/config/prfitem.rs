use crate::{
    config::{profiles, provider_settings::ProviderOffer},
    utils::{
        dirs, help,
        network::ProxyType,
        subscription::{SubscriptionFormat, fetch_profile},
        subscription_proxy::DirectRequest,
        tmpl,
    },
};
use anyhow::{Context as _, Result, bail};
use serde::{Deserialize, Serialize};
use smartstring::alias::String;
use tokio::fs;
// TODO, use other re-export
use reqwest_dav::re_exports::url::form_urlencoded;
use tauri::Url;

pub(super) fn normalize_profile_home_url(raw: &str) -> Option<String> {
    let url = Url::parse(raw.trim()).ok()?;

    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }

    url.host_str()?;
    Some(url.to_string().into())
}

#[derive(Debug, Clone, Deserialize, Serialize, Default, specta::Type)]
#[serde(default)]
pub struct PrfItem {
    #[specta(type = Option<std::string::String>)]
    pub uid: Option<String>,

    /// enum value: remote | local | script | merge
    #[serde(rename = "type")]
    #[specta(type = Option<std::string::String>)]
    pub itype: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub name: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub file: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub desc: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub url: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected: Option<Vec<PrfSelected>>,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub extra: Option<PrfExtra>,

    pub updated: Option<usize>,

    /// The last update went past the VPN after a request through it had brought nothing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_direct: Option<bool>,

    /// Pinned to the top of the subscriptions list by the person; updates leave it as it is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub option: Option<PrfOption>,

    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub home: Option<String>,

    /// What the provider sent with the last update: Abysse settings, an announcement, a support link.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<ProviderOffer>,

    /// One TLS fingerprint for every node of the subscription, as the person chose it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<super::ProfileFingerprint>,

    /// The person's edits of single servers, by the subscription's server name.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub servers: Option<std::collections::BTreeMap<std::string::String, super::ServerEdit>>,

    #[serde(skip)]
    #[specta(type = Option<std::string::String>)]
    pub file_data: Option<String>,
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(default)]
pub struct PrfSelected {
    #[specta(type = Option<std::string::String>)]
    pub name: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub now: Option<String>,
}

#[derive(Default, Debug, Clone, Copy, Deserialize, Serialize, specta::Type)]
pub struct PrfExtra {
    pub upload: u64,
    pub download: u64,
    pub total: u64,
    pub expire: u64,
}

#[derive(Default, Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(default)]
pub struct PrfOption {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<std::string::String>)]
    pub user_agent: Option<String>,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub subscription_format: Option<SubscriptionFormat>,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub update_interval: Option<u64>,

    /// HTTP request timeout in seconds
    /// default is 60 seconds
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_seconds: Option<u64>,

    /// default is `false`
    #[serde(skip_serializing_if = "Option::is_none")]
    pub danger_accept_invalid_certs: Option<bool>,

    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_auto_update: Option<bool>,
    #[specta(type = Option<std::string::String>)]
    pub merge: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub script: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub rules: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub proxies: Option<String>,
    #[specta(type = Option<std::string::String>)]
    pub groups: Option<String>,
}

impl PrfOption {
    pub(crate) fn merge(one: Option<&Self>, other: Option<&Self>) -> Option<Self> {
        match (one, other) {
            (Some(a_ref), Some(b_ref)) => {
                let mut result = a_ref.clone();
                result.user_agent = b_ref.user_agent.clone().or(result.user_agent);
                result.subscription_format = b_ref.subscription_format.clone().or(result.subscription_format);
                result.danger_accept_invalid_certs =
                    b_ref.danger_accept_invalid_certs.or(result.danger_accept_invalid_certs);
                result.allow_auto_update = b_ref.allow_auto_update.or(result.allow_auto_update);
                result.update_interval = b_ref.update_interval.or(result.update_interval);
                result.merge = b_ref.merge.clone().or(result.merge);
                result.script = b_ref.script.clone().or(result.script);
                result.rules = b_ref.rules.clone().or(result.rules);
                result.proxies = b_ref.proxies.clone().or(result.proxies);
                result.groups = b_ref.groups.clone().or(result.groups);
                result.timeout_seconds = b_ref.timeout_seconds.or(result.timeout_seconds);
                Some(result)
            }
            (Some(a_ref), None) => Some(a_ref.clone()),
            (None, Some(b_ref)) => Some(b_ref.clone()),
            (None, None) => None,
        }
    }
}

impl PrfItem {
    /// Builds an item from a partial value that must include `itype`.
    pub(super) async fn from(item: &Self, file_data: Option<String>) -> Result<Self> {
        let itype = item
            .itype
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("type should not be null"))?;
        match itype.as_str() {
            "remote" => {
                let url = item
                    .url
                    .as_ref()
                    .ok_or_else(|| anyhow::anyhow!("url should not be null"))?;
                let name = item.name.as_ref();
                let desc = item.desc.as_ref();
                let option = item.option.as_ref();
                Self::from_url(url, name, desc, option).await
            }
            "local" => {
                let name = item.name.clone().unwrap_or_else(|| "Local File".into());
                let desc = item.desc.clone().unwrap_or_else(|| "".into());
                let option = item.option.as_ref();
                Self::from_local(name, desc, file_data, option).await
            }
            typ => bail!("invalid profile item type \"{typ}\""),
        }
    }

    async fn from_local(
        name: String,
        desc: String,
        file_data: Option<String>,
        option: Option<&PrfOption>,
    ) -> Result<Self> {
        let uid = help::get_uid("L").into();
        let file = format!("{uid}.yaml").into();
        let opt_ref = option.as_ref();
        let update_interval = opt_ref.and_then(|o| o.update_interval);
        let mut merge = opt_ref.and_then(|o| o.merge.clone());
        let mut script = opt_ref.and_then(|o| o.script.clone());
        let mut rules = opt_ref.and_then(|o| o.rules.clone());
        let mut proxies = opt_ref.and_then(|o| o.proxies.clone());
        let mut groups = opt_ref.and_then(|o| o.groups.clone());

        if merge.is_none() {
            let merge_item = &mut Self::from_merge(None);
            profiles::profiles_append_item_safe(merge_item).await?;
            merge = merge_item.uid.clone();
        }
        if script.is_none() {
            let script_item = &mut Self::from_script(None);
            profiles::profiles_append_item_safe(script_item).await?;
            script = script_item.uid.clone();
        }
        if rules.is_none() {
            let rules_item = &mut Self::from_rules();
            profiles::profiles_append_item_safe(rules_item).await?;
            rules = rules_item.uid.clone();
        }
        if proxies.is_none() {
            let proxies_item = &mut Self::from_proxies();
            profiles::profiles_append_item_safe(proxies_item).await?;
            proxies = proxies_item.uid.clone();
        }
        if groups.is_none() {
            let groups_item = &mut Self::from_groups();
            profiles::profiles_append_item_safe(groups_item).await?;
            groups = groups_item.uid.clone();
        }
        Ok(Self {
            uid: Some(uid),
            itype: Some("local".into()),
            name: Some(name),
            desc: Some(desc),
            file: Some(file),
            url: None,
            selected: None,
            extra: None,
            option: Some(PrfOption {
                update_interval,
                merge,
                script,
                rules,
                proxies,
                groups,
                ..PrfOption::default()
            }),
            home: None,
            provider: None,
            updated: Some(chrono::Local::now().timestamp() as usize),
            updated_direct: None,
            pinned: None,
            fingerprint: None,
            servers: None,
            file_data: Some(file_data.unwrap_or_else(|| tmpl::ITEM_LOCAL.into())),
        })
    }

    /// Creates a new subscription with the default route.
    pub(crate) async fn from_url(
        url: &str,
        name: Option<&String>,
        desc: Option<&String>,
        option: Option<&PrfOption>,
    ) -> Result<Self> {
        let mut item = Self::from_url_with_route(url, name, desc, option, DirectRequest::Planned).await?;
        item.keep_request_options(option);
        Ok(item)
    }

    /// Records the request options of a new subscription's first download so that refreshes
    /// repeat the same request. A refresh must not call this: its one-off overrides and fallback
    /// routes would replace the stored options.
    pub(crate) fn keep_request_options(&mut self, requested: Option<&PrfOption>) {
        let Some(requested) = requested else {
            return;
        };
        let option = self.option.get_or_insert_with(PrfOption::default);
        option.user_agent = requested.user_agent.clone();
        option.timeout_seconds = requested.timeout_seconds;
        option.danger_accept_invalid_certs = requested.danger_accept_invalid_certs;
    }

    /// Downloads a subscription. The item carries only what the download computed, so a refresh
    /// can merge it into the stored profile; whoever creates a profile from it also calls
    /// [`Self::keep_request_options`].
    pub(crate) async fn from_url_with_route(
        url: &str,
        name: Option<&String>,
        desc: Option<&String>,
        option: Option<&PrfOption>,
        direct: DirectRequest,
    ) -> Result<Self> {
        let route = crate::utils::subscription_proxy::route().await;
        let accept_invalid_certs = option.is_some_and(|o| o.danger_accept_invalid_certs.unwrap_or(false));
        let allow_auto_update = Some(allow_auto_update_enabled(option));
        let user_agent = option.and_then(|o| o.user_agent.clone());
        let update_interval = option.and_then(|o| o.update_interval);
        let timeout = option.and_then(|o| o.timeout_seconds).unwrap_or(20);
        let mut merge = option.and_then(|o| o.merge.clone());
        let mut script = option.and_then(|o| o.script.clone());
        let mut rules = option.and_then(|o| o.rules.clone());
        let mut proxies = option.and_then(|o| o.proxies.clone());
        let mut groups = option.and_then(|o| o.groups.clone());

        let plan = crate::utils::subscription_proxy::fetch_plan(route, direct, timeout);
        let vpn_only = plan.iter().all(|attempt| attempt.through_vpn);

        let url = fix_dirty_url(url)?;
        let hwid_enabled = crate::config::Config::verge()
            .await
            .latest_arc()
            .abysse_hwid
            .unwrap_or(true);
        let device_headers = crate::utils::subscription_device::subscription_headers(hwid_enabled)?;

        let response = crate::utils::subscription_proxy::first_answer(&plan, |attempt| {
            let (user_agent, device_headers) = (user_agent.clone(), device_headers.clone());
            let url = url.as_str();
            async move {
                let (_vpn, proxy) = if attempt.through_vpn {
                    let guard = crate::utils::subscription_proxy::REQUEST_LOCK.lock().await;
                    crate::utils::subscription_proxy::prepare()
                        .await
                        .map_err(|_| crate::utils::subscription_proxy::SubscriptionProxyError)?;
                    (Some(guard), ProxyType::Subscription)
                } else {
                    (None, crate::utils::subscription_proxy::direct_route().await)
                };
                fetch_profile(
                    url,
                    proxy,
                    attempt.timeout,
                    user_agent,
                    accept_invalid_certs,
                    device_headers,
                    option.and_then(|o| o.subscription_format.as_ref()),
                )
                .await
            }
        })
        .await;
        let updated_direct = response.as_ref().is_ok_and(|(_, past_vpn)| *past_vpn).then_some(true);
        let (resp, subscription_format) = response
            .map(|(answer, _)| answer)
            .map_err(|error| {
                if vpn_only {
                    crate::utils::subscription_proxy::vpn_failure(route, error)
                } else {
                    error
                }
            })
            .context("failed to fetch remote profile")?;

        let header = resp.headers();

        let extra;
        'extra: {
            for (k, v) in header.iter() {
                let key_lower = k.as_str().to_ascii_lowercase();
                // Accept standard custom-metadata prefixes (x-amz-meta-, x-obs-meta-, x-cos-meta-, etc.).
                if key_lower
                    .strip_suffix("subscription-userinfo")
                    .is_some_and(|prefix| prefix.is_empty() || prefix.ends_with('-'))
                {
                    let sub_info = v.to_str().unwrap_or("");
                    extra = Some(PrfExtra {
                        upload: help::parse_str(sub_info, "upload").unwrap_or(0),
                        download: help::parse_str(sub_info, "download").unwrap_or(0),
                        total: help::parse_str(sub_info, "total").unwrap_or(0),
                        expire: help::parse_str(sub_info, "expire").unwrap_or(0),
                    });
                    break 'extra;
                }
            }
            extra = None;
        }

        let filename = match header.get("Content-Disposition") {
            Some(value) => {
                let filename = format!("{value:?}");
                let filename = filename.trim_matches('"');
                match help::parse_str::<String>(filename, "filename*") {
                    Some(filename) => {
                        let iter = percent_encoding::percent_decode(filename.as_bytes());
                        let filename = iter.decode_utf8().unwrap_or_default();
                        filename.split("''").last().map(|s| s.into())
                    }
                    None => match help::parse_str::<String>(filename, "filename") {
                        Some(filename) => {
                            let filename = filename.trim_matches('"');
                            Some(filename.into())
                        }
                        None => None,
                    },
                }
            }
            None => {
                Some(crate::utils::help::get_last_part_and_decode(url.as_str()).unwrap_or_else(|| "Remote File".into()))
            }
        };
        let update_interval = header
            .get("profile-update-interval")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<u64>().ok())
            .and_then(|hours| hours.checked_mul(60))
            .or(update_interval);

        let home = header
            .get("profile-web-page-url")
            .and_then(|value| value.to_str().ok())
            .and_then(normalize_profile_home_url);
        let provider = ProviderOffer::from_headers(header);

        let uid = help::get_uid("R").into();
        let file = format!("{uid}.yaml").into();
        let name = name
            .map(|s| s.to_owned())
            .unwrap_or_else(|| filename.map(|s| s.into()).unwrap_or_else(|| "Remote File".into()));
        let data = resp.text();

        let data = data.trim_start_matches('\u{feff}');

        if merge.is_none() {
            let merge_item = &mut Self::from_merge(None);
            profiles::profiles_append_item_safe(merge_item).await?;
            merge = merge_item.uid.clone();
        }
        if script.is_none() {
            let script_item = &mut Self::from_script(None);
            profiles::profiles_append_item_safe(script_item).await?;
            script = script_item.uid.clone();
        }
        if rules.is_none() {
            let rules_item = &mut Self::from_rules();
            profiles::profiles_append_item_safe(rules_item).await?;
            rules = rules_item.uid.clone();
        }
        if proxies.is_none() {
            let proxies_item = &mut Self::from_proxies();
            profiles::profiles_append_item_safe(proxies_item).await?;
            proxies = proxies_item.uid.clone();
        }
        if groups.is_none() {
            let groups_item = &mut Self::from_groups();
            profiles::profiles_append_item_safe(groups_item).await?;
            groups = groups_item.uid.clone();
        }

        Ok(Self {
            uid: Some(uid),
            itype: Some("remote".into()),
            name: Some(name),
            desc: desc.cloned(),
            file: Some(file),
            url: Some(url.as_str().into()),
            selected: None,
            extra,
            option: Some(PrfOption {
                update_interval,
                merge,
                script,
                rules,
                proxies,
                groups,
                allow_auto_update,
                subscription_format: Some(subscription_format),
                ..PrfOption::default()
            }),
            home,
            provider,
            updated: Some(chrono::Local::now().timestamp() as usize),
            updated_direct,
            pinned: None,
            fingerprint: None,
            servers: None,
            file_data: Some(data.into()),
        })
    }

    pub(super) fn from_merge(uid: Option<String>) -> Self {
        let (id, template) = if let Some(uid) = uid {
            (uid, tmpl::ITEM_MERGE.into())
        } else {
            (help::get_uid("m").into(), tmpl::ITEM_MERGE_EMPTY.into())
        };
        let file = format!("{id}.yaml").into();

        Self {
            uid: Some(id),
            itype: Some("merge".into()),
            file: Some(file),
            updated: Some(chrono::Local::now().timestamp() as usize),
            file_data: Some(template),
            ..Default::default()
        }
    }

    pub(super) fn from_script(uid: Option<String>) -> Self {
        let id = if let Some(uid) = uid {
            uid
        } else {
            help::get_uid("s").into()
        };
        let file = format!("{id}.js").into(); // js ext
        Self {
            uid: Some(id),
            itype: Some("script".into()),
            file: Some(file),
            updated: Some(chrono::Local::now().timestamp() as usize),
            file_data: Some(tmpl::ITEM_SCRIPT.into()),
            ..Default::default()
        }
    }

    fn from_rules() -> Self {
        let uid = help::get_uid("r").into();
        let file = format!("{uid}.yaml").into(); // yaml ext

        Self {
            uid: Some(uid),
            itype: Some("rules".into()),
            file: Some(file),
            updated: Some(chrono::Local::now().timestamp() as usize),
            file_data: Some(tmpl::ITEM_RULES.into()),
            ..Default::default()
        }
    }

    fn from_proxies() -> Self {
        let uid = help::get_uid("p").into();
        let file = format!("{uid}.yaml").into(); // yaml ext

        Self {
            uid: Some(uid),
            itype: Some("proxies".into()),
            file: Some(file),
            updated: Some(chrono::Local::now().timestamp() as usize),
            file_data: Some(tmpl::ITEM_PROXIES.into()),
            ..Default::default()
        }
    }

    fn from_groups() -> Self {
        let uid = help::get_uid("g").into();
        let file = format!("{uid}.yaml").into(); // yaml ext

        Self {
            uid: Some(uid),
            itype: Some("groups".into()),
            file: Some(file),
            updated: Some(chrono::Local::now().timestamp() as usize),
            file_data: Some(tmpl::ITEM_GROUPS.into()),
            ..Default::default()
        }
    }

    pub(crate) async fn read_file(&self) -> Result<String> {
        let file = self
            .file
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("could not find the file"))?;
        let path = dirs::app_profiles_dir()?.join(file.as_str());
        let content = fs::read_to_string(&path)
            .await
            .with_context(|| format!("failed to read the file \"{}\"", path.display()))?;
        Ok(content.into())
    }
}

impl PrfItem {
    pub(crate) fn current_merge(&self) -> Option<&String> {
        self.option.as_ref().and_then(|o| o.merge.as_ref())
    }

    pub(crate) fn current_script(&self) -> Option<&String> {
        self.option.as_ref().and_then(|o| o.script.as_ref())
    }

    pub(crate) fn current_rules(&self) -> Option<&String> {
        self.option.as_ref().and_then(|o| o.rules.as_ref())
    }

    pub(crate) fn current_proxies(&self) -> Option<&String> {
        self.option.as_ref().and_then(|o| o.proxies.as_ref())
    }

    pub(crate) fn current_groups(&self) -> Option<&String> {
        self.option.as_ref().and_then(|o| o.groups.as_ref())
    }
}

fn allow_auto_update_enabled(option: Option<&PrfOption>) -> bool {
    option.and_then(|o| o.allow_auto_update).unwrap_or(true)
}

/// Fix URLs where query parameters are incorrectly appended to the path segment
///
/// Incorrect Example: https://example.com/path&param1=value1
fn fix_dirty_url(input: &str) -> Result<Url> {
    let mut url = match Url::parse(input) {
        Ok(u) => u,
        Err(e) => {
            return Err(anyhow::anyhow!(
                "failed to parse subscription URL: {:?}, input: {}",
                e,
                help::mask_url(input)
            ));
        }
    };

    if url.query().is_none() && url.path().contains('&') {
        let path = url.path().to_string();

        if let Some((clean_path, dirty_params)) = path.split_once('&') {
            url.set_path(clean_path);

            url.query_pairs_mut()
                .extend_pairs(form_urlencoded::parse(dirty_params.as_bytes()));
        }
    }

    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_subscription_keeps_the_request_options_of_its_first_download() -> Result<()> {
        let requested = PrfOption {
            user_agent: Some("custom-client/1".into()),
            timeout_seconds: Some(45),
            danger_accept_invalid_certs: Some(true),
            ..PrfOption::default()
        };
        // A download returns only what it computed, which is all a refresh may change.
        let downloaded = PrfItem {
            uid: Some("Rfake".into()),
            itype: Some("remote".into()),
            url: Some("https://sub.example/fake".into()),
            option: Some(PrfOption {
                update_interval: Some(360),
                allow_auto_update: Some(true),
                ..PrfOption::default()
            }),
            ..PrfItem::default()
        };

        let mut created = downloaded.clone();
        created.keep_request_options(Some(&requested));
        // The saved profile is what `profiles.yaml` holds and what the next refresh reads back.
        let saved: PrfItem = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&created)?)?;
        let stored = saved.option.unwrap_or_default();
        assert_eq!(
            PrfOption {
                update_interval: None,
                allow_auto_update: None,
                ..stored.clone()
            },
            requested
        );
        assert_eq!(
            (stored.update_interval, stored.allow_auto_update),
            (Some(360), Some(true))
        );

        // A refresh merges its download into the stored profile and leaves those options alone.
        assert_eq!(
            PrfOption::merge(Some(&stored), downloaded.option.as_ref()),
            Some(stored)
        );
        Ok(())
    }

    #[test]
    fn proxy_choices_saved_by_earlier_versions_are_read_and_dropped() -> Result<()> {
        // A subscription used to choose its own proxy; the route in the settings decides now.
        let saved: PrfItem = serde_yaml_ng::from_str(
            "uid: Rold\ntype: remote\noption: {with_proxy: true, self_proxy: false, update_interval: 60}\n",
        )?;
        assert_eq!(saved.option.as_ref().and_then(|option| option.update_interval), Some(60));
        let written = serde_yaml_ng::to_string(&saved)?;
        assert!(!written.contains("with_proxy") && !written.contains("self_proxy"), "{written}");
        Ok(())
    }
}
