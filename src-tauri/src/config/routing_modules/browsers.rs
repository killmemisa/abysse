//! Browsers the «Browser for Russian sites» module can send past the VPN.
//!
//! A browser is told apart by the path of its processes: Yandex Browser runs as browser.exe on
//! Windows, a name other programs use too. The patterns are PROCESS-PATH-WILDCARD payloads, which
//! Mihomo 1.19 lowercases on both sides before comparing, with `*` crossing folders and `\` taken
//! literally (rules/common/process.go, component/wildcard/wildcard.go).

use serde::Serialize;

/// The browser the module starts with: Yandex Browser, the usual choice for Russian sites.
pub const DEFAULT_BROWSER: &str = "yandex";

/// A folder Windows installers put browsers under, by its environment variable.
#[derive(Clone, Copy, Debug)]
pub enum KnownFolder {
    LocalAppData,
    ProgramFiles,
    ProgramFilesX86,
}

impl KnownFolder {
    #[cfg_attr(not(windows), allow(dead_code, reason = "only Windows looks for the program"))]
    pub const fn variable(self) -> &'static str {
        match self {
            Self::LocalAppData => "LOCALAPPDATA",
            Self::ProgramFiles => "ProgramFiles",
            Self::ProgramFilesX86 => "ProgramFiles(x86)",
        }
    }
}

#[derive(Debug)]
pub struct Browser {
    pub id: &'static str,
    pub name: &'static str,
    /// Lowercase patterns covering every process of the browser on Windows.
    pub windows: &'static [&'static str],
    /// The same on macOS: everything inside the app bundle, the helpers included.
    pub macos: &'static [&'static str],
    /// Where its installers put the main program.
    #[cfg_attr(not(windows), allow(dead_code, reason = "only Windows looks for the program"))]
    pub windows_installs: &'static [(KnownFolder, &'static str)],
    #[cfg_attr(not(target_os = "macos"), allow(dead_code, reason = "only macOS looks for the app"))]
    pub macos_app: &'static str,
    /// The start of the ProgId Windows records for the default https handler.
    pub windows_prog_id: &'static str,
}

impl Browser {
    pub const fn patterns(&self) -> &'static [&'static str] {
        if cfg!(target_os = "macos") {
            self.macos
        } else {
            self.windows
        }
    }
}

pub const BROWSERS: &[Browser] = &[
    Browser {
        id: "yandex",
        name: "Yandex Browser",
        windows: &[r"*\yandex\yandexbrowser\application\browser.exe"],
        macos: &["*/yandex.app/contents/*"],
        windows_installs: &[
            (
                KnownFolder::LocalAppData,
                r"Yandex\YandexBrowser\Application\browser.exe",
            ),
            (
                KnownFolder::ProgramFilesX86,
                r"Yandex\YandexBrowser\Application\browser.exe",
            ),
            (
                KnownFolder::ProgramFiles,
                r"Yandex\YandexBrowser\Application\browser.exe",
            ),
        ],
        macos_app: "Yandex.app",
        windows_prog_id: "YandexHTML",
    },
    Browser {
        id: "chrome",
        name: "Google Chrome",
        windows: &[r"*\google\chrome\application\chrome.exe"],
        macos: &["*/google chrome.app/contents/*"],
        windows_installs: &[
            (KnownFolder::ProgramFiles, r"Google\Chrome\Application\chrome.exe"),
            (KnownFolder::ProgramFilesX86, r"Google\Chrome\Application\chrome.exe"),
            (KnownFolder::LocalAppData, r"Google\Chrome\Application\chrome.exe"),
        ],
        macos_app: "Google Chrome.app",
        windows_prog_id: "ChromeHTML",
    },
    Browser {
        id: "edge",
        name: "Microsoft Edge",
        windows: &[r"*\microsoft\edge\application\msedge.exe"],
        macos: &["*/microsoft edge.app/contents/*"],
        windows_installs: &[
            (KnownFolder::ProgramFilesX86, r"Microsoft\Edge\Application\msedge.exe"),
            (KnownFolder::ProgramFiles, r"Microsoft\Edge\Application\msedge.exe"),
        ],
        macos_app: "Microsoft Edge.app",
        windows_prog_id: "MSEdgeHTM",
    },
    Browser {
        id: "firefox",
        name: "Firefox",
        windows: &[r"*\mozilla firefox\firefox.exe"],
        macos: &["*/firefox.app/contents/*"],
        windows_installs: &[
            (KnownFolder::ProgramFiles, r"Mozilla Firefox\firefox.exe"),
            (KnownFolder::ProgramFilesX86, r"Mozilla Firefox\firefox.exe"),
            (KnownFolder::LocalAppData, r"Mozilla Firefox\firefox.exe"),
        ],
        macos_app: "Firefox.app",
        windows_prog_id: "FirefoxURL",
    },
    Browser {
        id: "opera",
        name: "Opera",
        // The launcher starts the program in a folder named after its version.
        windows: &[r"*\opera\*opera.exe"],
        macos: &["*/opera.app/contents/*"],
        windows_installs: &[
            (KnownFolder::LocalAppData, r"Programs\Opera\opera.exe"),
            (KnownFolder::ProgramFiles, r"Opera\opera.exe"),
        ],
        macos_app: "Opera.app",
        windows_prog_id: "OperaStable",
    },
    Browser {
        id: "opera-gx",
        name: "Opera GX",
        windows: &[r"*\opera gx\*opera.exe"],
        macos: &["*/opera gx.app/contents/*"],
        windows_installs: &[(KnownFolder::LocalAppData, r"Programs\Opera GX\opera.exe")],
        macos_app: "Opera GX.app",
        windows_prog_id: "Opera GXStable",
    },
    Browser {
        id: "brave",
        name: "Brave",
        windows: &[r"*\bravesoftware\brave-browser\application\brave.exe"],
        macos: &["*/brave browser.app/contents/*"],
        windows_installs: &[
            (
                KnownFolder::ProgramFiles,
                r"BraveSoftware\Brave-Browser\Application\brave.exe",
            ),
            (
                KnownFolder::ProgramFilesX86,
                r"BraveSoftware\Brave-Browser\Application\brave.exe",
            ),
            (
                KnownFolder::LocalAppData,
                r"BraveSoftware\Brave-Browser\Application\brave.exe",
            ),
        ],
        macos_app: "Brave Browser.app",
        windows_prog_id: "BraveHTML",
    },
    Browser {
        id: "vivaldi",
        name: "Vivaldi",
        windows: &[r"*\vivaldi\application\vivaldi.exe"],
        macos: &["*/vivaldi.app/contents/*"],
        windows_installs: &[
            (KnownFolder::LocalAppData, r"Vivaldi\Application\vivaldi.exe"),
            (KnownFolder::ProgramFiles, r"Vivaldi\Application\vivaldi.exe"),
        ],
        macos_app: "Vivaldi.app",
        windows_prog_id: "VivaldiHTM",
    },
];

/// The chosen browser, or the default one for a choice this version does not know.
pub fn browser(id: &str) -> &'static Browser {
    BROWSERS
        .iter()
        .find(|browser| browser.id == id)
        .or_else(|| BROWSERS.iter().find(|browser| browser.id == DEFAULT_BROWSER))
        .unwrap_or(&BROWSERS[0])
}

/// The path patterns the module sends past the VPN: the chosen browser's, and Yandex Browser's
/// whatever is chosen, since Yandex's programs never go through the server.
pub fn module_patterns(choice: &str) -> Vec<&'static str> {
    let chosen = browser(choice);
    let mut patterns = chosen.patterns().to_vec();
    if chosen.id != DEFAULT_BROWSER {
        patterns.extend(browser(DEFAULT_BROWSER).patterns());
    }
    patterns
}

/// Mihomo's comparison of a PROCESS-PATH-WILDCARD payload with a process path.
pub fn wildcard_match(pattern: &str, path: &str) -> bool {
    let pattern = pattern.to_lowercase().into_bytes();
    let path = path.to_lowercase().into_bytes();
    let (mut p, mut s) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while s < path.len() {
        match pattern.get(p) {
            Some(b'*') => {
                star = Some((p, s));
                p += 1;
            }
            Some(&c) if c == b'?' || c == path[s] => {
                p += 1;
                s += 1;
            }
            _ => match star {
                Some((star_p, star_s)) => {
                    p = star_p + 1;
                    s = star_s + 1;
                    star = Some((star_p, star_s + 1));
                }
                None => return false,
            },
        }
    }
    pattern[p..].iter().all(|c| *c == b'*')
}

/// What the module card offers: a browser, whether it is installed, whether it opens links.
#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BrowserChoice {
    pub id: &'static str,
    pub name: &'static str,
    pub installed: bool,
    /// Windows opens https links in it; never set where this cannot be read.
    pub system_default: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installs(browser: &Browser) -> Vec<String> {
        browser
            .windows_installs
            .iter()
            .map(|(folder, path)| {
                let root = match folder {
                    KnownFolder::LocalAppData => r"C:\Users\Тест\AppData\Local",
                    KnownFolder::ProgramFiles => r"C:\Program Files",
                    KnownFolder::ProgramFilesX86 => r"C:\Program Files (x86)",
                };
                format!(r"{root}\{path}")
            })
            .collect()
    }

    #[test]
    fn every_browser_is_found_by_its_own_paths_only() {
        for browser in BROWSERS {
            for path in installs(browser) {
                for other in BROWSERS {
                    let matched = other.windows.iter().any(|pattern| wildcard_match(pattern, &path));
                    assert_eq!(matched, other.id == browser.id, "{} pattern on {path}", other.id);
                }
            }
            let app = format!("/Applications/{}/Contents/MacOS/main", browser.macos_app);
            for other in BROWSERS {
                let matched = other.macos.iter().any(|pattern| wildcard_match(pattern, &app));
                assert_eq!(matched, other.id == browser.id, "{} pattern on {app}", other.id);
            }
        }
    }

    #[test]
    fn yandex_browser_is_told_apart_from_other_programs_named_browser() {
        let yandex = browser("yandex").windows;
        let matches = |path: &str| yandex.iter().any(|pattern| wildcard_match(pattern, path));
        assert!(matches(
            r"C:\Users\Anna\AppData\Local\Yandex\YandexBrowser\Application\browser.exe"
        ));
        assert!(matches(
            r"c:\program files (x86)\yandex\yandexbrowser\application\BROWSER.EXE"
        ));
        assert!(!matches(r"C:\Program Files\SomeVendor\Application\browser.exe"));
        assert!(!matches(
            r"C:\Users\Anna\AppData\Local\Yandex\YandexBrowser\Application\service_update.exe"
        ));
        assert!(!matches("browser.exe"));
        // On macOS the helpers live inside the bundle.
        let macos = browser("yandex").macos;
        let helper = "/Applications/Yandex.app/Contents/Frameworks/Yandex Framework.framework/Versions/25.4/Helpers/Yandex Helper.app/Contents/MacOS/Yandex Helper";
        assert!(macos.iter().any(|pattern| wildcard_match(pattern, helper)));
        assert!(
            !macos
                .iter()
                .any(|pattern| wildcard_match(pattern, "/Applications/Yandex Music.app/Contents/MacOS/Yandex Music"))
        );
    }

    #[test]
    fn another_choice_keeps_yandex_browser_past_the_vpn() {
        assert_eq!(module_patterns("yandex"), browser("yandex").patterns());
        let chrome = module_patterns("chrome");
        assert!(chrome.starts_with(browser("chrome").patterns()));
        assert!(chrome.ends_with(browser("yandex").patterns()));
        assert_eq!(module_patterns("netscape"), browser("yandex").patterns());
    }

    #[test]
    fn the_wildcard_follows_the_core() {
        assert!(wildcard_match("*", ""));
        assert!(wildcard_match("a*c", "abbbc"));
        assert!(wildcard_match("a?c", "abc"));
        assert!(!wildcard_match("a?c", "ac"));
        assert!(wildcard_match(r"*\x\*", r"c:\a\x\b\c"));
        assert!(!wildcard_match("abc", "abcd"));
        assert!(wildcard_match("ABC*", "abcdef"));
    }
}
