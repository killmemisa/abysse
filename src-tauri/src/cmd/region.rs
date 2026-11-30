use super::CmdResult;

/// What Windows uses now. Abysse shows it next to the links to Windows' own settings and never
/// changes it.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WindowsRegionInfo {
    /// Display language of the session, for example `ru-RU`.
    pub ui_language: Option<std::string::String>,
    /// Regional format for dates and numbers, for example `ru-RU`.
    pub format_locale: Option<std::string::String>,
    /// Country or region chosen in Windows: two letters, or a UN M.49 number for a region.
    pub country: Option<std::string::String>,
    /// Windows time zone key, for example `Russian Standard Time`.
    pub time_zone: Option<std::string::String>,
    /// Current offset from UTC in minutes, daylight time included.
    pub utc_offset_minutes: Option<i32>,
}

/// The Windows settings pages Abysse may open; a closed list, so no other URI can be passed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum WindowsSettingsPage {
    RegionLanguage,
    DateTime,
}

#[tauri::command]
#[specta::specta]
pub fn get_windows_region_info() -> WindowsRegionInfo {
    #[cfg(windows)]
    {
        windows_region::read()
    }
    #[cfg(not(windows))]
    {
        WindowsRegionInfo::default()
    }
}

#[tauri::command]
#[specta::specta]
pub fn open_windows_settings(page: WindowsSettingsPage) -> CmdResult {
    #[cfg(windows)]
    {
        windows_region::open(page)
    }
    #[cfg(not(windows))]
    {
        let _ = page;
        Err("Windows settings are available on Windows only".into())
    }
}

#[cfg(windows)]
mod windows_region {
    use windows::{
        Win32::{
            Globalization::{
                GetUserDefaultGeoName, GetUserDefaultLocaleName, GetUserDefaultUILanguage, LCIDToLocaleName,
            },
            System::Time::{DYNAMIC_TIME_ZONE_INFORMATION, GetDynamicTimeZoneInformation},
            UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        },
        core::{PCWSTR, w},
    };

    use super::{CmdResult, WindowsRegionInfo, WindowsSettingsPage};

    // LOCALE_NAME_MAX_LENGTH.
    const NAME_CAPACITY: usize = 85;
    const TIME_ZONE_ID_DAYLIGHT: u32 = 2;
    const TIME_ZONE_ID_INVALID: u32 = u32::MAX;

    /// `written` is the count the API returned, terminating zero included; zero means failure.
    fn text(buffer: &[u16], written: i32) -> Option<std::string::String> {
        let length = usize::try_from(written).ok()?.checked_sub(1)?;
        let value = std::string::String::from_utf16(buffer.get(..length)?).ok()?;
        (!value.is_empty()).then_some(value)
    }

    pub(super) fn read() -> WindowsRegionInfo {
        let mut buffer = [0_u16; NAME_CAPACITY];
        // SAFETY: each call writes at most the length of the buffer it is given.
        let (ui_language, format_locale, country) = unsafe {
            let ui = LCIDToLocaleName(u32::from(GetUserDefaultUILanguage()), Some(&mut buffer), 0);
            let ui = text(&buffer, ui);
            let format = GetUserDefaultLocaleName(&mut buffer);
            let format = text(&buffer, format);
            let geo = GetUserDefaultGeoName(&mut buffer);
            (ui, format, text(&buffer, geo))
        };

        let mut zone = DYNAMIC_TIME_ZONE_INFORMATION::default();
        // SAFETY: the pointer refers to a live local of the type the call fills.
        let kind = unsafe { GetDynamicTimeZoneInformation(&raw mut zone) };
        let (time_zone, utc_offset_minutes) = if kind == TIME_ZONE_ID_INVALID {
            (None, None)
        } else {
            let length = zone.TimeZoneKeyName.iter().position(|unit| *unit == 0).unwrap_or(0);
            let seasonal = if kind == TIME_ZONE_ID_DAYLIGHT {
                zone.DaylightBias
            } else {
                zone.StandardBias
            };
            (
                std::string::String::from_utf16(&zone.TimeZoneKeyName[..length])
                    .ok()
                    .filter(|name| !name.is_empty()),
                Some(-(zone.Bias + seasonal)),
            )
        };

        WindowsRegionInfo {
            ui_language,
            format_locale,
            country,
            time_zone,
            utc_offset_minutes,
        }
    }

    pub(super) fn open(page: WindowsSettingsPage) -> CmdResult {
        let uri = match page {
            WindowsSettingsPage::RegionLanguage => w!("ms-settings:regionlanguage"),
            WindowsSettingsPage::DateTime => w!("ms-settings:dateandtime"),
        };
        // SAFETY: every string is a static, zero-terminated literal.
        let result = unsafe { ShellExecuteW(None, w!("open"), uri, PCWSTR::null(), PCWSTR::null(), SW_SHOWNORMAL) };
        // ShellExecuteW reports success with a value above 32.
        if result.0 as usize > 32 {
            Ok(())
        } else {
            Err(format!("Windows did not open the settings page ({})", result.0 as usize).into())
        }
    }

    #[cfg(test)]
    mod tests {
        use super::text;

        #[test]
        fn text_drops_the_terminator_and_rejects_failures() {
            let buffer: Vec<u16> = "ru-RU\0".encode_utf16().collect();
            assert_eq!(text(&buffer, 6).as_deref(), Some("ru-RU"));
            assert_eq!(text(&buffer, 0), None);
            assert_eq!(text(&buffer, 1), None);
            assert_eq!(text(&buffer, 40), None);
        }
    }
}
