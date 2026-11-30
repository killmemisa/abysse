//! Availability: whether a service works for this exit address.

use super::{
    super::{RegionGroup, RegionReason, RegionRow},
    Context, FIREFOX, Meta, Probe, Request, Status, platforms, text_at,
};

const fn meta(id: &'static str, name: &'static str) -> Meta {
    Meta {
        group: RegionGroup::Availability,
        id,
        name,
    }
}

pub(super) const CHECKS: &[Meta] = &[
    meta("availability/youtube-premium", "YouTube Premium"),
    meta("availability/youtube-no-ads", "YouTube No Ads RU"),
    meta("availability/youtube-music", "YouTube Music"),
    meta("availability/google-search", "Google Search"),
    meta("availability/spotify-signup", "Spotify Signup"),
    meta("availability/disney", "Disney+"),
    meta("availability/reddit-guest", "Reddit Guest"),
];

const WATCH_URL: &str = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";

pub(super) async fn check<P: Probe>(context: &Context<'_, P>, meta: Meta) -> RegionRow {
    match meta.id {
        "availability/youtube-premium" => {
            let answer = context
                .send(Request::post("https://www.youtube.com/youtubei/v1/browse").json(
                    r#"{"context":{"client":{"clientName":"MWEB","clientVersion":"2.20261020.00.00","hl":"en","gl":"US"}},"browseId":"SPunlimited"}"#,
                ))
                .await;
            let status = answer.as_ref().ok().filter(|response| response.status == 200).map(|response| {
                if response.body.contains("premiumPurchaseButtonRenderer") {
                    Status::Yes
                } else {
                    Status::No
                }
            });
            meta.status_row(&answer, status)
        }
        "availability/youtube-no-ads" => {
            // YouTube assigns ads only to a visitor with its cookies: the first visit collects them.
            let visit = |cookies: &str| {
                Request::get(WATCH_URL)
                    .agent(FIREFOX)
                    .header("cookie", format!("SOCS=CAI; PREF=hl=ru{cookies}"))
                    .header("accept-language", "ru")
            };
            let first = context.send(visit("")).await;
            let cookies = first
                .as_ref()
                .ok()
                .map(|response| response.cookies())
                .filter(|cookies| !cookies.is_empty())
                .map(|cookies| format!("; {cookies}"))
                .unwrap_or_default();
            let answer = context.send(visit(&cookies)).await;
            let status = answer
                .as_ref()
                .ok()
                .filter(|response| response.status == 200 && response.body.contains("ytInitialPlayerResponse"))
                .map(|response| {
                    if response.body.contains("SLOT_TYPE_PLAYER_BYTES") {
                        Status::No
                    } else {
                        Status::Yes
                    }
                });
            let row = meta.status_row(&answer, status);
            if status == Some(Status::No) {
                return RegionRow {
                    reason: Some(RegionReason::VideoAds),
                    ..row
                };
            }
            row
        }
        "availability/youtube-music" => {
            let answer = context
                .send(
                    Request::get("https://music.youtube.com/")
                        .agent(FIREFOX)
                        .header("cookie", "SOCS=CAI")
                        .header("accept-language", "en-US,en;q=0.9"),
                )
                .await;
            let status = answer.as_ref().ok().filter(|response| response.status == 200).map(|response| {
                if response.body.contains("YouTube Music is not available in your area") {
                    Status::No
                } else {
                    Status::Yes
                }
            });
            meta.status_row(&answer, status)
        }
        "availability/google-search" => {
            let answer = context
                .send(
                    Request::get("https://www.google.com/search?q=cats")
                        .agent(FIREFOX)
                        .header("cookie", "SOCS=CAI")
                        .header("accept-language", "en-US,en;q=0.9"),
                )
                .await;
            let captcha = answer.as_ref().is_ok_and(|response| {
                response.status == 429 || response.header("location").is_some_and(|location| location.contains("/sorry/"))
            });
            if captcha {
                return RegionRow {
                    reason: Some(RegionReason::Captcha),
                    ..meta.status_row(&answer, Some(Status::Blocked))
                };
            }
            let status = answer
                .as_ref()
                .ok()
                .filter(|response| response.status == 200 && response.body.contains("enablejs"))
                .map(|_| Status::Yes);
            meta.status_row(&answer, status)
        }
        "availability/spotify-signup" => {
            let answer = platforms::spotify(context).await;
            let code = answer
                .as_ref()
                .ok()
                .and_then(|response| response.json())
                .and_then(|json| json.get("status").and_then(serde_json::Value::as_i64));
            let status = if matches!(code, Some(120 | 320)) {
                Some(Status::No)
            } else {
                match answer
                    .as_ref()
                    .ok()
                    .and_then(|response| response.json())
                    .and_then(|json| json.get("is_country_launched").and_then(serde_json::Value::as_bool))
                {
                    Some(true) => Some(Status::Yes),
                    Some(false) => Some(Status::No),
                    None => None,
                }
            };
            meta.status_row(&answer, status)
        }
        "availability/disney" => {
            let answer = platforms::disney(context).await;
            let json = answer.as_ref().ok().and_then(|response| response.json());
            let supported = json.as_ref().and_then(|json| {
                super::at(json, "extensions.sdk.session.inSupportedLocation").and_then(serde_json::Value::as_bool)
            });
            let status = match supported {
                Some(true) => Some(Status::Yes),
                Some(false) => Some(Status::No),
                None => text_at(&answer, "errors.0.message")
                    .filter(|message| message.contains("Forbidden location"))
                    .map(|_| Status::No),
            };
            meta.status_row(&answer, status)
        }
        "availability/reddit-guest" => {
            let answer = context.send(Request::get("https://www.reddit.com").agent(FIREFOX)).await;
            let status = answer.as_ref().ok().and_then(|response| match response.status {
                200 => Some(Status::Yes),
                403 => Some(Status::Blocked),
                _ => None,
            });
            meta.status_row(&answer, status)
        }
        _ => meta.failed(RegionReason::Unexpected),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::{
        super::{super::RegionVerdict, tests::Recorded, tests::context},
        *,
    };

    async fn row(id: &str, probe: &Recorded) -> RegionRow {
        let meta = *CHECKS.iter().find(|meta| meta.id == id).unwrap();
        check(&context(probe), meta).await
    }

    #[tokio::test]
    async fn availability_follows_what_the_services_answer() {
        let premium = Recorded::new(&[("https://www.youtube.com/youtubei/v1/browse", 200, r#"{"x":{"premiumPurchaseButtonRenderer":{}}}"#)]);
        assert_eq!(row("availability/youtube-premium", &premium).await.verdict, RegionVerdict::Available);
        let no_premium = Recorded::new(&[("https://www.youtube.com/youtubei/v1/browse", 200, r#"{"x":1}"#)]);
        assert_eq!(row("availability/youtube-premium", &no_premium).await.verdict, RegionVerdict::RefusedByRegion);
        let ads = Recorded::new(&[(WATCH_URL, 200, "var ytInitialPlayerResponse = {\"adSlots\":[\"SLOT_TYPE_PLAYER_BYTES\"]}")]);
        let found = row("availability/youtube-no-ads", &ads).await;
        assert_eq!((found.verdict, found.reason), (RegionVerdict::RefusedByRegion, Some(RegionReason::VideoAds)));
        let music = Recorded::new(&[("https://music.youtube.com/", 200, "YouTube Music is not available in your area")]);
        assert_eq!(row("availability/youtube-music", &music).await.verdict, RegionVerdict::RefusedByRegion);
        let search = Recorded::new(&[("https://www.google.com/search?q=cats", 200, "<noscript><a href=\"/?enablejs=1\">")]);
        assert_eq!(row("availability/google-search", &search).await.verdict, RegionVerdict::Available);
        let captcha = Recorded::new(&[("https://www.google.com/search?q=cats", 302, "")])
            .with_header("https://www.google.com/search?q=cats", "location", "https://www.google.com/sorry/index?continue=x");
        let found = row("availability/google-search", &captcha).await;
        assert_eq!((found.verdict, found.reason), (RegionVerdict::BlockedForAddress, Some(RegionReason::Captcha)));
        let signup = Recorded::new(&[(platforms::SPOTIFY_URL, 200, r#"{"status":120,"country":"RU"}"#)]);
        assert_eq!(row("availability/spotify-signup", &signup).await.verdict, RegionVerdict::RefusedByRegion);
        let launched = Recorded::new(&[(platforms::SPOTIFY_URL, 200, r#"{"status":1,"country":"NL","is_country_launched":true}"#)]);
        assert_eq!(row("availability/spotify-signup", &launched).await.verdict, RegionVerdict::Available);
        let disney = Recorded::new(&[(platforms::DISNEY_URL, 200, r#"{"errors":[{"message":"Forbidden location"}]}"#)]);
        assert_eq!(row("availability/disney", &disney).await.verdict, RegionVerdict::RefusedByRegion);
        let reddit = Recorded::new(&[("https://www.reddit.com", 403, "blocked")]);
        assert_eq!(row("availability/reddit-guest", &reddit).await.verdict, RegionVerdict::BlockedForAddress);
        let odd = Recorded::new(&[("https://www.reddit.com", 302, "")]);
        let found = row("availability/reddit-guest", &odd).await;
        assert_eq!((found.verdict, found.reason), (RegionVerdict::Unknown, Some(RegionReason::Unexpected)));
    }
}
