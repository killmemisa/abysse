# Abysse

[Русский](#русский) · [English](#english)

## Русский

Abysse — приложение для подключения по подпискам Mihomo (Clash Meta) на Windows и macOS. Оно выросло из [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) и открыто под той же лицензией GPL-3.0.

- Одна кнопка: подключение через TUN (весь трафик компьютера) или через системный прокси.
- Серверы на глобусе, проверка задержки и глубокая проверка узла.
- Модули: свой маршрут для YouTube, Telegram, Discord, ChatGPT, Claude, Gemini, игр и других сервисов — по правилам подписки, напрямую, блокировать или через группу из подписки.
- Полка «Для России»: российские сайты и приложения идут напрямую, есть отдельный браузер для российских сайтов и блокировка телеметрии Яндекса.
- Kill switch на Windows: пока он включён, без VPN интернет не работает.
- Подписки Remnawave: HWID, настройки от провайдера и описания серверов.
- Проверка региона: как сервисы видят ваше подключение.
- Интерфейс на русском, английском и китайском.

### Загрузка

Установщики лежат на странице [Releases](https://github.com/killmemisa/abysse/releases).

Требования:

- Windows 10 или 11, x64;
- macOS 26 или новее на Apple Silicon.

### Сборка

Как собрать Abysse из исходников, написано в [ABYSSE.md](ABYSSE.md).

### Благодарности

Abysse стоит на работе других проектов. Основа — [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev), ядро — [Mihomo](https://github.com/MetaCubeX/mihomo), оболочка — [Tauri](https://github.com/tauri-apps/tauri). Ещё в Abysse используются шрифт Inter, Twemoji, Three.js, Dashboard Icons, Simple Icons, проверки из скриптов ipregion, карта world-atlas по данным Natural Earth, базы Loyalsoldier/geoip и MetaCubeX/meta-rules-dat с данными GeoLite от MaxMind. Полный список с лицензиями — в [THIRD_PARTY_NOTICES.md](src/public/THIRD_PARTY_NOTICES.md).

### Лицензия

[GPL-3.0-only](LICENSE).

## English

Abysse is a desktop app for Mihomo (Clash Meta) subscriptions on Windows and macOS. It grew out of [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) and stays open under the same GPL-3.0 license.

- One button connects through TUN (all of the computer's traffic) or through the system proxy.
- Servers on a globe, latency tests and a deep node check.
- Modules give YouTube, Telegram, Discord, ChatGPT, Claude, Gemini, games and other services a route of their own: by the subscription's rules, direct, blocked or through a group of the subscription.
- A «For Russia» shelf sends Russian sites and apps direct, with a separate browser for Russian sites and a block on Yandex telemetry.
- Kill switch on Windows: while it is on, there is no internet without the VPN.
- Remnawave subscriptions: HWID, settings from the provider and server descriptions.
- Region check: how services see your connection.
- Interface in Russian, English and Chinese.

### Download

Installers are on the [Releases](https://github.com/killmemisa/abysse/releases) page.

Requirements:

- Windows 10 or 11, x64;
- macOS 26 or later on Apple Silicon.

### Build

[ABYSSE.md](ABYSSE.md) explains how to build Abysse from source.

### Acknowledgements

Abysse stands on the work of other projects. It is based on [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev), runs the [Mihomo](https://github.com/MetaCubeX/mihomo) core and is built with [Tauri](https://github.com/tauri-apps/tauri). It also uses the Inter font, Twemoji, Three.js, Dashboard Icons, Simple Icons, the checks of the ipregion scripts, the world-atlas map from Natural Earth data, and the Loyalsoldier/geoip and MetaCubeX/meta-rules-dat databases with GeoLite data by MaxMind. The full list with licenses is in [THIRD_PARTY_NOTICES.md](src/public/THIRD_PARTY_NOTICES.md).

### License

[GPL-3.0-only](LICENSE).
