use super::{
    network::{HttpResponse, NetworkManager, ProxyType},
    subscription_device::{HwidError, check_hwid_response},
};
use anyhow::{Result, bail};
use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_yaml_ng::Value;
use smartstring::alias::String;
use std::fmt;
use tauri::Url;

#[derive(Debug)]
pub struct ProfileFormatError;

impl fmt::Display for ProfileFormatError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("The subscription server did not return a Clash/Mihomo YAML profile")
    }
}

impl std::error::Error for ProfileFormatError {}

/// Persist the successful format, bound to the original link and configured agent.
/// A link or agent edit must negotiate again instead of reusing a stale choice.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
pub struct SubscriptionFormat {
    #[specta(type = std::string::String)]
    source_url: String,
    #[specta(type = Option<std::string::String>)]
    user_agent: Option<String>,
    mihomo: bool,
}

fn mihomo_profile_url(url: &str) -> Result<Option<Url>> {
    let mut url = Url::parse(url)?;
    if !matches!(url.scheme(), "http" | "https") {
        return Ok(None);
    }
    if url.path().trim_end_matches('/').ends_with("/mihomo") {
        return Ok(None);
    }
    url.path_segments_mut()
        .map_err(|_| ProfileFormatError)?
        .pop_if_empty()
        .push("mihomo");
    Ok(Some(url))
}

fn validate_profile_response(response: &HttpResponse) -> Result<()> {
    check_hwid_response(response.headers())?;
    if !response.status().is_success() {
        bail!("failed to fetch remote profile with status {}", response.status());
    }

    // YAML errors can include node credentials or the entire base64 subscription.
    let yaml: Value =
        serde_yaml_ng::from_str(response.text().trim_start_matches('\u{feff}')).map_err(|_| ProfileFormatError)?;
    let mapping = yaml.as_mapping().ok_or(ProfileFormatError)?;
    if !mapping.contains_key("proxies") && !mapping.contains_key("proxy-providers") {
        return Err(ProfileFormatError.into());
    }
    Ok(())
}

fn validate_mihomo_response(response: &HttpResponse) -> Result<()> {
    check_hwid_response(response.headers())?;
    if matches!(response.status().as_u16(), 403..=405) {
        return Err(anyhow::Error::new(ProfileFormatError).context(format!(
            "The explicit Mihomo subscription format is unavailable (HTTP {})",
            response.status()
        )));
    }
    validate_profile_response(response)
}

pub async fn fetch_profile(
    url: &str,
    proxy_type: ProxyType,
    timeout_secs: u64,
    user_agent: Option<String>,
    accept_invalid_certs: bool,
    device_headers: HeaderMap,
    saved_format: Option<&SubscriptionFormat>,
) -> Result<(HttpResponse, SubscriptionFormat)> {
    let format_url = mihomo_profile_url(url)?;
    let known_format = saved_format.is_some_and(|saved| {
        saved.source_url == url && saved.user_agent == user_agent && saved.mihomo && format_url.is_some()
    });
    let mut format = SubscriptionFormat {
        source_url: url.into(),
        user_agent: user_agent.clone(),
        mihomo: false,
    };
    // The link itself goes first even when the explicit format served it before: Remnawave's
    // response rules, with the settings and per-device exceptions they send, apply only there.
    let network = NetworkManager::new();
    let response = network
        .get_with_headers(
            url,
            proxy_type,
            Some(timeout_secs),
            user_agent.clone(),
            accept_invalid_certs,
            device_headers.clone(),
        )
        .await?;
    match validate_profile_response(&response) {
        Ok(()) => return Ok((response, format)),
        Err(error) if error.is::<ProfileFormatError>() => {}
        // A rule refusing unknown clients at the link leaves the explicit format that served them.
        Err(error)
            if known_format && !error.is::<HwidError>() && matches!(response.status().as_u16(), 403 | 404 | 451) => {}
        Err(error) => return Err(error),
    }

    // Remnawave accepts an explicit format suffix independently of User-Agent.
    // Retain the provider's full template instead of rebuilding it from node links.
    let format_url = format_url.ok_or(ProfileFormatError)?;
    let response = network
        .get_with_headers(
            format_url.as_str(),
            proxy_type,
            Some(timeout_secs),
            user_agent,
            accept_invalid_certs,
            device_headers,
        )
        .await?;
    validate_mihomo_response(&response)?;
    format.mihomo = true;
    Ok((response, format))
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use reqwest::header::HeaderValue;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    const PROFILE: &str =
        "proxies: []\nproxy-groups: []\ndns:\n  enable: true\n  nameserver: [1.1.1.1]\nrules: [MATCH,DIRECT]\n";

    async fn serve(
        responses: Vec<(u16, &'static str, std::string::String)>,
    ) -> Result<(
        std::string::String,
        tokio::task::JoinHandle<Result<Vec<std::string::String>>>,
    )> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let url = format!("http://{}/subscription?token=test-only", listener.local_addr()?);
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            for (status, headers, body) in responses {
                let (mut stream, _) =
                    tokio::time::timeout(std::time::Duration::from_secs(3), listener.accept()).await??;
                let mut data = Vec::new();
                let mut buffer = [0; 1024];
                while !data.windows(4).any(|chunk| chunk == b"\r\n\r\n") {
                    let size = stream.read(&mut buffer).await?;
                    anyhow::ensure!(size != 0, "Missing request headers");
                    data.extend_from_slice(&buffer[..size]);
                }
                requests.push(std::string::String::from_utf8(data)?);
                stream
                    .write_all(
                        format!(
                            "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await?;
            }
            Ok(requests)
        });
        Ok((url, server))
    }

    /// Device headers travel only over HTTPS, so the tests that expect them need a TLS stub.
    async fn serve_tls(
        responses: Vec<(u16, &'static str, std::string::String)>,
    ) -> Result<(
        std::string::String,
        tokio::task::JoinHandle<Result<Vec<std::string::String>>>,
    )> {
        let responses = responses
            .into_iter()
            .map(|(status, headers, body)| {
                format!(
                    "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}",
                    body.len()
                )
            })
            .collect();
        let (address, server) = crate::utils::network::tests::serve(true, responses).await?;
        Ok((format!("https://{address}/subscription?token=test-only"), server))
    }

    #[tokio::test]
    async fn subscription_requests_mihomo_with_abysse_identity_and_preserves_full_profile() -> Result<()> {
        let (url, server) = serve_tls(vec![
            (200, "", STANDARD.encode("vless://test-only@example.invalid:443")),
            (
                200,
                "profile-update-interval: 6\r\nsubscription-userinfo: total=123\r\n",
                PROFILE.into(),
            ),
        ])
        .await?;
        let mut headers = HeaderMap::new();
        headers.insert("x-hwid", HeaderValue::from_static("test-device"));
        headers.insert("x-device-os", HeaderValue::from_static("Windows"));
        let (response, _) = fetch_profile(&url, ProxyType::None, 2, None, true, headers, None).await?;
        assert_eq!(response.text(), PROFILE);
        assert_eq!(response.headers()["profile-update-interval"], "6");
        assert_eq!(response.headers()["subscription-userinfo"], "total=123");
        let requests = server.await??;
        assert_eq!(requests.len(), 2);
        let version = env!("CARGO_PKG_VERSION");
        assert!(requests[0].starts_with("GET /subscription?token=test-only HTTP/1.1\r\n"));
        assert!(requests[1].starts_with("GET /subscription/mihomo?token=test-only HTTP/1.1\r\n"));
        for request in requests {
            assert!(request.contains(&format!("user-agent: abysse/{version}\r\n")));
            assert!(!request.to_ascii_lowercase().contains("clash-verge"));
            assert!(request.contains("x-hwid: test-device\r\n"));
            assert!(request.contains("x-device-os: Windows\r\n"));
        }
        Ok(())
    }

    #[tokio::test]
    async fn subscription_keeps_valid_default_and_explicit_user_agents_to_one_request() -> Result<()> {
        for (agent, body, valid) in [
            (None, PROFILE, true),
            (None, "\u{feff}proxy-providers: {}", true),
            (Some("custom-client/1"), PROFILE, true),
        ] {
            let (url, server) = serve(vec![(200, "", body.into())]).await?;
            let response = fetch_profile(
                &url,
                ProxyType::None,
                2,
                agent.map(Into::into),
                false,
                HeaderMap::new(),
                None,
            )
            .await;
            assert_eq!(response.is_ok(), valid);
            if !valid {
                assert!(response.unwrap_err().is::<ProfileFormatError>());
            }
            let requests = server.await??;
            assert_eq!(requests.len(), 1);
            assert!(!requests[0].contains("x-hwid:"));
            if let Some(agent) = agent {
                assert!(requests[0].contains(&format!("user-agent: {agent}\r\n")));
            }
        }
        Ok(())
    }

    #[tokio::test]
    async fn subscription_negotiation_is_bounded_and_checks_http_hwid_and_format() -> Result<()> {
        for (first_invalid, status, headers, body, expected_error) in [
            (true, 200, "", "secret-subscription-body", "format"),
            (true, 200, "", "proxies: [\"secret-node-password\"", "format"),
            (true, 200, "", "other: secret-node-password", "format"),
            (false, 403, "", "secret-error-body", "http"),
            (true, 403, "", "secret-error-body", "format"),
            (true, 404, "", "secret-error-body", "format"),
            (true, 405, "", "secret-error-body", "format"),
            (false, 200, "x-hwid-limit: true\r\n", PROFILE, "hwid"),
            (true, 200, "x-hwid-limit: true\r\n", PROFILE, "hwid"),
        ] {
            let mut responses = Vec::new();
            if first_invalid {
                responses.push((200, "", "secret-subscription-body".into()));
            }
            responses.push((status, headers, body.into()));
            let expected_count = responses.len();
            let (url, server) = serve(responses).await?;
            let error = fetch_profile(&url, ProxyType::None, 2, None, false, HeaderMap::new(), None)
                .await
                .unwrap_err();
            match expected_error {
                "format" => assert!(error.is::<ProfileFormatError>()),
                "hwid" => assert!(error.is::<HwidError>()),
                _ => assert!(error.to_string().contains("403")),
            }
            assert!(!format!("{error:#}").contains("secret"));
            assert_eq!(server.await??.len(), expected_count);
        }
        Ok(())
    }

    #[tokio::test]
    async fn subscription_format_request_preserves_custom_agent_and_does_not_repeat_explicit_urls() -> Result<()> {
        let (url, server) = serve(vec![
            (200, "", "vless://test-only@example.invalid:443".into()),
            (200, "", PROFILE.into()),
        ])
        .await?;
        fetch_profile(
            &url,
            ProxyType::None,
            2,
            Some("custom-client/1".into()),
            false,
            HeaderMap::new(),
            None,
        )
        .await?;
        for request in server.await?? {
            assert!(request.contains("user-agent: custom-client/1\r\n"));
        }

        let (url, server) = serve(vec![(200, "", "invalid-subscription".into())]).await?;
        let url = mihomo_profile_url(&url)?.unwrap();
        let error = fetch_profile(url.as_str(), ProxyType::None, 2, None, false, HeaderMap::new(), None)
            .await
            .unwrap_err();
        assert!(error.is::<ProfileFormatError>());
        assert_eq!(server.await??.len(), 1);
        Ok(())
    }

    #[tokio::test]
    async fn subscription_refresh_asks_the_link_first_and_keeps_the_explicit_format() -> Result<()> {
        use crate::config::{PrfItem, PrfOption};

        let metadata = "profile-update-interval: 6\r\nsubscription-userinfo: total=123\r\n";
        let links = || (200, "", STANDARD.encode("vless://test-only@example.invalid:443"));
        let (url, server) = serve_tls(vec![
            links(),
            (200, metadata, PROFILE.into()),
            links(),
            (200, metadata, PROFILE.into()),
            links(),
            (200, metadata, PROFILE.into()),
            // The panel got a response rule for Abysse: the link answers by itself.
            (200, metadata, PROFILE.into()),
        ])
        .await?;
        let mut headers = HeaderMap::new();
        headers.insert("x-hwid", HeaderValue::from_static("test-device"));
        let (_, format) = fetch_profile(&url, ProxyType::None, 2, None, true, headers.clone(), None).await?;
        let mut profile = PrfItem {
            url: Some(url.clone().into()),
            option: Some(PrfOption {
                subscription_format: Some(format),
                update_interval: Some(360),
                allow_auto_update: Some(true),
                ..Default::default()
            }),
            ..Default::default()
        };

        for round in 0..3 {
            // Exercise the same profile serialization and option merge as disk reload/refresh.
            profile = serde_yaml_ng::from_str(&serde_yaml_ng::to_string(&profile)?)?;
            assert_eq!(profile.url.as_deref(), Some(url.as_str()));
            let option = profile.option.as_ref().unwrap();
            let (response, format) = fetch_profile(
                profile.url.as_deref().unwrap(),
                ProxyType::None,
                2,
                option.user_agent.clone(),
                true,
                headers.clone(),
                option.subscription_format.as_ref(),
            )
            .await?;
            assert_eq!(response.text(), PROFILE);
            assert_eq!(response.headers()["profile-update-interval"], "6");
            assert_eq!(response.headers()["subscription-userinfo"], "total=123");
            assert_eq!(format.mihomo, round < 2);
            profile.option = PrfOption::merge(
                profile.option.as_ref(),
                Some(&PrfOption {
                    subscription_format: Some(format),
                    ..Default::default()
                }),
            );
            assert_eq!(profile.option.as_ref().unwrap().update_interval, Some(360));
            assert_eq!(profile.option.as_ref().unwrap().allow_auto_update, Some(true));
        }

        let requests = server.await??;
        assert_eq!(
            requests.len(),
            7,
            "the link, then the explicit format until the link answers"
        );
        for (index, request) in requests.iter().enumerate() {
            let path = if index % 2 == 1 {
                "/subscription/mihomo"
            } else {
                "/subscription"
            };
            assert!(request.starts_with(&format!("GET {path}?token=test-only HTTP/1.1\r\n")));
        }
        for request in requests {
            assert!(request.contains(&format!("user-agent: abysse/{}\r\n", env!("CARGO_PKG_VERSION"))));
            assert!(request.contains("x-hwid: test-device\r\n"));
            assert!(!request.to_ascii_lowercase().contains("clash-verge"));
        }
        Ok(())
    }

    #[tokio::test]
    async fn subscription_format_is_renegotiated_after_link_or_agent_edits() -> Result<()> {
        for change in ["origin", "path", "query", "agent"] {
            let (url, server) = serve(vec![(200, "", PROFILE.into())]).await?;
            let mut saved = SubscriptionFormat {
                source_url: url.clone().into(),
                user_agent: None,
                mihomo: true,
            };
            match change {
                "origin" => saved.source_url = "https://previous.example/subscription?token=test-only".into(),
                "path" => saved.source_url = url.replace("/subscription?", "/previous?").into(),
                "query" => saved.source_url = url.replace("test-only", "previous-token").into(),
                "agent" => saved.user_agent = Some("previous-client/1".into()),
                _ => unreachable!(),
            }
            let (_, format) =
                fetch_profile(&url, ProxyType::None, 2, None, false, HeaderMap::new(), Some(&saved)).await?;
            assert!(!format.mihomo);
            assert_eq!(format.source_url, url);
            assert_eq!(format.user_agent, None);
            let requests = server.await??;
            assert_eq!(requests.len(), 1);
            assert!(requests[0].starts_with("GET /subscription?token=test-only HTTP/1.1\r\n"));
        }
        Ok(())
    }

    #[tokio::test]
    async fn subscription_saved_format_errors_do_not_retry_other_formats() -> Result<()> {
        for (status, headers, body, hwid_error) in [
            (200, "", "secret-invalid-profile", false),
            (403, "", "secret-error-body", false),
            (404, "", "secret-error-body", false),
            (405, "", "secret-error-body", false),
            (200, "x-hwid-limit: true\r\n", PROFILE, true),
        ] {
            let (url, server) = serve(vec![
                (200, "", STANDARD.encode("vless://test-only@example.invalid:443")),
                (status, headers, body.into()),
            ])
            .await?;
            let saved = SubscriptionFormat {
                source_url: url.clone().into(),
                user_agent: Some("custom-client/1".into()),
                mihomo: true,
            };
            let error = fetch_profile(
                &url,
                ProxyType::None,
                2,
                saved.user_agent.clone(),
                false,
                HeaderMap::new(),
                Some(&saved),
            )
            .await
            .unwrap_err();
            assert_eq!(error.is::<HwidError>(), hwid_error);
            assert_eq!(error.is::<ProfileFormatError>(), !hwid_error);
            assert!(!format!("{error:#}").contains("secret"));
            let requests = server.await??;
            assert_eq!(requests.len(), 2);
            assert!(requests[1].starts_with("GET /subscription/mihomo?token=test-only HTTP/1.1\r\n"));
            assert!(requests[1].contains("user-agent: custom-client/1\r\n"));
        }
        Ok(())
    }

    #[tokio::test]
    async fn a_link_refused_by_a_rule_falls_back_only_to_a_known_explicit_format() -> Result<()> {
        for (status, known) in [(403, true), (404, true), (451, true), (403, false), (500, true)] {
            let served = known && status != 500;
            let mut responses = vec![(status, "", "refused".into())];
            if served {
                responses.push((200, "", PROFILE.into()));
            }
            let (url, server) = serve(responses).await?;
            let saved = SubscriptionFormat {
                source_url: url.clone().into(),
                user_agent: None,
                mihomo: true,
            };
            let result = fetch_profile(
                &url,
                ProxyType::None,
                2,
                None,
                false,
                HeaderMap::new(),
                known.then_some(&saved),
            )
            .await;
            assert_eq!(result.is_ok_and(|(_, format)| format.mihomo), served);
            assert_eq!(server.await??.len(), if served { 2 } else { 1 });
        }
        Ok(())
    }

    #[test]
    fn subscription_format_suffix_preserves_origin_encoded_path_and_query() -> Result<()> {
        for (input, expected) in [
            ("https://sub.example/abc", "https://sub.example/abc/mihomo"),
            ("https://sub.example/sub/abc/", "https://sub.example/sub/abc/mihomo"),
            (
                "https://sub.example:8443/a%2Fb?token=a%2Bb&key=1#label",
                "https://sub.example:8443/a%2Fb/mihomo?token=a%2Bb&key=1#label",
            ),
        ] {
            assert_eq!(mihomo_profile_url(input)?.unwrap().as_str(), expected);
        }
        assert!(mihomo_profile_url("https://sub.example/abc/mihomo?key=1")?.is_none());
        assert!(mihomo_profile_url("https://sub.example/abc/mihomo/")?.is_none());
        Ok(())
    }
}
