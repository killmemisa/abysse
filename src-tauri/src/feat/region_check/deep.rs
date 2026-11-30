//! The deep check of a node: one download of a fixed size through the check route pointed at the
//! node, on a connection of its own. A filter that lets the handshake and the first kilobytes
//! through and then freezes the flow passes a delay test; it cannot pass this.

use std::time::{Duration, Instant};

use super::network::LookupFailure;

/// Well past the 16–20 KB after which such a filter freezes a connection.
const EXPECTED: u32 = 1024 * 1024;
pub(super) const URL: &str = "https://speed.cloudflare.com/__down?bytes=1048576";
/// No new data for this long: the flow froze.
pub(super) const STALL: Duration = Duration::from_secs(5);
const TOTAL: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum DeepVerdict {
    /// The whole download arrived.
    Passed,
    /// The node answered, then the data stopped.
    Stalled,
    /// Nothing came back through the node.
    NoAnswer,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DeepCheck {
    pub verdict: Option<DeepVerdict>,
    /// Why the check did not run through the node.
    pub failure: Option<LookupFailure>,
    pub received: u32,
    pub expected: u32,
    /// The whole download, for a passed check.
    pub millis: Option<u32>,
}

impl DeepCheck {
    pub(super) const fn failed(failure: LookupFailure) -> Self {
        Self {
            verdict: None,
            failure: Some(failure),
            received: 0,
            expected: EXPECTED,
            millis: None,
        }
    }

    const fn measured(verdict: DeepVerdict, received: u32, millis: Option<u32>) -> Self {
        Self {
            verdict: Some(verdict),
            failure: None,
            received,
            expected: EXPECTED,
            millis,
        }
    }
}

/// The inbound is the only route, and no connection is reused from an earlier check.
pub(super) fn client(inbound: &str) -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .use_rustls_tls()
        .http1_only()
        .no_proxy()
        .proxy(reqwest::Proxy::all(inbound)?)
        .pool_max_idle_per_host(0)
        .timeout(TOTAL)
        .user_agent(super::checks::CHROME)
        .build()?)
}

pub(super) async fn download(client: &reqwest::Client, url: &str, stall: Duration) -> DeepCheck {
    let started = Instant::now();
    let mut response = match tokio::time::timeout(stall * 2, client.get(url).send()).await {
        Ok(Ok(response)) if response.status().is_success() => response,
        _ => return DeepCheck::measured(DeepVerdict::NoAnswer, 0, None),
    };
    let mut received: u32 = 0;
    loop {
        match tokio::time::timeout(stall, response.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                received = received.saturating_add(u32::try_from(chunk.len()).unwrap_or(u32::MAX));
            }
            Ok(Ok(None)) => break,
            Ok(Err(_)) | Err(_) => return DeepCheck::measured(DeepVerdict::Stalled, received, None),
        }
    }
    if received < EXPECTED {
        return DeepCheck::measured(DeepVerdict::Stalled, received, None);
    }
    let millis = u32::try_from(started.elapsed().as_millis()).ok();
    DeepCheck::measured(DeepVerdict::Passed, received, millis)
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use tokio::{
        io::{AsyncReadExt as _, AsyncWriteExt as _},
        net::TcpListener,
    };

    use super::*;

    /// Answers with a body of `EXPECTED` bytes and sends only `sent` of them, then keeps the
    /// connection open, as a frozen flow looks to the client.
    async fn origin(sent: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let address = listener.local_addr().expect("address");
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.expect("accept");
            let mut request = [0; 1024];
            let _ = stream.read(&mut request).await;
            let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {EXPECTED}\r\n\r\n");
            stream.write_all(head.as_bytes()).await.expect("head");
            stream.write_all(&vec![0; sent]).await.expect("body");
            tokio::time::sleep(Duration::from_secs(5)).await;
        });
        format!("http://{address}/")
    }

    #[tokio::test]
    async fn a_frozen_flow_is_told_from_a_full_download_and_from_silence() {
        let client = reqwest::Client::builder().no_proxy().build().expect("client");
        let stall = Duration::from_millis(300);

        let full = download(&client, &origin(EXPECTED as usize).await, stall).await;
        assert_eq!((full.verdict, full.received), (Some(DeepVerdict::Passed), EXPECTED));
        assert!(full.millis.is_some());

        let frozen = download(&client, &origin(18 * 1024).await, stall).await;
        assert_eq!((frozen.verdict, frozen.received, frozen.millis), (Some(DeepVerdict::Stalled), 18 * 1024, None));

        let closed = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}/", closed.local_addr().expect("address"));
        drop(closed);
        let silent = download(&client, &url, stall).await;
        assert_eq!((silent.verdict, silent.received), (Some(DeepVerdict::NoAnswer), 0));
    }
}
