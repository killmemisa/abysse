//! Which open connections a change of modules moves to another route.
//!
//! The core picks a route when a connection opens and keeps it for the connection's life, so
//! after modules change, connections a browser keeps alive would go on through the old route
//! for minutes. These are found here and closed by the caller; the program reconnects at once
//! through the new rules. Connections the change cannot touch stay open.

use std::{collections::HashMap, net::IpAddr, path::Path};

use anyhow::{Context as _, Result, bail};
use regex::Regex;

use super::{
    RoutingModule, RoutingSettings, browsers,
    catalog::{BUILTINS, RU_BROWSER},
    core_process_names,
};

/// One entry of a geosite category, with the semantics the core gives it.
#[derive(Clone, Debug)]
pub enum DomainRule {
    /// The host contains the text.
    Keyword(String),
    Regex(Regex),
    /// The host is the domain or lies under it.
    Suffix(String),
    Full(String),
}

impl DomainRule {
    fn matches(&self, host: &str) -> bool {
        match self {
            Self::Keyword(text) => host.contains(text.as_str()),
            Self::Regex(pattern) => pattern.is_match(host),
            Self::Suffix(domain) => {
                host == domain
                    || host
                        .strip_suffix(domain.as_str())
                        .is_some_and(|rest| rest.ends_with('.'))
            }
            Self::Full(domain) => host == domain,
        }
    }
}

enum Field<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
}

fn varint(data: &[u8], at: &mut usize) -> Result<u64> {
    let mut value = 0_u64;
    for shift in (0..64).step_by(7) {
        let byte = *data.get(*at).context("truncated varint")?;
        *at += 1;
        value |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(value);
        }
    }
    bail!("varint too long")
}

fn skip(data: &[u8], at: usize, length: usize) -> Result<usize> {
    at.checked_add(length)
        .filter(|end| *end <= data.len())
        .context("truncated field")
}

/// The fields of one protobuf message as (field number, value).
fn fields(data: &[u8]) -> Result<Vec<(u64, Field<'_>)>> {
    let mut at = 0;
    let mut out = Vec::new();
    while at < data.len() {
        let key = varint(data, &mut at)?;
        let field = match key & 7 {
            0 => Field::Varint(varint(data, &mut at)?),
            2 => {
                let length = usize::try_from(varint(data, &mut at)?)?;
                let end = skip(data, at, length)?;
                let bytes = &data[at..end];
                at = end;
                Field::Bytes(bytes)
            }
            1 => {
                at = skip(data, at, 8)?;
                continue;
            }
            5 => {
                at = skip(data, at, 4)?;
                continue;
            }
            wire => bail!("unsupported wire type {wire}"),
        };
        out.push((key >> 3, field));
    }
    Ok(out)
}

fn domain_rule(data: &[u8]) -> Result<Option<DomainRule>> {
    let mut kind = 0;
    let mut value = None;
    for (number, field) in fields(data)? {
        match (number, field) {
            (1, Field::Varint(found)) => kind = found,
            (2, Field::Bytes(text)) => value = std::str::from_utf8(text).ok().map(str::to_ascii_lowercase),
            _ => {}
        }
    }
    let Some(value) = value else { return Ok(None) };
    Ok(match kind {
        0 => Some(DomainRule::Keyword(value)),
        // A pattern the regex engine refuses is left out rather than failing the category.
        1 => Regex::new(&value).ok().map(DomainRule::Regex),
        2 => Some(DomainRule::Suffix(value)),
        _ => Some(DomainRule::Full(value)),
    })
}

/// Reads the named categories (case-insensitive) from a geosite file in the v2ray format.
pub fn read_geosite(data: &[u8], names: &[&str]) -> Result<HashMap<String, Vec<DomainRule>>> {
    let wanted: Vec<String> = names.iter().map(|name| name.to_ascii_lowercase()).collect();
    let mut found = HashMap::new();
    for (number, field) in fields(data)? {
        let (1, Field::Bytes(entry)) = (number, field) else {
            continue;
        };
        let entry = fields(entry)?;
        let code = entry.iter().find_map(|(number, field)| match (number, field) {
            (1, Field::Bytes(code)) => std::str::from_utf8(code).ok().map(str::to_ascii_lowercase),
            _ => None,
        });
        let Some(code) = code.filter(|code| wanted.contains(code)) else {
            continue;
        };
        let mut rules = Vec::new();
        for (number, field) in &entry {
            if let (2, Field::Bytes(domain)) = (number, field)
                && let Some(rule) = domain_rule(domain)?
            {
                rules.push(rule);
            }
        }
        found.insert(code, rules);
    }
    Ok(found)
}

/// Reads the categories from the geosite file the core uses.
pub fn load_geosite(path: &Path, names: &[&str]) -> Result<HashMap<String, Vec<DomainRule>>> {
    if names.is_empty() {
        return Ok(HashMap::new());
    }
    let data = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    read_geosite(&data, names)
}

/// What decides a module's route for a connection.
#[derive(Debug, Default)]
pub struct ModuleMatcher {
    domains: Vec<DomainRule>,
    processes: Vec<String>,
    /// PROCESS-PATH-WILDCARD patterns.
    paths: Vec<&'static str>,
    networks: Vec<(IpAddr, u8)>,
}

/// What the core reports about an open connection.
pub struct ConnectionFacts<'a> {
    pub host: &'a str,
    pub sniff_host: &'a str,
    pub process: &'a str,
    pub process_path: &'a str,
    pub destination_ip: &'a str,
}

fn in_network(address: IpAddr, (network, prefix): (IpAddr, u8)) -> bool {
    match (address, network) {
        (IpAddr::V4(address), IpAddr::V4(network)) => {
            let mask = u32::MAX.checked_shl(32 - u32::from(prefix.min(32))).unwrap_or(0);
            u32::from(address) & mask == u32::from(network) & mask
        }
        (IpAddr::V6(address), IpAddr::V6(network)) => {
            let mask = u128::MAX.checked_shl(128 - u32::from(prefix.min(128))).unwrap_or(0);
            u128::from(address) & mask == u128::from(network) & mask
        }
        _ => false,
    }
}

impl ModuleMatcher {
    pub fn matches(&self, connection: &ConnectionFacts<'_>) -> bool {
        let domain = [connection.host, connection.sniff_host]
            .iter()
            .map(|host| host.trim_end_matches('.').to_ascii_lowercase())
            .any(|host| !host.is_empty() && self.domains.iter().any(|rule| rule.matches(&host)));
        let process = (!connection.process.is_empty()
            && self
                .processes
                .iter()
                .any(|name| name.eq_ignore_ascii_case(connection.process)))
            || (!connection.process_path.is_empty()
                && self
                    .paths
                    .iter()
                    .any(|pattern| browsers::wildcard_match(pattern, connection.process_path)));
        let network = connection
            .destination_ip
            .parse::<IpAddr>()
            .is_ok_and(|address| self.networks.iter().any(|network| in_network(address, *network)));
        domain || process || network
    }
}

/// A module whose rules the change adds, removes, edits or moves, with its definitions on both
/// sides (missing where the module did not exist).
pub struct ChangedModule<'a> {
    pub before: Option<&'a RoutingModule>,
    pub after: Option<&'a RoutingModule>,
}

/// Active modules in the order of their rules; a change of order can move a connection from
/// one module to another.
fn active_order(settings: &RoutingSettings) -> Vec<&str> {
    settings
        .modules
        .iter()
        .filter(|module| module.is_active())
        .map(|module| module.id.as_str())
        .collect()
}

pub fn changed_modules<'a>(before: &'a RoutingSettings, after: &'a RoutingSettings) -> Vec<ChangedModule<'a>> {
    let order_before = active_order(before);
    let order_after = active_order(after);
    let rank = |order: &[&str], id: &str| order.iter().position(|item| *item == id);
    let mut ids: Vec<&str> = before.modules.iter().map(|module| module.id.as_str()).collect();
    for module in &after.modules {
        if !ids.contains(&module.id.as_str()) {
            ids.push(&module.id);
        }
    }
    ids.into_iter()
        .filter_map(|id| {
            let old = before.modules.iter().find(|module| module.id == id);
            let new = after.modules.iter().find(|module| module.id == id);
            let active = old.is_some_and(RoutingModule::is_active) || new.is_some_and(RoutingModule::is_active);
            let shape =
                |module: Option<&'a RoutingModule>| module.map(|module| (&module.action, &module.custom, &module.pin));
            let same = shape(old) == shape(new) && rank(&order_before, id) == rank(&order_after, id);
            (active && !same).then_some(ChangedModule { before: old, after: new })
        })
        .collect()
}

/// The geosite categories the matchers of these modules need.
pub fn geosite_names(changed: &[ChangedModule<'_>]) -> Vec<&'static str> {
    let mut names = Vec::new();
    for module in changed.iter().flat_map(|change| [change.before, change.after]).flatten() {
        if module.custom.is_some() {
            continue;
        }
        if let Some(builtin) = BUILTINS.iter().find(|builtin| builtin.id == module.id) {
            for name in builtin.geosites() {
                if !names.contains(&name) {
                    names.push(name);
                }
            }
        }
    }
    names
}

fn parse_network(cidr: &str) -> Option<(IpAddr, u8)> {
    let (address, prefix) = cidr.split_once('/')?;
    Some((address.parse().ok()?, prefix.parse().ok()?))
}

/// One matcher per changed module covering both of its definitions. `None` when a built-in
/// module's category is missing from `geosite`: nothing then tells which connections it covers.
/// `browser` is the one chosen for Russian sites.
pub fn matchers(
    changed: &[ChangedModule<'_>],
    geosite: &HashMap<String, Vec<DomainRule>>,
    browser: &str,
) -> Option<Vec<ModuleMatcher>> {
    let mut out = Vec::new();
    for change in changed {
        let mut matcher = ModuleMatcher::default();
        for module in [change.before, change.after].into_iter().flatten() {
            if let Some(custom) = &module.custom {
                matcher
                    .domains
                    .extend(custom.domains.iter().map(|domain| DomainRule::Full(domain.to_ascii_lowercase())));
                matcher
                    .domains
                    .extend(custom.domain_suffixes.iter().map(|domain| DomainRule::Suffix(domain.to_ascii_lowercase())));
                matcher
                    .processes
                    .extend(custom.processes.iter().flat_map(|name| core_process_names(name)));
            } else if matcher.domains.is_empty() && matcher.processes.is_empty() {
                // Both definitions of a built-in module share its conditions; only the route differs.
                let builtin = BUILTINS.iter().find(|builtin| builtin.id == module.id)?;
                for name in builtin.geosites() {
                    matcher.domains.extend(geosite.get(&name.to_ascii_lowercase())?.iter().cloned());
                }
                matcher
                    .domains
                    .extend(builtin.domains.iter().map(|domain| DomainRule::Suffix((*domain).to_owned())));
                matcher
                    .processes
                    .extend(builtin.processes.current().iter().flat_map(|name| core_process_names(name)));
                matcher
                    .networks
                    .extend(builtin.ip_cidrs.iter().filter_map(|cidr| parse_network(cidr)));
                if builtin.id == RU_BROWSER {
                    matcher.paths.extend(browsers::module_patterns(browser));
                }
            }
        }
        out.push(matcher);
    }
    Some(out)
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::{super::CustomModule, super::RouteAction, super::TargetKind, *};

    fn bytes(number: u64, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![u8::try_from(number << 3 | 2).unwrap(), u8::try_from(payload.len()).unwrap()];
        out.extend_from_slice(payload);
        out
    }

    fn domain(kind: u8, value: &str) -> Vec<u8> {
        let mut message = vec![1 << 3, kind];
        message.extend(bytes(2, value.as_bytes()));
        bytes(2, &message)
    }

    fn category(code: &str, domains: &[(u8, &str)]) -> Vec<u8> {
        let mut message = bytes(1, code.as_bytes());
        for (kind, value) in domains {
            message.extend(domain(*kind, value));
        }
        bytes(1, &message)
    }

    fn facts<'a>(host: &'a str, process: &'a str, ip: &'a str) -> ConnectionFacts<'a> {
        ConnectionFacts {
            host,
            sniff_host: "",
            process,
            process_path: "",
            destination_ip: ip,
        }
    }

    #[test]
    fn geosite_categories_read_with_the_core_semantics() {
        let mut file = category("GOOGLE-GEMINI", &[(2, "gemini.google.com"), (3, "aistudio.google.com"), (0, "makersuite"), (1, r"^bard\.(google\.)?com$")]);
        file.extend(category("YOUTUBE", &[(2, "youtube.com")]));
        let read = read_geosite(&file, &["google-gemini"]).unwrap();
        assert_eq!(read.len(), 1);
        let rules = &read["google-gemini"];
        let matcher = ModuleMatcher {
            domains: rules.clone(),
            ..ModuleMatcher::default()
        };
        for host in ["gemini.google.com", "rt.gemini.google.com", "aistudio.google.com", "x.makersuite.y", "bard.com"] {
            assert!(matcher.matches(&facts(host, "", "")), "{host}");
        }
        for host in ["notgemini.google.com", "a.aistudio.google.com", "youtube.com", "bard.net", ""] {
            assert!(!matcher.matches(&facts(host, "", "")), "{host}");
        }
        assert!(read_geosite(&[0x0a, 0x05, 0x01], &["x"]).is_err());
    }

    fn settings(modules: Vec<RoutingModule>) -> RoutingSettings {
        RoutingSettings { revision: 1, modules }
    }

    fn module(id: &str, action: RouteAction) -> RoutingModule {
        RoutingModule {
            id: id.to_owned(),
            action,
            pin: None,
            custom: None,
        }
    }

    fn via(name: &str) -> RouteAction {
        RouteAction::Target {
            name: name.to_owned(),
            target_kind: TargetKind::Node,
            provider: None,
        }
    }

    #[test]
    fn only_modules_whose_route_or_order_changed_count() {
        let before = settings(vec![
            module("gemini", RouteAction::Subscription),
            module("youtube", via("DE")),
            module("discord", via("NL")),
            module("steam", RouteAction::Subscription),
        ]);
        let after = settings(vec![
            module("gemini", via("US")),
            module("youtube", via("DE")),
            module("discord", via("NL")),
            module("steam", RouteAction::Subscription),
        ]);
        // Gemini now comes first: YouTube and Discord keep their routes but move down a place.
        let changed: Vec<_> = changed_modules(&before, &after)
            .iter()
            .map(|change| change.after.unwrap().id.clone())
            .collect();
        assert_eq!(changed, ["gemini", "youtube", "discord"]);
        assert!(changed_modules(&after, &after).is_empty());
        let unchanged_order = settings(vec![
            module("youtube", via("DE")),
            module("discord", via("NL")),
            module("gemini", via("US")),
        ]);
        let moved_target = settings(vec![
            module("youtube", via("DE")),
            module("discord", via("NL")),
            module("gemini", via("JP")),
        ]);
        let changed: Vec<_> = changed_modules(&unchanged_order, &moved_target)
            .iter()
            .map(|change| change.after.unwrap().id.clone())
            .collect();
        assert_eq!(changed, ["gemini"]);
    }

    #[test]
    fn a_changed_module_covers_its_domains_programs_and_networks_on_both_sides() {
        let gemini = BUILTINS.iter().find(|builtin| builtin.id == "gemini").expect("gemini module");
        let telegram = BUILTINS.iter().find(|builtin| builtin.id == "telegram").expect("telegram module");
        let custom = |domains: &[&str]| RoutingModule {
            id: "custom-1".into(),
            action: via("US"),
            pin: None,
            custom: Some(CustomModule {
                name: "Mine".into(),
                enabled: true,
                domains: domains.iter().map(|domain| (*domain).to_owned()).collect(),
                domain_suffixes: vec!["example.org".into()],
                processes: vec!["tool.exe".into()],
            }),
        };
        let before = settings(vec![module(gemini.id, RouteAction::Subscription), module(telegram.id, RouteAction::Subscription), custom(&["old.example.com"])]);
        let after = settings(vec![module(gemini.id, via("US")), module(telegram.id, via("NL")), custom(&["new.example.com"])]);
        let changed = changed_modules(&before, &after);
        let mut geosite = HashMap::new();
        assert!(
            matchers(&changed, &geosite, browsers::DEFAULT_BROWSER).is_none(),
            "a category is missing"
        );
        geosite.insert(gemini.geosite.to_ascii_lowercase(), vec![DomainRule::Suffix("gemini.google.com".into())]);
        geosite.insert(telegram.geosite.to_ascii_lowercase(), vec![DomainRule::Suffix("telegram.org".into())]);
        let all = matchers(&changed, &geosite, browsers::DEFAULT_BROWSER).unwrap();
        let affected = |facts: ConnectionFacts<'_>| all.iter().any(|matcher| matcher.matches(&facts));
        assert!(affected(facts("gemini.google.com", "chrome.exe", "")));
        assert!(affected(facts("", "Telegram.exe", "")));
        assert!(affected(facts("", "", "149.154.167.51")));
        assert!(affected(facts("", "", "2001:67c:4e8:f004::a")));
        // Both the domain the custom module had and the one it has now.
        assert!(affected(facts("old.example.com", "", "")));
        assert!(affected(facts("new.example.com", "", "")));
        assert!(affected(facts("a.example.org", "", "")));
        assert!(affected(facts("x.y", "TOOL.EXE", "")));
        assert!(!affected(facts("www.youtube.com", "chrome.exe", "142.250.74.14")));
        assert!(!affected(facts("", "", "")));
    }

    // With the bundled geosite, as the core reads it: Google keeps none of what the other cards
    // route, so each card holds its route whatever the order.
    #[test]
    fn google_leaves_youtube_gemini_gmail_and_discord_to_their_cards() -> Result<()> {
        let google = BUILTINS.iter().find(|module| module.id == "google").expect("google");
        let mut names = vec![google.geosite];
        names.extend(google.exclude_geosites);
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/geosite.dat");
        let geosite = load_geosite(&path, &names)?;
        let category = |name: &str, host: &str| geosite[name].iter().any(|rule| rule.matches(host));
        let takes = |host: &str| {
            category(google.geosite, host)
                && !google.exclude_geosites.iter().any(|name| category(name, host))
                && !google
                    .exclude_domains
                    .iter()
                    .any(|domain| DomainRule::Suffix((*domain).to_owned()).matches(host))
        };
        for host in [
            "www.google.com",
            "drive.google.com",
            "maps.googleapis.com",
            "fonts.gstatic.com",
        ] {
            assert!(takes(host), "Google should take {host}");
        }
        for host in [
            "www.youtube.com",
            "i.ytimg.com",
            "gemini.google.com",
            "mail.google.com",
            "gmail.com",
            "mail-attachment.googleusercontent.com",
            "discord-attachments-uploads-prd.storage.googleapis.com",
        ] {
            assert!(category(google.geosite, host), "{host} is in the google category");
            assert!(!takes(host), "Google should leave {host}");
        }
        Ok(())
    }

    #[test]
    fn a_built_in_module_covers_its_own_sites_beside_its_category() {
        let before = settings(vec![module("minecraft", RouteAction::Subscription)]);
        let after = settings(vec![module("minecraft", via("NL"))]);
        let geosite = HashMap::from([("mojang".to_owned(), vec![DomainRule::Suffix("minecraft.net".into())])]);
        let all = matchers(&changed_modules(&before, &after), &geosite, browsers::DEFAULT_BROWSER).unwrap();
        assert!(all[0].matches(&facts("session.minecraft.net", "", "")));
        assert!(all[0].matches(&facts("xsts.auth.xboxlive.com", "", "")));
        assert!(!all[0].matches(&facts("login.live.com", "", "")));
    }
}
