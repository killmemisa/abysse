use crate::{
    cmd::{CmdResult, CommandFailure, StringifyErr as _},
    core::kill_switch,
    utils::{
        dirs::{self, PathBufExec as _},
        help::mask_err,
        network::ProxyType,
        subscription_proxy::{self, DirectRequest},
    },
};
use clash_verge_logging::{Type, logging};
use smartstring::alias::String;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;
use tokio::fs;
use tokio::io::AsyncWriteExt as _;

const ICON_MAX_BYTES: usize = 2 * 1024 * 1024;
const ICON_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Debug, serde::Serialize, serde::Deserialize, specta::Type)]
pub struct IconInfo {
    #[specta(type = std::string::String)]
    name: String,
    #[specta(type = std::string::String)]
    previous_t: String,
    #[specta(type = std::string::String)]
    current_t: String,
}

fn normalize_icon_segment(name: &str) -> CmdResult<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") {
        return Err("invalid icon cache file name".into());
    }

    let mut components = Path::new(trimmed).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(trimmed.into()),
        _ => Err("invalid icon cache file name".into()),
    }
}

const ICON_NAME_MAX_CHARS: usize = 128;

fn replace_windows_forbidden(text: &str, extra: &[char]) -> std::string::String {
    text.chars()
        .map(|ch| {
            if ch.is_control()
                || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
                || extra.contains(&ch)
            {
                '_'
            } else {
                ch
            }
        })
        .collect()
}

/// The frontend derives `name` from the last URL segment, so it can carry a query string and
/// characters that Windows rejects. The asset protocol picks the content type from the file
/// extension, so the extension of the path part must stay last.
fn icon_cache_file_name(name: &str) -> CmdResult<String> {
    let name = name.trim();
    if name.chars().all(|ch| ch == '.') {
        return Err("invalid icon cache file name".into());
    }

    let (path, tail) = match name.find(['?', '#']) {
        Some(index) => (&name[..index], &name[index + 1..]),
        None => (name, ""),
    };
    let (stem, extension) = match path.rfind('.') {
        Some(index) if index > 0 && index + 1 < path.len() => (&path[..index], &path[index + 1..]),
        _ => (path, ""),
    };

    let extension = replace_windows_forbidden(extension, &[]);
    let extension_len = if extension.is_empty() {
        0
    } else {
        extension.chars().count() + 1
    };
    let budget = ICON_NAME_MAX_CHARS.saturating_sub(extension_len);

    let mut base = replace_windows_forbidden(stem, &[]);
    if !tail.is_empty() {
        base.push('_');
        base.push_str(&replace_windows_forbidden(tail, &['#']));
    }
    let mut base: std::string::String = base.chars().take(budget).collect();
    if !extension.is_empty() {
        base.push('.');
        base.push_str(&extension);
    }
    while base.contains("..") {
        base = base.replace("..", "._");
    }
    let sanitized = base.trim_end_matches(['.', ' ']);
    if sanitized.is_empty() {
        return Err("invalid icon cache file name".into());
    }
    normalize_icon_segment(sanitized)
}

/// One way to an icon's server: through a proxy, or a plain request.
struct IconWay {
    proxy: Option<std::string::String>,
    timeout: Duration,
}

/// Icons are named by the subscription, so they take its route, and never pass the VPN while the
/// kill switch keeps all traffic inside it.
async fn subscription_ways(timeout: Duration) -> Vec<IconWay> {
    let kill_switch = kill_switch::required().await;
    let route = subscription_proxy::route().await;
    let mut ways = Vec::new();
    for attempt in subscription_proxy::fetch_plan(route, DirectRequest::Planned, timeout.as_secs()) {
        let proxy = if attempt.through_vpn {
            match subscription_proxy::prepare()
                .await
                .and_then(|()| subscription_proxy::proxy_url(false))
            {
                Ok(proxy) => Some(proxy),
                Err(_) => continue,
            }
        } else if kill_switch {
            continue;
        } else if matches!(subscription_proxy::direct_route().await, ProxyType::SubscriptionDirect) {
            match subscription_proxy::proxy_url(true) {
                Ok(proxy) => Some(proxy),
                Err(_) => continue,
            }
        } else {
            None
        };
        ways.push(IconWay {
            proxy,
            timeout: Duration::from_secs(attempt.timeout),
        });
    }
    ways
}

/// Tries the ways in order; `ways` is only awaited for an address worth fetching.
async fn fetch_icon_bytes(
    url: &str,
    max_bytes: usize,
    ways: impl Future<Output = Vec<IconWay>> + Send,
) -> CmdResult<Vec<u8>> {
    let parsed = tauri::Url::parse(url).map_err(|_| "invalid icon url")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("icon url must use http or https".into());
    }

    let mut failure = CommandFailure::plain("No allowed route to the icon server");
    for way in ways.await {
        // The client timeout bounds the whole exchange, body included.
        let client = reqwest::Client::builder().timeout(way.timeout);
        let client = match way.proxy {
            // The address carries the password of Abysse's own inbound.
            Some(proxy) => client.proxy(reqwest::Proxy::all(proxy).map_err(|_| "invalid icon proxy")?),
            None => client.no_proxy(),
        };
        match fetch_icon_with(&client.build().stringify_err()?, parsed.clone(), max_bytes).await {
            Ok(content) => return Ok(content),
            Err(error) => failure = error,
        }
    }
    Err(failure)
}

async fn fetch_icon_with(client: &reqwest::Client, url: tauri::Url, max_bytes: usize) -> CmdResult<Vec<u8>> {
    let masked = |err: reqwest::Error| mask_err(&err.without_url().to_string());
    let mut response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|err| CommandFailure::plain(masked(err)))?;

    let too_large = || CommandFailure::plain("Icon is too large");
    if response.content_length().is_some_and(|len| len > max_bytes as u64) {
        return Err(too_large());
    }
    let mut content = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|err| CommandFailure::plain(masked(err)))?
    {
        if content.len() + chunk.len() > max_bytes {
            return Err(too_large());
        }
        content.extend_from_slice(&chunk);
    }
    Ok(content)
}

fn ensure_icon_cache_target(icon_cache_dir: &Path, file_name: &str) -> CmdResult<PathBuf> {
    let icon_path = icon_cache_dir.join(file_name);
    let is_direct_child =
        icon_path.parent().is_some_and(|parent| parent == icon_cache_dir) && icon_path.starts_with(icon_cache_dir);

    if !is_direct_child {
        return Err("invalid icon cache file name".into());
    }

    Ok(icon_path)
}

fn normalized_text_prefix(content: &[u8]) -> std::string::String {
    let content = content.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(content);
    let start = content
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .unwrap_or(content.len());
    let end = content.len().min(start.saturating_add(2048));
    let prefix = &content[start..end];
    std::string::String::from_utf8_lossy(prefix).to_ascii_lowercase()
}

fn looks_like_html(content: &[u8]) -> bool {
    let prefix = normalized_text_prefix(content);
    prefix.starts_with("<!doctype html") || prefix.starts_with("<html") || prefix.starts_with("<head")
}

fn looks_like_svg(content: &[u8]) -> bool {
    let prefix = normalized_text_prefix(content);
    prefix.starts_with("<svg")
        || ((prefix.starts_with("<?xml") || prefix.starts_with("<!doctype svg")) && prefix.contains("<svg"))
}

fn is_supported_icon_content(content: &[u8]) -> bool {
    if looks_like_html(content) {
        return false;
    }

    tauri::image::Image::from_bytes(content).is_ok() || looks_like_svg(content)
}

pub async fn download_icon_cache(url: String, name: String) -> CmdResult<String> {
    let icon_cache_dir = dirs::app_home_dir().stringify_err()?.join("icons").join("cache");
    download_icon_to(
        &icon_cache_dir,
        url.as_str(),
        name.as_str(),
        ICON_MAX_BYTES,
        subscription_ways(ICON_TIMEOUT),
    )
    .await
}

async fn download_icon_to(
    icon_cache_dir: &Path,
    url: &str,
    name: &str,
    max_bytes: usize,
    ways: impl Future<Output = Vec<IconWay>> + Send,
) -> CmdResult<String> {
    let icon_name = icon_cache_file_name(name)?;
    let icon_path = ensure_icon_cache_target(icon_cache_dir, icon_name.as_str())?;

    if icon_path.exists() {
        return Ok(icon_path.to_string_lossy().into());
    }

    if !icon_cache_dir.exists() {
        fs::create_dir_all(icon_cache_dir).await.stringify_err()?;
    }

    let temp_name = format!("{icon_name}.downloading");
    let temp_path = ensure_icon_cache_target(icon_cache_dir, temp_name.as_str())?;

    let content = fetch_icon_bytes(url, max_bytes, ways).await?;

    if !is_supported_icon_content(&content) {
        let _ = temp_path.remove_if_exists().await;
        return Err("Downloaded content is not a valid image".into());
    }

    {
        let mut file = match fs::File::create(&temp_path).await {
            Ok(file) => file,
            Err(_) => {
                if icon_path.exists() {
                    return Ok(icon_path.to_string_lossy().into());
                }
                return Err("Failed to create temporary file".into());
            }
        };
        file.write_all(content.as_ref()).await.stringify_err()?;
        file.flush().await.stringify_err()?;
    }

    if !icon_path.exists() {
        match fs::rename(&temp_path, &icon_path).await {
            Ok(_) => {}
            Err(_) => {
                let _ = temp_path.remove_if_exists().await;
                if icon_path.exists() {
                    return Ok(icon_path.to_string_lossy().into());
                }
            }
        }
    } else {
        let _ = temp_path.remove_if_exists().await;
    }

    Ok(icon_path.to_string_lossy().into())
}

pub async fn copy_icon_file(path: String, icon_info: IconInfo) -> CmdResult<String> {
    let file_path = Path::new(path.as_str());
    let icon_name = normalize_icon_segment(icon_info.name.as_str())?;
    let current_t = normalize_icon_segment(icon_info.current_t.as_str())?;
    let previous_t = if icon_info.previous_t.trim().is_empty() {
        None
    } else {
        Some(normalize_icon_segment(icon_info.previous_t.as_str())?)
    };

    let icon_dir = dirs::app_home_dir().stringify_err()?.join("icons");
    if !icon_dir.exists() {
        fs::create_dir_all(&icon_dir).await.stringify_err()?;
    }

    let ext: String = match file_path.extension() {
        Some(e) => e.to_string_lossy().into(),
        None => "ico".into(),
    };

    let dest_file_name = format!("{icon_name}-{current_t}.{ext}");
    let dest_path = ensure_icon_cache_target(&icon_dir, dest_file_name.as_str())?;

    if file_path.exists() {
        if let Some(previous_t) = previous_t {
            let previous_png = ensure_icon_cache_target(&icon_dir, format!("{icon_name}-{previous_t}.png").as_str())?;
            previous_png.remove_if_exists().await.unwrap_or_default();
            let previous_ico = ensure_icon_cache_target(&icon_dir, format!("{icon_name}-{previous_t}.ico").as_str())?;
            previous_ico.remove_if_exists().await.unwrap_or_default();
        }

        logging!(debug, Type::Cmd, "copying icon file: {path} -> {}", dest_path.display());

        match fs::copy(file_path, &dest_path).await {
            Ok(_) => Ok(dest_path.to_string_lossy().into()),
            Err(err) => Err(err.to_string().into()),
        }
    } else {
        Err("file not found".into())
    }
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;
    use crate::utils::network::tests::serve;
    use tokio::io::AsyncReadExt as _;

    const SVG: &str = "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";

    fn ok(body: &str) -> std::string::String {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    fn plain(timeout: Duration) -> std::future::Ready<Vec<IconWay>> {
        std::future::ready(vec![IconWay { proxy: None, timeout }])
    }

    #[tokio::test]
    async fn saves_small_icon_with_query_in_name() {
        let dir = tempfile::tempdir().unwrap();
        let (addr, server) = serve(false, vec![ok(SVG)]).await.unwrap();
        let url = format!("http://{addr}/a/icon.svg?token=fake");
        let path = download_icon_to(
            dir.path(),
            &url,
            "key-icon.svg?token=fake",
            1024,
            plain(Duration::from_secs(5)),
        )
        .await
        .unwrap();
        server.await.unwrap().unwrap();
        assert_eq!(std::fs::read_to_string(path.as_str()).unwrap(), SVG);
        assert_eq!(Path::new(path.as_str()).extension().unwrap(), "svg");
        assert!(Path::new(path.as_str()).starts_with(dir.path()));
    }

    #[tokio::test]
    async fn rejects_oversized_body() {
        let dir = tempfile::tempdir().unwrap();
        let body = format!("{SVG}{}", " ".repeat(8192));
        let (addr, server) = serve(false, vec![ok(&body)]).await.unwrap();
        let url = format!("http://{addr}/icon.svg");
        let result = download_icon_to(dir.path(), &url, "k-icon.svg", 1024, plain(Duration::from_secs(5))).await;
        let _ = server.await;
        assert!(result.is_err());
        assert!(!dir.path().join("k-icon.svg").exists());
    }

    #[tokio::test]
    async fn rejects_oversized_body_without_length() {
        let dir = tempfile::tempdir().unwrap();
        let body = format!("{SVG}{}", " ".repeat(8192));
        let raw = format!("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{body}");
        let (addr, server) = serve(false, vec![raw]).await.unwrap();
        let url = format!("http://{addr}/icon.svg");
        let result = download_icon_to(dir.path(), &url, "k-icon.svg", 1024, plain(Duration::from_secs(5))).await;
        let _ = server.await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn times_out_on_stalled_server() {
        let dir = tempfile::tempdir().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let stub = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 1024];
            let _ = stream.read(&mut buffer).await;
            tokio::time::sleep(Duration::from_secs(4)).await;
        });
        let url = format!("http://{addr}/icon.svg");
        let started = std::time::Instant::now();
        let result = download_icon_to(dir.path(), &url, "k-icon.svg", 1024, plain(Duration::from_millis(300))).await;
        assert!(result.is_err());
        assert!(started.elapsed() < Duration::from_secs(3));
        stub.abort();
    }

    #[tokio::test]
    async fn rejects_non_http_scheme() {
        let dir = tempfile::tempdir().unwrap();
        let result = download_icon_to(
            dir.path(),
            "file:///C:/Windows/win.ini",
            "k-icon.svg",
            1024,
            plain(Duration::from_secs(1)),
        )
        .await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn error_does_not_leak_url_secret() {
        let dir = tempfile::tempdir().unwrap();
        let not_found = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned();
        let (addr, server) = serve(false, vec![not_found]).await.unwrap();
        let url = format!("http://{addr}/icon.svg?token=SECRETTOKEN");
        let error = download_icon_to(dir.path(), &url, "k-icon.svg", 1024, plain(Duration::from_secs(5)))
            .await
            .unwrap_err();
        let _ = server.await;
        assert!(!format!("{error:?}").contains("SECRETTOKEN"));

        let not_image = ok("plain text");
        let (addr, server) = serve(false, vec![not_image]).await.unwrap();
        let url = format!("http://{addr}/icon.svg?token=SECRETTOKEN");
        let error = download_icon_to(dir.path(), &url, "k-icon2.svg", 1024, plain(Duration::from_secs(5)))
            .await
            .unwrap_err();
        let _ = server.await;
        assert!(!format!("{error:?}").contains("SECRETTOKEN"));
    }

    #[test]
    fn cache_file_name_keeps_path_extension() {
        assert_eq!(icon_cache_file_name("key-icon.svg?v=2").unwrap(), "key-icon_v=2.svg");
        assert_eq!(
            icon_cache_file_name("key-a.png?x=1&y=2#top").unwrap(),
            "key-a_x=1&y=2_top.png"
        );
        assert_eq!(icon_cache_file_name("key-flag?size=64").unwrap(), "key-flag_size=64");
    }

    #[test]
    fn cache_file_name_leaves_allowed_names_unchanged() {
        for name in [
            "key-icon.svg",
            "key-my icon.png",
            "key-a%20b.png",
            "key-значок (1)+~@.svg",
        ] {
            assert_eq!(icon_cache_file_name(name).unwrap(), name);
        }
    }

    #[test]
    fn cache_file_name_rejects_dots_and_empty() {
        for name in ["", "   ", ".", "...."] {
            assert!(icon_cache_file_name(name).is_err(), "{name:?}");
        }
    }

    #[test]
    fn cache_file_name_limits_length_and_keeps_extension() {
        let long = "x".repeat(300);
        let name = icon_cache_file_name(&format!("key-{long}.svg?{long}")).unwrap();
        assert_eq!(name.chars().count(), ICON_NAME_MAX_CHARS);
        assert!(name.ends_with(".svg"));
        let name = icon_cache_file_name(&format!("key-{long}.png")).unwrap();
        assert!(name.chars().count() <= ICON_NAME_MAX_CHARS && name.ends_with(".png"));
    }

    #[test]
    fn cache_file_name_stays_inside_directory() {
        for name in [
            "k-icon.svg?a=1&b=2",
            "k-a:b*c|d\"e<f>g",
            "../x",
            "a/b",
            "a\\b",
            "k-..",
            " k-icon.png ",
        ] {
            let sanitized = icon_cache_file_name(name).unwrap();
            let target = ensure_icon_cache_target(Path::new("cache"), sanitized.as_str()).unwrap();
            assert_eq!(target.parent(), Some(Path::new("cache")), "{name}");
            assert!(
                !sanitized.contains(['?', ':', '*', '|', '"', '<', '>', '/', '\\']),
                "{name}"
            );
            assert!(!sanitized.contains(".."), "{name}");
        }
        assert!(icon_cache_file_name("   ").is_err());
    }
}
