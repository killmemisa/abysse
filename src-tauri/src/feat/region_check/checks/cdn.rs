//! CDN edges: where the content of a service is served from for this exit address. A place of
//! service, not the country of the address.

use super::{
    super::{RegionGroup, RegionRow},
    Context, Meta, Probe, Request, captured, platforms, text_at,
};

const fn meta(id: &'static str, name: &'static str) -> Meta {
    Meta {
        group: RegionGroup::Cdn,
        id,
        name,
    }
}

pub(super) const CHECKS: &[Meta] = &[
    meta("cdn/cloudflare", "Cloudflare"),
    meta("cdn/youtube", "YouTube"),
    meta("cdn/netflix", "Netflix"),
];

/// The airport code inside the name of a Google cache node (`muc12s10`, `isp-led1`, `rumowa-ab1`).
pub(super) fn youtube_iata(node: &str) -> Option<String> {
    ["^([a-z]{3})[0-9]", "^[a-z]+-([a-z]{3})[0-9]", "^[a-z]{2}([a-z]{3})[a-z]-[a-z0-9]+$"]
        .iter()
        .find_map(|pattern| captured(node, pattern))
        .map(|code| code.to_ascii_uppercase())
}

fn with_place(row: RegionRow, place: Option<String>) -> RegionRow {
    RegionRow { value: place, ..row }
}

pub(super) async fn check<P: Probe>(context: &Context<'_, P>, meta: Meta) -> RegionRow {
    match meta.id {
        "cdn/cloudflare" => {
            let answer = context
                .send(Request::get("https://speed.cloudflare.com/meta").header("referer", "https://speed.cloudflare.com"))
                .await;
            let row = meta.country_row(&answer, text_at(&answer, "colo.cca2"));
            with_place(row, text_at(&answer, "colo.iata"))
        }
        "cdn/youtube" => {
            let answer = context
                .send(Request::get("https://redirector.googlevideo.com/report_mapping?di=no"))
                .await;
            let node = answer
                .as_ref()
                .ok()
                .and_then(|response| captured(&response.body, "=> ([^ ]+)"));
            let iata = node.as_deref().and_then(youtube_iata);
            let country = match &iata {
                Some(code) => {
                    let airport = context
                        .send(
                            Request::post("https://www.air-port-codes.com/api/v1/single")
                                .header("apc-auth", "96dc04b3fb")
                                .header("referer", "https://www.air-port-codes.com/")
                                .form(format!("iata={code}")),
                        )
                        .await;
                    text_at(&airport, "airport.country.iso")
                }
                None => None,
            };
            let place = match (&iata, &node) {
                (Some(code), Some(node)) => Some(format!("{code} · {node}")),
                (None, Some(node)) => Some(node.clone()),
                _ => None,
            };
            with_place(meta.country_row(&answer, country), place)
        }
        "cdn/netflix" => {
            let answer = platforms::fast(context).await;
            let url = text_at(&answer, "targets.0.url");
            let node = url
                .as_deref()
                .and_then(|url| captured(url, r"^https://ipv[46]-([a-z0-9]+-[a-z]{3}[0-9]+[a-z0-9-]*)\."));
            let iata = url
                .as_deref()
                .and_then(|url| captured(url, r"^https://ipv[46]-[a-z0-9]+-([a-z]{3})[0-9]"))
                .map(|code| code.to_ascii_uppercase());
            let place = match (iata, node) {
                (Some(code), Some(node)) => Some(format!("{code} · {node}")),
                (_, node) => node,
            };
            with_place(meta.country_row(&answer, text_at(&answer, "targets.0.location.country")), place)
        }
        _ => meta.failed(super::super::RegionReason::Unexpected),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::{
        super::{tests::Recorded, tests::context},
        *,
    };

    async fn row(id: &str, probe: &Recorded) -> RegionRow {
        let meta = *CHECKS.iter().find(|meta| meta.id == id).unwrap();
        check(&context(probe), meta).await
    }

    #[test]
    fn google_cache_nodes_name_their_airport() {
        assert_eq!(youtube_iata("muc12s10").as_deref(), Some("MUC"));
        assert_eq!(youtube_iata("isp-led1").as_deref(), Some("LED"));
        assert_eq!(youtube_iata("rumowa-ab1").as_deref(), Some("MOW"));
        assert_eq!(youtube_iata("?"), None);
    }

    #[tokio::test]
    async fn edges_are_read_with_their_place() {
        let probe = Recorded::new(&[
            ("https://speed.cloudflare.com/meta", 200, r#"{"colo":{"iata":"AMS","cca2":"NL"}}"#),
            ("https://redirector.googlevideo.com/report_mapping?di=no", 200, "203.0.113.24 => muc12s10 (203.0.113.0/24)"),
            ("https://www.air-port-codes.com/api/v1/single", 200, r#"{"status":true,"airport":{"country":{"iso":"DE"}}}"#),
            (platforms::FAST_URL, 200, r#"{"targets":[{"url":"https://ipv4-c042-ams042-ix.1.oca.nflxvideo.net/speedtest?c=nl","location":{"country":"NL"}}]}"#),
        ]);
        let cloudflare = row("cdn/cloudflare", &probe).await;
        assert_eq!((cloudflare.country.as_deref(), cloudflare.value.as_deref()), (Some("NL"), Some("AMS")));
        let youtube = row("cdn/youtube", &probe).await;
        assert_eq!((youtube.country.as_deref(), youtube.value.as_deref()), (Some("DE"), Some("MUC · muc12s10")));
        let netflix = row("cdn/netflix", &probe).await;
        assert_eq!((netflix.country.as_deref(), netflix.value.as_deref()), (Some("NL"), Some("AMS · c042-ams042-ix")));
    }
}
