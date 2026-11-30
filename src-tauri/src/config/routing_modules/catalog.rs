use serde::{Serialize, Serializer};
use specta::Type;

use super::{RouteAction, RulePin};

/// The module that sends the browser chosen in settings past the VPN; its programs are not fixed.
pub const RU_BROWSER: &str = "ru-browser";

/// Where a built-in module stands among the others when it joins a settings file.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Placement {
    /// After the modules already there.
    Last,
    /// Right after the module the catalog puts before it, where a new installation has it.
    InOrder,
    /// Before the other modules, so its rules decide first among theirs.
    First,
    /// Pinned above the subscription's own rules.
    Top,
}

/// The process names the core reports for a module's apps. Windows gives the file name with its
/// extension; macOS gives the executable's name, and an Electron app there talks to the network
/// from its "… Helper" process. Only this platform's list is sent and turned into rules.
#[derive(Clone, Copy, Debug)]
pub struct Processes {
    pub windows: &'static [&'static str],
    pub macos: &'static [&'static str],
}

impl Processes {
    pub const fn current(self) -> &'static [&'static str] {
        if cfg!(target_os = "macos") { self.macos } else { self.windows }
    }
}

impl Serialize for Processes {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.current().serialize(serializer)
    }
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BuiltinModule {
    pub id: &'static str,
    pub name: &'static str,
    /// Empty for a module of programs only.
    pub geosite: &'static str,
    #[specta(type = Vec<String>)]
    pub processes: Processes,
    pub ip_cidrs: &'static [&'static str],
    /// Further site categories under the same route.
    pub extra_geosites: &'static [&'static str],
    /// Sites the module needs that no category holds apart from unrelated ones; each also
    /// covers the hosts under it.
    pub domains: &'static [&'static str],
    /// Categories taken out of every category of the module, such as blocked Russian media, or
    /// those other cards route on their own.
    pub exclude_geosites: &'static [&'static str],
    /// Sites taken out of every category of the module; each also covers the hosts under it.
    pub exclude_domains: &'static [&'static str],
    /// A process name another program shares, with a path pattern of that program to leave out.
    pub process_exclusions: &'static [(&'static str, &'static str)],
    /// The card has an on/off switch: on sends the traffic direct (or blocks it, see `blocking`),
    /// off leaves it to the subscription's rules.
    pub switchable: bool,
    /// A switchable module that starts on.
    pub direct_by_default: bool,
    /// The switch blocks instead of sending direct.
    pub blocking: bool,
    /// Shown on the «For Russia» shelf, apart from the other services.
    pub for_russia: bool,
    #[serde(skip)]
    pub placement: Placement,
}

impl BuiltinModule {
    const fn new(
        id: &'static str,
        name: &'static str,
        geosite: &'static str,
        windows: &'static [&'static str],
        macos: &'static [&'static str],
    ) -> Self {
        Self {
            id,
            name,
            geosite,
            processes: Processes { windows, macos },
            ip_cidrs: &[],
            extra_geosites: &[],
            domains: &[],
            exclude_geosites: &[],
            exclude_domains: &[],
            process_exclusions: &[],
            switchable: false,
            direct_by_default: false,
            blocking: false,
            for_russia: false,
            placement: Placement::Last,
        }
    }

    /// What the module's switch turns on.
    pub const fn on_action(&self) -> RouteAction {
        if self.blocking {
            RouteAction::Block
        } else {
            RouteAction::Direct
        }
    }

    /// The route and pin of a module nobody has set.
    pub fn default_route(&self) -> (RouteAction, Option<RulePin>) {
        let action = if self.direct_by_default {
            self.on_action()
        } else {
            RouteAction::Subscription
        };
        (action, (self.placement == Placement::Top).then_some(RulePin::Top))
    }

    pub fn geosites(&self) -> impl Iterator<Item = &'static str> {
        std::iter::once(self.geosite)
            .chain(self.extra_geosites.iter().copied())
            .filter(|name| !name.is_empty())
    }
}

// The telegram entry in the bundled geoip.dat (391b522361c52804e486a98b53d97f3d9c1d3e4e4217bb34954774a0b456b9fd).
// Country-only MMDB mode cannot resolve that entry.
const TELEGRAM_NETWORKS: &[&str] = &[
    "91.105.192.0/23",
    "91.108.4.0/22",
    "91.108.8.0/21",
    "91.108.16.0/21",
    "91.108.56.0/22",
    "95.161.64.0/20",
    "149.154.160.0/20",
    "185.76.151.0/24",
    "2001:67c:4e8::/48",
    "2001:b28:f23c::/47",
    "2001:b28:f23f::/48",
    "2a0a:f280::/32",
];

const ADOBE_PROCESSES: &[&str] = &[
    "Creative Cloud.exe",
    "Photoshop.exe",
    "PhotoshopElementsEditor.exe",
    "Illustrator.exe",
    "Acrobat.exe",
    "AcroRd32.exe",
    "AcroCEF.exe",
    "RdrCEF.exe",
    "AcroDist.exe",
    "InDesign.exe",
    "InDesign (Beta).exe",
    "InCopy.exe",
    "Lightroom.exe",
    "LightroomCC.exe",
    "Adobe Premiere Pro.exe",
    "Adobe Premiere Pro (Beta).exe",
    "PProHeadless.exe",
    "Adobe Premiere Rush.exe",
    "PremiereElementsEditor.exe",
    "Adobe Prelude.exe",
    "AfterFX.exe",
    "aerender.exe",
    "Adobe Audition.exe",
    "Adobe Media Encoder.exe",
    "Adobe Media Encoder (Beta).exe",
    "amecommand.exe",
    "AMEWebService.exe",
    "AMEWinService.exe",
    "ame_webservice_console.exe",
    "Character Animator.exe",
    "Animate.exe",
    "Bridge.exe",
    "Dreamweaver.exe",
    "Dimension.exe",
    "Fresco.exe",
    "XD.exe",
    "Adobe Substance 3D Designer.exe",
    "Adobe Substance 3D Modeler.exe",
    "Adobe Substance 3D Painter.exe",
    "Adobe Substance 3D Sampler.exe",
    "Adobe Substance 3D Stager.exe",
    "Adobe Substance 3D Viewer.exe",
    "AdobeCaptivate.exe",
    "Adobe Presenter.exe",
    "FrameMaker.exe",
    "RoboHelp.exe",
    "Creative Cloud Helper.exe",
    "CreativeCloudHelper.exe",
    "Creative Cloud UI Helper.exe",
    "Adobe Crash Processor.exe",
    "AdobeCrashReport.exe",
    "Adobe Creative Cloud Diagnostics.exe",
    "CRLogTransport.exe",
    "CRWindowsClientService.exe",
    "LogTransport2.exe",
    "Adobe Desktop Service.exe",
    "AdobeDesktopService.exe",
    "Adobe CEF Helper.exe",
    "AdobeCEFHelper.exe",
    "AdobeIPCBroker.exe",
    "AdobeNotificationClient.exe",
    "AdobeInstaller.exe",
    "AdobeUpdateService.exe",
    "CCLibrary.exe",
    "CCXProcess.exe",
    "CoreSync.exe",
    "AdobeCollabSync.exe",
    "AdobeARM.exe",
    "armsvc.exe",
    "AdobeGCClient.exe",
    "AGSService.exe",
    "AGMService.exe",
    "CEPHtmlEngine.exe",
    "dynamiclinkmanager.exe",
    "dynamiclinkmediaserver.exe",
    "TeamProjectsLocalHub.exe",
    "FrameioHelper.exe",
];

// On macOS most Adobe apps carry their year in the executable's name.
const ADOBE_PROCESSES_MACOS: &[&str] = &[
    "Creative Cloud",
    "Creative Cloud Helper",
    "Creative Cloud UI Helper",
    "Adobe Desktop Service",
    "Core Sync",
    "CoreSync",
    "CCXProcess",
    "CCLibrary",
    "AdobeIPCBroker",
    "Adobe CEF Helper",
    "Adobe Crash Reporter",
    "AdobeCRDaemon",
    "AdobeResourceSynchronizer",
    "AdobeGCClient",
    "Adobe Installer",
    "Adobe Update Helper",
    "LogTransport2",
    "AdobeAcrobat",
    "AdobeReader",
    "AcroCEF",
    "Adobe Illustrator",
    "Adobe Illustrator (Beta)",
    "Adobe Photoshop (Beta)",
    "Adobe Premiere Pro (Beta)",
    "Adobe Media Encoder (Beta)",
    "Adobe Premiere Rush",
    "Adobe Lightroom",
    "Adobe Lightroom Classic",
    "After Effects",
    "aerender",
    "Dreamweaver",
    "Adobe XD",
    "Adobe Dimension",
    "Adobe Captivate",
    "Adobe Substance 3D Designer",
    "Adobe Substance 3D Modeler",
    "Adobe Substance 3D Painter",
    "Adobe Substance 3D Sampler",
    "Adobe Substance 3D Stager",
    "Adobe Substance 3D Viewer",
    "Adobe Photoshop 2024",
    "Adobe Photoshop 2025",
    "Adobe Photoshop 2026",
    "Adobe Photoshop 2027",
    "Adobe InDesign 2024",
    "Adobe InDesign 2025",
    "Adobe InDesign 2026",
    "Adobe InDesign 2027",
    "Adobe InCopy 2024",
    "Adobe InCopy 2025",
    "Adobe InCopy 2026",
    "Adobe InCopy 2027",
    "Adobe Premiere Pro 2024",
    "Adobe Premiere Pro 2025",
    "Adobe Premiere Pro 2026",
    "Adobe Premiere Pro 2027",
    "Adobe Media Encoder 2024",
    "Adobe Media Encoder 2025",
    "Adobe Media Encoder 2026",
    "Adobe Media Encoder 2027",
    "Adobe Audition 2024",
    "Adobe Audition 2025",
    "Adobe Audition 2026",
    "Adobe Audition 2027",
    "Adobe Animate 2024",
    "Adobe Animate 2025",
    "Adobe Animate 2026",
    "Adobe Animate 2027",
    "Adobe Bridge 2024",
    "Adobe Bridge 2025",
    "Adobe Bridge 2026",
    "Adobe Bridge 2027",
    "Adobe Character Animator 2024",
    "Adobe Character Animator 2025",
    "Adobe Character Animator 2026",
    "Adobe Character Animator 2027",
];

// Minecraft signs in through Xbox Live, and Bedrock also through its own PlayFab title. The
// Microsoft account pages before that step serve every other Microsoft sign-in as well.
const MINECRAFT_SIGN_IN: &[&str] = &["auth.xboxlive.com", "sisu.xboxlive.com", "20ca2.playfabapi.com"];

// Gmail, which no category of the bundled geosite holds apart from the rest of Google; its
// attachments come from mail-attachment.googleusercontent.com. inbox.google.com was Inbox by Gmail.
const GMAIL: &[&str] = &[
    "gmail.com",
    "googlemail.com",
    "mail.google.com",
    "inbox.google.com",
    "mail-attachment.googleusercontent.com",
];

// Names no other known program uses; a shared one such as QtWebEngineProcess.exe would need its path.
const RUSSIAN_APPS: &[&str] = &[
    "MAX.exe",
    "MAX-service.exe",
    "VK Мессенджер.exe",
    "vkcalls.exe",
    "vkteams.exe",
    "YandexDisk2.exe",
    "YandexDiskScreenshotEditor.exe",
    "Яндекс Музыка.exe",
    "YandexTelemost.exe",
    "searchbandapp64.exe",
    "GameCenter.exe",
    "hg64.exe",
    "grym.exe",
    "2GISTrayNotifier.exe",
    "2GISUpdateService.exe",
    "2gis.exe",
    "1cv8.exe",
    "1cv8c.exe",
    "1cv8s.exe",
    "1cestart.exe",
    "sbis3plugin.exe",
    "Jazz.exe",
];

const RUSSIAN_APPS_MACOS: &[&str] = &[
    "VK Мессенджер",
    "VK Мессенджер Helper",
    "VK Calls",
    "Yandex.Disk.2",
    "Яндекс Музыка",
    "Яндекс Музыка Helper",
    "Yandex.Telemost",
    "Толк",
    "Толк Helper",
];

// Yandex trackers, blocked for every program: Metrica and AppMetrica run inside other sites and
// apps too, and from a program going through the server they would hand Yandex its address.
// - Metrica: the hosts Yandex tells a site with CSP to allow for the counter,
//   https://yandex.ru/support/metrica/ru/code/install-counter-csp — yastatic.net on the same list
//   serves the static files of every Yandex site and stays reachable.
// - AppMetrica: the endpoints its SDK reports to, https://trackers.tweasel.org/t/yandex/appmetrica
// - Advertising Network: the ad frames and the AdFox ad server in the CSP Yandex gives publishers,
//   https://yandex.ru/support/partner/ru/web/adplatform/csp-configuration
// Sign-in, sync, browser updates, safe browsing and the CDN are left alone: none of them is shown
// to be telemetry, and blocking them would break Yandex's sites and browser.
const YANDEX_TELEMETRY: &[&str] = &[
    "mc.yandex.ru",
    "mc.yandex.az",
    "mc.yandex.by",
    "mc.yandex.co.il",
    "mc.yandex.com",
    "mc.yandex.com.am",
    "mc.yandex.com.ge",
    "mc.yandex.com.tr",
    "mc.yandex.ee",
    "mc.yandex.fr",
    "mc.yandex.kg",
    "mc.yandex.kz",
    "mc.yandex.lt",
    "mc.yandex.lv",
    "mc.yandex.md",
    "mc.yandex.tj",
    "mc.yandex.tm",
    "mc.yandex.uz",
    "mc.webvisor.com",
    "mc.webvisor.org",
    "report.appmetrica.yandex.net",
    "startup.mobile.yandex.net",
    "yandexadexchange.net",
    "adfox.ru",
];

pub const BUILTINS: &[BuiltinModule] = &[
    BuiltinModule::new("claude", "Claude", "anthropic", &["Claude.exe"], &["Claude", "Claude Helper"]),
    BuiltinModule::new(
        "chatgpt",
        "ChatGPT (OpenAI)",
        "openai",
        &[
            "ChatGPT.exe",
            "codex.exe",
            "codex-x86_64-pc-windows-msvc.exe",
            "codex-aarch64-pc-windows-msvc.exe",
            "codex-app-server.exe",
            "codex-app-server-x86_64-pc-windows-msvc.exe",
            "codex-app-server-aarch64-pc-windows-msvc.exe",
        ],
        &[
            "ChatGPT",
            "codex",
            "codex-aarch64-apple-darwin",
            "codex-x86_64-apple-darwin",
            "codex-app-server",
            "codex-app-server-aarch64-apple-darwin",
            "codex-app-server-x86_64-apple-darwin",
        ],
    ),
    BuiltinModule::new("gemini", "Gemini", "google-gemini", &["Gemini.exe"], &["Gemini"]),
    // Google's category also holds YouTube, Gemini, Gmail and an upload host of Discord's: they
    // stay with their own cards, so each card keeps its route whatever the order.
    BuiltinModule {
        exclude_geosites: &["youtube", "google-gemini", "discord"],
        exclude_domains: GMAIL,
        placement: Placement::InOrder,
        ..BuiltinModule::new("google", "Google", "google", &[], &[])
    },
    BuiltinModule {
        domains: GMAIL,
        placement: Placement::InOrder,
        ..BuiltinModule::new("gmail", "Gmail", "", &[], &[])
    },
    BuiltinModule::new(
        "youtube",
        "YouTube",
        "youtube",
        &["youtube-music-desktop-app.exe", "YouTube Music.exe"],
        &[
            "YouTube Music Desktop App",
            "YouTube Music Desktop App Helper",
            "YouTube Music",
            "YouTube Music Helper",
        ],
    ),
    // The Windows app is a web app running in Edge's processes; the sites cover it.
    BuiltinModule::new("tiktok", "TikTok", "tiktok", &[], &[]),
    BuiltinModule::new(
        "github",
        "GitHub",
        "github",
        &["GitHubDesktop.exe", "gh.exe"],
        &["GitHub Desktop", "GitHub Desktop Helper", "gh"],
    ),
    BuiltinModule {
        ip_cidrs: TELEGRAM_NETWORKS,
        ..BuiltinModule::new("telegram", "Telegram", "telegram", &["Telegram.exe", "Unigram.exe"], &["Telegram"])
    },
    BuiltinModule::new(
        "whatsapp",
        "WhatsApp",
        "whatsapp",
        &["WhatsApp.exe", "WhatsApp.Root.exe"],
        &["WhatsApp", "WhatsApp Helper"],
    ),
    BuiltinModule::new(
        "instagram",
        "Instagram",
        "instagram",
        &["IGdm.exe", "WinInstagram.exe"],
        &["IGdm", "IGdm Helper"],
    ),
    BuiltinModule::new(
        "facebook",
        "Facebook",
        "facebook",
        &["Facebook.exe", "FacebookMessenger.exe"],
        &["Messenger", "Messenger Helper"],
    ),
    BuiltinModule::new("spotify", "Spotify", "spotify", &["Spotify.exe"], &["Spotify", "Spotify Helper"]),
    BuiltinModule::new(
        "twitch",
        "Twitch",
        "twitch",
        &[
            "Twitch.exe",
            "TwitchUI.exe",
            "TwitchStudio.exe",
            "TwitchStudioUI.exe",
            "TwitchStudioAgent.exe",
            "chatterino.exe",
        ],
        &["chatterino"],
    ),
    BuiltinModule::new(
        "steam",
        "Steam",
        "steam",
        &["steam.exe", "steamwebhelper.exe", "steamservice.exe", "steamcmd.exe"],
        &["steam_osx", "Steam Helper", "steamcmd"],
    ),
    BuiltinModule::new(
        "epicgames",
        "Epic Games",
        "epicgames",
        &["EpicGamesLauncher.exe", "EpicWebHelper.exe"],
        &["EpicGamesLauncher-Mac-Shipping", "EpicWebHelper"],
    ),
    // Call of Duty runs in Battle.net and signs in with Activision. The update agent is left out:
    // it runs as Agent.exe, a name other programs use too, and its downloads are on these sites.
    BuiltinModule::new(
        "battlenet",
        "Battle.net",
        "activision-blizzard",
        &["Battle.net.exe", "Battle.net Launcher.exe", "BlizzardBrowser.exe"],
        &[
            "Battle.net",
            "BlizzardBrowser Helper",
            "BlizzardBrowser Helper (Renderer)",
        ],
    ),
    // The Java game runs in javaw.exe, which every Java program shares, and the macOS launcher's
    // executable is named "launcher".
    BuiltinModule {
        domains: MINECRAFT_SIGN_IN,
        ..BuiltinModule::new(
            "minecraft",
            "Minecraft",
            "mojang",
            &["MinecraftLauncher.exe", "Minecraft.exe", "Minecraft.Windows.exe"],
            &[],
        )
    },
    BuiltinModule::new("reddit", "Reddit", "reddit", &["Reddit Desktop.exe"], &["Reddit Desktop"]),
    BuiltinModule::new(
        "discord",
        "Discord",
        "discord",
        &["Discord.exe", "DiscordPTB.exe", "DiscordCanary.exe"],
        &[
            "Discord",
            "Discord Helper",
            "Discord Helper (Renderer)",
            "Discord PTB",
            "Discord PTB Helper",
            "Discord PTB Helper (Renderer)",
            "Discord Canary",
            "Discord Canary Helper",
            "Discord Canary Helper (Renderer)",
        ],
    ),
    BuiltinModule::new("adobe", "Adobe", "adobe", ADOBE_PROCESSES, ADOBE_PROCESSES_MACOS),
    // Russian sites see the home address, so the server's address is not reported from them.
    BuiltinModule {
        extra_geosites: &["tld-ru"],
        exclude_geosites: &["category-media-ru-blocked"],
        switchable: true,
        for_russia: true,
        ..BuiltinModule::new("russia", "Russian sites", "category-ru", &[], &[])
    },
    // Programs that talk to Russian servers anyway; through the server they only reveal its address.
    // Browsers and antivirus web shields are left out: they carry everybody else's traffic too.
    BuiltinModule {
        // Max by Cycling '74 runs as Max.exe, and the core compares process names without case.
        process_exclusions: &[("MAX.exe", "*cycling '74*")],
        switchable: true,
        direct_by_default: true,
        for_russia: true,
        ..BuiltinModule::new("russia-apps", "Russian apps", "", RUSSIAN_APPS, RUSSIAN_APPS_MACOS)
    },
    // A browser kept for Russian sites goes past the VPN whole, UDP and WebRTC included: tabs of
    // one browser cannot be told apart by site, and any of them can learn the server's address.
    // Its programs come from the browser chosen in settings, by path (see browsers.rs). It goes
    // before the other modules, so a service routed through a server never takes its tabs.
    BuiltinModule {
        switchable: true,
        direct_by_default: true,
        for_russia: true,
        placement: Placement::First,
        ..BuiltinModule::new(RU_BROWSER, "Browser for Russia", "", &[], &[])
    },
    // Pinned above the subscription's rules: a subscription that sends Russian sites direct in its
    // first rules would let these out before any module.
    BuiltinModule {
        domains: YANDEX_TELEMETRY,
        switchable: true,
        direct_by_default: true,
        blocking: true,
        for_russia: true,
        placement: Placement::Top,
        ..BuiltinModule::new("yandex-telemetry", "Yandex telemetry", "", &[], &[])
    },
];

#[cfg(test)]
#[allow(clippy::expect_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn builtin_processes_are_dedicated_and_unambiguous() {
        let shared_windows = [
            "chrome.exe",
            "msedge.exe",
            "msedgewebview2.exe",
            "firefox.exe",
            "node.exe",
            "git.exe",
            "ssh.exe",
            "code.exe",
            "update.exe",
            "electron.exe",
            "crashpad_handler.exe",
            "java.exe",
            "javaw.exe",
            "agent.exe",
        ];
        let shared_macos = [
            "google chrome",
            "google chrome helper",
            "microsoft edge",
            "microsoft edge helper",
            "firefox",
            "safari",
            "com.apple.webkit.networking",
            "node",
            "git",
            "ssh",
            "curl",
            "python3",
            "code",
            "code helper",
            "code helper (plugin)",
            "electron",
            "electron helper",
            "nsurlsessiond",
            "brave browser",
            "brave browser helper",
            "arc",
            "arc helper",
            "java",
            "launcher",
            "agent",
        ];
        // Apps whose only names on the other platform are shared ones.
        let one_platform = ["minecraft"];
        for (windows, shared) in [(true, &shared_windows[..]), (false, &shared_macos[..])] {
            let mut seen = HashSet::new();
            for module in BUILTINS {
                let list = if windows { module.processes.windows } else { module.processes.macos };
                // A module names its apps on both platforms, or none when it covers only sites.
                let other = if windows { module.processes.macos } else { module.processes.windows };
                assert!(
                    list.is_empty() == other.is_empty() || one_platform.contains(&module.id),
                    "{} names apps on one platform only",
                    module.id
                );
                assert!(module.switchable || !module.direct_by_default, "{} starts on without a switch", module.id);
                for process in list {
                    assert_eq!(process.to_ascii_lowercase().ends_with(".exe"), windows, "{process} in {}", module.id);
                    let process = process.to_ascii_lowercase();
                    assert!(!shared.contains(&process.as_str()), "{} captures {process}", module.id);
                    assert!(seen.insert(process.clone()), "duplicate process {process}");
                }
            }
        }
    }

    fn module(id: &str) -> &'static BuiltinModule {
        BUILTINS.iter().find(|module| module.id == id).expect("catalog module")
    }

    #[test]
    fn yandex_telemetry_leaves_the_cdn_sign_in_sync_and_updates_alone() {
        let telemetry = module("yandex-telemetry");
        let blocked = |host: &str| {
            telemetry
                .domains
                .iter()
                .any(|domain| host == *domain || host.ends_with(&format!(".{domain}")))
        };
        for host in [
            "yastatic.net",
            "yandex.ru",
            "ya.ru",
            "yandex.net",
            "passport.yandex.ru",
            "sso.passport.yandex.ru",
            "oauth.yandex.ru",
            "browser.yandex.ru",
            "api.browser.yandex.ru",
            "sync.browser.yandex.net",
            "sba.yandex.net",
            "disk.yandex.ru",
            "music.yandex.ru",
            "clck.yandex.ru",
            "strm.yandex.ru",
            "mobile.yandex.net",
            "metrika.yandex.ru",
            "appmetrica.yandex.ru",
            "adfox.yandex.ru",
        ] {
            assert!(!blocked(host), "{host} is blocked");
        }
        for host in [
            "mc.yandex.ru",
            "mc.yandex.com.tr",
            "mc.webvisor.org",
            "report.appmetrica.yandex.net",
            "startup.mobile.yandex.net",
            "an.yandexadexchange.net",
            "ads.adfox.ru",
        ] {
            assert!(blocked(host), "{host} is not blocked");
        }
        assert_eq!(telemetry.default_route(), (RouteAction::Block, Some(RulePin::Top)));
    }

    #[test]
    fn the_russian_shelf_holds_the_russian_modules_and_the_browser_names_no_programs() {
        let shelf: Vec<&str> = BUILTINS
            .iter()
            .filter(|module| module.for_russia)
            .map(|module| module.id)
            .collect();
        assert_eq!(shelf, ["russia", "russia-apps", RU_BROWSER, "yandex-telemetry"]);
        let browser = module(RU_BROWSER);
        assert!(browser.processes.windows.is_empty() && browser.processes.macos.is_empty());
        assert!(browser.geosite.is_empty() && browser.domains.is_empty());
        assert_eq!(browser.default_route(), (RouteAction::Direct, None));
    }

    #[test]
    fn new_modules_join_older_files_where_their_rules_work() {
        let mut older = super::super::RoutingSettings::default();
        older
            .modules
            .retain(|module| module.id != RU_BROWSER && module.id != "yandex-telemetry");
        older.add_missing_builtins();
        assert_eq!(older.modules[0].id, RU_BROWSER);
        let telemetry = older
            .modules
            .iter()
            .find(|module| module.id == "yandex-telemetry")
            .expect("telemetry");
        assert_eq!(
            (&telemetry.action, &telemetry.pin),
            (&RouteAction::Block, &Some(RulePin::Top))
        );
        // Both start on for everyone, so neither counts as a route the person set.
        assert!(older.modules.iter().all(|module| !module.is_user_route()));
    }

    #[test]
    fn google_and_gmail_stand_after_gemini_also_in_an_order_saved_before_them() {
        let ids = |settings: &super::super::RoutingSettings| {
            settings
                .modules
                .iter()
                .map(|module| module.id.clone())
                .collect::<Vec<_>>()
        };
        let defaults = super::super::RoutingSettings::default();
        let order = ids(&defaults);
        let claude = order.iter().position(|id| id == "claude").expect("claude");
        assert_eq!(
            order[claude..claude + 7],
            ["claude", "chatgpt", "gemini", "google", "gmail", "youtube", "tiktok"]
        );
        // A file saved before them, where the person moved Gemini last: they follow Gemini there.
        let mut older = defaults;
        older
            .modules
            .retain(|module| module.id != "google" && module.id != "gmail");
        let gemini = older
            .modules
            .iter()
            .position(|module| module.id == "gemini")
            .expect("gemini");
        let moved = older.modules.remove(gemini);
        older.modules.push(moved);
        older.add_missing_builtins();
        let order = ids(&older);
        assert_eq!(order[order.len() - 3..], ["gemini", "google", "gmail"]);
        for id in ["google", "gmail"] {
            let module = older.modules.iter().find(|module| module.id == id).expect("module");
            assert_eq!((&module.action, &module.pin), (&RouteAction::Subscription, &None));
        }
    }

    #[test]
    fn builtin_categories_exist_in_the_bundled_geosite() -> anyhow::Result<()> {
        // The core refuses the whole configuration over one category it cannot find.
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/geosite.dat");
        let names: Vec<&str> = BUILTINS
            .iter()
            .flat_map(|module| module.geosites().chain(module.exclude_geosites.iter().copied()))
            .collect();
        let found = super::super::reroute::load_geosite(&path, &names)?;
        for name in names {
            assert!(
                found.get(name).is_some_and(|rules| !rules.is_empty()),
                "{name} is missing from {}",
                path.display()
            );
        }
        Ok(())
    }
}
