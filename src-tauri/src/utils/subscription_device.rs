use anyhow::Result;
use reqwest::header::{HeaderMap, HeaderValue};
use sha2::{Digest as _, Sha256};
use std::fmt;

#[derive(Debug, Clone, Copy)]
pub enum HwidError {
    Unavailable,
    DeviceLimit,
    Required,
}

impl HwidError {
    pub const fn code(self) -> &'static str {
        match self {
            Self::Unavailable => "SUBSCRIPTION_HWID_UNAVAILABLE",
            Self::DeviceLimit => "SUBSCRIPTION_HWID_LIMIT",
            Self::Required => "SUBSCRIPTION_HWID_REQUIRED",
        }
    }
}

impl fmt::Display for HwidError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Unavailable => "Cannot read the system device identifier",
            Self::DeviceLimit => "The subscription server reports that the device limit has been reached",
            Self::Required => "The subscription server requires a supported device identifier",
        })
    }
}

impl std::error::Error for HwidError {}

fn koala_hwid(machine_guid: &str) -> String {
    // Koala uses the first 16 lowercase hex characters of SHA-256(MachineGuid).
    Sha256::digest(machine_guid.trim().as_bytes())[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

#[cfg(target_os = "windows")]
fn windows_headers() -> Result<HeaderMap, HwidError> {
    use winreg::{
        RegKey,
        enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_64KEY},
    };

    let root = RegKey::predef(HKEY_LOCAL_MACHINE);
    let guid: String = root
        .open_subkey_with_flags(r"SOFTWARE\Microsoft\Cryptography", KEY_READ | KEY_WOW64_64KEY)
        .and_then(|key| key.get_value("MachineGuid"))
        .map_err(|_| HwidError::Unavailable)?;
    if guid.trim().is_empty() {
        return Err(HwidError::Unavailable);
    }

    let mut headers = HeaderMap::new();
    let mut hwid = HeaderValue::from_str(&koala_hwid(&guid)).map_err(|_| HwidError::Unavailable)?;
    hwid.set_sensitive(true);
    headers.insert("x-hwid", hwid);
    headers.insert("x-device-os", HeaderValue::from_static("Windows"));
    if let Ok(key) = root.open_subkey_with_flags(
        r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
        KEY_READ | KEY_WOW64_64KEY,
    ) {
        let version: String = key
            .get_value("DisplayVersion")
            .or_else(|_| key.get_value("CurrentBuildNumber"))
            .unwrap_or_default();
        let mut model: String = key.get_value("ProductName").unwrap_or_else(|_| "Windows".into());
        let build: String = key.get_value("CurrentBuildNumber").unwrap_or_default();
        if build.parse::<u32>().unwrap_or(0) >= 22000 {
            model = model.replace("Windows 10", "Windows 11");
        }
        for (name, value) in [("x-ver-os", version), ("x-device-model", model)] {
            if !value.is_empty()
                && let Ok(mut value) = HeaderValue::from_str(&value)
            {
                value.set_sensitive(true);
                headers.insert(name, value);
            }
        }
    }
    Ok(headers)
}

#[cfg(any(target_os = "macos", test))]
fn mac_platform_uuid(registry: &str) -> Option<&str> {
    let value = registry.lines().find_map(|line| {
        let (key, value) = line.trim().split_once('=')?;
        (key.trim() == "\"IOPlatformUUID\"")
            .then(|| value.trim().strip_prefix('"')?.strip_suffix('"'))
            .flatten()
    })?;
    (value.len() == 36
        && value.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        }))
    .then_some(value)
}

#[cfg(target_os = "macos")]
fn macos_headers() -> Result<HeaderMap, HwidError> {
    fn read_system_value(program: &str, arguments: &[&str]) -> Option<String> {
        let output = std::process::Command::new(program).args(arguments).output().ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8(output.stdout).ok())
            .flatten()
            .map(|value| value.trim().to_owned())
    }

    let registry = read_system_value("/usr/sbin/ioreg", &["-rd1", "-c", "IOPlatformExpertDevice"])
        .ok_or(HwidError::Unavailable)?;
    let uuid = mac_platform_uuid(&registry).ok_or(HwidError::Unavailable)?;
    let mut headers = HeaderMap::new();
    let mut hwid = HeaderValue::from_str(&koala_hwid(uuid)).map_err(|_| HwidError::Unavailable)?;
    hwid.set_sensitive(true);
    headers.insert("x-hwid", hwid);
    headers.insert("x-device-os", HeaderValue::from_static("macOS"));
    for (name, value) in [
        ("x-ver-os", read_system_value("/usr/bin/sw_vers", &["-productVersion"])),
        (
            "x-device-model",
            read_system_value("/usr/sbin/sysctl", &["-n", "hw.model"]),
        ),
    ] {
        if let Some(value) = value.filter(|value| !value.is_empty()) {
            if let Ok(mut value) = HeaderValue::from_str(&value) {
                value.set_sensitive(true);
                headers.insert(name, value);
            }
        }
    }
    Ok(headers)
}

pub fn subscription_headers(enabled: bool) -> Result<HeaderMap> {
    if !enabled {
        return Ok(HeaderMap::new());
    }
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    {
        static HEADERS: std::sync::OnceLock<Result<HeaderMap, HwidError>> = std::sync::OnceLock::new();
        #[cfg(target_os = "windows")]
        let read_headers = windows_headers;
        #[cfg(target_os = "macos")]
        let read_headers = macos_headers;
        Ok(HEADERS.get_or_init(read_headers).clone()?)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    Ok(HeaderMap::new())
}

pub fn device_hwid() -> Result<Option<String>> {
    let headers = subscription_headers(true)?;
    Ok(headers
        .get("x-hwid")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned))
}

pub fn check_hwid_response(headers: &HeaderMap) -> Result<()> {
    let flag = |suffix: &str| {
        headers.iter().any(|(name, value)| {
            name.as_str()
                .strip_suffix(suffix)
                .is_some_and(|prefix| prefix.is_empty() || prefix.ends_with('-'))
                && value
                    .to_str()
                    .is_ok_and(|value| value.trim().eq_ignore_ascii_case("true"))
        })
    };
    if flag("x-hwid-not-supported") {
        return Err(HwidError::Required.into());
    }
    if flag("x-hwid-limit") || flag("x-hwid-max-devices-reached") {
        return Err(HwidError::DeviceLimit.into());
    }
    Ok(())
}

#[cfg(test)]
#[allow(clippy::expect_used, clippy::unwrap_used, reason = "tests assert by panicking")]
mod tests {
    use super::*;

    #[test]
    fn mac_hwid_uses_only_a_valid_platform_uuid() {
        let uuid = "12345678-1234-ABCD-5678-123456789ABC";
        let registry = format!(
            "+-o IOPlatformExpertDevice\n {{\n  \"IOPlatformSerialNumber\" = \"serial\"\n  \"IOPlatformUUID\" = \"{uuid}\"\n }}"
        );
        assert_eq!(mac_platform_uuid(&registry), Some(uuid));
        assert!(mac_platform_uuid("\"IOPlatformUUID\" = \"\"").is_none());
        assert!(mac_platform_uuid("\"IOPlatformUUID\" = \"not-a-uuid\"").is_none());
        assert!(mac_platform_uuid("\"OtherUUID\" = \"12345678-1234-ABCD-5678-123456789ABC\"").is_none());
    }

    #[test]
    fn hwid_matches_koala_and_disabled_mode_has_no_device_headers() -> Result<()> {
        assert_eq!(koala_hwid(" hello \n"), "2cf24dba5fb0a30e");
        assert!(subscription_headers(false)?.is_empty());
        Ok(())
    }

    #[test]
    fn hwid_rejection_requires_an_explicit_response_header() {
        let mut headers = HeaderMap::new();
        assert!(check_hwid_response(&headers).is_ok());
        headers.insert("x-hwid-limit", HeaderValue::from_static("false"));
        assert!(check_hwid_response(&headers).is_ok());
        headers.insert(
            "x-amz-meta-x-hwid-max-devices-reached",
            HeaderValue::from_static("TRUE"),
        );
        assert_eq!(
            check_hwid_response(&headers)
                .unwrap_err()
                .downcast_ref::<HwidError>()
                .unwrap()
                .code(),
            "SUBSCRIPTION_HWID_LIMIT"
        );
        headers.insert("x-hwid-not-supported", HeaderValue::from_static("true"));
        assert_eq!(
            check_hwid_response(&headers)
                .unwrap_err()
                .downcast_ref::<HwidError>()
                .unwrap()
                .code(),
            "SUBSCRIPTION_HWID_REQUIRED"
        );
    }
}
