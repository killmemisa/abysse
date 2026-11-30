<p align="center">
  <img src="./src-tauri/icons/128x128@2x.png" alt="" width="112" />
</p>
<h1 align="center">Abysse</h1>
<p align="center">Desktop VPN client for Windows and macOS on the <a href="https://github.com/MetaCubeX/mihomo">Mihomo</a> core.</p>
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

- **TUN or system proxy**
- **Per-service routing** — YouTube, Telegram, Discord, ChatGPT, games: direct, blocked or via a group
- **Server globe** with latency and deep node checks
- **Kill switch** on Windows
- **Simple mode** that hides advanced settings
- **Signed auto-updates**
- English, Russian and Chinese

## Download

[Releases](https://github.com/killmemisa/abysse/releases/latest): Windows 10/11 x64 and macOS 26+ on Apple Silicon.

> [!NOTE]
> The macOS app is not notarized: on first launch, choose **Open Anyway** in System Settings → Privacy & Security.

Privacy: [PRIVACY.md](PRIVACY.md).

## Building

Tauri 2 app with a Rust core and a React interface. Node.js, pnpm and Rust versions are in `.tool-versions`.

```bash
pnpm install --frozen-lockfile
pnpm prebuild
pnpm dev      # or: pnpm build / pnpm build:macos
```

Details: [ABYSSE.md](ABYSSE.md).

---

<sub>A fork of <a href="https://github.com/clash-verge-rev/clash-verge-rev">Clash Verge Rev</a>, licensed under <a href="LICENSE">GPL-3.0</a>.</sub>
