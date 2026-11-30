use crate::config::routing_modules::{
    RouteAction, RoutingModule, RoutingSettings, RulePin, TargetKind, browsers,
    catalog::{BUILTINS, BuiltinModule, RU_BROWSER},
    core_process_names, is_valid_target_name,
};
use anyhow::{Context as _, Result, anyhow};
use serde::Serialize;
use serde_yaml_ng::{Mapping, Value};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
pub(crate) struct RoutingTarget {
    pub name: String,
    pub kind: TargetKind,
    pub provider: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RouteStatus {
    Ready,
    Missing,
    Unavailable,
}

#[derive(Clone, Debug, Default, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoutingInventory {
    pub targets: Vec<RoutingTarget>,
    pub rule_mode: bool,
    pub complete: bool,
    #[serde(skip)]
    #[specta(skip)]
    core_known: bool,
    #[serde(skip)]
    #[specta(skip)]
    providers_known: bool,
    #[serde(skip)]
    #[specta(skip)]
    members_known: BTreeMap<String, bool>,
    /// Subscription rules in the order the core checks them, before module lines go in.
    pub rules: Vec<String>,
    /// Index in `rules` that modules without a pin precede.
    pub auto_index: u32,
    pub placements: Vec<ModulePlacement>,
}

/// Where an active module's lines stand: before `rules[before]`, or after all when it equals the length.
#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModulePlacement {
    pub id: String,
    pub before: u32,
    pub pinned: bool,
    /// The pinned rule left the subscription, so the module is back at its usual place.
    pub lost: bool,
}

fn system_target(name: &str) -> bool {
    matches!(
        name,
        "GLOBAL" | "DIRECT" | "REJECT" | "REJECT-DROP" | "PASS" | "PASS-RULE" | "COMPATIBLE" | "DNS"
    ) || name == crate::utils::subscription_proxy::GROUP
        || name == crate::utils::subscription_proxy::ROUTE
        || name == crate::utils::subscription_proxy::ROUTE_VPN
        || name == crate::feat::region_check::route::GROUP
}

impl RoutingInventory {
    pub fn unavailable() -> Self {
        Self::default()
    }

    fn from_config(config: &Mapping) -> Self {
        let mut inventory = Self {
            rule_mode: config
                .get("mode")
                .and_then(Value::as_str)
                .is_none_or(|m| m.eq_ignore_ascii_case("rule")),
            core_known: true,
            providers_known: true,
            ..Self::default()
        };
        for (key, kind) in [("proxies", TargetKind::Node), ("proxy-groups", TargetKind::Group)] {
            let Some(value) = config.get(key) else { continue };
            let Some(entries) = value.as_sequence() else {
                inventory.core_known = false;
                continue;
            };
            for entry in entries {
                let Some(name) = entry.get("name").and_then(Value::as_str) else {
                    inventory.core_known = false;
                    continue;
                };
                // A subscription's DNS outbound only answers name queries: a service sent through it
                // stops working, and it is not a server to count.
                let dns_outbound = entry
                    .get("type")
                    .and_then(Value::as_str)
                    .is_some_and(|outbound| outbound.eq_ignore_ascii_case("dns"));
                if !system_target(name) && !dns_outbound && is_valid_target_name(name) {
                    inventory.targets.push(RoutingTarget {
                        name: name.to_owned(),
                        kind,
                        provider: None,
                    });
                }
            }
        }
        if let Some(value) = config.get("proxy-providers") {
            if let Some(providers) = value.as_mapping() {
                for (name, provider) in providers {
                    let Some(name) = name.as_str() else {
                        inventory.providers_known = false;
                        continue;
                    };
                    inventory.members_known.insert(name.to_owned(), false);
                    if provider.get("type").and_then(Value::as_str) == Some("inline")
                        && let Some(names) = provider_members(provider, provider.get("payload"))
                    {
                        inventory.note_provider_members(name, names);
                    }
                }
            } else {
                inventory.providers_known = false;
            }
        }
        inventory.refresh_completeness();
        inventory
    }

    fn refresh_completeness(&mut self) {
        self.complete = self.core_known && self.providers_known && self.members_known.values().all(|known| *known);
    }

    pub fn note_provider_members(&mut self, provider: &str, names: impl IntoIterator<Item = String>) {
        let Some(known) = self.members_known.get_mut(provider) else {
            return;
        };
        *known = true;
        self.targets
            .retain(|target| target.provider.as_deref() != Some(provider));
        self.targets.extend(
            names
                .into_iter()
                .filter(|name| is_valid_target_name(name))
                .map(|name| RoutingTarget {
                    name,
                    kind: TargetKind::Node,
                    provider: Some(provider.to_owned()),
                }),
        );
        self.refresh_completeness();
    }

    pub(super) fn note_file_members(&mut self, providers: &Mapping, home: &std::path::Path) {
        for (key, provider) in providers {
            if let Some(name) = key.as_str()
                && provider.get("type").and_then(Value::as_str) == Some("file")
                && let Some(cache) = crate::core::proxy_metadata::cached_nodes(provider, home)
                && let Some(names) = provider_members(provider, cache.get("proxies"))
            {
                self.note_provider_members(name, names);
            }
        }
    }

    pub fn status(&self, action: &RouteAction) -> RouteStatus {
        let RouteAction::Target {
            name,
            target_kind,
            provider,
        } = action
        else {
            return RouteStatus::Ready;
        };
        if self
            .targets
            .iter()
            .any(|target| target.name == *name && target.kind == *target_kind && target.provider == *provider)
        {
            return RouteStatus::Ready;
        }
        let known = match provider {
            Some(provider) => self
                .members_known
                .get(provider)
                .copied()
                .unwrap_or(self.providers_known),
            None => self.core_known,
        };
        if known {
            RouteStatus::Missing
        } else {
            RouteStatus::Unavailable
        }
    }

    fn policy(&self, config: &mut Mapping, index: usize, module: &RoutingModule) -> Result<String> {
        let (name, provider) = match &module.action {
            RouteAction::Subscription => anyhow::bail!("subscription defaults have no rule target"),
            RouteAction::Direct => return Ok("DIRECT".to_owned()),
            RouteAction::Block => return Ok("REJECT".to_owned()),
            RouteAction::Target { name, provider, .. } => (name, provider),
        };
        let status = self.status(&module.action);
        if status == RouteStatus::Missing {
            return Ok("REJECT".to_owned());
        }
        if let Some(provider) = provider
            && self.members_known.contains_key(provider)
        {
            return target_selector(config, index, name, Some(provider));
        }
        if status == RouteStatus::Unavailable {
            anyhow::bail!("target list unavailable for routing module {}", module.id);
        }
        if name.contains([',', '(', ')']) || name.trim() != name {
            return target_selector(config, index, name, None);
        }
        Ok(name.clone())
    }
}

fn provider_members(provider: &Value, nodes: Option<&Value>) -> Option<Vec<String>> {
    let overrides = provider.get("override");
    if ["filter", "exclude-filter", "exclude-type"]
        .iter()
        .any(|key| provider.get(*key).is_some())
        || overrides
            .is_some_and(|options| options.get("proxy-name").is_some() || options.get("override-expr").is_some())
    {
        return None;
    }
    let prefix = overrides
        .and_then(|options| options.get("additional-prefix"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let suffix = overrides
        .and_then(|options| options.get("additional-suffix"))
        .and_then(Value::as_str)
        .unwrap_or("");
    nodes?
        .as_sequence()?
        .iter()
        .map(|node| {
            let name = node.get("name")?.as_str()?;
            Some(format!("{prefix}{name}{suffix}"))
        })
        .collect()
}

// Provider members are not global rule targets. A selector also preserves names
// containing delimiters that Mihomo's comma-separated rule syntax cannot quote.
fn target_selector(config: &mut Mapping, index: usize, name: &str, provider: Option<&str>) -> Result<String> {
    let mut alias = format!("__ABYSSE_MODULE_{index}__");
    while ["proxies", "proxy-groups"].iter().any(|key| {
        config.get(*key).and_then(Value::as_sequence).is_some_and(|entries| {
            entries
                .iter()
                .any(|entry| entry.get("name").and_then(Value::as_str) == Some(alias.as_str()))
        })
    }) || config
        .get("proxy-providers")
        .and_then(Value::as_mapping)
        .is_some_and(|p| p.contains_key(alias.as_str()))
    {
        alias.push('_');
    }
    let mut group = serde_yaml_ng::to_value(serde_json::json!({
        "name": alias, "type": "select", "hidden": true, "interval": 0, "empty-fallback": "REJECT"
    }))?;
    if let Some(provider) = provider {
        group["use"] = serde_yaml_ng::to_value([provider])?;
        // A backtick separates independent filters in Mihomo, even inside a quoted regex.
        let literal = regex::escape(name).replace('`', "\\x60");
        group["filter"] = format!("^{literal}$").into();
    } else {
        group["proxies"] = serde_yaml_ng::to_value([name])?;
    }
    config
        .entry("proxy-groups".into())
        .or_insert_with(|| Value::Sequence(vec![]))
        .as_sequence_mut()
        .context("routing modules require a proxy-groups sequence")?
        .push(group);
    Ok(alias)
}

/// Proxies that never leave through a server: direct, reject and DNS outbounds.
fn local_outbounds(config: &Mapping) -> HashSet<String> {
    config
        .get("proxies")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
        .filter(|proxy| {
            proxy
                .get("type")
                .and_then(Value::as_str)
                .is_some_and(|kind| ["direct", "reject", "dns"].iter().any(|local| kind.eq_ignore_ascii_case(local)))
        })
        .filter_map(|proxy| proxy.get("name").and_then(Value::as_str).map(str::to_owned))
        .collect()
}

/// The target of a Mihomo rule line; a logical payload is skipped by its parentheses.
fn rule_target(rule: &str) -> Option<&str> {
    let (kind, rest) = rule.split_once(',')?;
    let kind = kind.trim();
    if kind.eq_ignore_ascii_case("MATCH") {
        return rest.split(',').next().map(str::trim);
    }
    let rest = if ["AND", "OR", "NOT", "SUB-RULE"].iter().any(|logic| kind.eq_ignore_ascii_case(logic)) {
        let mut depth = 0usize;
        let mut end = None;
        for (index, char) in rest.char_indices() {
            match char {
                '(' => depth += 1,
                ')' if depth == 1 => {
                    end = Some(index);
                    break;
                }
                ')' => depth = depth.saturating_sub(1),
                _ => {}
            }
        }
        rest[end? + 1..].strip_prefix(',')?
    } else {
        rest.split_once(',')?.1
    };
    rest.split(',').next().map(str::trim)
}

/// Where module rules go: after the subscription's leading rules that keep traffic off servers,
/// so destinations it sends direct (local or Russian sites) never reach a module's server, and
/// before its first proxy rule, so a module still decides every service it names.
fn module_position(rules: &[Value], local: &HashSet<String>) -> usize {
    let off_server = |rule: &Value| {
        rule.as_str().and_then(rule_target).is_some_and(|target| {
            matches!(target, "DIRECT" | "REJECT" | "REJECT-DROP" | "PASS" | "COMPATIBLE" | "DNS") || local.contains(target)
        })
    };
    let head = rules.iter().take_while(|rule| off_server(rule)).count();
    let final_match = rules
        .last()
        .and_then(Value::as_str)
        .and_then(|rule| rule.split(',').next())
        .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("MATCH"));
    if head == rules.len() && final_match { head - 1 } else { head }
}

/// What a built-in module takes out of its categories, as the tail of an AND line.
fn exclusions(builtin: &BuiltinModule) -> String {
    builtin
        .exclude_geosites
        .iter()
        .map(|name| format!(",(NOT,((GEOSITE,{name})))"))
        .chain(
            builtin
                .exclude_domains
                .iter()
                .map(|domain| format!(",(NOT,((DOMAIN-SUFFIX,{domain})))")),
        )
        .collect()
}

/// The browser module's lines: the programs of the browser chosen for Russian sites, by path.
fn browser_rules(id: &str, browser: &str, rule: &mut impl FnMut(&str, &str, &str)) -> bool {
    if id != RU_BROWSER {
        return false;
    }
    for pattern in browsers::module_patterns(browser) {
        rule("PROCESS-PATH-WILDCARD", pattern, "");
    }
    true
}

/// `browser` is the one chosen for Russian sites in settings.
pub(super) fn apply(config: &mut Mapping, settings: &RoutingSettings, browser: &str) -> Result<RoutingInventory> {
    let mut inventory = RoutingInventory::from_config(config);
    let geodata = config.get("geodata-mode").and_then(Value::as_bool) == Some(true);
    let mut chunks = Vec::new();
    let mut needs_process = false;
    let mut needs_host = false;
    for (index, module) in settings
        .modules
        .iter()
        .enumerate()
        .filter(|(_, module)| module.is_active())
    {
        let policy = inventory.policy(config, index, module)?;
        let guard = matches!(module.action, RouteAction::Target { .. }) && policy != "REJECT";
        let mut lines = Vec::new();
        let mut rule = |kind: &str, value: &str, flags: &str| {
            lines.push(Value::from(format!("{kind},{value},{policy}{flags}")));
            if guard {
                // Mihomo skips a matching outbound without UDP support and continues at the next rule.
                lines.push(Value::from(format!("{kind},{value},REJECT{flags}")));
            }
        };
        if let Some(custom) = &module.custom {
            for domain in &custom.domains {
                rule("DOMAIN", domain, "");
            }
            for suffix in &custom.domain_suffixes {
                rule("DOMAIN-SUFFIX", suffix, "");
            }
            for process in &custom.processes {
                for name in core_process_names(process) {
                    rule("PROCESS-NAME", &name, "");
                }
            }
            needs_process |= !custom.processes.is_empty();
            needs_host |= !custom.domains.is_empty() || !custom.domain_suffixes.is_empty();
        } else {
            let builtin = BUILTINS
                .iter()
                .find(|builtin| builtin.id == module.id)
                .ok_or_else(|| anyhow!("unknown routing module {}", module.id))?;
            let excluded = exclusions(builtin);
            for geosite in builtin.geosites() {
                if excluded.is_empty() {
                    rule("GEOSITE", geosite, "");
                } else {
                    rule("AND", &format!("((GEOSITE,{geosite}){excluded})"), "");
                }
                needs_host = true;
            }
            for domain in builtin.domains {
                rule("DOMAIN-SUFFIX", domain, "");
                needs_host = true;
            }
            let processes = builtin.processes.current();
            for process in processes {
                for name in core_process_names(process) {
                    let foreign = builtin
                        .process_exclusions
                        .iter()
                        .find(|(shared, _)| shared.eq_ignore_ascii_case(&name));
                    match foreign {
                        Some((_, path)) => rule(
                            "AND",
                            &format!("((PROCESS-NAME,{name}),(NOT,((PROCESS-PATH-WILDCARD,{path}))))"),
                            "",
                        ),
                        None => rule("PROCESS-NAME", &name, ""),
                    }
                }
            }
            needs_process |= !processes.is_empty() | browser_rules(builtin.id, browser, &mut rule);
            if !builtin.ip_cidrs.is_empty() {
                if geodata {
                    rule("GEOIP", builtin.id, ",no-resolve");
                } else {
                    for cidr in builtin.ip_cidrs {
                        rule(
                            if cidr.contains(':') { "IP-CIDR6" } else { "IP-CIDR" },
                            cidr,
                            ",no-resolve",
                        );
                    }
                }
            }
        }
        chunks.push((module, lines));
    }
    let local = local_outbounds(config);
    let subscription: Vec<String> = config
        .get("rules")
        .and_then(Value::as_sequence)
        .into_iter()
        .flatten()
        .map(|rule| rule.as_str().unwrap_or_default().to_owned())
        .collect();
    let auto = config
        .get("rules")
        .and_then(Value::as_sequence)
        .map_or(0, |rules| module_position(rules, &local));
    if !chunks.is_empty() {
        let mut slots = vec![Vec::new(); subscription.len() + 1];
        for (module, lines) in chunks {
            let (before, lost) = match &module.pin {
                None => (auto, false),
                Some(RulePin::Top) => (0, false),
                // A pin outlives a subscription update while its rule is still there.
                Some(RulePin::After { rule }) => subscription
                    .iter()
                    .position(|line| line.trim() == rule.trim())
                    .map_or((auto, true), |index| (index + 1, false)),
            };
            inventory.placements.push(ModulePlacement {
                id: module.id.clone(),
                before: u32::try_from(before).context("too many subscription rules")?,
                pinned: module.pin.is_some(),
                lost,
            });
            slots[before].extend(lines);
        }
        let rules = config
            .entry("rules".into())
            .or_insert_with(|| Value::Sequence(vec![]))
            .as_sequence_mut()
            .context("routing modules require a rules sequence")?;
        let original = std::mem::take(rules);
        for (slot, rule) in slots.iter_mut().zip(original.into_iter().map(Some).chain([None])) {
            rules.append(slot);
            rules.extend(rule);
        }
    }
    inventory.auto_index = u32::try_from(auto).context("too many subscription rules")?;
    inventory.rules = subscription;
    if needs_process
        && config
            .get("find-process-mode")
            .and_then(Value::as_str)
            .is_some_and(|mode| mode.eq_ignore_ascii_case("off"))
    {
        config.insert("find-process-mode".into(), "strict".into());
    }
    if needs_host {
        ensure_sniffer(config)?;
    }
    Ok(inventory)
}

/// Reads the site name of a connection made to a bare address, for rule matching only.
///
/// Mihomo holds a sniffed connection for up to a second until the client speaks, so the block
/// stays on the web's own port and off the local network, and leaves alone a destination whose
/// name the DNS mapping already gave. Without `override-destination: false` the core would
/// redial by the sniffed name.
const NAME_SNIFFER: &str = "
enable: true
parse-pure-ip: true
force-dns-mapping: false
override-destination: false
sniff:
  TLS: {ports: [443]}
  QUIC: {ports: [443]}
skip-dst-address:
  [10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3, 'fc00::/7', 'fe80::/10', 'ff00::/8']
";

/// An app that resolves names itself (DNS over HTTPS, a built-in resolver) hands the core only an
/// address, so a domain rule sees no name unless the first packet is sniffed for one. A sniffer
/// section the profile wrote, switched on or off, is the profile's own choice.
fn ensure_sniffer(config: &mut Mapping) -> Result<()> {
    match config.get("sniffer") {
        None | Some(Value::Null) => {}
        Some(Value::Mapping(section)) if section.is_empty() => {}
        Some(_) => return Ok(()),
    }
    let sniffer: Value = serde_yaml_ng::from_str(NAME_SNIFFER).context("built-in sniffer block")?;
    config.insert("sniffer".into(), sniffer);
    Ok(())
}

#[cfg(test)]
#[allow(clippy::expect_used, reason = "fixture assertions")]
mod routing_modules_tests {
    use super::*;

    fn select(settings: &mut RoutingSettings, id: &str, action: RouteAction) {
        settings
            .modules
            .iter_mut()
            .find(|m| m.id == id)
            .expect("catalog module")
            .action = action;
    }

    /// The defaults without the modules that start on for everyone, so a test sees only its own.
    fn defaults() -> RoutingSettings {
        let mut settings = RoutingSettings::default();
        select(&mut settings, RU_BROWSER, RouteAction::Subscription);
        select(&mut settings, "yandex-telemetry", RouteAction::Subscription);
        settings
    }

    #[test]
    fn the_russian_browser_leads_by_path_and_yandex_telemetry_is_blocked_above_the_subscription() -> Result<()> {
        let mut config: Mapping = serde_yaml_ng::from_str(
            "proxies: [{name: LV, type: vless}]\nrules: ['GEOSITE,category-ru,DIRECT', 'MATCH,LV']",
        )?;
        apply(&mut config, &RoutingSettings::default(), "chrome")?;
        let rules: Vec<&str> = config["rules"]
            .as_sequence()
            .context("rules")?
            .iter()
            .filter_map(Value::as_str)
            .collect();
        let own = rules
            .iter()
            .position(|rule| *rule == "GEOSITE,category-ru,DIRECT")
            .context("subscription rule")?;
        // The subscription sends Russian sites direct first; telemetry is blocked before that.
        assert_eq!(rules[0], "DOMAIN-SUFFIX,mc.yandex.ru,REJECT");
        assert!(
            rules[..own]
                .iter()
                .all(|rule| rule.starts_with("DOMAIN-SUFFIX,") && rule.ends_with(",REJECT"))
        );
        // The chosen browser and Yandex Browser lead the modules, by path.
        let browser: Vec<String> = browsers::module_patterns("chrome")
            .iter()
            .map(|pattern| format!("PROCESS-PATH-WILDCARD,{pattern},DIRECT"))
            .collect();
        assert_eq!(browser.len(), 2);
        assert_eq!(rules[own + 1..own + 1 + browser.len()], browser);
        assert_eq!(rules.last(), Some(&"MATCH,LV"));
        Ok(())
    }

    #[test]
    fn punctuation_in_targets_remains_literal_in_rules_and_provider_filters() -> Result<()> {
        let name = "DE, 1.(a)+|`🇩🇪";
        let mut config = serde_yaml_ng::to_value(serde_json::json!({
            "proxies": [{"name": name}],
            "proxy-providers": {"main": {"type": "inline", "payload": [{"name": name}]}},
            "rules": ["MATCH,DIRECT"]
        }))?
        .as_mapping()
        .expect("config")
        .clone();
        let mut settings = defaults();
        for (id, provider) in [("youtube", None), ("claude", Some("main".to_owned()))] {
            select(
                &mut settings,
                id,
                RouteAction::Target {
                    name: name.to_owned(),
                    target_kind: TargetKind::Node,
                    provider,
                },
            );
        }
        apply(&mut config, &settings, browsers::DEFAULT_BROWSER)?;
        let groups = config["proxy-groups"].as_sequence().expect("selectors");
        let plain = groups
            .iter()
            .find(|group| group.get("proxies").is_some())
            .expect("direct selector");
        assert_eq!(plain["proxies"][0].as_str(), Some(name));
        let scoped = groups
            .iter()
            .find(|group| group.get("use").is_some())
            .expect("provider selector");
        assert_eq!(scoped["use"][0].as_str(), Some("main"));
        assert_eq!(scoped["empty-fallback"].as_str(), Some("REJECT"));
        let filter = scoped["filter"].as_str().expect("filter");
        assert!(!filter.contains('`'));
        let regex = regex::Regex::new(filter)?;
        assert!(regex.is_match(name));
        assert!(!regex.is_match("DE, 1zzaa|🇩🇪"));
        let rules = config["rules"].as_sequence().expect("rules");
        for (tag, group) in [("youtube", plain), ("anthropic", scoped)] {
            let rule = format!("GEOSITE,{tag},{}", group["name"].as_str().expect("selector name"));
            assert!(rules.contains(&Value::from(rule)));
        }
        Ok(())
    }

    #[test]
    fn modules_follow_the_leading_off_server_rules_and_precede_every_proxy_rule() -> Result<()> {
        assert_eq!(rule_target("OR,((RULE-SET,geosite-ru),(RULE-SET,geoip-ru)),DIRECT"), Some("DIRECT"));
        assert_eq!(rule_target("AND,((DOMAIN,a.test),(NOT,((DST-PORT,53)))),LV"), Some("LV"));
        assert_eq!(rule_target("RULE-SET,geoip-private,DIRECT,no-resolve"), Some("DIRECT"));
        assert_eq!(rule_target("MATCH,LV"), Some("LV"));
        let mut settings = defaults();
        select(&mut settings, "telegram", RouteAction::Block);
        select(&mut settings, "russia", RouteAction::Subscription);
        select(&mut settings, "russia-apps", RouteAction::Subscription);
        let assemble = |rules: &[&str]| -> Result<Vec<String>> {
            let mut config = serde_yaml_ng::to_value(serde_json::json!({
                "proxies": [{"name": "DNS-OUT", "type": "dns"}, {"name": "LV", "type": "vless"}],
                "rules": rules
            }))?
            .as_mapping()
            .context("config")?
            .clone();
            apply(&mut config, &settings, browsers::DEFAULT_BROWSER)?;
            Ok(config["rules"]
                .as_sequence()
                .context("rules")?
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect())
        };
        let split = |rules: &[String], subscription: &[&str]| {
            let start = rules.iter().position(|rule| !subscription.contains(&rule.as_str()));
            let end = rules.iter().rposition(|rule| !subscription.contains(&rule.as_str()));
            (start.expect("module rules"), end.expect("module rules") + 1)
        };

        let subscription = [
            "DST-PORT,53,DNS-OUT",
            "RULE-SET,geoip-private,DIRECT,no-resolve",
            "RULE-SET,oisd,REJECT",
            "OR,((RULE-SET,geosite-ru),(RULE-SET,geoip-ru)),DIRECT",
            "RULE-SET,rkn-blocked,LV",
            "RULE-SET,games-direct,DIRECT",
            "MATCH,DIRECT",
        ];
        let rules = assemble(&subscription)?;
        let (start, end) = split(&rules, &subscription);
        assert_eq!(rules[..start], subscription[..4]);
        assert_eq!(rules[end..], subscription[4..]);
        assert!(rules[start..end].iter().all(|rule| rule.ends_with(",REJECT") || rule.ends_with(",REJECT,no-resolve")));

        let only_direct = ["RULE-SET,geosite-ru,DIRECT", "MATCH,DIRECT"];
        let rules = assemble(&only_direct)?;
        let (start, end) = split(&rules, &only_direct);
        assert_eq!((start, &rules[end..]), (1, &["MATCH,DIRECT".to_owned()][..]));

        let proxy_first = ["DOMAIN,a.test,LV", "MATCH,DIRECT"];
        assert_eq!(split(&assemble(&proxy_first)?, &proxy_first).0, 0);
        Ok(())
    }

    #[test]
    fn a_pinned_module_stands_after_its_rule_until_that_rule_leaves_the_subscription() -> Result<()> {
        let subscription = [
            "RULE-SET,geosite-ru,DIRECT",
            "PROCESS-NAME-WILDCARD,*teamspeak*,DIRECT",
            "RULE-SET,rkn-blocked,LV",
            "MATCH,DIRECT",
        ];
        let run = |pin: Option<RulePin>| -> Result<(Vec<String>, RoutingInventory)> {
            let mut settings = defaults();
            select(&mut settings, "telegram", RouteAction::Block);
            let telegram = settings.modules.iter_mut().find(|m| m.id == "telegram").context("telegram")?;
            telegram.pin = pin;
            let mut config = serde_yaml_ng::to_value(serde_json::json!({
                "proxies": [{"name": "LV", "type": "vless"}],
                "rules": subscription
            }))?
            .as_mapping()
            .context("config")?
            .clone();
            let inventory = apply(&mut config, &settings, browsers::DEFAULT_BROWSER)?;
            let rules = config["rules"].as_sequence().context("rules")?;
            Ok((rules.iter().filter_map(Value::as_str).map(str::to_owned).collect(), inventory))
        };
        let first_module = |rules: &[String]| rules.iter().position(|rule| rule.starts_with("GEOSITE,telegram"));

        let (rules, inventory) = run(None)?;
        assert_eq!(inventory.rules, subscription);
        assert_eq!(inventory.auto_index, 2);
        assert_eq!(first_module(&rules), Some(2));
        assert!(!inventory.placements[0].pinned);

        let (rules, inventory) = run(Some(RulePin::After {
            rule: "RULE-SET,geosite-ru,DIRECT".into(),
        }))?;
        assert_eq!(first_module(&rules), Some(1));
        assert_eq!(rules[0], subscription[0]);
        assert_eq!(rules.last().map(String::as_str), Some("MATCH,DIRECT"));
        let placement = &inventory.placements[0];
        assert_eq!((placement.before, placement.pinned, placement.lost), (1, true, false));

        assert_eq!(first_module(&run(Some(RulePin::Top))?.0), Some(0));

        let (rules, inventory) = run(Some(RulePin::After {
            rule: "RULE-SET,gone,DIRECT".into(),
        }))?;
        assert_eq!(first_module(&rules), Some(2));
        let placement = &inventory.placements[0];
        assert_eq!((placement.before, placement.pinned, placement.lost), (2, true, true));
        Ok(())
    }

    #[test]
    fn russian_sites_go_direct_once_on_except_blocked_russian_media() -> Result<()> {
        let mut settings = defaults();
        select(&mut settings, "russia", RouteAction::Direct);
        select(&mut settings, "russia-apps", RouteAction::Subscription);
        let mut config: Mapping = serde_yaml_ng::from_str("rules: ['MATCH,LV']")?;
        apply(&mut config, &settings, browsers::DEFAULT_BROWSER)?;
        let rules: Vec<&str> = config["rules"]
            .as_sequence()
            .context("rules")?
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert_eq!(
            rules,
            [
                "AND,((GEOSITE,category-ru),(NOT,((GEOSITE,category-media-ru-blocked)))),DIRECT",
                "AND,((GEOSITE,tld-ru),(NOT,((GEOSITE,category-media-ru-blocked)))),DIRECT",
                "MATCH,LV",
            ]
        );
        Ok(())
    }

    #[test]
    fn google_takes_its_category_without_what_other_cards_route() -> Result<()> {
        let mut settings = defaults();
        select(&mut settings, "google", RouteAction::Direct);
        select(&mut settings, "gmail", RouteAction::Block);
        select(&mut settings, "russia-apps", RouteAction::Subscription);
        let mut config: Mapping = serde_yaml_ng::from_str("rules: ['MATCH,LV']")?;
        apply(&mut config, &settings, browsers::DEFAULT_BROWSER)?;
        let rules: Vec<&str> = config["rules"]
            .as_sequence()
            .context("rules")?
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert_eq!(
            rules,
            [
                "AND,((GEOSITE,google),(NOT,((GEOSITE,youtube))),(NOT,((GEOSITE,google-gemini))),\
                 (NOT,((GEOSITE,discord))),(NOT,((DOMAIN-SUFFIX,gmail.com))),(NOT,((DOMAIN-SUFFIX,googlemail.com))),\
                 (NOT,((DOMAIN-SUFFIX,mail.google.com))),(NOT,((DOMAIN-SUFFIX,inbox.google.com))),\
                 (NOT,((DOMAIN-SUFFIX,mail-attachment.googleusercontent.com)))),DIRECT",
                "DOMAIN-SUFFIX,gmail.com,REJECT",
                "DOMAIN-SUFFIX,googlemail.com,REJECT",
                "DOMAIN-SUFFIX,mail.google.com,REJECT",
                "DOMAIN-SUFFIX,inbox.google.com,REJECT",
                "DOMAIN-SUFFIX,mail-attachment.googleusercontent.com,REJECT",
                "MATCH,LV",
            ]
        );
        Ok(())
    }

    #[test]
    fn russian_apps_go_direct_by_name_except_a_namesake_elsewhere() -> Result<()> {
        let mut settings = defaults();
        select(&mut settings, "russia", RouteAction::Subscription);
        let mut config: Mapping = serde_yaml_ng::from_str("rules: ['MATCH,LV']")?;
        apply(&mut config, &settings, browsers::DEFAULT_BROWSER)?;
        let rules: Vec<&str> = config["rules"]
            .as_sequence()
            .context("rules")?
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(!rules.iter().any(|rule| rule.contains("GEOSITE")), "{rules:?}");
        if cfg!(target_os = "macos") {
            assert!(rules.contains(&"PROCESS-NAME,VK Calls,DIRECT"), "{rules:?}");
        } else {
            assert!(rules.contains(&"PROCESS-NAME,vkcalls.exe,DIRECT"), "{rules:?}");
            assert!(
                rules.contains(&"AND,((PROCESS-NAME,MAX.exe),(NOT,((PROCESS-PATH-WILDCARD,*cycling '74*)))),DIRECT"),
                "{rules:?}"
            );
        }
        Ok(())
    }

    // A `dns` outbound only answers names; it carries no traffic of a service.
    #[test]
    fn a_dns_outbound_is_not_a_server_to_route_through() -> Result<()> {
        let config: Mapping = serde_yaml_ng::from_str(
            "proxies: [{name: Steal, type: vless}, {name: DNS-OUT, type: dns}]\nproxy-groups: [{name: VPN, type: select}]\n",
        )?;
        let names: Vec<_> = RoutingInventory::from_config(&config)
            .targets
            .into_iter()
            .map(|target| target.name)
            .collect();
        assert_eq!(names, ["Steal", "VPN"]);
        Ok(())
    }

    #[test]
    fn telegram_uses_the_ip_database_format_of_the_profile() -> Result<()> {
        let mut settings = defaults();
        select(&mut settings, "telegram", RouteAction::Block);
        for dat in [false, true] {
            let mut config = Mapping::from_iter([(Value::from("geodata-mode"), Value::from(dat))]);
            apply(&mut config, &settings, browsers::DEFAULT_BROWSER)?;
            let rules = config["rules"].as_sequence().expect("rules");
            assert_eq!(rules.contains(&Value::from("GEOIP,telegram,REJECT,no-resolve")), dat);
            let networks: Vec<_> = rules
                .iter()
                .filter_map(Value::as_str)
                .filter(|r| r.starts_with("IP-CIDR"))
                .collect();
            assert_eq!(networks.len(), if dat { 0 } else { 12 });
            assert!(networks.iter().all(|rule| rule.ends_with(",REJECT,no-resolve")));
        }
        Ok(())
    }

    #[test]
    fn a_module_s_own_sites_take_its_route_beside_its_category() -> Result<()> {
        let mut settings = defaults();
        select(&mut settings, "minecraft", RouteAction::Block);
        let mut config = Mapping::new();
        apply(&mut config, &settings, browsers::DEFAULT_BROWSER)?;
        let rules = config["rules"].as_sequence().expect("rules");
        for rule in [
            "GEOSITE,mojang,REJECT",
            "DOMAIN-SUFFIX,auth.xboxlive.com,REJECT",
            "DOMAIN-SUFFIX,20ca2.playfabapi.com,REJECT",
        ] {
            assert!(rules.contains(&Value::from(rule)), "{rule} in {rules:?}");
        }
        assert_eq!(config["sniffer"]["enable"].as_bool(), Some(true));
        Ok(())
    }

    #[test]
    fn local_provider_files_can_be_listed_offline_without_reusing_http_caches() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let config: Mapping = serde_yaml_ng::from_str(
            "proxy-providers:\n  local: {type: file, path: p.yaml, override: {additional-prefix: 'vpn '}}\n  remote: {type: http, path: p.yaml, url: 'https://remote.invalid/list'}",
        )?;
        std::fs::write(temp.path().join("p.yaml"), "proxies: [{name: Paris, type: socks5}]")?;
        let providers = config["proxy-providers"].as_mapping().expect("providers");
        let mut inventory = RoutingInventory::from_config(&config);
        inventory.note_file_members(providers, temp.path());
        let target = |provider: &str, name: &str| RouteAction::Target {
            name: name.to_owned(),
            target_kind: TargetKind::Node,
            provider: Some(provider.to_owned()),
        };
        assert_eq!(inventory.status(&target("local", "vpn Paris")), RouteStatus::Ready);
        assert_eq!(inventory.status(&target("local", "Paris")), RouteStatus::Missing);
        assert_eq!(inventory.status(&target("remote", "Paris")), RouteStatus::Unavailable);
        Ok(())
    }

    #[test]
    fn domain_modules_turn_on_a_sniffer_that_only_names_destinations() -> Result<()> {
        let mut settings = defaults();
        select(&mut settings, "youtube", RouteAction::Direct);
        let sniffer_of = |profile: &str, settings: &RoutingSettings| -> Result<Option<Value>> {
            let mut config: Mapping = serde_yaml_ng::from_str(profile)?;
            apply(&mut config, settings, browsers::DEFAULT_BROWSER)?;
            Ok(config.get("sniffer").cloned())
        };

        for missing in ["rules: [MATCH,DIRECT]", "sniffer:", "sniffer: {}"] {
            let added = sniffer_of(missing, &settings)?.expect("sniffer");
            assert_eq!(added["enable"].as_bool(), Some(true), "{missing}");
            assert_eq!(added["parse-pure-ip"].as_bool(), Some(true));
            assert_eq!(added["override-destination"].as_bool(), Some(false));
            assert_eq!(added["force-dns-mapping"].as_bool(), Some(false));
            // The core holds a sniffed connection until the client speaks: port 443 only.
            assert_eq!(
                added["sniff"],
                serde_yaml_ng::from_str::<Value>("{TLS: {ports: [443]}, QUIC: {ports: [443]}}")?
            );
            let skipped = added["skip-dst-address"].as_sequence().expect("skipped networks");
            for network in ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fe80::/10"] {
                assert!(skipped.contains(&Value::from(network)), "{network} is sniffed");
            }
        }

        // A section the profile wrote, on or off, is left as written.
        for own in [
            "sniffer: {enable: false}",
            "sniffer: {enable: false, override-destination: true, sniff: {TLS: {ports: [8443]}}}",
            "sniffer: {enable: true, parse-pure-ip: false}",
        ] {
            assert_eq!(
                sniffer_of(own, &settings)?,
                serde_yaml_ng::from_str::<Mapping>(own)?.get("sniffer").cloned(),
                "{own}"
            );
        }

        // Only rules that match by name need one.
        let mut quiet = defaults();
        select(&mut quiet, "russia", RouteAction::Subscription);
        assert_eq!(sniffer_of("rules: []", &quiet)?, None);
        let mut by_program = quiet.clone();
        by_program.modules.push(RoutingModule {
            id: "custom-app".into(),
            action: RouteAction::Direct,
            pin: None,
            custom: Some(crate::config::routing_modules::CustomModule {
                name: "App".into(),
                enabled: true,
                domains: vec![],
                domain_suffixes: vec![],
                processes: vec!["App.exe".into()],
            }),
        });
        assert_eq!(sniffer_of("rules: []", &by_program)?, None);
        Ok(())
    }
}
