<p align="center">
  <img src="./src-tauri/icons/128x128@2x.png" alt="" width="112" />
</p>
<h1 align="center">Abysse</h1>
<p align="center">VPN-клиент для Windows и macOS на ядре <a href="https://github.com/MetaCubeX/mihomo">Mihomo</a>.</p>
<p align="center">
  <a href="https://github.com/killmemisa/abysse/releases/latest"><img src="https://img.shields.io/github/v/release/killmemisa/abysse?label=release&color=a855f7" alt="Последний выпуск"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-555" alt="Windows и macOS">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/killmemisa/abysse?color=555" alt="Лицензия"></a>
</p>
<p align="center"><a href="README.md">English</a> · <b>Русский</b></p>

<p align="center">
  <img src="./docs/preview.ru.webp" alt="Главный экран Abysse" width="860" />
</p>

## Главное

- **TUN или системный прокси**
- **Маршруты по сервисам** — YouTube, Telegram, Discord, ChatGPT, игры: напрямую, в блок или через группу
- **Глобус серверов** с проверкой задержки и глубокой проверкой узла
- **Kill switch** на Windows
- **Простой режим**, который прячет расширенные настройки
- **Подписанные автообновления**
- Русский, английский и китайский

## Загрузка

[Releases](https://github.com/killmemisa/abysse/releases/latest): Windows 10/11 x64 и macOS 26+ на Apple Silicon.

> **Важно.** Приложение для macOS не заверено Apple: при первом запуске нажмите **Всё равно открыть** в «Системные настройки» → «Конфиденциальность и безопасность».

Приватность: [PRIVACY.md](PRIVACY.md).

## Сборка

Приложение на Tauri 2: основа на Rust, интерфейс на React. Версии Node.js, pnpm и Rust — в `.tool-versions`.

```bash
pnpm install --frozen-lockfile
pnpm prebuild
pnpm dev      # или: pnpm build / pnpm build:macos
```

Подробнее: [ABYSSE.md](ABYSSE.md) (на английском).

---

<sub>Форк <a href="https://github.com/clash-verge-rev/clash-verge-rev">Clash Verge Rev</a> под лицензией <a href="LICENSE">GPL-3.0</a>.</sub>
