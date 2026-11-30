use anyhow::Result;
use base64::{Engine as _, engine::general_purpose};
use clash_verge_logging::{Type, logging};
use reqwest::{
    Client, Proxy, StatusCode,
    header::{HeaderMap, HeaderValue, LOCATION, USER_AGENT},
};
use smartstring::alias::String;
use std::{sync::Arc, time::Duration};
use sysproxy::Sysproxy;
use tauri::Url;

#[derive(Debug)]
pub struct HttpResponse {
    status: StatusCode,
    headers: HeaderMap,
    body: String,
}

impl HttpResponse {
    const fn new(status: StatusCode, headers: HeaderMap, body: String) -> Self {
        Self { status, headers, body }
    }

    pub const fn status(&self) -> StatusCode {
        self.status
    }

    pub const fn headers(&self) -> &HeaderMap {
        &self.headers
    }

    pub fn text(&self) -> &str {
        &self.body
    }
}

#[derive(Debug, Clone, Copy)]
pub enum ProxyType {
    None,
    Localhost,
    System,
    Subscription,
    SubscriptionDirect,
}

#[derive(Debug, Clone, Copy)]
enum TlsRootMode {
    PlatformVerifier,
    StaticWebpkiRoots,
}

pub struct NetworkManager;

impl NetworkManager {
    pub const fn new() -> Self {
        Self
    }

    fn build_client(
        &self,
        proxy_url: Option<std::string::String>,
        default_headers: HeaderMap,
        accept_invalid_certs: bool,
        timeout_secs: Option<u64>,
        tls_root_mode: TlsRootMode,
        device_recipient: Option<Url>,
    ) -> Result<Client> {
        let redirect = match device_recipient {
            // reqwest carries custom headers across redirects. A hop that leaves the recipient of
            // the device headers stops here, and the caller follows it without them.
            Some(recipient) => reqwest::redirect::Policy::custom(move |attempt| {
                let leaves_recipient = attempt.url().origin() != recipient.origin()
                    && attempt
                        .previous()
                        .first()
                        .is_some_and(|first| first.origin() == recipient.origin());
                if leaves_recipient {
                    attempt.stop()
                } else {
                    reqwest::redirect::Policy::limited(10).redirect(attempt)
                }
            }),
            None => reqwest::redirect::Policy::limited(10),
        };
        let mut builder = Client::builder()
            .tls_backend_rustls()
            .redirect(redirect)
            // A referer would hand the URL of the previous hop, token included, to the next host.
            .referer(false)
            .tcp_keepalive(Duration::from_secs(60))
            .pool_max_idle_per_host(0)
            .pool_idle_timeout(None);

        if matches!(tls_root_mode, TlsRootMode::StaticWebpkiRoots) {
            builder = builder.tls_backend_preconfigured(Self::build_static_webpki_tls_config()?);
        }

        // 设置代理
        if let Some(proxy_str) = proxy_url {
            let proxy = Proxy::all(proxy_str)?;
            builder = builder.proxy(proxy);
        } else {
            builder = builder.no_proxy();
        }

        builder = builder.default_headers(default_headers);

        // SSL/TLS
        if accept_invalid_certs {
            builder = builder
                .danger_accept_invalid_certs(true)
                .danger_accept_invalid_hostnames(true);
        }

        // 超时设置
        if let Some(secs) = timeout_secs {
            builder = builder
                .timeout(Duration::from_secs(secs))
                .connect_timeout(Duration::from_secs(secs.min(30)));
        }

        Ok(builder.build()?)
    }

    fn build_static_webpki_tls_config() -> Result<rustls::ClientConfig> {
        let root_store = rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let mut config =
            rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_safe_default_protocol_versions()?
                .with_root_certificates(root_store)
                .with_no_client_auth();

        config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];

        Ok(config)
    }

    fn should_retry_with_static_webpki_roots(err: &anyhow::Error) -> bool {
        if err.chain().any(Self::is_legacy_tls_protocol_error) {
            return false;
        }

        // The bundled roots only stand in for a system store that does not know the issuer. Any
        // other verdict on the certificate is final: the retry checks no revocation and would
        // accept a certificate the system has just refused.
        if let Some(verdict) = err.chain().find_map(Self::certificate_verdict) {
            return Self::lacks_trusted_issuer(verdict);
        }

        err.chain().any(|e| {
            let msg = e.to_string().to_ascii_lowercase();
            [
                "certificate",
                "cert",
                "tls",
                "ssl",
                "rustls",
                "webpki",
                "issuer",
                "unknownissuer",
            ]
            .iter()
            .any(|kw| msg.contains(kw))
        })
    }

    /// tokio-rustls and hyper-rustls hand the verdict over inside `io::Error`s, whose `source()`
    /// skips the error they wrap.
    fn certificate_verdict<'a>(
        mut cause: &'a (dyn std::error::Error + 'static),
    ) -> Option<&'a rustls::CertificateError> {
        loop {
            if let Some(rustls::Error::InvalidCertificate(verdict)) = cause.downcast_ref() {
                return Some(verdict);
            }
            cause = cause.downcast_ref::<std::io::Error>()?.get_ref()?;
        }
    }

    fn lacks_trusted_issuer(verdict: &rustls::CertificateError) -> bool {
        match verdict {
            rustls::CertificateError::UnknownIssuer => true,
            // The Windows verifier has no verdict of its own for `CERT_E_CHAINING`, a chain that
            // reaches no trusted root: only the text of that OS error carries the code.
            rustls::CertificateError::Other(error) => error.to_string().contains("(os error -2146762486)"),
            _ => false,
        }
    }

    fn context_reqwest_error(err: reqwest::Error, context: &'static str) -> anyhow::Error {
        // reqwest prints the request URL in its message, and a subscription URL holds its token.
        let masked_url = err
            .url()
            .and_then(|url| Url::parse(&super::help::mask_url(url.as_str())).ok());
        let err = match masked_url {
            Some(url) => err.with_url(url),
            None => err.without_url(),
        };
        let legacy_tls = Self::is_legacy_tls_protocol_error(&err);
        let err = anyhow::Error::new(err).context(context);

        if legacy_tls {
            err.context("Subscription server uses legacy TLS; only TLS 1.2/1.3 is supported. TLS 1.0/1.1 is insecure")
        } else {
            err
        }
    }

    fn is_legacy_tls_protocol_error(err: &(dyn std::error::Error + 'static)) -> bool {
        let detail = format!("{err:#?}").to_ascii_lowercase();
        detail.contains("protocolversion") || detail.contains("protocol version")
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "Private request entry point; the arguments are independent"
    )]
    async fn get_with_tls_mode(
        &self,
        url: &str,
        proxy_type: ProxyType,
        timeout_secs: Option<u64>,
        user_agent: Option<String>,
        accept_invalid_certs: bool,
        tls_root_mode: TlsRootMode,
        device_headers: HeaderMap,
    ) -> Result<HttpResponse> {
        let mut parsed = Url::parse(url)?;

        // Device headers identify this machine, so plain HTTP never carries them.
        let mut extra_headers = if parsed.scheme() == "https" {
            device_headers
        } else {
            if !device_headers.is_empty() {
                logging!(info, Type::Network, "Device headers withheld: the URL is not HTTPS");
            }
            HeaderMap::new()
        };
        let binds_device_headers = !extra_headers.is_empty();

        if !parsed.username().is_empty() {
            let username = percent_encoding::percent_decode_str(parsed.username())
                .decode_utf8_lossy()
                .into_owned();
            let password = percent_encoding::percent_decode_str(parsed.password().unwrap_or_default())
                .decode_utf8_lossy()
                .into_owned();
            let auth_str = format!("{}:{}", username, password);
            let encoded = general_purpose::STANDARD.encode(auth_str);
            extra_headers.insert("Authorization", HeaderValue::from_str(&format!("Basic {}", encoded))?);
        }

        parsed.set_username("").ok();
        parsed.set_password(None).ok();

        let device_recipient = binds_device_headers.then(|| parsed.clone());

        // 创建请求
        let client = self
            .create_request_with_tls_mode(
                proxy_type,
                timeout_secs,
                user_agent,
                accept_invalid_certs,
                tls_root_mode,
                device_recipient.clone(),
            )
            .await?;

        let mut request_builder = client.get(parsed);

        for (key, value) in extra_headers.iter() {
            request_builder = request_builder.header(key, value);
        }

        let mut response = match request_builder.send().await {
            Ok(resp) => resp,
            Err(e) => {
                return Err(Self::context_reqwest_error(e, "Request failed"));
            }
        };

        // The redirect policy stopped at a hop that leaves the recipient of the device headers.
        // Only the client's own headers follow it: like reqwest, this also drops `Authorization`.
        if let Some(recipient) = &device_recipient
            && let Some(next) = Self::redirect_target(&response)
            && next.origin() != recipient.origin()
        {
            logging!(
                info,
                Type::Network,
                "Device headers withheld: a redirect left their recipient"
            );
            response = client
                .get(next)
                .send()
                .await
                .map_err(|e| Self::context_reqwest_error(e, "Request failed"))?;
        }

        let status = response.status();
        let headers = response.headers().to_owned();
        let body = match response.text().await {
            Ok(text) => text.into(),
            Err(e) => {
                return Err(Self::context_reqwest_error(e, "Failed to read response body"));
            }
        };

        Ok(HttpResponse::new(status, headers, body))
    }

    /// Resolves the next hop of a redirect response the way reqwest does when it follows one.
    fn redirect_target(response: &reqwest::Response) -> Option<Url> {
        if !matches!(
            response.status(),
            StatusCode::MOVED_PERMANENTLY
                | StatusCode::FOUND
                | StatusCode::SEE_OTHER
                | StatusCode::TEMPORARY_REDIRECT
                | StatusCode::PERMANENT_REDIRECT
        ) {
            return None;
        }
        let location = response.headers().get(LOCATION)?;
        response.url().join(std::str::from_utf8(location.as_bytes()).ok()?).ok()
    }

    async fn create_request_with_tls_mode(
        &self,
        proxy_type: ProxyType,
        timeout_secs: Option<u64>,
        user_agent: Option<String>,
        accept_invalid_certs: bool,
        tls_root_mode: TlsRootMode,
        device_recipient: Option<Url>,
    ) -> Result<Client> {
        let proxy_url: Option<std::string::String> = match proxy_type {
            ProxyType::None => None,
            ProxyType::Subscription => Some(crate::utils::subscription_proxy::proxy_url(false)?),
            ProxyType::SubscriptionDirect => Some(crate::utils::subscription_proxy::proxy_url(true)?),
            // The user's local port may be closed or protected; Abysse's own inbound always answers.
            ProxyType::Localhost => Some(crate::utils::local_port::core_proxy_url()?),
            ProxyType::System => {
                if let Ok(p @ Sysproxy { enable: true, .. }) = Sysproxy::get_system_proxy() {
                    Some(format!("http://{}:{}", p.host, p.port))
                } else {
                    None
                }
            }
        };

        let mut headers = HeaderMap::new();

        // 设置 User-Agent
        if let Some(ua) = user_agent {
            headers.insert(USER_AGENT, HeaderValue::from_str(ua.as_str())?);
        } else {
            headers.insert(
                USER_AGENT,
                HeaderValue::from_str(&format!("abysse/{}", env!("CARGO_PKG_VERSION")))?,
            );
        }

        self.build_client(
            proxy_url,
            headers,
            accept_invalid_certs,
            timeout_secs,
            tls_root_mode,
            device_recipient,
        )
    }

    #[cfg(test)]
    pub async fn get(
        &self,
        url: &str,
        proxy_type: ProxyType,
        timeout_secs: Option<u64>,
        user_agent: Option<String>,
        accept_invalid_certs: bool,
    ) -> Result<HttpResponse> {
        self.get_with_headers(
            url,
            proxy_type,
            timeout_secs,
            user_agent,
            accept_invalid_certs,
            HeaderMap::new(),
        )
        .await
    }

    /// `device_headers` identify this machine: they are sent only over HTTPS and only to the
    /// scheme, host and port of `url`. A redirect to any other recipient is followed without them.
    pub async fn get_with_headers(
        &self,
        url: &str,
        proxy_type: ProxyType,
        timeout_secs: Option<u64>,
        user_agent: Option<String>,
        accept_invalid_certs: bool,
        device_headers: HeaderMap,
    ) -> Result<HttpResponse> {
        let platform_result = self
            .get_with_tls_mode(
                url,
                proxy_type,
                timeout_secs,
                user_agent.clone(),
                accept_invalid_certs,
                TlsRootMode::PlatformVerifier,
                device_headers.clone(),
            )
            .await;

        match platform_result {
            Ok(response) => Ok(response),
            Err(err) if !accept_invalid_certs && Self::should_retry_with_static_webpki_roots(&err) => self
                .get_with_tls_mode(
                    url,
                    proxy_type,
                    timeout_secs,
                    user_agent,
                    accept_invalid_certs,
                    TlsRootMode::StaticWebpkiRoots,
                    device_headers,
                )
                .await
                .map_err(|fallback_err| {
                    fallback_err.context("static webpki roots fallback failed after platform TLS verifier failed")
                }),
            Err(err) => Err(err),
        }
    }

    async fn get_bytes_with_tls_mode(
        &self,
        url: &str,
        proxy_type: ProxyType,
        timeout_secs: Option<u64>,
        max_bytes: usize,
        tls_root_mode: TlsRootMode,
    ) -> Result<Vec<u8>> {
        let client = self
            .create_request_with_tls_mode(proxy_type, timeout_secs, None, false, tls_root_mode, None)
            .await?;

        let mut response = client
            .get(url)
            .send()
            .await
            .map_err(|e| Self::context_reqwest_error(e, "Request failed"))?;

        let status = response.status();
        if !status.is_success() {
            anyhow::bail!("request failed with status {status}");
        }

        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| Self::context_reqwest_error(e, "Failed to read response body"))?
        {
            if body.len() + chunk.len() > max_bytes {
                anyhow::bail!("response exceeded the {max_bytes} byte limit");
            }
            body.extend_from_slice(&chunk);
        }

        Ok(body)
    }

    /// Downloads a binary body, mirroring the TLS fallback of [`Self::get`].
    pub async fn get_bytes(
        &self,
        url: &str,
        proxy_type: ProxyType,
        timeout_secs: Option<u64>,
        max_bytes: usize,
    ) -> Result<Vec<u8>> {
        let platform_result = self
            .get_bytes_with_tls_mode(url, proxy_type, timeout_secs, max_bytes, TlsRootMode::PlatformVerifier)
            .await;

        match platform_result {
            Ok(body) => Ok(body),
            Err(err) if Self::should_retry_with_static_webpki_roots(&err) => self
                .get_bytes_with_tls_mode(url, proxy_type, timeout_secs, max_bytes, TlsRootMode::StaticWebpkiRoots)
                .await
                .map_err(|fallback_err| {
                    fallback_err.context("static webpki roots fallback failed after platform TLS verifier failed")
                }),
            Err(err) => Err(err),
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    // Self-signed for 127.0.0.1 and held by no trust store: it only lets the loopback stub
    // speak TLS to requests that accept invalid certificates.
    const STUB_CERTIFICATE: &str = "-----BEGIN CERTIFICATE-----\n\
        MIIBbzCCASGgAwIBAgIUTs1Q6c8VwCzTv1LMWSOcU4jsVlcwBQYDK2VwMB4xHDAa\n\
        BgNVBAMME2FieXNzZS10ZXN0LmludmFsaWQwIBcNMjYxMTEyMDAxNDE0WhgPMjEy\n\
        NjEwMTkwMDE0MTRaMB4xHDAaBgNVBAMME2FieXNzZS10ZXN0LmludmFsaWQwKjAF\n\
        BgMrZXADIQCoao2TDsru3LkpUd00dkqQhs1WaLc7l8R0RE7G5p2shKNvMG0wHQYD\n\
        VR0OBBYEFHS99x0J/zxBAzP+GyZRMt7DlrWkMB8GA1UdIwQYMBaAFHS99x0J/zxB\n\
        AzP+GyZRMt7DlrWkMA8GA1UdEwEB/wQFMAMBAf8wGgYDVR0RBBMwEYcEfwAAAYIJ\n\
        bG9jYWxob3N0MAUGAytlcANBAKvjT2q3czeQkpdXyEXfptuhyywlUtm9Wi44vy7v\n\
        vIth0sBThf1khozhQt6xfEU1596uEAn/Lz3qBObb/qDfeAw=\n\
        -----END CERTIFICATE-----\n";
    const STUB_PRIVATE_KEY: &str = "-----BEGIN PRIVATE KEY-----\n\
        MC4CAQAwBQYDK2VwBCIEIE08hvuR48ovZL4emhnagQZbokFaT6v46IhrqZCiWwfk\n\
        -----END PRIVATE KEY-----\n";

    const OK: &str = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok";

    trait Stream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin {}
    impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin> Stream for T {}

    fn tls_acceptor() -> Result<tokio_rustls::TlsAcceptor> {
        use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject as _};

        let config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()?
            .with_no_client_auth()
            .with_single_cert(
                vec![CertificateDer::from_pem_slice(STUB_CERTIFICATE.as_bytes())?],
                PrivateKeyDer::from_pem_slice(STUB_PRIVATE_KEY.as_bytes())?,
            )?;
        Ok(tokio_rustls::TlsAcceptor::from(Arc::new(config)))
    }

    /// Loopback stub: answers one connection per scripted raw response and returns the request heads.
    pub(crate) async fn serve(
        tls: bool,
        responses: Vec<std::string::String>,
    ) -> Result<(
        std::net::SocketAddr,
        tokio::task::JoinHandle<Result<Vec<std::string::String>>>,
    )> {
        let acceptor = if tls { Some(tls_acceptor()?) } else { None };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            for response in responses {
                let (stream, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept()).await??;
                let mut stream: Box<dyn Stream> = match &acceptor {
                    Some(acceptor) => Box::new(acceptor.accept(stream).await?),
                    None => Box::new(stream),
                };
                let mut data = Vec::new();
                let mut buffer = [0u8; 1024];
                while !data.windows(4).any(|chunk| chunk == b"\r\n\r\n") {
                    let size = stream.read(&mut buffer).await?;
                    anyhow::ensure!(size != 0, "Missing request headers");
                    data.extend_from_slice(&buffer[..size]);
                }
                requests.push(std::string::String::from_utf8(data)?);
                stream.write_all(response.as_bytes()).await?;
                let _ = stream.shutdown().await;
            }
            Ok(requests)
        });
        Ok((address, server))
    }

    fn redirect(location: &str) -> std::string::String {
        format!("HTTP/1.1 302 Found\r\nLocation: {location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
    }

    fn device_headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in [
            ("x-hwid", "fake-device-id"),
            ("x-device-os", "Windows"),
            ("x-ver-os", "fake-version"),
            ("x-device-model", "fake-model"),
        ] {
            headers.insert(name, HeaderValue::from_static(value));
        }
        headers
    }

    fn carries_device_headers(request: &str) -> bool {
        let request = request.to_ascii_lowercase();
        ["x-hwid:", "x-device-os:", "x-ver-os:", "x-device-model:"]
            .iter()
            .any(|name| request.contains(name))
    }

    #[tokio::test]
    async fn hwid_headers_only_reach_subscription_requests_and_custom_user_agents_are_preserved() -> Result<()> {
        let (address, server) = serve(true, vec![OK.into(), OK.into()]).await?;
        let url = format!("https://{address}/subscription");
        let network = NetworkManager::new();
        network
            .get_with_headers(&url, ProxyType::None, Some(3), None, true, device_headers())
            .await?;
        network
            .get(&url, ProxyType::None, Some(3), Some("custom-client/1".into()), true)
            .await?;
        let requests = server.await??;
        let subscription = requests[0].to_ascii_lowercase();
        assert!(subscription.contains("x-hwid: fake-device-id\r\n"));
        assert!(subscription.contains("x-device-os: Windows\r\n".to_ascii_lowercase().as_str()));
        assert!(subscription.contains(&format!("user-agent: abysse/{}\r\n", env!("CARGO_PKG_VERSION"))));
        let ordinary = requests[1].to_ascii_lowercase();
        assert!(!ordinary.contains("x-hwid:"));
        assert!(!ordinary.contains("x-device-os:"));
        assert!(ordinary.contains("user-agent: custom-client/1\r\n"));
        Ok(())
    }

    #[tokio::test]
    async fn device_headers_are_withheld_from_plain_http() -> Result<()> {
        let (address, server) = serve(false, vec![OK.into()]).await?;
        let response = NetworkManager::new()
            .get_with_headers(
                &format!("http://{address}/subscription"),
                ProxyType::None,
                Some(3),
                None,
                false,
                device_headers(),
            )
            .await?;
        assert_eq!(response.text(), "ok");
        let request = server.await??.remove(0);
        assert!(!carries_device_headers(&request), "{request}");
        assert!(request.contains(&format!("user-agent: abysse/{}\r\n", env!("CARGO_PKG_VERSION"))));
        Ok(())
    }

    #[tokio::test]
    async fn device_headers_do_not_follow_redirects_to_another_recipient() -> Result<()> {
        let (other, other_server) = serve(true, vec![OK.into()]).await?;
        let (plain, plain_server) = serve(false, vec![OK.into()]).await?;
        let (recipient, recipient_server) = serve(
            true,
            vec![
                redirect("/moved"),
                redirect(&format!("https://{other}/landing")),
                redirect(&format!("http://{plain}/landing")),
            ],
        )
        .await?;
        let network = NetworkManager::new();
        for path in ["start", "downgrade"] {
            let response = network
                .get_with_headers(
                    &format!("https://fake-user:fake-password@{recipient}/{path}"),
                    ProxyType::None,
                    Some(3),
                    None,
                    true,
                    device_headers(),
                )
                .await?;
            assert_eq!(response.text(), "ok");
        }

        // A redirect inside the recipient is still the same recipient.
        for request in recipient_server.await?? {
            assert!(carries_device_headers(&request), "{request}");
            assert!(request.contains("authorization: Basic "), "{request}");
        }
        for request in [other_server.await??.remove(0), plain_server.await??.remove(0)] {
            assert!(request.starts_with("GET /landing HTTP/1.1\r\n"), "{request}");
            assert!(!carries_device_headers(&request), "{request}");
            // A subscription URL holds its token, so it does not travel on as a referer either.
            assert!(
                !request.contains("authorization:") && !request.contains("referer:"),
                "{request}"
            );
            assert!(request.contains(&format!("user-agent: abysse/{}\r\n", env!("CARGO_PKG_VERSION"))));
        }
        Ok(())
    }

    #[tokio::test]
    async fn redirects_do_not_pass_the_request_url_on_as_a_referer() -> Result<()> {
        let (other, other_server) = serve(true, vec![OK.into()]).await?;
        let (recipient, recipient_server) = serve(true, vec![redirect(&format!("https://{other}/landing"))]).await?;
        let response = NetworkManager::new()
            .get(
                &format!("https://{recipient}/fake-path-token/sub?token=fake-query-token"),
                ProxyType::None,
                Some(3),
                None,
                true,
            )
            .await?;
        assert_eq!(response.text(), "ok");
        recipient_server.await??;
        let request = other_server.await??.remove(0);
        assert!(!request.contains("referer:") && !request.contains("fake-"), "{request}");
        Ok(())
    }

    /// Refuses every certificate with one verdict. It stands in for the platform verifier, which
    /// cannot be made to revoke the certificate of the stub.
    #[derive(Debug)]
    struct Verdict(rustls::CertificateError);

    impl rustls::client::danger::ServerCertVerifier for Verdict {
        fn verify_server_cert(
            &self,
            _end_entity: &rustls::pki_types::CertificateDer<'_>,
            _intermediates: &[rustls::pki_types::CertificateDer<'_>],
            _server_name: &rustls::pki_types::ServerName<'_>,
            _ocsp_response: &[u8],
            _now: rustls::pki_types::UnixTime,
        ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
            Err(rustls::Error::InvalidCertificate(self.0.clone()))
        }

        fn verify_tls12_signature(
            &self,
            _message: &[u8],
            _cert: &rustls::pki_types::CertificateDer<'_>,
            _dss: &rustls::DigitallySignedStruct,
        ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
            Err(rustls::Error::InvalidCertificate(self.0.clone()))
        }

        fn verify_tls13_signature(
            &self,
            _message: &[u8],
            _cert: &rustls::pki_types::CertificateDer<'_>,
            _dss: &rustls::DigitallySignedStruct,
        ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
            Err(rustls::Error::InvalidCertificate(self.0.clone()))
        }

        fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
            rustls::crypto::ring::default_provider()
                .signature_verification_algorithms
                .supported_schemes()
        }
    }

    /// Loopback HTTP proxy: answers one `CONNECT` and relays the tunnel to `target`.
    async fn tunnel(target: std::net::SocketAddr) -> Result<std::net::SocketAddr> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        tokio::spawn(async move {
            let (mut client, _) = tokio::time::timeout(Duration::from_secs(5), listener.accept()).await??;
            let mut head = Vec::new();
            let mut buffer = [0u8; 1024];
            while !head.windows(4).any(|chunk| chunk == b"\r\n\r\n") {
                let size = client.read(&mut buffer).await?;
                anyhow::ensure!(size != 0, "Missing CONNECT request");
                head.extend_from_slice(&buffer[..size]);
            }
            let mut server = tokio::net::TcpStream::connect(target).await?;
            client.write_all(b"HTTP/1.1 200 Connection established\r\n\r\n").await?;
            tokio::io::copy_bidirectional(&mut client, &mut server).await?;
            Ok::<_, anyhow::Error>(())
        });
        Ok(address)
    }

    #[tokio::test]
    async fn bundled_roots_only_stand_in_for_an_unknown_issuer() -> Result<()> {
        use rustls::CertificateError;

        const CERT_E_CHAINING: i32 = -2146762486;
        const TRUST_E_EXPLICIT_DISTRUST: i32 = -2146762479;
        // The Windows verifier reports a failure it has no verdict for as the text of the OS error.
        let os_error = |code| {
            let text = std::io::Error::from_raw_os_error(code).to_string();
            CertificateError::Other(rustls::OtherError(Arc::from(Box::from(text))))
        };

        for (verdict, retried) in [
            (CertificateError::UnknownIssuer, true),
            (os_error(CERT_E_CHAINING), true),
            (CertificateError::Revoked, false),
            (os_error(TRUST_E_EXPLICIT_DISTRUST), false),
            (CertificateError::Expired, false),
        ] {
            // The strict subscription route reaches the server through a proxy tunnel.
            for tunneled in [false, true] {
                let (address, _server) = serve(true, vec![OK.into()]).await?;
                let config =
                    rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                        .with_safe_default_protocol_versions()?
                        .dangerous()
                        .with_custom_certificate_verifier(Arc::new(Verdict(verdict.clone())))
                        .with_no_client_auth();
                let builder = Client::builder().tls_backend_preconfigured(config);
                let client = if tunneled {
                    builder.proxy(Proxy::all(format!("http://{}", tunnel(address).await?))?)
                } else {
                    builder.no_proxy()
                }
                .build()?;
                let Err(error) = client.get(format!("https://{address}/")).send().await else {
                    anyhow::bail!("the stub accepted a refused certificate");
                };
                let error = NetworkManager::context_reqwest_error(error, "Request failed");
                let chain = format!("{error:#}");
                assert!(chain.contains("invalid peer certificate"), "{chain}");
                assert_eq!(
                    NetworkManager::should_retry_with_static_webpki_roots(&error),
                    retried,
                    "{verdict:?}, tunneled: {tunneled}: {chain}"
                );
            }
        }
        Ok(())
    }
}
