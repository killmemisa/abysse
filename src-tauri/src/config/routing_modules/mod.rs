pub(crate) mod browsers;
pub(crate) mod catalog;
pub(crate) mod reroute;
mod store;

use std::collections::HashSet;

use anyhow::{Context as _, Result, ensure};
use reqwest_dav::re_exports::url::Host;
use serde::{Deserialize, Serialize};

pub(super) use store::settings_filename;
pub(crate) use store::{inherit_settings, keep_former_default, load_settings, save_settings, settings_path};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum TargetKind {
    Node,
    Group,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum RouteAction {
    #[default]
    Subscription,
    Direct,
    Block,
    Target {
        name: String,
        #[serde(rename = "targetKind")]
        target_kind: TargetKind,
        provider: Option<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomModule {
    pub name: String,
    pub enabled: bool,
    pub domains: Vec<String>,
    pub domain_suffixes: Vec<String>,
    pub processes: Vec<String>,
}

/// A module's place among the subscription rules chosen in the order view.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum RulePin {
    Top,
    After { rule: String },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutingModule {
    pub id: String,
    pub action: RouteAction,
    pub custom: Option<CustomModule>,
    /// Without a pin the module keeps the usual place, before the first proxy rule.
    pub pin: Option<RulePin>,
}

impl RoutingModule {
    pub fn is_active(&self) -> bool {
        !matches!(self.action, RouteAction::Subscription) && self.custom.as_ref().is_none_or(|module| module.enabled)
    }

    /// An active route other than a switchable built-in's switched-on one where the catalog puts
    /// it. Losing that route only stops keeping some traffic off the server or blocked; it never
    /// sends traffic somewhere unexpected.
    pub fn is_user_route(&self) -> bool {
        self.is_active()
            && !(self.custom.is_none()
                && catalog::BUILTINS.iter().any(|builtin| {
                    builtin.id == self.id
                        && builtin.switchable
                        && self.action == builtin.on_action()
                        && self.pin == builtin.default_route().1
                }))
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RoutingSettings {
    pub revision: u32,
    pub modules: Vec<RoutingModule>,
}

fn builtin_default(builtin: &catalog::BuiltinModule) -> RoutingModule {
    let (action, pin) = builtin.default_route();
    RoutingModule {
        id: builtin.id.to_owned(),
        action,
        custom: None,
        pin,
    }
}

impl Default for RoutingSettings {
    fn default() -> Self {
        let mut settings = Self {
            revision: 0,
            modules: Vec::new(),
        };
        settings.add_missing_builtins();
        settings
    }
}

impl RoutingSettings {
    /// A built-in module added in a later version joins an older file with its default route,
    /// where its catalog placement puts it.
    pub fn add_missing_builtins(&mut self) {
        let mut first = 0;
        for (index, builtin) in catalog::BUILTINS.iter().enumerate() {
            if self.modules.iter().any(|module| module.id == builtin.id) {
                continue;
            }
            match builtin.placement {
                catalog::Placement::First => {
                    self.modules.insert(first, builtin_default(builtin));
                    first += 1;
                }
                catalog::Placement::InOrder => {
                    let after = catalog::BUILTINS[..index]
                        .iter()
                        .rev()
                        .find_map(|previous| self.modules.iter().position(|module| module.id == previous.id))
                        .map_or(self.modules.len(), |at| at + 1);
                    self.modules.insert(after, builtin_default(builtin));
                }
                catalog::Placement::Last | catalog::Placement::Top => self.modules.push(builtin_default(builtin)),
            }
        }
    }

    pub fn next_revision(&self, mut proposed: Self) -> Result<Self> {
        ensure!(
            proposed.revision == self.revision,
            "Routing settings changed since they were opened. Reload this profile before saving."
        );
        proposed.normalize_domains()?;
        proposed.validate()?;
        proposed.revision = self
            .revision
            .checked_add(1)
            .context("Routing settings revision overflow")?;
        Ok(proposed)
    }

    pub fn validate(&self) -> Result<()> {
        let mut seen = HashSet::new();
        for module in &self.modules {
            ensure!(
                seen.insert(module.id.as_str()),
                "Duplicate routing module ID: {}",
                module.id
            );
            validate_module(module).with_context(|| format!("Module {}", module.id))?;
        }
        for builtin in catalog::BUILTINS {
            ensure!(seen.contains(builtin.id), "Missing built-in module: {}", builtin.id);
        }
        Ok(())
    }

    fn normalize_domains(&mut self) -> Result<()> {
        for module in &mut self.modules {
            if let Some(custom) = &mut module.custom {
                for domain in custom.domains.iter_mut().chain(&mut custom.domain_suffixes) {
                    *domain = canonical_domain(domain)
                        .with_context(|| format!("Module {}: invalid domain {domain:?}", module.id))?;
                }
            }
        }
        Ok(())
    }
}

pub fn is_valid_target_name(name: &str) -> bool {
    !name.trim().is_empty() && !name.chars().any(char::is_control)
}

/// The spellings of a module's process name the core may report on this platform: Windows gives
/// the file name with its extension, macOS the executable's name without one. A name written for
/// either platform (or with an app bundle's ".app") keeps matching on both.
pub fn core_process_names(name: &str) -> Vec<String> {
    process_spellings(name, cfg!(windows))
}

fn process_spellings(name: &str, windows: bool) -> Vec<String> {
    let split = [".exe", ".app"].iter().find_map(|extension| {
        let cut = name.len().checked_sub(extension.len())?;
        let (base, tail) = (name.get(..cut)?, name.get(cut..)?);
        tail.eq_ignore_ascii_case(extension).then_some(base)
    });
    let base = match split {
        Some("") => return vec![name.to_owned()],
        Some(base) => base,
        None => name,
    };
    let other = if windows { format!("{base}.exe") } else { base.to_owned() };
    let mut names = vec![name.to_owned()];
    if !other.eq_ignore_ascii_case(name) {
        names.push(other);
    }
    names
}

fn validate_module(module: &RoutingModule) -> Result<()> {
    if let Some(RulePin::After { rule }) = &module.pin {
        ensure!(
            !rule.trim().is_empty() && rule.len() <= 4096 && !rule.chars().any(char::is_control),
            "Invalid pinned rule"
        );
    }
    if let RouteAction::Target {
        name,
        target_kind,
        provider,
    } = &module.action
    {
        ensure!(is_valid_target_name(name), "The target must have a valid name");
        ensure!(
            provider.is_none() || *target_kind == TargetKind::Node,
            "A provider target must be a node"
        );
        ensure!(
            provider.as_deref().is_none_or(is_valid_target_name),
            "Invalid provider name"
        );
    }
    if catalog::BUILTINS.iter().any(|builtin| builtin.id == module.id) {
        ensure!(module.custom.is_none(), "A built-in module cannot be redefined");
        return Ok(());
    }
    let custom = module.custom.as_ref().context("Unknown built-in module")?;
    let id = module
        .id
        .strip_prefix("custom-")
        .context("Custom module IDs must start with custom-")?;
    ensure!(
        !id.is_empty()
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
        "Invalid custom module ID"
    );
    ensure!(is_valid_target_name(&custom.name), "A custom module needs a name");
    ensure!(
        !(custom.domains.is_empty() && custom.domain_suffixes.is_empty() && custom.processes.is_empty()),
        "Add at least one domain, domain suffix or process"
    );
    for domain in custom.domains.iter().chain(&custom.domain_suffixes) {
        canonical_domain(domain).with_context(|| format!("Invalid domain {domain:?}"))?;
    }
    for process in &custom.processes {
        ensure!(
            !process.trim().is_empty()
                && process.trim() == process
                && !process.ends_with('.')
                && !process.contains([',', '/', '\\', ':', '<', '>', '"', '|', '?', '*'])
                && !process.chars().any(char::is_control),
            "Expected a literal process filename, got {process:?}"
        );
    }
    Ok(())
}

fn canonical_domain(value: &str) -> Result<String> {
    let trimmed = value.trim();
    let host = trimmed.strip_suffix('.').unwrap_or(trimmed);
    ensure!(
        !host.is_empty()
            && host
                .bytes()
                .all(|c| !c.is_ascii() || c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.')),
        "Expected a domain name without a URL, wildcard or port"
    );
    let Host::Domain(domain) = Host::parse(host)? else {
        anyhow::bail!("Expected a domain name, got an IP address");
    };
    ensure!(
        domain.len() <= 253
            && domain.split('.').all(|label| !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))),
        "Invalid domain labels"
    );
    Ok(domain)
}

#[cfg(test)]
mod tests {
    use super::process_spellings;

    #[test]
    fn a_process_written_for_either_platform_matches_on_both() {
        let cases = [
            ("Telegram.exe", vec!["Telegram.exe"], vec!["Telegram.exe", "Telegram"]),
            ("Telegram", vec!["Telegram", "Telegram.exe"], vec!["Telegram"]),
            ("WhatsApp.Root.EXE", vec!["WhatsApp.Root.EXE"], vec!["WhatsApp.Root.EXE", "WhatsApp.Root"]),
            ("Discord Helper (Renderer)", vec!["Discord Helper (Renderer)", "Discord Helper (Renderer).exe"], vec!["Discord Helper (Renderer)"]),
            ("Telegram.app", vec!["Telegram.app", "Telegram.exe"], vec!["Telegram.app", "Telegram"]),
            (".exe", vec![".exe"], vec![".exe"]),
            ("Игра.exe", vec!["Игра.exe"], vec!["Игра.exe", "Игра"]),
        ];
        for (name, windows, macos) in cases {
            assert_eq!(process_spellings(name, true), windows, "{name} on Windows");
            assert_eq!(process_spellings(name, false), macos, "{name} on macOS");
        }
    }
}
