# Abysse

English · [Русский](README.ru.md)

Abysse is a desktop VPN client for Windows and macOS built on the [Mihomo](https://github.com/MetaCubeX/mihomo) core. It is a fork of [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) and is distributed under the GPL-3.0 license.

## Features

- **TUN and system proxy.** Route all system traffic through a virtual network adapter, or use the system proxy.
- **Server selection.** Servers are shown on an interactive globe, with latency tests and an in-depth node check.
- **Per-service routing.** Modules for YouTube, Telegram, Discord, ChatGPT, Claude, Gemini, games and other services: follow the subscription rules, connect directly, block, or route through a chosen proxy group.
- **Presets for Russia.** Russian sites and apps bypass the VPN, a chosen browser for Russian sites bypasses it entirely, and Yandex telemetry is blocked.
- **Kill switch (Windows).** While enabled, the internet is reachable only through the VPN.
- **Remnawave support.** HWID, provider-managed settings and server descriptions.
- **Region check.** Shows how online services see your connection.
- **Automatic updates.** Signed updates are delivered through GitHub Releases.
- **Localization.** English, Russian and Chinese.

## Download

Installers are available on the [Releases](https://github.com/killmemisa/abysse/releases) page.

| Platform | Requirements | Package |
| --- | --- | --- |
| Windows | Windows 10 or 11, x64 | `Abysse_<version>_x64-setup.exe` |
| macOS | macOS 26 or later, Apple Silicon | `Abysse_<version>_aarch64.dmg` |

The macOS build is not notarized by Apple. On first launch, open **System Settings → Privacy & Security** and choose **Open Anyway**.

## Building from source

See [ABYSSE.md](ABYSSE.md).

## Privacy and security

[PRIVACY.md](PRIVACY.md) describes what the application does with your data. To report a vulnerability, follow [SECURITY.md](SECURITY.md).

## Acknowledgements

Abysse is based on [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev), runs the [Mihomo](https://github.com/MetaCubeX/mihomo) core and is built with [Tauri](https://github.com/tauri-apps/tauri). It also uses the Inter font, Twemoji, Three.js, Dashboard Icons, Simple Icons, checks from the ipregion scripts, the world-atlas map based on Natural Earth data, and the Loyalsoldier/geoip and MetaCubeX/meta-rules-dat databases with GeoLite data by MaxMind. The full list with licenses is in [THIRD_PARTY_NOTICES.md](src/public/THIRD_PARTY_NOTICES.md).

## License

[GPL-3.0-only](LICENSE)
