# Abysse
<p align="center">
  <img src="./src-tauri/icons/128x128@2x.png" alt="Abysse" width="128" />
  <br>
  <br>
  <a href="https://github.com/killmemisa/abysse/releases">
    <img src="https://img.shields.io/github/v/release/killmemisa/abysse" alt="Release">
  </a>
</p>
<h3 align="center">VPN-клиент на ядре <a href="https://github.com/MetaCubeX/mihomo">Mihomo</a> для Windows и macOS</h3>
<p align="center"><a href="README.md">English</a> · Русский</p>

## Возможности

- [x] Режим TUN и системный прокси
- [x] Модули маршрутов для YouTube, Telegram, Discord, ChatGPT, игр и других сервисов
- [x] Интерактивный глобус, проверка задержки и глубокая проверка узла
- [x] Kill switch на Windows
- [x] Подписки Remnawave: HWID, настройки от провайдера, описания серверов
- [x] Подписанные автообновления
- [x] Интерфейс на русском, английском и китайском

## Скриншоты
![Главный экран](./docs/preview.ru.webp)

## Загрузка

| Система | Требования | Пакет |
| --- | --- | --- |
| Windows | Windows 10 или 11, x64 | `Abysse_<версия>_x64-setup.exe` |
| macOS | macOS 26 или новее, Apple Silicon | `Abysse_<версия>_aarch64.dmg` |

Установщики лежат на странице [Releases](https://github.com/killmemisa/abysse/releases). Сборка для macOS не заверена Apple: при первом запуске нажмите **Всё равно открыть** в «Системные настройки» → «Конфиденциальность и безопасность». Что Abysse делает с вашими данными, описано в [PRIVACY.md](PRIVACY.md).

## Разработка

### Требования

- **Node.js** 26, **pnpm** 12 и **Rust** 1.99 (версии закреплены в `.tool-versions`)
- **Windows:** Visual Studio C++ build tools
- **macOS:** Xcode Command Line Tools

### Технологии

Abysse написан на Tauri 2 + React + TypeScript.

**Интерфейс:** React 19, MUI, Three.js

**Основа:** Rust, Tauri 2, ядро Mihomo, системная служба для режима TUN

### Быстрый старт

```bash
git clone https://github.com/killmemisa/abysse.git
cd abysse
pnpm install --frozen-lockfile
pnpm prebuild
pnpm dev
```

### Команды

| Команда | Что делает |
| --- | --- |
| `pnpm dev` | Запуск приложения в режиме разработки |
| `pnpm lint` | Проверка ESLint |
| `pnpm typecheck` | Проверка типов TypeScript |
| `pnpm test` | Модульные тесты |
| `pnpm build` | Сборка установщика для Windows |
| `pnpm build:macos` | Сборка приложения и dmg для macOS |

Входные данные сборки, служба и особенности платформ описаны в [ABYSSE.md](ABYSSE.md) (на английском).

## Благодарности

Основан на [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) от [команды Clash Verge Rev](https://github.com/clash-verge-rev).
