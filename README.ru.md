# Abysse

[English](README.md) · Русский

Abysse — VPN-клиент для Windows и macOS на ядре [Mihomo](https://github.com/MetaCubeX/mihomo). Это форк [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev), он распространяется под лицензией GPL-3.0.

## Возможности

- **TUN и системный прокси.** Весь трафик системы идёт через виртуальный сетевой адаптер или через системный прокси.
- **Выбор сервера.** Серверы показаны на интерактивном глобусе, есть проверка задержки и глубокая проверка узла.
- **Маршруты по сервисам.** Модули для YouTube, Telegram, Discord, ChatGPT, Claude, Gemini, игр и других сервисов: по правилам подписки, напрямую, блокировка или через выбранную группу прокси.
- **Набор для России.** Российские сайты и приложения идут мимо VPN, выбранный браузер для российских сайтов — целиком мимо VPN, телеметрия Яндекса блокируется.
- **Kill switch (Windows).** Пока он включён, интернет доступен только через VPN.
- **Поддержка Remnawave.** HWID, настройки от провайдера и описания серверов.
- **Проверка региона.** Показывает, как онлайн-сервисы видят ваше подключение.
- **Автообновление.** Подписанные обновления приходят через GitHub Releases.
- **Языки.** Русский, английский и китайский.

## Загрузка

Установщики лежат на странице [Releases](https://github.com/killmemisa/abysse/releases).

| Система | Требования | Пакет |
| --- | --- | --- |
| Windows | Windows 10 или 11, x64 | `Abysse_<версия>_x64-setup.exe` |
| macOS | macOS 26 или новее, Apple Silicon | `Abysse_<версия>_aarch64.dmg` |

Сборка для macOS не заверена Apple. При первом запуске откройте **Системные настройки → Конфиденциальность и безопасность** и нажмите **Всё равно открыть**.

## Сборка из исходников

См. [ABYSSE.md](ABYSSE.md) (на английском).

## Приватность и безопасность

Что приложение делает с вашими данными, описано в [PRIVACY.md](PRIVACY.md). Об уязвимостях сообщайте по [SECURITY.md](SECURITY.md).

## Благодарности

Abysse основан на [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev), работает на ядре [Mihomo](https://github.com/MetaCubeX/mihomo) и собран на [Tauri](https://github.com/tauri-apps/tauri). Ещё в нём используются шрифт Inter, Twemoji, Three.js, Dashboard Icons, Simple Icons, проверки из скриптов ipregion, карта world-atlas по данным Natural Earth, базы Loyalsoldier/geoip и MetaCubeX/meta-rules-dat с данными GeoLite от MaxMind. Полный список с лицензиями — в [THIRD_PARTY_NOTICES.md](src/public/THIRD_PARTY_NOTICES.md).

## Лицензия

[GPL-3.0-only](LICENSE)
