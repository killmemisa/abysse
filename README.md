<p align="center">
  <img src="./src-tauri/icons/128x128@2x.png" alt="" width="112" />
</p>
<h1 align="center">Abysse</h1>
<p align="center">A desktop VPN client for Windows and macOS on the <a href="https://github.com/MetaCubeX/mihomo">Mihomo</a> core.</p>
<p align="center">
  <a href="https://github.com/killmemisa/abysse/releases/latest"><img src="https://img.shields.io/github/v/release/killmemisa/abysse?label=release&color=a855f7" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-555" alt="Windows and macOS">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/killmemisa/abysse?color=555" alt="License"></a>
</p>
<p align="center"><b>English</b> · <a href="README.ru.md">Русский</a></p>

<p align="center">
  <img src="./docs/preview.webp" alt="Abysse home screen" width="860" />
</p>

## Highlights

- **TUN or system proxy.** Route all traffic through a virtual network adapter, or only the apps that use the system proxy.
- **Per-service routing.** Send YouTube, Telegram, Discord, ChatGPT, games and other services by the subscription's rules, directly, through a chosen group, or block them.
- **Server globe.** Servers on an interactive globe, with latency tests and an in-depth node check.
- **Kill switch (Windows).** While it is on, the internet is reachable only through the VPN.
- **Signed updates.** New versions come from this repository's releases and install only with a valid signature.
- **Three languages.** English, Russian and Chinese.

## Download

Get the installer for your system from [Releases](https://github.com/killmemisa/abysse/releases/latest):

| | System | File |
| --- | --- | --- |
| Windows | 10 or 11, x64 | `Abysse_<version>_x64-setup.exe` |
| macOS | 26 or later, Apple Silicon | `Abysse_<version>_aarch64.dmg` |

> [!NOTE]
> The macOS app is not notarized by Apple. On first launch, open **System Settings → Privacy & Security** and choose **Open Anyway**.

What the app does with your data is described in [PRIVACY.md](PRIVACY.md).

## Building

Abysse is a Tauri 2 app: a Rust core with a React and TypeScript interface. Install Node.js, pnpm and Rust at the versions in `.tool-versions`, then:

```bash
pnpm install --frozen-lockfile
pnpm prebuild    # fetches the Mihomo core and the geodata
pnpm dev         # runs the app in development mode
pnpm build       # builds the Windows installer; on a Mac: pnpm build:macos
```

Platform notes, build inputs and the system service are covered in [ABYSSE.md](ABYSSE.md).

---

<sub>Abysse is a fork of <a href="https://github.com/clash-verge-rev/clash-verge-rev">Clash Verge Rev</a>, licensed under <a href="LICENSE">GPL-3.0</a>.</sub>
