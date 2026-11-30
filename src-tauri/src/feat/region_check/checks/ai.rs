//! AI services: whether they serve the region of this exit address.

use std::collections::HashMap;

use super::{
    super::{RegionGroup, RegionReason, RegionRow},
    Context, Meta, Probe, Request, Status, captured,
};

const fn meta(id: &'static str, name: &'static str) -> Meta {
    Meta {
        group: RegionGroup::Ai,
        id,
        name,
    }
}

pub(super) const CHECKS: &[Meta] = &[
    meta("ai/gemini-web", "Gemini"),
    meta("ai/gemini-api", "Gemini API"),
    meta("ai/openai", "OpenAI API"),
    meta("ai/anthropic", "Anthropic API"),
    meta("ai/grok", "Grok API"),
    meta("ai/deepseek", "DeepSeek API"),
    meta("ai/qwen", "Qwen API"),
    meta("ai/qwen-cn", "Qwen CN API"),
    meta("ai/kimi", "Kimi API"),
    meta("ai/kimi-cn", "Kimi CN API"),
    meta("ai/glm", "GLM API"),
    meta("ai/glm-cn", "GLM CN API"),
    meta("ai/minimax", "MiniMax API"),
    meta("ai/minimax-cn", "MiniMax CN API"),
    meta("ai/doubao", "Doubao API"),
    meta("ai/siliconflow", "SiliconFlow API"),
];

/// APIs that answer a request without a key with "unauthorized" where they serve the region,
/// and with their own words where they do not.
const REGIONAL_APIS: &[(&str, &str, &str)] = &[
    ("ai/openai", "https://api.openai.com/v1/models", "unsupported_country_region_territory"),
    ("ai/anthropic", "https://api.anthropic.com/v1/models", "Request not allowed"),
    ("ai/grok", "https://api.x.ai/v1/models", "not available in your region"),
];

/// APIs that do not block regions: only whether they can be reached is told.
const REACHABLE_APIS: &[(&str, &str)] = &[
    ("ai/deepseek", "https://api.deepseek.com/models"),
    ("ai/qwen", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models"),
    ("ai/qwen-cn", "https://dashscope.aliyuncs.com/compatible-mode/v1/models"),
    ("ai/kimi", "https://api.moonshot.ai/v1/models"),
    ("ai/kimi-cn", "https://api.moonshot.cn/v1/models"),
    ("ai/glm", "https://api.z.ai/api/paas/v4/models"),
    ("ai/glm-cn", "https://open.bigmodel.cn/api/paas/v4/models"),
    ("ai/minimax", "https://api.minimax.io/v1/models"),
    ("ai/minimax-cn", "https://api.minimaxi.com/v1/models"),
    ("ai/doubao", "https://ark.cn-beijing.volces.com/api/v3/models"),
    ("ai/siliconflow", "https://api.siliconflow.cn/v1/models"),
];

const STOPWORDS: &[&str] = &["the", "of", "and", "republic", "island", "islands", "saint", "st"];

/// The words of a territory name that tell it apart: lower case, without filler words.
pub(super) fn words(name: &str) -> Vec<String> {
    let mut words: Vec<String> = name
        .split(|symbol: char| !symbol.is_alphabetic())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .filter(|word| !STOPWORDS.contains(&word.as_str()))
        .collect();
    words.sort();
    words.dedup();
    words
}

/// Whether one of the English names of `code` is in the list of regions Google publishes.
pub(super) fn listed(code: &str, regions: &[String], territories: &HashMap<String, Vec<String>>) -> bool {
    // Names Google uses that CLDR does not have.
    let extra: &[&str] = match code {
        "CD" => &["Democratic Republic of the Congo"],
        "MO" => &["Macau"],
        "UM" => &["United States Minor Outlying Islands"],
        _ => &[],
    };
    let listed: Vec<Vec<String>> = regions.iter().map(|region| words(&region.replace("&amp;", " "))).collect();
    territories
        .get(code)
        .into_iter()
        .flatten()
        .map(String::as_str)
        .chain(extra.iter().copied())
        .map(words)
        .any(|name| listed.contains(&name))
}

fn gemini_web_regions(body: &str) -> Vec<String> {
    let Some((_, tail)) = body.split_once("Supported countries &amp; territories") else {
        return vec![];
    };
    regex::Regex::new("<li>([^<]+)</li>")
        .map(|pattern| {
            pattern
                .captures_iter(tail)
                .filter_map(|found| found.get(1))
                .map(|found| found.as_str().to_owned())
                .collect()
        })
        .unwrap_or_default()
}

fn gemini_api_regions(body: &str) -> Vec<String> {
    body.lines()
        .map(str::trim_start)
        .filter_map(|line| line.strip_prefix("* ").or_else(|| line.strip_prefix("- ")))
        .map(|region| region.trim().to_owned())
        .collect()
}

async fn gemini<P: Probe>(context: &Context<'_, P>, meta: Meta) -> RegionRow {
    let (request, parse): (Request, fn(&str) -> Vec<String>) = if meta.id == "ai/gemini-web" {
        (
            Request::get("https://support.google.com/gemini/answer/13575153?hl=en"),
            gemini_web_regions,
        )
    } else {
        (
            Request::get("https://ai.google.dev/gemini-api/docs/available-regions.md.txt").follow(),
            gemini_api_regions,
        )
    };
    let answer = context.send(request).await;
    let regions = answer
        .as_ref()
        .ok()
        .filter(|response| response.status == 200)
        .map(|response| parse(&response.body))
        .unwrap_or_default();
    if regions.is_empty() {
        return meta.status_row(&answer, None);
    }
    let google = context.google().await;
    let code = google
        .as_ref()
        .ok()
        .and_then(|response| captured(&response.body, r#"name="region" value="([^"]*)""#))
        .and_then(|code| super::country(&code));
    let Some(code) = code else {
        return meta.status_row(&google, None);
    };
    let Some(territories) = context.territories().await else {
        return meta.failed(RegionReason::Unexpected);
    };
    let status = if listed(&code, &regions, &territories) {
        Status::Yes
    } else {
        Status::No
    };
    RegionRow {
        country: Some(code),
        ..meta.status_row(&answer, Some(status))
    }
}

pub(super) async fn check<P: Probe>(context: &Context<'_, P>, meta: Meta) -> RegionRow {
    if matches!(meta.id, "ai/gemini-web" | "ai/gemini-api") {
        return gemini(context, meta).await;
    }
    if let Some((_, url, marker)) = REGIONAL_APIS.iter().find(|(id, _, _)| *id == meta.id) {
        let answer = context.send(Request::get(*url)).await;
        let status = answer.as_ref().ok().and_then(|response| match response.status {
            401 => Some(Status::Yes),
            403 if response.body.contains(marker) => Some(Status::No),
            403 => Some(Status::Blocked),
            _ => None,
        });
        return meta.status_row(&answer, status);
    }
    if let Some((_, url)) = REACHABLE_APIS.iter().find(|(id, _)| *id == meta.id) {
        let answer = context.send(Request::get(*url)).await;
        let status = answer
            .as_ref()
            .ok()
            .filter(|response| response.status == 401)
            .map(|_| Status::Yes);
        return meta.status_row(&answer, status);
    }
    meta.failed(RegionReason::Unexpected)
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

    fn territories() -> HashMap<String, Vec<String>> {
        [
            ("US", vec!["United States", "US"]),
            ("RU", vec!["Russia"]),
            ("CD", vec!["Congo - Kinshasa", "Congo (DRC)"]),
            ("KR", vec!["South Korea"]),
        ]
        .into_iter()
        .map(|(code, names)| (code.to_owned(), names.into_iter().map(str::to_owned).collect()))
        .collect()
    }

    #[test]
    fn region_names_are_compared_by_their_words() {
        let regions: Vec<String> = ["United States", "Democratic Republic of the Congo", "South Korea"]
            .into_iter()
            .map(str::to_owned)
            .collect();
        assert!(listed("US", &regions, &territories()));
        assert!(listed("CD", &regions, &territories()));
        assert!(listed("KR", &regions, &territories()));
        assert!(!listed("RU", &regions, &territories()));
        assert_eq!(words("Saint Kitts & Nevis"), ["kitts", "nevis"]);
    }

    #[tokio::test]
    async fn gemini_compares_google_country_with_the_published_regions() {
        let page = "<h2>Supported countries &amp; territories</h2><ul><li>Netherlands</li><li>United States</li></ul>";
        let probe = |region: &str| {
            Recorded::new(&[
                ("https://support.google.com/gemini/answer/13575153?hl=en", 200, page),
                (
                    "https://accounts.google.com/v3/signin/identifier?flowName=GlifSetupAndroid",
                    200,
                    &format!(r#"<input name="region" value="{region}">"#),
                ),
                (
                    "https://cdn.jsdelivr.net/npm/cldr-localenames-full/main/en/territories.json",
                    200,
                    r#"{"main":{"en":{"localeDisplayNames":{"territories":{"NL":"Netherlands","US":"United States","RU":"Russia"}}}}}"#,
                ),
            ])
        };
        let found = row("ai/gemini-web", &probe("NL")).await;
        assert_eq!((found.verdict, found.country.as_deref()), (RegionVerdict::Available, Some("NL")));
        assert_eq!(row("ai/gemini-web", &probe("RU")).await.verdict, RegionVerdict::RefusedByRegion);
        let api = Recorded::new(&[(
            "https://ai.google.dev/gemini-api/docs/available-regions.md.txt",
            200,
            "# Available regions\n\n* Albania\n* Netherlands\n* United States\n",
        )]);
        assert_eq!(gemini_api_regions("* Netherlands\n- Latvia\n"), ["Netherlands", "Latvia"]);
        // Without Google's country nothing is established.
        assert_eq!(row("ai/gemini-api", &api).await.verdict, RegionVerdict::NoAnswer);
    }

    #[tokio::test]
    async fn apis_are_told_apart_by_their_answers() {
        let probe = Recorded::new(&[
            ("https://api.openai.com/v1/models", 401, r#"{"error":{"code":"invalid_api_key"}}"#),
            ("https://api.anthropic.com/v1/models", 403, "Request not allowed"),
            ("https://api.x.ai/v1/models", 403, "Access denied"),
            ("https://api.deepseek.com/models", 401, "{}"),
            ("https://api.moonshot.ai/v1/models", 404, "{}"),
        ]);
        assert_eq!(row("ai/openai", &probe).await.verdict, RegionVerdict::Available);
        assert_eq!(row("ai/anthropic", &probe).await.verdict, RegionVerdict::RefusedByRegion);
        assert_eq!(row("ai/grok", &probe).await.verdict, RegionVerdict::BlockedForAddress);
        assert_eq!(row("ai/deepseek", &probe).await.verdict, RegionVerdict::Available);
        assert_eq!(row("ai/kimi", &probe).await.verdict, RegionVerdict::Unknown);
        assert_eq!(row("ai/glm", &probe).await.verdict, RegionVerdict::NoAnswer);
    }
}
