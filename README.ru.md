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

- **TUN или системный прокси.** Весь трафик через виртуальный сетевой адаптер или только программы, которые используют системный прокси.
- **Маршруты по сервисам.** YouTube, Telegram, Discord, ChatGPT, игры и другие сервисы — по правилам подписки, напрямую, через выбранную группу или в блок.
- **Глобус серверов.** Серверы на интерактивном глобусе, проверка задержки и глубокая проверка узла.
- **Kill switch (Windows).** Пока он включён, интернет доступен только через VPN.
- **Подписанные обновления.** Новые версии приходят из выпусков этого репозитория и ставятся, только если подпись верна.
- **Три языка.** Русский, английский и китайский.

## Загрузка

Установщик для вашей системы — на странице [Releases](https://github.com/killmemisa/abysse/releases/latest):

| | Система | Файл |
| --- | --- | --- |
| Windows | 10 или 11, x64 | `Abysse_<версия>_x64-setup.exe` |
| macOS | 26 или новее, Apple Silicon | `Abysse_<версия>_aarch64.dmg` |

> **Важно.** Приложение для macOS не заверено Apple. При первом запуске откройте «Системные настройки» → «Конфиденциальность и безопасность» и нажмите «Всё равно открыть».

Что приложение делает с вашими данными, описано в [PRIVACY.md](PRIVACY.md).

## Сборка

Abysse — приложение на Tauri 2: основа на Rust, интерфейс на React и TypeScript. Поставьте Node.js, pnpm и Rust тех версий, что указаны в `.tool-versions`, и выполните:

```bash
pnpm install --frozen-lockfile
pnpm prebuild    # скачивает ядро Mihomo и геобазы
pnpm dev         # запускает приложение в режиме разработки
pnpm build       # собирает установщик Windows; на Mac — pnpm build:macos
```

Особенности платформ, входные данные сборки и системная служба описаны в [ABYSSE.md](ABYSSE.md) (на английском).

---

<sub>Abysse — форк <a href="https://github.com/clash-verge-rev/clash-verge-rev">Clash Verge Rev</a>, распространяется под лицензией <a href="LICENSE">GPL-3.0</a>.</sub>
