# Abysse
<p align="center">
  <img src="./src-tauri/icons/128x128@2x.png" alt="Abysse" width="128" />
  <br>
  <br>
  <a href="https://github.com/killmemisa/abysse/releases">
    <img src="https://img.shields.io/github/v/release/killmemisa/abysse" alt="Release">
  </a>
</p>
<h3 align="center">Desktop VPN client for <a href="https://github.com/MetaCubeX/mihomo">Mihomo</a> on Windows and macOS</h3>
<p align="center">English · <a href="README.ru.md">Русский</a></p>

## Features

- [x] TUN mode and system proxy
- [x] Per-service routing modules for YouTube, Telegram, Discord, ChatGPT, games and more
- [x] Interactive globe with latency and in-depth node checks
- [x] Kill switch on Windows
- [x] Remnawave subscriptions: HWID, provider settings, server descriptions
- [x] Signed automatic updates
- [x] English, Russian and Chinese interface

## Screenshots
![Preview](./docs/preview.webp)

## Download

| Platform | Requirements | Package |
| --- | --- | --- |
| Windows | Windows 10 or 11, x64 | `Abysse_<version>_x64-setup.exe` |
| macOS | macOS 26 or later, Apple Silicon | `Abysse_<version>_aarch64.dmg` |

Installers are on the [Releases](https://github.com/killmemisa/abysse/releases) page. The macOS build is not notarized: on first launch, choose **Open Anyway** in System Settings → Privacy & Security. [PRIVACY.md](PRIVACY.md) describes what Abysse does with your data.

## Development

### Requirements

- **Node.js** 26, **pnpm** 12 and **Rust** 1.99 (pinned in `.tool-versions`)
- **Windows:** Visual Studio C++ build tools
- **macOS:** Xcode Command Line Tools

### Tech Stack

Abysse is built with Tauri 2 + React + TypeScript.

**Frontend:** React 19, MUI, Three.js

**Backend:** Rust, Tauri 2, Mihomo core, a system service for TUN mode

### Quick Start

```bash
git clone https://github.com/killmemisa/abysse.git
cd abysse
pnpm install --frozen-lockfile
pnpm prebuild
pnpm dev
```

### Commands

| Command | Description |
| --- | --- |
| `pnpm dev` | Run the app in development mode |
| `pnpm lint` | Run ESLint |
| `pnpm typecheck` | TypeScript type checking |
| `pnpm test` | Run unit tests |
| `pnpm build` | Build the Windows installer |
| `pnpm build:macos` | Build the macOS app and dmg |

Build inputs, the service and platform notes are described in [ABYSSE.md](ABYSSE.md).

## Credits

Based on [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) by the [Clash Verge Rev team](https://github.com/clash-verge-rev).
