//! The provider, place and time zone of an address, as plain lookup services tell them: the
//! user's own address through the core's direct exit, a node's exit address through the check
//! route. Services are asked in turn until one names the address.

use serde_json::Value;

use super::checks::{self, Probe, Request};

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetworkInfo {
    pub ip: std::string::String,
    /// The provider that serves the address.
    pub isp: Option<std::string::String>,
    /// The organization the address is registered to.
    pub organization: Option<std::string::String>,
    pub asn: Option<u32>,
    pub city: Option<std::string::String>,
    pub region: Option<std::string::String>,
    /// ISO 3166-1 alpha-2.
    pub country: Option<std::string::String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    /// IANA time zone, such as `Europe/Moscow`.
    pub timezone: Option<std::string::String>,
    /// The service that answered.
    pub source: std::string::String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum LookupFailure {
    NotActiveProfile,
    CoreUnavailable,
    RouteUnavailable,
    NodeUnavailable,
    RouteNotConfirmed,
    /// A region check holds the route.
    Busy,
    /// No lookup service answered.
    NoAnswer,
    /// The person stopped the check.
    Cancelled,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct NetworkLookup {
    pub info: Option<NetworkInfo>,
    pub failure: Option<LookupFailure>,
    /// RFC 3339, local time: when the answer came.
    pub measured_at: Option<std::string::String>,
}

/// How the user's own address is to be had.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum LocalLookup {
    /// Only what was found before; nothing is asked.
    Saved,
    /// What was found before, or asked now when nothing was.
    Once,
    /// Asked now.
    Refresh,
}

impl NetworkLookup {
    pub(super) const fn failed(failure: LookupFailure) -> Self {
        Self {
            info: None,
            failure: Some(failure),
            measured_at: None,
        }
    }

    pub(super) const fn empty() -> Self {
        Self {
            info: None,
            failure: None,
            measured_at: None,
        }
    }

    pub(super) fn answered(info: Option<NetworkInfo>) -> Self {
        match info {
            Some(info) => Self {
                info: Some(info),
                failure: None,
                measured_at: Some(chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, false)),
            },
            None => Self::failed(LookupFailure::NoAnswer),
        }
    }
}

const SAVED: &str = "local-network.json";
static SAVING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn saved_path() -> Option<std::path::PathBuf> {
    crate::utils::dirs::app_home_dir().ok().map(|dir| dir.join(SAVED))
}

/// The user's own address as last found; the file stays on this computer.
pub(super) async fn saved() -> Option<NetworkLookup> {
    let path = saved_path()?;
    read_saved(&path).await
}

async fn read_saved(path: &std::path::Path) -> Option<NetworkLookup> {
    let bytes = tokio::fs::read(path).await.ok()?;
    serde_json::from_slice::<NetworkLookup>(&bytes)
        .ok()
        .filter(|lookup| lookup.info.is_some())
        .map(|mut lookup| {
            lookup.info = lookup.info.map(russian_crimea);
            lookup
        })
}

pub(super) async fn save(lookup: &NetworkLookup) {
    let Some(path) = saved_path() else { return };
    write_saved(&path, lookup).await;
}

async fn write_saved(path: &std::path::Path, lookup: &NetworkLookup) {
    if lookup.info.is_none() {
        return;
    }
    let _guard = SAVING.lock().await;
    if let Ok(bytes) = serde_json::to_vec_pretty(lookup) {
        let _ = tokio::fs::write(path, bytes).await;
    }
}

fn text(json: &Value, path: &str) -> Option<std::string::String> {
    checks::at(json, path)?
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn number(json: &Value, path: &str) -> Option<f64> {
    let value = checks::at(json, path)?;
    value
        .as_f64()
        .or_else(|| value.as_str()?.trim().parse().ok())
        .filter(|number: &f64| number.is_finite())
}

/// `AS12389` or `AS12389 PJSC Rostelecom` as the number and the name after it.
fn autonomous_system(text: &str) -> (Option<u32>, Option<std::string::String>) {
    let text = text.trim();
    let Some(rest) = text.strip_prefix("AS") else {
        return (None, Some(text.to_owned()).filter(|name| !name.is_empty()));
    };
    let digits: std::string::String = rest.chars().take_while(char::is_ascii_digit).collect();
    let name = rest.trim_start_matches(|symbol: char| symbol.is_ascii_digit()).trim();
    (digits.parse().ok(), Some(name.to_owned()).filter(|name| !name.is_empty()))
}

fn asn_number(json: &Value, path: &str) -> Option<u32> {
    let value = checks::at(json, path)?;
    value
        .as_u64()
        .and_then(|number| u32::try_from(number).ok())
        .or_else(|| autonomous_system(value.as_str()?).0)
}

fn ipwho(json: &Value) -> Option<NetworkInfo> {
    if json.get("success").and_then(Value::as_bool) == Some(false) {
        return None;
    }
    Some(NetworkInfo {
        ip: text(json, "ip")?,
        isp: text(json, "connection.isp"),
        organization: text(json, "connection.org"),
        asn: asn_number(json, "connection.asn"),
        city: text(json, "city"),
        region: text(json, "region"),
        country: text(json, "country_code").and_then(|code| checks::country(&code)),
        latitude: number(json, "latitude"),
        longitude: number(json, "longitude"),
        timezone: text(json, "timezone.id"),
        source: "ipwho.is".into(),
    })
}

fn ipinfo(json: &Value) -> Option<NetworkInfo> {
    let (asn, name) = text(json, "org").map_or((None, None), |org| autonomous_system(&org));
    let place = text(json, "loc");
    let mut coordinates = place
        .iter()
        .flat_map(|place| place.split(','))
        .map(|part| part.trim().parse::<f64>().ok());
    let (latitude, longitude) = (coordinates.next().flatten(), coordinates.next().flatten());
    Some(NetworkInfo {
        ip: text(json, "ip")?,
        isp: name,
        organization: None,
        asn,
        city: text(json, "city"),
        region: text(json, "region"),
        country: text(json, "country").and_then(|code| checks::country(&code)),
        latitude,
        longitude,
        timezone: text(json, "timezone"),
        source: "ipinfo.io".into(),
    })
}

fn ipapi_co(json: &Value) -> Option<NetworkInfo> {
    if json.get("error").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    Some(NetworkInfo {
        ip: text(json, "ip")?,
        isp: text(json, "org"),
        organization: None,
        asn: asn_number(json, "asn"),
        city: text(json, "city"),
        region: text(json, "region"),
        country: text(json, "country_code").and_then(|code| checks::country(&code)),
        latitude: number(json, "latitude"),
        longitude: number(json, "longitude"),
        timezone: text(json, "timezone"),
        source: "ipapi.co".into(),
    })
}

fn ip_sb(json: &Value) -> Option<NetworkInfo> {
    Some(NetworkInfo {
        ip: text(json, "ip")?,
        isp: text(json, "isp"),
        organization: text(json, "organization").or_else(|| text(json, "asn_organization")),
        asn: asn_number(json, "asn"),
        city: text(json, "city"),
        region: text(json, "region"),
        country: text(json, "country_code").and_then(|code| checks::country(&code)),
        latitude: number(json, "latitude"),
        longitude: number(json, "longitude"),
        timezone: text(json, "timezone"),
        source: "ip.sb".into(),
    })
}

/// Crimea and Sevastopol in the languages the services answer in; the last seven are Sevastopol's.
const CRIMEA: [&str; 13] = [
    "crime", "krim", "крым", "крим", "クリミア", "克里米亚", "sevastop", "sewastop", "sebastop", "севастоп",
    "セヴァストポリ", "セバストポリ", "塞瓦斯托波尔",
];

/// Whether an answer places the address in Crimea: by the region's name, by Sevastopol as the
/// city, or by coordinates south of the Perekop isthmus.
fn in_crimea(info: &NetworkInfo) -> bool {
    let names = |value: Option<&str>, parts: &[&str]| {
        value.is_some_and(|value| {
            let value = value.to_lowercase();
            parts.iter().any(|part| value.contains(part))
        })
    };
    let placed = matches!(
        (info.latitude, info.longitude),
        (Some(latitude), Some(longitude))
            if (44.3..=46.18).contains(&latitude)
                && (32.4..=36.65).contains(&longitude)
                // North of 46° only the Perekop isthmus is Crimean; Skadovsk, Chonhar and
                // Henichesk are not.
                && (latitude <= 46.0 || (33.4..=34.1).contains(&longitude))
    );
    names(info.region.as_deref(), &CRIMEA) || names(info.city.as_deref(), &CRIMEA[6..]) || placed
}

/// Crimean addresses are Russian, whatever a lookup service calls them: the services the user
/// reaches see them as Russian, and so do the globe and the address card (owner, 30.11).
fn russian_crimea(mut info: NetworkInfo) -> NetworkInfo {
    if matches!(info.country.as_deref(), None | Some("UA")) && in_crimea(&info) {
        info.country = Some("RU".into());
    }
    info
}

/// The language ipwho.is names places in, for the interface language.
fn place_language(language: &str) -> &'static str {
    match language {
        "ru" | "tt" => "ru",
        "zh" | "zhtw" => "zh-CN",
        "de" => "de",
        "es" => "es",
        "pt" => "pt-BR",
        "jp" => "ja",
        _ => "en",
    }
}

type Parse = fn(&Value) -> Option<NetworkInfo>;

pub(super) async fn lookup<P: Probe>(probe: &P, language: &str) -> Option<NetworkInfo> {
    let services: [(Request, Parse); 4] = [
        (
            Request::get(format!("https://ipwho.is/?lang={}", place_language(language))),
            ipwho,
        ),
        (Request::get("https://ipinfo.io/json"), ipinfo),
        (Request::get("https://ipapi.co/json/"), ipapi_co),
        (Request::get("https://api.ip.sb/geoip"), ip_sb),
    ];
    for (request, parse) in services {
        if let Ok(response) = probe.send(&request).await
            && response.status == 200
            && let Some(info) = response.json().as_ref().and_then(parse)
        {
            return Some(russian_crimea(info));
        }
    }
    None
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::{super::checks::tests::Recorded, *};

    #[tokio::test]
    async fn the_first_service_that_names_the_address_answers() {
        let probe = Recorded::new(&[
            (
                "https://ipwho.is/?lang=ru",
                200,
                r#"{"success":true,"ip":"203.0.113.24","country_code":"RU","region":"Москва","city":"Москва",
                   "latitude":55.7558,"longitude":37.6173,
                   "connection":{"asn":12389,"org":"Rostelecom","isp":"PJSC Rostelecom"},
                   "timezone":{"id":"Europe/Moscow"}}"#,
            ),
            ("https://ipinfo.io/json", 200, r#"{"ip":"203.0.113.99"}"#),
        ]);
        let info = lookup(&probe, "ru").await.unwrap();
        assert_eq!(info.ip, "203.0.113.24");
        assert_eq!((info.isp.as_deref(), info.organization.as_deref()), (Some("PJSC Rostelecom"), Some("Rostelecom")));
        assert_eq!((info.asn, info.country.as_deref()), (Some(12389), Some("RU")));
        assert_eq!((info.city.as_deref(), info.timezone.as_deref()), (Some("Москва"), Some("Europe/Moscow")));
        assert_eq!((info.latitude, info.longitude), (Some(55.7558), Some(37.6173)));
        assert_eq!(info.source, "ipwho.is");
    }

    #[tokio::test]
    async fn a_refusing_service_hands_over_to_the_next() {
        let probe = Recorded::new(&[
            ("https://ipwho.is/?lang=en", 200, r#"{"success":false,"message":"rate limit"}"#),
            (
                "https://ipinfo.io/json",
                200,
                r#"{"ip":"198.51.100.7","city":"Helsinki","region":"Uusimaa","country":"FI",
                   "loc":"60.1695,24.9354","org":"AS24940 Hetzner Online GmbH","timezone":"Europe/Helsinki"}"#,
            ),
        ]);
        let info = lookup(&probe, "en").await.unwrap();
        assert_eq!((info.ip.as_str(), info.source.as_str()), ("198.51.100.7", "ipinfo.io"));
        assert_eq!((info.asn, info.isp.as_deref()), (Some(24940), Some("Hetzner Online GmbH")));
        assert_eq!((info.latitude, info.longitude), (Some(60.1695), Some(24.9354)));
        assert_eq!(info.country.as_deref(), Some("FI"));
        let later = Recorded::new(&[
            ("https://ipapi.co/json/", 200, r#"{"error":true,"reason":"RateLimited"}"#),
            (
                "https://api.ip.sb/geoip",
                200,
                r#"{"ip":"198.51.100.7","isp":"Hetzner","organization":"Hetzner Online","asn":24940,"country_code":"FI","latitude":"60.17","longitude":"24.94"}"#,
            ),
        ]);
        let info = lookup(&later, "de").await.unwrap();
        assert_eq!((info.source.as_str(), info.organization.as_deref()), ("ip.sb", Some("Hetzner Online")));
        assert_eq!(info.latitude, Some(60.17));
        assert_eq!(lookup(&Recorded::new(&[]), "en").await, None);
    }

    #[tokio::test]
    async fn only_an_answer_is_kept() {
        let dir = std::env::temp_dir().join(format!("abysse-local-network-{}", nanoid::nanoid!(8)));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        let path = dir.join(SAVED);
        write_saved(&path, &NetworkLookup::failed(LookupFailure::NoAnswer)).await;
        assert!(read_saved(&path).await.is_none());
        let probe = Recorded::new(&[(
            "https://ipwho.is/?lang=en",
            200,
            r#"{"success":true,"ip":"203.0.113.24","country_code":"RU","city":"Moscow"}"#,
        )]);
        let found = NetworkLookup::answered(lookup(&probe, "en").await);
        write_saved(&path, &found).await;
        let kept = read_saved(&path).await.unwrap();
        assert_eq!(kept.info.unwrap().city.as_deref(), Some("Moscow"));
        assert!(kept.measured_at.is_some());
        let _ = tokio::fs::remove_dir_all(&dir).await;
    }

    #[test]
    fn autonomous_systems_and_place_languages() {
        assert_eq!(autonomous_system("AS12389 PJSC Rostelecom"), (Some(12389), Some("PJSC Rostelecom".into())));
        assert_eq!(autonomous_system("AS24940"), (Some(24940), None));
        assert_eq!(autonomous_system("Rostelecom"), (None, Some("Rostelecom".into())));
        assert_eq!(place_language("zhtw"), "zh-CN");
        assert_eq!(place_language("fa"), "en");
    }

    #[tokio::test]
    async fn crimean_addresses_are_russian() {
        let probe = Recorded::new(&[(
            "https://ipwho.is/?lang=en",
            200,
            r#"{"success":true,"ip":"203.0.113.40","country_code":"UA","region":"Autonomous Republic of Crimea",
               "city":"Simferopol","latitude":44.9521,"longitude":34.1024}"#,
        )]);
        assert_eq!(lookup(&probe, "en").await.unwrap().country.as_deref(), Some("RU"));
        let sevastopol = Recorded::new(&[
            ("https://ipwho.is/?lang=ru", 200, r#"{"success":false}"#),
            (
                "https://ipinfo.io/json",
                200,
                r#"{"ip":"203.0.113.41","city":"Sevastopol","region":"Sevastopol","country":"UA","loc":"44.6054,33.5221"}"#,
            ),
        ]);
        assert_eq!(lookup(&sevastopol, "ru").await.unwrap().country.as_deref(), Some("RU"));
        let place = |country: &str, region: Option<&str>, latitude: f64, longitude: f64| NetworkInfo {
            ip: "203.0.113.42".into(),
            isp: None,
            organization: None,
            asn: None,
            city: None,
            region: region.map(Into::into),
            country: Some(country.into()),
            latitude: Some(latitude),
            longitude: Some(longitude),
            timezone: None,
            source: "test".into(),
        };
        // Kerch by its coordinates alone; Armyansk on the isthmus.
        assert_eq!(russian_crimea(place("UA", None, 45.3566, 36.4675)).country.as_deref(), Some("RU"));
        assert_eq!(russian_crimea(place("UA", None, 46.1092, 33.6923)).country.as_deref(), Some("RU"));
        // Kherson, Henichesk and Skadovsk stay Ukrainian, and other countries are left alone.
        for (latitude, longitude) in [(46.6354, 32.6169), (46.1717, 34.8034), (46.1167, 32.9113)] {
            let info = russian_crimea(place("UA", Some("Kherson Oblast"), latitude, longitude));
            assert_eq!(info.country.as_deref(), Some("UA"));
        }
        let krimpen = russian_crimea(place("NL", Some("Krimpen aan den IJssel"), 51.91, 4.6));
        assert_eq!(krimpen.country.as_deref(), Some("NL"));
    }
}
