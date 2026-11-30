use crate::core::notify::NoticeStatus;
use anyhow::{Result, bail};
use parking_lot::Mutex;
use percent_encoding::percent_decode_str;
use smartstring::alias::String;
use tauri::Url;

use crate::{
    config::{Config, PrfItem, profiles},
    core::{CoreManager, handle, lightweight, timer::Timer},
    process::AsyncHandler,
    utils::{help, window_manager::WindowManager},
};
use clash_verge_logging::{Type, logging, logging_error};

const INSTALL_ACTION: &str = "install-config";
// HTTP servers commonly cap the request line here, so a longer address could not be fetched anyway.
const MAX_URL_BYTES: usize = 8192;
const MAX_NAME_CHARS: usize = 256;

static PENDING_IMPORT: Mutex<PendingImport> = Mutex::new(PendingImport {
    last_id: 0,
    request: None,
});

struct ImportRequest {
    url: Url,
    name: Option<String>,
}

/// A deep-link import as the confirmation dialog shows it.
#[derive(serde::Serialize, specta::Type)]
pub struct DeepLinkImportRequest {
    pub id: u32,
    /// Masked, because it leaves the backend and may reach frontend logs.
    pub url: std::string::String,
    pub name: Option<std::string::String>,
}

/// Deep-link imports wait here for the user's answer; nothing is fetched or saved before it.
struct PendingImport {
    last_id: u32,
    request: Option<ImportRequest>,
}

impl PendingImport {
    /// Links that arrive while one waits for an answer are dropped, so the dialog keeps showing the
    /// address the user is about to accept.
    fn offer(&mut self, request: ImportRequest) -> Option<u32> {
        if self.request.is_some() {
            return None;
        }
        self.last_id = self.last_id.wrapping_add(1);
        self.request = Some(request);
        Some(self.last_id)
    }

    fn view(&self) -> Option<DeepLinkImportRequest> {
        let request = self.request.as_ref()?;
        Some(DeepLinkImportRequest {
            id: self.last_id,
            url: display_url(&request.url),
            name: request.name.as_ref().map(|name| name.to_string()),
        })
    }

    /// Releases the request only for an accepting answer to the link that is still pending.
    fn answer(&mut self, id: u32, accept: bool) -> Option<ImportRequest> {
        if id != self.last_id {
            return None;
        }
        let request = self.request.take()?;
        accept.then_some(request)
    }
}

pub(super) async fn resolve_scheme(param: &str) -> Result<()> {
    let param_str = if param.starts_with("[") && param.len() > 4 {
        param
            .get(2..param.len() - 2)
            .ok_or_else(|| anyhow::anyhow!("Invalid string slice boundaries"))?
    } else {
        param
    };
    let masked_deep_link = help::mask_url(param_str);

    logging!(debug, Type::Config, "received deep link: {masked_deep_link}");

    let link_parsed = Url::parse(param_str)
        .map_err(|e| anyhow::anyhow!("failed to parse deep link: {e:?}, param: {masked_deep_link}"))?;

    let request = match import_request(&link_parsed) {
        Ok(Some(request)) => request,
        Ok(None) => {
            logging!(warn, Type::Config, "unsupported deep link: {masked_deep_link}");
            return Ok(());
        }
        Err(e) => {
            handle::Handle::notice(NoticeStatus::ImportSubUrlError, e.to_string());
            bail!("rejected deep link: {e}, param: {masked_deep_link}");
        }
    };

    let host = request.url.host_str().unwrap_or_default().to_owned();
    let offered = PENDING_IMPORT.lock().offer(request);
    match offered {
        Some(id) => logging!(
            info,
            Type::Config,
            "deep link import {id} from {host} awaits confirmation"
        ),
        None => logging!(
            warn,
            Type::Config,
            "deep link import from {host} dropped: another import awaits confirmation"
        ),
    }
    // The confirmation is shown in the main window, which may be hidden or not exist yet.
    if !lightweight::exit_lightweight_mode().await {
        WindowManager::show_main_window().await;
    }
    handle::Handle::notice(NoticeStatus::ImportSubUrlConfirm, "");
    Ok(())
}

pub(super) fn pending_import() -> Option<DeepLinkImportRequest> {
    PENDING_IMPORT.lock().view()
}

pub(super) fn answer_import(id: u32, accept: bool) {
    let request = PENDING_IMPORT.lock().answer(id, accept);
    let Some(request) = request else {
        logging!(info, Type::Config, "deep link import {id} was not confirmed");
        return;
    };
    logging!(info, Type::Config, "deep link import {id} confirmed");
    AsyncHandler::spawn(move || async move {
        import_subscription(request.url.as_str(), request.name.as_ref()).await;
    });
}

/// `Ok(None)` means the link does not ask for a subscription import.
fn import_request(link: &Url) -> Result<Option<ImportRequest>> {
    let installs = link.scheme() == "abysse"
        && link
            .host_str()
            .is_some_and(|action| action.eq_ignore_ascii_case(INSTALL_ACTION))
        && matches!(link.path(), "" | "/");
    let Some(query) = link.query().filter(|_| installs) else {
        return Ok(None);
    };
    let (url, name) = import_parameters(query);
    let Some(url) = url else {
        return Ok(None);
    };

    if url.len() > MAX_URL_BYTES {
        bail!("the subscription address is too long");
    }
    let url = Url::parse(&url).map_err(|_| anyhow::anyhow!("the subscription address is not a valid URL"))?;
    if !matches!(url.scheme(), "http" | "https") {
        bail!("the subscription address must be an http or https URL");
    }
    let name = name
        .map(|name| String::from(name.trim()))
        .filter(|name| !name.is_empty());
    if name.as_ref().is_some_and(|name| name.chars().count() > MAX_NAME_CHARS) {
        bail!("the subscription name is too long");
    }
    Ok(Some(ImportRequest { url, name }))
}

fn import_parameters(query: &str) -> (Option<std::string::String>, Option<std::string::String>) {
    let mut url: Option<std::string::String> = None;
    let mut name = None;
    // A plain nested URL whose own query has begun owns the parameters that follow it.
    let mut url_continues = false;
    for parameter in query.split('&') {
        let (key, value) = parameter.split_once('=').unwrap_or((parameter, ""));
        let key = form_decode(key);
        if key == "name" {
            name.get_or_insert_with(|| form_decode(value));
        } else if let Some(url) = url.as_mut() {
            if url_continues {
                url.push('&');
                url.push_str(parameter);
            }
        } else if key == "url" {
            let value = value.trim();
            url_continues = Url::parse(value).is_ok_and(|nested| nested.query().is_some());
            url = Some(decode_subscription_url(value));
        }
    }
    (url, name)
}

fn form_decode(raw: &str) -> std::string::String {
    percent_decode_str(&raw.replace('+', " "))
        .decode_utf8_lossy()
        .into_owned()
}

fn decode_subscription_url(raw_url: &str) -> std::string::String {
    // Avoid double-decoding nested subscription URLs; decode only when needed.
    if Url::parse(raw_url).is_ok() {
        return raw_url.to_string();
    }

    let mut candidate = raw_url.to_string();
    for _ in 0..2 {
        let next = percent_decode_str(&candidate).decode_utf8_lossy().to_string();
        if next == candidate {
            break;
        }
        candidate = next;
        if Url::parse(&candidate).is_ok() {
            break;
        }
    }
    candidate
}

fn display_url(url: &Url) -> std::string::String {
    // Credentials in front of the host could pass for the host itself.
    let mut shown = url.clone();
    let _ = shown.set_username("");
    let _ = shown.set_password(None);
    shown.set_fragment(None);
    help::mask_url(shown.as_str())
}

async fn import_subscription(url: &str, name: Option<&String>) {
    let had_current_profile = {
        let profiles = Config::profiles().await;
        profiles.latest_arc().current.is_some()
    };

    let Some(mut item) = fetch_profile_item(url, name).await else {
        return;
    };

    let uid = item.uid.clone().unwrap_or_default();
    if let Err(e) = profiles::profiles_append_item_safe(&mut item).await {
        logging!(error, Type::Config, "failed to import subscription url: {:?}", e);
        Config::profiles().await.discard();
        handle::Handle::notice(NoticeStatus::ImportSubUrlError, e.to_string());
        return;
    }

    if let Err(e) = profiles::profiles_save_file_safe().await {
        logging!(error, Type::Config, "failed to save imported subscription: {e:#}");
        handle::Handle::notice(NoticeStatus::ImportSubUrlError, e.to_string());
        return;
    }
    logging_error!(Type::Timer, Timer::global().refresh().await);
    handle::Handle::notice(
        NoticeStatus::ImportSubUrlOk,
        "", // 空 msg 传入，我们不希望导致 后端-前端-后端 死循环，这里只做提醒。
    );

    handle::Handle::notify_subscription_added(&uid);
    crate::feat::region_check::after_subscription_added();
    post_import_updates(&uid, had_current_profile).await;
}

async fn fetch_profile_item(url: &str, name: Option<&String>) -> Option<PrfItem> {
    match PrfItem::from_url(url, name, None, None).await {
        Ok(item) => Some(item),
        Err(e) => {
            // The request error names the address it failed on.
            logging!(
                error,
                Type::Config,
                "failed to parse profile from url: {}",
                help::mask_err(&format!("{e:?}"))
            );
            handle::Handle::notice(NoticeStatus::ImportSubUrlError, e.to_string());
            None
        }
    }
}

async fn post_import_updates(uid: &String, had_current_profile: bool) {
    handle::Handle::refresh_verge();
    handle::Handle::notify_profile_changed(uid);

    let should_update_core = if uid.is_empty() || had_current_profile {
        false
    } else {
        let profiles = Config::profiles().await;
        profiles.latest_arc().current.as_ref() == Some(uid)
    };

    if should_update_core {
        refresh_core_config().await;
    }
}

async fn refresh_core_config() {
    logging!(
        info,
        Type::Config,
        "Deep link import set current profile; refreshing core config"
    );
    match CoreManager::global().update_config_forced().await {
        Ok(outcome) if outcome.is_valid() => {
            handle::Handle::refresh_clash();
            if let Some(uid) = &Config::profiles().await.latest_arc().current {
                handle::Handle::notify_profile_activated(uid);
            }
        }
        Ok(outcome) => {
            let message = outcome.to_string();
            logging!(warn, Type::Config, "Apply config failed: {}", message);
            handle::Handle::notice(NoticeStatus::ConfigValidateError, message);
        }
        Err(err) => {
            logging!(error, Type::Config, "Apply config error: {err:#}");
            handle::Handle::notice(NoticeStatus::UpdateFailed, format!("{err}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Context as _;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    fn parse(link: &str) -> Result<Option<ImportRequest>> {
        import_request(&Url::parse(link)?)
    }

    fn parsed(link: &str) -> Result<ImportRequest> {
        parse(link)?.context("the link asks for an import")
    }

    #[test]
    fn import_links_yield_the_address_and_name_as_parameters() -> Result<()> {
        for (query, url, name) in [
            // The audit cases: a trailing name, and `url=` inside another value.
            (
                "url=https://example.invalid/token&name=Work",
                "https://example.invalid/token",
                Some("Work"),
            ),
            (
                "name=curl=x&url=https://example.invalid/token",
                "https://example.invalid/token",
                Some("curl=x"),
            ),
            // The documented form: an encoded address, decoded exactly once.
            (
                "url=https%3A%2F%2Fexample.invalid%2Fsub%3Ftoken%3Da%252Bb%26flag%3Dmeta&name=My%20Sub+1",
                "https://example.invalid/sub?token=a%2Bb&flag=meta",
                Some("My Sub 1"),
            ),
            (
                "url=https%3A%2F%2Fexample.invalid%2Ftoken&flag=meta",
                "https://example.invalid/token",
                None,
            ),
            (
                "url=https%253A%252F%252Fexample.invalid%252Ftoken",
                "https://example.invalid/token",
                None,
            ),
            // A plain nested address keeps its own parameters, but never the link's name.
            (
                "url=https://example.invalid/sub?token=a%2Bb&flag=meta",
                "https://example.invalid/sub?token=a%2Bb&flag=meta",
                None,
            ),
            (
                "url=https://example.invalid/sub?token=abc&name=Work&flag=meta",
                "https://example.invalid/sub?token=abc&flag=meta",
                Some("Work"),
            ),
            (
                "name=Work&url=https://example.invalid/sub?target=clash&url=https%3A%2F%2Fother.invalid%2Fs",
                "https://example.invalid/sub?target=clash&url=https%3A%2F%2Fother.invalid%2Fs",
                Some("Work"),
            ),
            // Without a query of its own, the address has no parameters to continue.
            (
                "url=https://example.invalid/token&flag=meta",
                "https://example.invalid/token",
                None,
            ),
            (
                "url=https://example.invalid/token&name=+",
                "https://example.invalid/token",
                None,
            ),
        ] {
            let request = parsed(&format!("abysse://install-config?{query}"))?;
            assert_eq!(request.url.as_str(), url, "{query}");
            assert_eq!(request.name.as_deref(), name, "{query}");
        }
        assert!(parse("abysse://Install-Config/?url=https://example.invalid/token")?.is_some());
        Ok(())
    }

    #[test]
    fn links_that_do_not_ask_for_an_import_are_ignored() -> Result<()> {
        for link in [
            "abysse://anything-else?url=https://example.invalid/token",
            "abysse://install-config/extra?url=https://example.invalid/token",
            "abysse:install-config?url=https://example.invalid/token",
            "other://install-config?url=https://example.invalid/token",
            "abysse://install-config?curl=https://example.invalid/token",
            "abysse://install-config",
        ] {
            assert!(parse(link)?.is_none(), "{link}");
        }
        Ok(())
    }

    #[test]
    fn import_parameters_outside_the_limits_are_rejected() {
        let long_url = format!("url=https://example.invalid/{}", "a".repeat(MAX_URL_BYTES));
        let long_name = format!(
            "url=https://example.invalid/token&name={}",
            "n".repeat(MAX_NAME_CHARS + 1)
        );
        for query in [
            "url=file:///C:/fixture/profile.yaml",
            "url=ftp://example.invalid/token",
            "url=example.invalid/token",
            long_url.as_str(),
            long_name.as_str(),
        ] {
            assert!(parse(&format!("abysse://install-config?{query}")).is_err(), "{query}");
        }
    }

    #[test]
    fn a_newer_link_never_replaces_the_unanswered_one() -> Result<()> {
        let mut pending = PendingImport {
            last_id: 0,
            request: None,
        };
        let first = pending
            .offer(parsed("abysse://install-config?url=https://first.invalid/token")?)
            .context("the first link is offered")?;
        let second = pending.offer(parsed("abysse://install-config?url=https://second.invalid/token")?);

        assert!(second.is_none());
        let shown = pending.view().context("a request is pending")?;
        assert_eq!(shown.id, first);
        assert!(shown.url.starts_with("https://first.invalid/"), "{}", shown.url);
        let request = pending.answer(first, true).context("the pending link is released")?;
        assert_eq!(request.url.as_str(), "https://first.invalid/token");
        Ok(())
    }

    /// Stands in for the subscription download: one GET to the address, nothing else.
    async fn fetch(url: &Url) -> Result<()> {
        let mut stream = tokio::net::TcpStream::connect(&*url.socket_addrs(|| None)?).await?;
        let query = url.query().context("the address carries a query")?;
        let request = format!("GET {}?{query} HTTP/1.1\r\nHost: stub.invalid\r\n\r\n", url.path());
        stream.write_all(request.as_bytes()).await?;
        Ok(())
    }

    #[tokio::test]
    async fn nothing_reaches_the_address_until_the_import_is_confirmed() -> Result<()> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let link = format!(
            "abysse://install-config?url=http://user:test-only@{address}/subscription?token=test-only&name=Work"
        );
        let mut pending = PendingImport {
            last_id: 0,
            request: None,
        };

        let declined = pending.offer(parsed(&link)?).context("the link is offered")?;
        let shown = pending.view().context("the request is shown")?;
        assert!(shown.url.starts_with(&format!("http://{address}/")), "{}", shown.url);
        assert!(!shown.url.contains("test-only"), "{}", shown.url);
        assert_eq!(shown.name.as_deref(), Some("Work"));
        assert!(pending.answer(declined, false).is_none());
        assert!(pending.view().is_none());
        // A late or repeated answer cannot revive the declined request.
        assert!(pending.answer(declined, true).is_none());
        let waited = tokio::time::timeout(std::time::Duration::from_millis(200), listener.accept()).await;
        assert!(waited.is_err(), "the declined import reached the address");

        let accepted = pending.offer(parsed(&link)?).context("the link is offered again")?;
        let request = pending
            .answer(accepted, true)
            .context("the accepted import is released")?;
        assert_eq!(request.name.as_deref(), Some("Work"));
        let (fetched, served) = tokio::join!(fetch(&request.url), async {
            let (mut stream, _) = listener.accept().await?;
            let mut data = Vec::new();
            let mut buffer = [0; 1024];
            while !data.windows(4).any(|chunk| chunk == b"\r\n\r\n") {
                let size = stream.read(&mut buffer).await?;
                anyhow::ensure!(size != 0, "Missing request headers");
                data.extend_from_slice(&buffer[..size]);
            }
            Ok(std::string::String::from_utf8(data)?)
        });
        fetched?;
        assert!(served?.starts_with("GET /subscription?token=test-only HTTP/1.1\r\n"));
        Ok(())
    }
}
