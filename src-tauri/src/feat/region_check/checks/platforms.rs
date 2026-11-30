//! Platforms: the country a service itself assigns to the exit address.

use super::{
    super::{RegionGroup, RegionRow, RegionVerdict},
    CHROME, Context, FIREFOX, Meta, Probe, Request, captured, text_at,
};

const fn meta(id: &'static str, name: &'static str) -> Meta {
    Meta {
        group: RegionGroup::Platforms,
        id,
        name,
    }
}

pub(super) const CHECKS: &[Meta] = &[
    meta("platforms/google", "Google"),
    meta("platforms/youtube", "YouTube"),
    meta("platforms/twitch", "Twitch"),
    meta("platforms/chatgpt", "ChatGPT"),
    meta("platforms/claude", "Claude"),
    meta("platforms/netflix", "Netflix"),
    meta("platforms/spotify", "Spotify"),
    meta("platforms/reddit", "Reddit"),
    meta("platforms/disney", "Disney+"),
    meta("platforms/tiktok", "TikTok"),
    meta("platforms/apple", "Apple"),
    meta("platforms/steam", "Steam"),
    meta("platforms/microsoft", "Microsoft"),
    meta("platforms/bing", "Bing"),
    meta("platforms/ookla", "Ookla Speedtest"),
    meta("platforms/jetbrains", "JetBrains"),
    meta("platforms/playstation", "PlayStation"),
    meta("platforms/deezer", "Deezer"),
    meta("platforms/prime", "Prime Video"),
];

pub(super) const TWITCH_QUERY: &str = r#"[{"operationName":"VerifyEmail_CurrentUser","variables":{},"extensions":{"persistedQuery":{"version":1,"sha256Hash":"f9e7dcdf7e99c314c82d8f7f725fab5f99d1df3d7359b53c9ae122deec590198"}}}]"#;
pub(super) const DISNEY_QUERY: &str = r#"{"query":"mutation registerDevice($registerDevice: RegisterDeviceInput!) { registerDevice(registerDevice: $registerDevice) { __typename } }","variables":{"registerDevice":{"applicationRuntime":"android","attributes":{"operatingSystem":"Android","operatingSystemVersion":"13"},"deviceFamily":"android","deviceLanguage":"en","deviceProfile":"phone","devicePlatformId":"android"}},"operationName":"registerDevice"}"#;
pub(super) const FAST_URL: &str =
    "https://api.fast.com/netflix/speedtest/v2?https=true&token=YXNkZmFzZGxmbnNkYWZoYXNkZmhrYWxm&urlCount=1";
pub(super) const SPOTIFY_URL: &str =
    "https://spclient.wg.spotify.com/signup/public/v1/account/?validate=1&key=142b583129b2df829de3656f9eb484e6";
pub(super) const DISNEY_URL: &str = "https://disney.api.edge.bamgrid.com/graph/v1/device/graphql";

pub(super) async fn fast<P: Probe>(context: &Context<'_, P>) -> super::Answer {
    context.shared("fast", || Request::get(FAST_URL)).await
}

pub(super) async fn spotify<P: Probe>(context: &Context<'_, P>) -> super::Answer {
    context
        .shared("spotify", || {
            Request::get(SPOTIFY_URL).header("x-client-id", "9a8d2f0ce77a4e248bb71fefcb557637")
        })
        .await
}

pub(super) async fn disney<P: Probe>(context: &Context<'_, P>) -> super::Answer {
    context
        .shared("disney", || {
            Request::post(DISNEY_URL)
                .header(
                    "authorization",
                    "Bearer ZGlzbmV5JmFuZHJvaWQmMS4wLjA.bkeb0m230uUhv8qrAXuNu39tbE_mD5EEhM_NAcohjyA",
                )
                .json(DISNEY_QUERY)
        })
        .await
}

async fn microsoft<P: Probe>(context: &Context<'_, P>) -> super::Answer {
    context.shared("microsoft", || Request::get("https://login.live.com")).await
}

fn body_pattern(answer: &super::Answer, pattern: &str) -> Option<String> {
    answer.as_ref().ok().and_then(|response| captured(&response.body, pattern))
}

fn header_pattern(answer: &super::Answer, pattern: &str) -> Option<String> {
    answer
        .as_ref()
        .ok()
        .and_then(|response| captured(&response.header_lines(), pattern))
}

pub(super) async fn check<P: Probe>(context: &Context<'_, P>, meta: Meta) -> RegionRow {
    match meta.id {
        "platforms/google" => {
            let answer = context.google().await;
            meta.country_row(&answer, body_pattern(&answer, r#"name="region" value="([^"]*)""#))
        }
        "platforms/youtube" => {
            let answer = context.send(Request::get("https://www.youtube.com/sw.js_data")).await;
            let found = answer.as_ref().ok().and_then(|response| {
                let json: serde_json::Value =
                    serde_json::from_str(response.body.trim_start_matches(")]}'")).ok()?;
                super::at(&json, "0.2.0.0.1")?.as_str().map(str::to_owned)
            });
            meta.country_row(&answer, found)
        }
        "platforms/twitch" => {
            let answer = context
                .send(
                    Request::post("https://gql.twitch.tv/gql")
                        .header("client-id", "kimne78kx3ncx6brgo4mv6wki5h1ko")
                        .json(TWITCH_QUERY),
                )
                .await;
            meta.country_row(&answer, text_at(&answer, "0.data.requestInfo.countryCode"))
        }
        "platforms/chatgpt" => {
            let answer = context
                .send(
                    Request::post("https://ab.chatgpt.com/v1/initialize")
                        .header("statsig-api-key", "client-zUdXdSTygXJdzoE0sWTkP8GKTVsUMF2IRM7ShVO2JAG"),
                )
                .await;
            meta.country_row(&answer, body_pattern(&answer, r#""derived_fields":\{[^}]*"country":"([^"]*)""#))
        }
        "platforms/claude" => {
            let answer = context
                .send(
                    Request::get("https://claude.ai/api/bootstrap")
                        .agent("Claude com.anthropic.claude/1.261023.20 (Android 30) Claude/1.261023.20")
                        .header("anthropic-client-platform", "android"),
                )
                .await;
            meta.country_row(&answer, text_at(&answer, "statsig.user.country"))
        }
        "platforms/netflix" => {
            let answer = fast(context).await;
            meta.country_row(&answer, text_at(&answer, "client.location.country"))
        }
        "platforms/spotify" => {
            let answer = spotify(context).await;
            meta.country_row(&answer, text_at(&answer, "country"))
        }
        "platforms/reddit" => {
            let answer = context
                .send(Request::get("https://www.reddit.com/api/v1/not-found").agent(FIREFOX))
                .await;
            // Reddit refuses some address ranges outright, whatever their country.
            if answer.as_ref().is_ok_and(|response| response.status == 403) {
                return RegionRow {
                    http_status: Some(403),
                    reason: Some(super::super::RegionReason::Forbidden),
                    ..meta.row(RegionVerdict::BlockedForAddress)
                };
            }
            meta.country_row(&answer, body_pattern(&answer, "country code: ([A-Z]{2})"))
        }
        "platforms/disney" => {
            let answer = disney(context).await;
            meta.country_row(&answer, text_at(&answer, "extensions.sdk.session.location.countryCode"))
        }
        "platforms/tiktok" => {
            let answer = context
                .send(Request::get("https://www.tiktok.com/api/v1/web-cookie-privacy/config?appId=1988"))
                .await;
            meta.country_row(&answer, text_at(&answer, "body.appProps.region"))
        }
        "platforms/apple" => {
            let answer = context.send(Request::get("https://gspe1-ssl.ls.apple.com/pep/gcc")).await;
            let found = answer.as_ref().ok().map(|response| response.body.clone());
            meta.country_row(&answer, found)
        }
        "platforms/steam" => {
            let answer = context.send(Request::head("https://store.steampowered.com")).await;
            meta.country_row(&answer, header_pattern(&answer, "steamCountry=([^%;]*)"))
        }
        "platforms/microsoft" => {
            let answer = microsoft(context).await;
            meta.country_row(&answer, body_pattern(&answer, r#""sRequestCountry":"([^"]*)""#))
        }
        "platforms/bing" => {
            let answer = context
                .send(Request::get("https://www.bing.com/search?q=cats").agent(CHROME).follow())
                .await;
            let region = answer.as_ref().ok().and_then(|response| {
                if response.body.contains("cn.bing.com") {
                    Some("CN".to_owned())
                } else {
                    captured(&response.body, r#"Region\s*:\s*"([^"]+)""#).map(|region| region.chars().take(2).collect())
                }
            });
            // Bing says "worldwide" for many countries; then Microsoft's sign-in page names it.
            if region.as_deref() == Some("WW") {
                let fallback = microsoft(context).await;
                return meta.country_row(&fallback, body_pattern(&fallback, r#""sRequestCountry":"([^"]*)""#));
            }
            meta.country_row(&answer, region)
        }
        "platforms/ookla" => {
            let answer = context.send(Request::get("https://www.speedtest.net/api/js/config-sdk")).await;
            meta.country_row(&answer, text_at(&answer, "location.countryCode"))
        }
        "platforms/jetbrains" => {
            let answer = context.send(Request::get("https://data.services.jetbrains.com/geo")).await;
            meta.country_row(&answer, text_at(&answer, "code"))
        }
        "platforms/playstation" => {
            let answer = context.send(Request::head("https://www.playstation.com")).await;
            meta.country_row(&answer, header_pattern(&answer, "[Cc]ookie: country=([^;]*)"))
        }
        "platforms/deezer" => {
            let answer = context.send(Request::get("https://www.deezer.com/en/offers")).await;
            meta.country_row(&answer, body_pattern(&answer, "'country': '([^']*)'"))
        }
        "platforms/prime" => {
            let answer = context
                .send(Request::get("https://www.primevideo.com").agent(CHROME).follow())
                .await;
            let row = meta.country_row(&answer, body_pattern(&answer, r#""currentTerritory":"([^"]+)""#));
            if answer
                .as_ref()
                .is_ok_and(|response| response.body.contains(r#""isServiceRestricted":true"#))
            {
                return RegionRow {
                    verdict: RegionVerdict::RefusedByRegion,
                    reason: None,
                    ..row
                };
            }
            row
        }
        _ => meta.failed(super::super::RegionReason::Unexpected),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::{
        super::{super::RegionReason, tests::Recorded, tests::context},
        *,
    };

    async fn row(id: &str, probe: &Recorded) -> RegionRow {
        let meta = *CHECKS.iter().find(|meta| meta.id == id).unwrap();
        check(&context(probe), meta).await
    }

    // Answer shapes recorded on 2026-11-14, cut to the part that names the country.
    #[tokio::test]
    async fn platforms_are_read_where_they_name_the_country() {
        let cases: [(&str, &str, &str); 14] = [
            ("platforms/google", "https://accounts.google.com/v3/signin/identifier?flowName=GlifSetupAndroid", r#"<input type="hidden" name="region" value="NL">"#),
            ("platforms/youtube", "https://www.youtube.com/sw.js_data", r#")]}'[["data",null,[[["x","NL"]]]]]"#),
            ("platforms/twitch", "https://gql.twitch.tv/gql", r#"[{"data":{"requestInfo":{"countryCode":"NL"}}}]"#),
            ("platforms/chatgpt", "https://ab.chatgpt.com/v1/initialize", r#"{"derived_fields":{"ip":"x","country":"NL","appVersion":"1"}}"#),
            ("platforms/claude", "https://claude.ai/api/bootstrap", r#"{"statsig":{"user":{"country":"NL"}}}"#),
            ("platforms/netflix", FAST_URL, r#"{"client":{"location":{"country":"NL"}},"targets":[]}"#),
            ("platforms/spotify", SPOTIFY_URL, r#"{"status":1,"country":"NL","is_country_launched":true}"#),
            ("platforms/reddit", "https://www.reddit.com/api/v1/not-found", "whoa there, pardner! ... country code: NL ..."),
            ("platforms/disney", DISNEY_URL, r#"{"extensions":{"sdk":{"session":{"location":{"countryCode":"NL"},"inSupportedLocation":false}}}}"#),
            ("platforms/tiktok", "https://www.tiktok.com/api/v1/web-cookie-privacy/config?appId=1988", r#"{"body":{"appProps":{"region":"NL"}}}"#),
            ("platforms/apple", "https://gspe1-ssl.ls.apple.com/pep/gcc", "NL"),
            ("platforms/microsoft", "https://login.live.com", r#"var ServerData={"sRequestCountry":"NL","x":1};"#),
            ("platforms/ookla", "https://www.speedtest.net/api/js/config-sdk", r#"{"location":{"countryCode":"NL"}}"#),
            ("platforms/jetbrains", "https://data.services.jetbrains.com/geo", r#"{"code":"NL","country":"Netherlands"}"#),
        ];
        for (id, url, body) in cases {
            let probe = Recorded::new(&[(url, if id == "platforms/reddit" { 404 } else { 200 }, body)]);
            let found = row(id, &probe).await;
            assert_eq!((found.verdict, found.country.as_deref()), (RegionVerdict::Established, Some("NL")), "{id}");
        }
        let deezer = Recorded::new(&[("https://www.deezer.com/en/offers", 200, "dataLayer = {'country': 'NL', 'x': 1}")]);
        assert_eq!(row("platforms/deezer", &deezer).await.country.as_deref(), Some("NL"));
        let prime = Recorded::new(&[("https://www.primevideo.com", 200, r#"{"currentTerritory":"NL","x":1}"#)]);
        assert_eq!(row("platforms/prime", &prime).await.country.as_deref(), Some("NL"));
    }

    #[tokio::test]
    async fn headers_bing_and_refusals() {
        let steam = Recorded::new(&[("https://store.steampowered.com", 200, "")])
            .with_header("https://store.steampowered.com", "set-cookie", "steamCountry=NL%7Cabc; path=/");
        assert_eq!(row("platforms/steam", &steam).await.country.as_deref(), Some("NL"));
        let playstation = Recorded::new(&[("https://www.playstation.com", 301, "")])
            .with_header("https://www.playstation.com", "set-cookie", "country=NL; expires=x; path=/; secure");
        assert_eq!(row("platforms/playstation", &playstation).await.country.as_deref(), Some("NL"));
        let worldwide = Recorded::new(&[
            ("https://www.bing.com/search?q=cats", 200, r#"_G={Region:"WW",Lang:"en"}"#),
            ("https://login.live.com", 200, r#"{"sRequestCountry":"NL"}"#),
        ]);
        assert_eq!(row("platforms/bing", &worldwide).await.country.as_deref(), Some("NL"));
        let china = Recorded::new(&[("https://www.bing.com/search?q=cats", 200, "<a href=\"https://cn.bing.com/\">")]);
        assert_eq!(row("platforms/bing", &china).await.country.as_deref(), Some("CN"));
        let blocked = Recorded::new(&[("https://www.reddit.com/api/v1/not-found", 403, "blocked")]);
        let found = row("platforms/reddit", &blocked).await;
        assert_eq!((found.verdict, found.reason), (RegionVerdict::BlockedForAddress, Some(RegionReason::Forbidden)));
        let restricted = Recorded::new(&[("https://www.primevideo.com", 200, r#"{"currentTerritory":"RU","isServiceRestricted":true}"#)]);
        let found = row("platforms/prime", &restricted).await;
        assert_eq!((found.verdict, found.country.as_deref()), (RegionVerdict::RefusedByRegion, Some("RU")));
    }
}
