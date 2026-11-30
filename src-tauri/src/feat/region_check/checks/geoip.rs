//! GeoIP databases: the country each one gives for the exit address, per address family.

use super::{
    super::{AddressFamily, RegionGroup, RegionReason, RegionRow},
    Answer, Context, FIREFOX, Meta, Probe, Request, captured, parse_trace, text_at,
};

const fn meta(id: &'static str, name: &'static str) -> Meta {
    Meta {
        group: RegionGroup::GeoIp,
        id,
        name,
    }
}

pub(super) const CLOUDFLARE: &str = "geoip/cloudflare";

pub(super) const CHECKS: &[Meta] = &[
    meta("geoip/maxmind", "MaxMind"),
    meta("geoip/ripe", "RIPE"),
    meta("geoip/ipinfo", "ipinfo.io"),
    meta(CLOUDFLARE, "Cloudflare"),
    meta("geoip/ipregistry", "ipregistry.co"),
    meta("geoip/ipapi-co", "ipapi.co"),
    meta("geoip/ifconfig", "ifconfig.co"),
    meta("geoip/ip2location", "ip2location.io"),
    meta("geoip/country-is", "country.is"),
    meta("geoip/geoapify", "geoapify.com"),
    meta("geoip/geojs", "geojs.io"),
    meta("geoip/ipbase", "ipbase.com"),
    meta("geoip/ipquery", "ipquery.io"),
    meta("geoip/ipwho", "ipwho.is"),
    meta("geoip/ip-api", "ip-api.com"),
    meta("geoip/iplocation", "iplocation.com"),
    meta("geoip/ipapi-is", "ipapi.is"),
    meta("geoip/2ip", "2ip.io"),
];

/// How a database is asked about an address and where its answer names the country.
fn lookup(id: &str, ip: &str, family: AddressFamily) -> Option<(Request, &'static str)> {
    Some(match id {
        "geoip/ripe" => (Request::get(format!("https://rdap.db.ripe.net/ip/{ip}")).follow(), "country"),
        "geoip/ipinfo" => {
            // The demo answers about the address that asks; IPv6 is asked from its own host.
            let host = match family {
                AddressFamily::V4 => "ipinfo.io",
                AddressFamily::V6 => "v6.ipinfo.io",
            };
            (Request::get(format!("https://{host}/widget/demo/{ip}")), "data.country")
        }
        "geoip/ipregistry" => (
            Request::get(format!("https://api.ipregistry.co/{ip}?hostname=true&key=sb69ksjcajfs4c"))
                .header("origin", "https://ipregistry.co"),
            "location.country.code",
        ),
        "geoip/ipapi-co" => (
            Request::get(format!("https://ipapi.co/{ip}/json")).header("referer", "https://ipapi.co/"),
            "country",
        ),
        "geoip/ip2location" => (Request::get(format!("https://api.ip2location.io/?ip={ip}")), "country_code"),
        "geoip/country-is" => (Request::get(format!("https://api.country.is/{ip}")), "country"),
        "geoip/geoapify" => (
            Request::get(format!(
                "https://api.geoapify.com/v1/ipinfo?ip={ip}&apiKey=b8568cb9afc64fad861a69edbddb2658"
            )),
            "country.iso_code",
        ),
        "geoip/geojs" => (Request::get(format!("https://get.geojs.io/v1/ip/country.json?ip={ip}")), "0.country"),
        "geoip/ipbase" => (
            Request::get(format!("https://api.ipbase.com/v2/info?ip={ip}")),
            "data.location.country.alpha2",
        ),
        "geoip/ipquery" => (Request::get(format!("https://api.ipquery.io/{ip}")), "location.country_code"),
        "geoip/ipwho" => (Request::get(format!("https://ipwho.is/{ip}")), "country_code"),
        "geoip/ip-api" => (
            Request::get(format!("https://demo.ip-api.com/json/{ip}?fields=countryCode"))
                .header("origin", "https://ip-api.com"),
            "countryCode",
        ),
        "geoip/iplocation" => (
            Request::post("https://iplocation.com").agent(FIREFOX).form(format!("ip={ip}")),
            "country_code",
        ),
        "geoip/2ip" => (Request::get(format!("https://api.2ip.io/?ip={ip}")), "code"),
        _ => return None,
    })
}

fn for_family(row: RegionRow, family: AddressFamily) -> RegionRow {
    RegionRow {
        family: Some(family),
        ..row
    }
}

pub(super) async fn check<P: Probe>(context: &Context<'_, P>, meta: Meta) -> Vec<RegionRow> {
    match meta.id {
        CLOUDFLARE => context
            .traces
            .iter()
            .filter(|(family, _)| context.addresses.iter().any(|(known, _)| known == family))
            .map(|(family, answer)| {
                let found = answer
                    .as_ref()
                    .ok()
                    .and_then(|response| parse_trace(&response.body))
                    .and_then(|trace| trace.loc);
                for_family(meta.country_row(answer, found), *family)
            })
            .collect(),
        "geoip/maxmind" => maxmind(context, meta).await,
        "geoip/ipapi-is" => ipapi_is(context, meta).await,
        "geoip/ifconfig" => ifconfig(context, meta).await,
        id => {
            let mut rows = Vec::new();
            for (family, ip) in &context.addresses {
                // 2ip.io may answer about the asking address instead: IPv4 only, where both agree.
                if id == "geoip/2ip" && *family != AddressFamily::V4 {
                    continue;
                }
                let Some((request, path)) = lookup(id, ip, *family) else {
                    continue;
                };
                let answer = context.send(request).await;
                rows.push(for_family(meta.country_row(&answer, text_at(&answer, path)), *family));
            }
            rows
        }
    }
}

async fn ifconfig<P: Probe>(context: &Context<'_, P>, meta: Meta) -> Vec<RegionRow> {
    let mut rows = Vec::new();
    for (family, ip) in &context.addresses {
        let answer = context
            .send(Request::get(format!("https://ifconfig.co/country-iso?ip={ip}")))
            .await;
        let found = answer.as_ref().ok().map(|response| response.body.clone());
        rows.push(for_family(meta.country_row(&answer, found), *family));
    }
    rows
}

/// ipapi.is names the country in words; the code comes from the CLDR names.
async fn ipapi_is<P: Probe>(context: &Context<'_, P>, meta: Meta) -> Vec<RegionRow> {
    let mut rows = Vec::new();
    for (family, ip) in &context.addresses {
        let answer = context.send(Request::get(format!("https://api.ipapi.is/?q={ip}"))).await;
        let name = text_at(&answer, "location.country_code").or_else(|| text_at(&answer, "country"));
        let found = match name {
            Some(name) if name.len() == 2 => Some(name),
            Some(name) => context.territories().await.and_then(|territories| {
                territories
                    .into_iter()
                    .find(|(code, names)| code.len() == 2 && names.iter().any(|known| known.eq_ignore_ascii_case(&name)))
                    .map(|(code, _)| code)
            }),
            None => None,
        };
        rows.push(for_family(meta.country_row(&answer, found), *family));
    }
    rows
}

/// MaxMind's demo: a page gives a form token, the token buys a short demo key, the key looks up
/// an address. The demo allows a few lookups a day per address.
async fn maxmind<P: Probe>(context: &Context<'_, P>, meta: Meta) -> Vec<RegionRow> {
    let failed = |reason| {
        context
            .addresses
            .iter()
            .map(|(family, _)| for_family(meta.failed(reason), *family))
            .collect::<Vec<_>>()
    };
    let page = context
        .send(Request::get("https://www.maxmind.com/en/geoip-web-services-demo"))
        .await;
    let Ok(page) = page else {
        return failed(RegionReason::NoToken);
    };
    let Some(csrf) = captured(&page.body, r#"value="([0-9a-f]+)" name="csrf_token""#) else {
        return failed(RegionReason::NoToken);
    };
    let token = context
        .send(
            Request::post("https://www.maxmind.com/en/geoip2/demo/token")
                .header("cookie", page.cookies())
                .header("x-csrf-token", csrf),
        )
        .await;
    let token = token
        .ok()
        .filter(|response| response.status == 201)
        .and_then(|response| response.json())
        .and_then(|json| json.get("token").and_then(|token| token.as_str()).map(str::to_owned));
    let Some(token) = token else {
        return failed(RegionReason::NoToken);
    };
    let mut rows = Vec::new();
    for (family, ip) in &context.addresses {
        let answer: Answer = context
            .send(
                Request::get(format!("https://geoip.maxmind.com/geoip/v2.1/city/{ip}?demo=1"))
                    .header("authorization", format!("Bearer {token}")),
            )
            .await;
        let row = if answer.as_ref().is_ok_and(|response| response.status == 402) {
            meta.failed(RegionReason::DailyLimit)
        } else {
            meta.country_row(&answer, text_at(&answer, "country.iso_code"))
        };
        rows.push(for_family(row, *family));
    }
    rows
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::{
        super::{super::RegionVerdict, tests::Recorded, tests::context},
        *,
    };

    async fn rows(id: &str, probe: &Recorded) -> Vec<RegionRow> {
        let meta = *CHECKS.iter().find(|meta| meta.id == id).unwrap();
        check(&context(probe), meta).await
    }

    fn countries(rows: &[RegionRow]) -> Vec<Option<String>> {
        rows.iter().map(|row| row.country.clone()).collect()
    }

    // Answer shapes recorded on 2026-11-14; addresses are documentation ranges.
    #[tokio::test]
    async fn databases_are_read_where_they_name_the_country() {
        let ip = "203.0.113.24";
        let cases = [
            ("geoip/ripe", format!("https://rdap.db.ripe.net/ip/{ip}"), r#"{"handle":"x","country" : "NL"}"#),
            ("geoip/ipinfo", format!("https://ipinfo.io/widget/demo/{ip}"), r#"{"input":"x","data":{"ip":"x","country":"NL"}}"#),
            ("geoip/ipregistry", format!("https://api.ipregistry.co/{ip}?hostname=true&key=sb69ksjcajfs4c"), r#"{"location":{"country":{"code":"NL","name":"Netherlands"}}}"#),
            ("geoip/ipapi-co", format!("https://ipapi.co/{ip}/json"), r#"{"ip":"x","country":"NL"}"#),
            ("geoip/ip2location", format!("https://api.ip2location.io/?ip={ip}"), r#"{"country_code":"NL"}"#),
            ("geoip/country-is", format!("https://api.country.is/{ip}"), r#"{"ip":"x","country":"NL"}"#),
            ("geoip/geoapify", format!("https://api.geoapify.com/v1/ipinfo?ip={ip}&apiKey=b8568cb9afc64fad861a69edbddb2658"), r#"{"country":{"iso_code":"NL"}}"#),
            ("geoip/geojs", format!("https://get.geojs.io/v1/ip/country.json?ip={ip}"), r#"[{"ip":"x","country":"NL","name":"Netherlands"}]"#),
            ("geoip/ipbase", format!("https://api.ipbase.com/v2/info?ip={ip}"), r#"{"data":{"location":{"country":{"alpha2":"NL"}}}}"#),
            ("geoip/ipquery", format!("https://api.ipquery.io/{ip}"), r#"{"location":{"country_code":"NL"}}"#),
            ("geoip/ipwho", format!("https://ipwho.is/{ip}"), r#"{"success":true,"country_code":"NL"}"#),
            ("geoip/ip-api", format!("https://demo.ip-api.com/json/{ip}?fields=countryCode"), r#"{"countryCode":"NL"}"#),
            ("geoip/iplocation", "https://iplocation.com".to_owned(), r#"{"found":true,"country_code":"NL"}"#),
            ("geoip/2ip", format!("https://api.2ip.io/?ip={ip}"), r#"{"code":"NL","country":"Netherlands"}"#),
            ("geoip/ifconfig", format!("https://ifconfig.co/country-iso?ip={ip}"), "NL\n"),
        ];
        for (id, url, body) in cases {
            let probe = Recorded::new(&[(&url, 200, body)]);
            let found = rows(id, &probe).await;
            assert_eq!(countries(&found), [Some("NL".to_owned())], "{id}");
            assert_eq!(found[0].family, Some(AddressFamily::V4), "{id}");
            assert_eq!(found[0].verdict, RegionVerdict::Established, "{id}");
        }
    }

    #[tokio::test]
    async fn a_failing_database_says_why() {
        let url = "https://ipwho.is/203.0.113.24";
        let limited = Recorded::new(&[(url, 429, "slow down")]);
        let row = &rows("geoip/ipwho", &limited).await[0];
        assert_eq!((row.verdict, row.reason, row.http_status), (RegionVerdict::Unknown, Some(RegionReason::RateLimited), Some(429)));
        let odd = Recorded::new(&[(url, 200, r#"{"success":false}"#)]);
        assert_eq!(rows("geoip/ipwho", &odd).await[0].reason, Some(RegionReason::Unexpected));
        let none = Recorded::new(&[]);
        let row = &rows("geoip/ipwho", &none).await[0];
        assert_eq!((row.verdict, row.reason), (RegionVerdict::NoAnswer, Some(RegionReason::Connection)));
    }

    #[tokio::test]
    async fn ipapi_is_names_are_turned_into_codes() {
        let probe = Recorded::new(&[
            ("https://api.ipapi.is/?q=203.0.113.24", 200, r#"{"ip":"x","country":"Netherlands"}"#),
            (
                "https://cdn.jsdelivr.net/npm/cldr-localenames-full/main/en/territories.json",
                200,
                r#"{"main":{"en":{"localeDisplayNames":{"territories":{"NL":"Netherlands","DE":"Germany","CD-alt-variant":"Congo (DRC)"}}}}}"#,
            ),
        ]);
        assert_eq!(countries(&rows("geoip/ipapi-is", &probe).await), [Some("NL".to_owned())]);
    }

    #[tokio::test]
    async fn maxmind_buys_a_demo_key_then_looks_up() {
        let page = r#"<form><input type="hidden" value="5796a2c9943efd455c30859122dd2bd712a708ed" name="csrf_token" /></form>"#;
        let probe = Recorded::new(&[
            ("https://www.maxmind.com/en/geoip-web-services-demo", 200, page),
            ("https://www.maxmind.com/en/geoip2/demo/token", 201, r#"{"token":"abc"}"#),
            ("https://geoip.maxmind.com/geoip/v2.1/city/203.0.113.24?demo=1", 200, r#"{"country":{"iso_code":"NL"}}"#),
        ]);
        assert_eq!(countries(&rows("geoip/maxmind", &probe).await), [Some("NL".to_owned())]);
        let limited = Recorded::new(&[
            ("https://www.maxmind.com/en/geoip-web-services-demo", 200, page),
            ("https://www.maxmind.com/en/geoip2/demo/token", 201, r#"{"token":"abc"}"#),
            ("https://geoip.maxmind.com/geoip/v2.1/city/203.0.113.24?demo=1", 402, "{}"),
        ]);
        assert_eq!(rows("geoip/maxmind", &limited).await[0].reason, Some(RegionReason::DailyLimit));
        let no_form = Recorded::new(&[("https://www.maxmind.com/en/geoip-web-services-demo", 200, "<html></html>")]);
        assert_eq!(rows("geoip/maxmind", &no_form).await[0].reason, Some(RegionReason::NoToken));
    }
}
