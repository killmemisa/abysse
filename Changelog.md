## Abysse 1.1.2

- Settings → General: Simple mode hides advanced settings — subscription extensions, ports and DNS, tools and the service access check. Hidden settings keep working. New installations start with it on.
- Modules: while there are unsaved changes, Discard and Save changes stay at the bottom of the page wherever the list is scrolled.
- Modules → Order: routes that go DIRECT are green, and REJECT and BLOCK are red.
- The ring that stands in for a server's delay while it is measured is now as tall and as heavy as the digits it replaces.
- Home: an address in Crimea is shown in Russia on the globe and in the address card, as the services you reach see it.

## Abysse 1.1.1

- Home: the liquid glass of the connect button, the server card and the server list costs the computer far less: the window no longer sends the graphics card a new copy of it with every refresh of the screen.

## Abysse 1.1.0

- Settings: a new last tab, «About Abysse», with the version, the update check and its automatic checks, and links to the source code, the GPL-3.0 licence, the privacy notes, reporting a vulnerability and the Clash Verge Rev project. Tools no longer holds them.
- Settings → Look: a second interface style, Monochrome, dark or light. The planet becomes a crystal globe of water with snow, bubbles and clouds that swirl when you spin it, over a silver sky with bright smoke and glitter; panels and the sidebar are crystal glass lit from within, buttons and page titles are chrome, and the theme colour is its accent. The standard style stays as it was.
- Subscriptions: a subscription can no longer write its server and rule lists outside their own folder, open ports, a DNS server or tunnels on this computer, set the core's passwords, certificates, web interface or GEO addresses, or change the system clock; those parts are dropped before it is applied. After the update each subscription downloads its lists once more.
- Settings: a startup script runs only from a full path outside the folders Abysse and its service write to.
- Subscriptions: while the import window is open, a new import link no longer replaces the address you are about to confirm.
- Group icons from a subscription are downloaded the way the subscription is, through the VPN first, and the window no longer loads them from your own address.

## Abysse 1.0.21

- The background smoke no longer swirls after the cursor: moving the mouse, hovering and clicking leave it alone, and it keeps its own slow drift.
- Windows: the «Open UWP tool» setting is gone, and so is the third-party loopback utility it started, which Abysse may not distribute. Microsoft Store apps go through the VPN in TUN mode; the hint of the main button's setting now says that they do not with the system proxy.
- Abysse updates itself, on Windows and macOS: after the start and every six hours it looks for a new version, offers it in the sidebar with what changed, downloads it through the VPN, or directly when the VPN does not answer and the kill switch is off, and installs it when you ask. Settings → About has the check and the switch for automatic checks.
- Settings: the Wi-Fi icon and the taskbar clock in another time zone say «Windows 11 only» next to their names. On Windows 10 they are shown turned off and unavailable, with «Works only on Windows 11», instead of being hidden.
- Home: with Abysse Ping on, a group's own servers are checked in the order the list shows them, before the servers inside its nested groups, so a server listed right after «Fastest» is no longer checked last.
- Modules: the question on leaving with unsaved changes offers «Stay» on the left and «Save and leave» on the right. Saving applies the changes before the page closes; if it fails, the page stays open and shows the error as its own Save button does.
- Subscriptions: «Pin» in a subscription's menu puts it at the top of the list with a pin next to its name; pinned subscriptions keep an order of their own, which dragging in batch mode changes, and the pin stays through updates and restarts.
- Home: a server's description from the subscription, such as Remnawave's «Server description», is the second line of the server in the list and follows «Server» on the server card; the list's search finds servers by it too. Remnawave sends it to Abysse once the panel's Abysse rule counts Abysse among its extended clients.
- Windows 11: the Wi-Fi icon and the taskbar clock no longer stop working after they are turned off and on or Abysse restarts, which used to last until File Explorer restarted; on 22H2 the clock is no longer refused for an invisible character the taskbar leaves after the date.
- Windows 11: on 22H2 the «Wi-Fi icon with VPN» and the «Taskbar clock in another time zone» found nothing to draw over and left the taskbar as it was; they now read the tray and the clock the way that version writes them. When they still cannot draw, the log says what they found.
- Settings: the Wi-Fi icon and the taskbar clock in another time zone moved from Look to General → Language and region, right under the Windows settings; on systems without that taskbar nothing is shown there.
- Subscriptions: when a subscription's server answers neither through the VPN nor directly, «Update all» and the subscription's card say so in plain words instead of a technical error; under «VPN only» and «Direct only» they name the one way tried.
- Modules: add Google and Gmail after Gemini, also in an order you saved before. The Google card leaves YouTube, Gemini, Gmail and Discord’s uploads to their own cards, so each card keeps its route whatever the order.
- Windows 11: Settings → Appearance has an experimental «Taskbar clock in another time zone», off until you turn it on. The taskbar shows the time and date of the zone you choose while Windows keeps its own time zone, in the system's format and with daylight time by Windows' rules; the calendar from the clock and its tooltip stay in the system time zone. Turning it off or quitting Abysse brings the usual clock back, and a clock Abysse does not recognise is left as it is.
- Home: countries that other routes leave through, such as a module sent through another server or group, are outlined on the globe too, more faintly than the country of the selected server; a route that ends takes its outline with it.
- Home: a server hovered in the list is named at its country on the globe, also when the country has several servers; a country by itself reads «Servers: 2» instead of a bare 2 that looked like a server name.
- Windows 11: Settings → Appearance has an experimental «Wi-Fi icon with VPN», off until you turn it on. While TUN runs and the computer reaches the internet only through Wi-Fi, the taskbar shows the Wi-Fi icon instead of the wired one; to draw it, Abysse builds itself into the Windows taskbar, which an antivirus may notice. Turning it off or quitting Abysse brings the usual icon back.
- Modules: the Russian cards stand on a shelf of their own at the top, your own modules at the bottom. A new «Browser for Russia» card, on by default, sends Yandex Browser past the VPN whole, UDP and WebRTC included; another installed browser can be chosen instead, the card says when the chosen one is missing or is your default browser, and Yandex Browser stays past the VPN either way.
- Modules: a new «Yandex telemetry» card, on by default, blocks Yandex Metrica, AppMetrica and Yandex ad servers for every program, above the subscription’s own rules. Sign-in, sync, browser updates and Yandex’s static files are not touched.
- macOS: the server list, the connect button and the server card are frosted glass again: WebKit cannot draw their refraction and dropped the whole glass, so on the Mac they keep the frost without the bend.
- Settings windows use the interface's own text and status colours and its line icons for copy and edit instead of the filled Material ones.
- Switches, arrows, tabs and notices move without a springy overshoot, and switches, traffic bars and the delay test no longer glow.
- Empty-screen headings, small labels and window titles: no heavy weights, nothing smaller than 11 px and no tightened letter spacing.
- Captions, hints and subtitles of one sentence end without a full stop in every language; the Russian service update window is in Russian, and Russian units after a number read «24 ч», «8 шт.» instead of «24 часы», «8 Файлы».
- Connections, Logs, Diagnostics: column headings stand over their values, a log entry's time stays on one line, byte counts read «0 B/s» instead of «0.00 B/s», a missing value is always «—», and the two journal buttons in Diagnostics no longer overlap.
- Buttons look the same on every screen and in every window: secondary buttons and icon buttons are as bright as on Subscriptions, «Update geodata» and «Update all» in Groups and Rules are green like the subscription updates, «Clear» under closed connections is red like the journal's, a window has one main button, and filled buttons no longer cast a coloured glow.
- Subscriptions: «Use», «Update all» and the current subscription's «Update» are solid green, and the page's other buttons and icons no longer look dimmed.
- Subscriptions: a provider can choose the main button action, how subscriptions are updated, the kill switch on Windows and module routes in its subscription, also for one device by its HWID, and add an announcement and a «Support» button to the subscription card. Such settings say «set by subscription» and stay yours once you change them, with a button to bring the subscription’s value back; Settings → General → Subscription updates turns this off.
- Subscriptions: «Use», «Update all» and the current subscription's «Update» are green, and «Use» and the extensions' «Edit» no longer look dimmed.
- Subscriptions: right after an update a subscription no longer reads «updated in a few seconds».
- Settings → General → Subscription updates: the «only through a proxy» switch becomes «How subscriptions are updated» with three routes. The new default, for every installation including those where the switch was on, sends the request through the VPN first and makes one direct request when that brings nothing, so a fixed subscription still arrives after every server has stopped working; the subscription card says when an update went without the VPN. «VPN only» is the earlier strict mode, «Direct only» always updates without the VPN. A subscription no longer has proxy switches of its own, and the «How to update» menu next to its «Update» button is gone.
- Home: the connection timer counts from when the connection came up, also after a silent start at sign-in, instead of from the moment the window was first opened.
- macOS: the menu bar shows the Abysse planet instead of the icons left over from Clash Verge Rev; it is dimmed while disconnected and carries a dot under TUN.
- Modules: add TikTok, Epic Games, Battle.net and Minecraft; the Minecraft card also covers its Xbox sign-in.
- Settings → General → Subscription updates: the «only through a proxy» switch becomes «How subscriptions are updated» with three routes. The new default, also for existing installations where the switch was off, sends the request through the VPN first and makes one direct request when that brings nothing, so a fixed subscription still arrives after every server has stopped working; the subscription card says when an update went without the VPN. «VPN only» is the earlier strict mode, «Direct only» always updates without the VPN. A subscription no longer has proxy switches of its own, and the «How to update» menu next to its «Update» button is gone.
- Windows: after an update moves Abysse from another folder into Program Files, launch at sign-in and `abysse://` links work right away instead of only after the app has been opened once.
- Windows: when the administrator prompt of «Remove service» is declined, the VPN comes back by itself and a plain sentence says that the service stayed as it was; with the kill switch on, the refusal says to turn it off first.
- Windows: uninstalling now removes the startup task too, and its last screen names only what really stayed behind: nothing when everything is gone, and never the subscriptions and settings you chose to keep.
- Windows: the System and Mixed TUN stacks pass TCP again. The service admits the tunnel's own connections to the core on any network, whatever fake IP range the subscription or the DNS settings use, and the local port stays closed to public networks.
- Home: while a new subscription is applied for the first time, the button in the «Add subscription» window no longer reads «Retry activation».
- Windows: when the administrator prompt for the Abysse service is declined, the setup card and the notices say so in plain words instead of showing the raw system error.
- Region check: when the server answers nothing at all, the IPv6 line says that the connection failed instead of «The server has no IPv6».
- A subscription's DNS outbound, such as «DNS-OUT», is no longer counted among its servers or offered as a route for a module.
- Modules: a subscription used for the first time starts from the previous one's switches, direct and blocked routes and your own modules instead of the defaults; routes to a particular server or group stay with their subscription.
- Modules: an update no longer switches «Russian sites» off in a subscription where version 1.0.7 or 1.0.8 kept it on by default.
- A subscription without its own DNS servers no longer makes the core ask Chinese public resolvers directly from your address: names of sites that go direct and of the servers themselves go to the system DNS, all others to encrypted DNS through the server.
- Windows: Abysse always installs into Program Files: setup offers no other folder, and an installation an older version put elsewhere, such as on another drive, moves there on update with subscriptions and settings kept instead of failing with «Cannot verify … (1)».
- Windows: when setup cannot continue it says why in its own language, and a silent run writes the reason to a log next to the setup file.
- The local port opens with its password again once the system proxy is turned off, and its panel says so when a port that should be open doesn't answer.
- Home: «Connect» after an interrupted VPN connection starts the core again instead of first switching the tunnel off.
- Windows: quitting with the Kill switch on asks before releasing the protection, and setup closes a running Abysse by itself with the Kill switch left on, so nothing goes direct while an update replaces the files.
- With the system proxy on, the local port answers only programs on this computer, even when access from the local network is allowed; other devices get the port only with a password, and on Windows only on a network marked Private.
- Windows: uninstalling with «Delete my data» now really deletes subscriptions, settings and logs, and either way no startup task, `abysse://` link handler, «Uninstall Abysse» shortcut or service data folder is left behind.
- Windows: setup no longer needs the Visual C++ runtime, so Abysse installs on a clean Windows without the internet and always shows its own setup window.
- Settings → Network: «Main button action» chooses what the button on Home turns on, TUN mode or the system proxy alone; with the system proxy Home notes that games, calls and other UDP go direct.
- Home calls the VPN connected only once the selected server answers through it; otherwise it says that the server isn't responding, refused the connection or can't be reached, or that without a subscription or a selected server traffic goes direct. Service setup no longer turns TUN on before there is a subscription.
- Reality nodes connect to current Xray servers that require the post-quantum X25519MLKEM768 key exchange, as browsers and Xray clients use it: a node whose subscription doesn't decide offers it; Settings → Network can turn this off for an old server.
- Settings → Server check can add a deep check button to the server list: it downloads 1 MB through each listed server in turn and shows which servers stop the transfer after the first kilobytes, the way Russian DPI freezes connections, although their delay looks fine; off by default.
- Modules: the new built-in «Russian sites» module, off by default, sends Russian sites (the Russian site list and the .ru, .su and .рф domains, except Russian media blocked in Russia) directly once its card's switch is on, so they never see the server's address.
- Modules: the new built-in «Russian apps» module, on by default, sends Russian programs such as MAX, VK Messenger, VK Calls, Yandex Disk, Yandex Music, Telemost, 2GIS, 1C and SaluteJazz directly by their process names; browsers and antivirus programs are left out, since other traffic passes through them too.
- Modules: the «Russian sites» and «Russian apps» cards have a switch: on sends that traffic directly, off leaves it to the subscription's rules.
- Unless the system proxy needs it, the local proxy port stays closed, connected or not, so programs on the computer can't use it to learn the server's address; Settings → Network can open it for programs set up by hand, with a password and without UDP.
- Windows: the TUN Kill switch keeps the router, printers and other devices of your local network reachable unless you turn that off in its settings; DNS requests to the router stay blocked.
- Windows: while the TUN Kill switch is on, Strict Route steps aside, since the kill switch already keeps DNS and IPv6 inside the tunnel, so programs that reach `localhost` over IPv6 (`::1`) work; your Strict Route choice returns when protection is released.
- Modules: a route set by site now also applies to apps that resolve names themselves, such as a browser with encrypted DNS; a subscription without a sniffer gets one that only reads the site name.
- Modules now come after the rules at the start of a subscription that send traffic direct or block it, such as the local network, Russian sites and ads, and still before all its proxy rules, so those destinations never go through a module's server.
- TUN uses the Mips stack by default, with DNS Mode Hijack on Windows and macOS, and every installation switches to both once on update, whatever was set before; a later choice in TUN settings stays. On Windows Strict Route is on by default too, so DNS queries no longer leak past the tunnel.
- macOS: with TUN on, names a subscription sends to the system DNS are answered by the network's own DNS servers in every DNS mode, as on Windows; a crash in DNS Mode Auto no longer leaves the Mac asking the Chinese 114.114.114.114, and the first start of this version puts back the DNS an earlier crash left behind.
- Use the core that comes with an app update when it is newer than one installed earlier from Settings.
- Update the bundled Mihomo core to v1.19.34; the DNS Mode choice in TUN settings now takes effect.
- Windows: show the installer and uninstaller in a new setup window with the real stage and progress, and an explicit choice about deleting personal data when removing; the standard pages remain if it cannot start.
- Windows: the app, its installer and the setup window now show the ringed planet the app itself shows; the tray icon stays as it was.
- Add an opt-in TUN Kill switch to Windows Stable: Settings list what turning it on needs, the saved choice and the service's last confirmation, and can release the block while the core is stopped.
- Windows: show one notice at the bottom right when the core stops unexpectedly; it follows the Windows notification settings and opens the connection state when clicked.
- Redesign the main window around a live globe: Home, Connections, Logs and Settings follow the new Orbita layout, and Home shows a connection only as the core reports it.
- Keep the globe from loading the graphics card: it stops while the window is minimized, in the tray or behind other windows, where the interface's animations rest too, and an idle window no longer redraws it at the monitor's full refresh rate.
- Draw routes on the Home globe to the exit countries of the servers carrying traffic now; they start where your own address places you, or from the country you choose in Settings.
- Hover over yourself or the connected server on the Home globe to see the provider, organization, location and time zone of the address, and the address itself once you reveal it; yours is looked up past the VPN once, after the first subscription is added (or on every connection if you turn that on in Settings), the server's through that server.
- Add Settings → Language and region: place yourself on the globe automatically by your own address or by a country you choose, and see the Windows language and time settings, which Abysse only displays.
- Add Region check to the sidebar: run every check of the ipregion scripts (GeoIP databases, platforms, CDN, availability and AI services) through a chosen server and see the exit addresses and the country most of them name, without switching your route, modules or protection.
- Choose how the planet looks in Settings → Appearance.
- Show the icon of the service next to a host and the icon of the program next to its name in Connections, from a collection shipped with the app, with light versions of dark logos so they stay visible; nothing is downloaded while you look at connections.
- Open Modules from the new sidebar to set and prioritize routes for 15 services and your own domains or apps per subscription; each card shows its service's icon, and a saved route applies to already open connections at once.
- Add an opt-in Windows Alpha module for showing the physical Wi-Fi signal in the existing taskbar network icon during TUN use, without Windhawk.
- Add a separate Windows Abysse Alpha edition with an experimental, opt-in TUN Kill switch.
- Add Apple Silicon support for macOS 26+, including TUN setup, subscription HWID, and core updates with rollback.
- Ask before importing a subscription from an `abysse://` link, showing its address and name; nothing is downloaded until you confirm, and the link name is no longer sent to the subscription server.
- Send subscription HWID and device headers only over HTTPS and never to another host after a redirect.
- Keep subscription URL tokens and credentials out of error messages, logs and redirect referers.
- Keep the user agent, proxy route, timeout and certificate options of a new subscription for its later updates.
- Retry a scheduled subscription update shortly after a proxy-only failure instead of waiting a whole interval.
- Stop subscription and core downloads from accepting a certificate the system refused, such as a revoked one.
- Generate a random external controller secret; an empty or old built-in secret is replaced on first launch, so external dashboards need the new one from Settings.
- Stop allowing third-party dashboard sites to reach the external controller by default and ship the Web UI list empty; origins and links you saved are kept.
- Restrict the interface to dropped YAML profiles, its own icon folder and the IP lookup services instead of all files and hosts.
- Remove developer tools and the Dev Tools entry from the stable build; they remain in Alpha.
- Clear the system proxy when the core crashes without the service, so other apps keep their connection, and finish an incomplete clear on exit.
- Detect a stopped or unresponsive service in about half a minute instead of several minutes.
- Remove the Abysse auto-launch tasks when uninstalling on Windows, and restore the task on startup after the app is moved or reinstalled while auto-launch is enabled.
- Refuse to restore a backup that would replace the local startup script or supply the command it runs.
- Identify WebDAV backup requests as Abysse instead of Clash Verge.
- Validate a profile, merge or script file before it replaces the saved one, so a failed save keeps the previous file intact.
- Show latency results only for the server they were measured for, and stop a running latency check when the active subscription changes.
- Fix profile icon downloads that could hang or load oversized files, icons with query parameters in their URL not being cached, and icon URLs appearing in error messages.
- Fix the hover delay field in layout settings dropping digits typed in quick succession.
- Fix case-sensitive log search matching the wrong letter case.
- Fix a one-off speed spike in the Connections list when returning to it after a pause.

## Abysse 0.4.18

- Clarify GEO update history, retain download errors across restarts, and wait for the core before scheduled updates.
- Unified settings dialogs with readable controls, aligned fields, compact layouts, and consistent scrolling.

## Abysse 0.4.17

- Unify subscription dialogs with readable fields, compact editors, aligned lists, and consistent action sizes.

- Restyle logs with aligned columns, a borderless table, and equally sized toolbar buttons.

- Add optional proxy-only subscription and provider updates with explicit one-time direct recovery.

- Show process names in light green in both connection views.
- Align the ping URL selector width with the expected status and timeout fields.
- Remember the successful subscription format so refreshes no longer repeat the initial format negotiation.

## Abysse 0.4.16

- Request full Mihomo subscriptions with an Abysse-only identity and show clear errors without subscription contents.

## Abysse 0.4.15

- Schedule background GEO updates every 24 hours by default, with the same interval presets as subscriptions.
- Keep log archives until storage limits are exceeded instead of deleting them by age.
- Add subscription update presets and an option to follow each provider's interval.
- Give connection rows rounded hover highlights and more space beside their actions.
- Use a clear circular arrow for profile updates and identify subscription requests as Abysse/version.

## Abysse 0.4.14

- Keep Abysse Ping results without time expiry and show available transport/security details with latency color indicators.
- Add a shared subscription and HTTP proxy provider auto-update schedule, enabled by default every two hours.
- Show the subscription HWID with a copy action and make the rule editor more compact.
- Align Connections separators with the page header, enlarge row actions and simplify view controls.
- Add default-on log storage protection and rename System settings to General.
- Give Connections a borderless layout, larger text and a compact help tooltip.
- Show server protocols and borderless latency values with reset-on-test, a checking spinner and clear unavailable results.
- Add GEO database updates, the last successful update date and optional background updates on app startup in System settings.
- Restyle notifications and errors, move notifications to the bottom right and make keyboard focus outlines thinner.
- Distinguish subscription update and restart icons and report their results consistently.
- Add optional Koala-compatible device identification for subscriptions, enabled by default, with clear device-limit errors.
- Match scrollbars to the selected accent color.
- Align the server picker heading and match its background to the Subscriptions page.

## Abysse 0.4.13

- Stop repeated restarts after Windows service installation and show readable setup errors while waiting for the core.

## Abysse 0.4.12

- Fix Windows crashes when enabling TUN and resume interrupted service setup with automatic TUN activation and restart.
- Fill the Windows taskbar icon with an edge-to-edge dark background, transparent rounded corners and a clearer black-hole symbol.

## Abysse 0.4.11

- Require the expected HTTP status in Abysse Ping, with a configurable status for custom URLs and a clear failed-check label.
- Separate page headers from content with inset dividers on Subscriptions, Connections, Logs and Settings.

## Abysse 0.4.10

- Group setting actions beside their controls with compact icons and a subtle separator.
- Replace the Windows app and installer icon with the approved transparent black-hole artwork.
- Reduce server latency badges, figures and loading indicators to match the compact interface.

## Abysse 0.4.9

- Enable Abysse Ping by default while preserving an explicitly saved choice.
- Compact server-picker controls and spacing, keeping the ping button stable during checks and cooldown.
- Simplify subscription entry to paste and add actions with subscription-specific icons.
- Remove the connection traffic summary and active-row totals, and align rows with sticky column headings.
- Show Abysse Ping guidance in an information popover and reuse the subscription input on first launch.
- Align log filters and expand the log list to match the page layout.
- Left-align connection transfer headings and values within their columns.

## Abysse 0.4.8

- Reduce server-name and latency text while keeping the shared interface font.
- Redesign Connections with transfer statistics, structured rows and refreshed details.
- Rebuild the subscription input with inline paste, clear, create and import controls.
- Hide Diagnostics navigation and configuration extensions without disabling their functions.
- Align setting actions in a shared column and unify their icons across system and core settings.

## Abysse 0.4.7

- Remove documentation, GitHub and Telegram shortcuts from Settings.
- Align TUN and system proxy controls with the other system setting rows.
- Rename the custom cursor setting to Abysse.
- Keep the Settings page stationary when switching its tabs.

## Abysse 0.4.6

- Bundle Inter for consistent interface and server-name typography on Windows.
- Match server-name weight and smoothing to the rest of the interface.

## Abysse 0.4.5

- Reduce the shared Abysse Ping cooldown to 10 seconds.
- Check the active subscription once on application startup with Abysse Ping enabled.
- Narrow the server picker and improve server text size and latency contrast.
- Animate active latency checks, batch progress and new measurement results.

## Abysse 0.4.4

- Add Abysse Ping with sequential proxy checks, an 8-second timeout and a shared 30-second cooldown.
- Disable background checks in Abysse Ping and test a newly added subscription once after activation.
- Add HTTP measurement types, test URL, timeout and automatic-check settings under System.

## Abysse 0.4.3

- Adopt a new typography, frameless controls, navigation, rows, dialogs and interface animations.
- Replace the legacy theme editor with hue, brightness, cosmic background, depth and cursor settings.
- Enable and save TUN after verified first-launch service installation before restarting.

## Abysse 0.4.2

- Use consistent interface typography and align subscription controls and the sidebar logo.
- Make the home server selector more compact.
- Move Settings to the bottom of the sidebar and keep proxy groups, rules and availability tests under Settings > Tools.
- Disable IPv6 and enable Windows auto-launch by default for new configurations.

## Abysse 0.4.1

- Guide Windows users through TUN service installation on first launch and restart after verification.
- Add subscriptions from a dialog on the home screen without changing pages.
- Apply the Abysse icon to the uninstaller and refresh Windows icons after installation.

## Abysse 0.4.0

- Recover the Windows interface after WebView2 exits or remains unresponsive, without restarting the core.
- Add manual stable Mihomo updates and rollback to the previous core under System settings.
- Enlarge home screen controls, traffic statistics and the subscription server picker.

## Abysse 0.3.0

- Unify subscriptions, connections, settings and dialogs with the Abysse theme, compact controls and thin scrollbars.
- Add live transfer statistics and subscription usage beside the home screen server selector.
- Copy connection hosts with a left click and open details with a right click.
- Allow Advanced navigation to collapse while a nested page is open.
- Replace application and tray icons with the purple black hole design.

## Abysse 0.2.0

- Add a cosmic home screen with a single TUN connection button.
- Add a subscription server list with search and latency sorting.
- Keep Connections and Logs in the sidebar and move technical controls into Diagnostics and Advanced.

## v2.5.7
## v2.5.9

- **Mihomo(Meta) 内核升级至 v1.19.33**

<details>
<summary><strong> 🐞 修复问题 </strong></summary>

- 修复规则扩展包含空列表项时，「编辑规则」界面报错的问题
- 修复 重启应用后定时自动备份不执行的问题
- 修复托盘测速与代理页行为不一致的问题，移除托盘「测试延迟」入口
- 修复通过 URL 导入订阅时，即使导入的订阅并非当前使用的订阅，也会重新加载当前配置
- 修复 首页 网站测速失败后卡片一直显示测试中
- 修复 代理 页展开分组后不显示最新测速结果，需切换节点才刷新
- 修复 代理 在全局模式下无法展开节点组
- 修复 自定义 CSS 无法修改编辑器字体和字号的问题
- 修复 WebDAV 设置清空后无法保存

**🍎 macOS**

- macOS：修复 Bigsur 上首页测速和流量图无法显示的问题

**🐧 Linux**

- Linux：修复 deb/rpm 安装包错误包含多余的 `frontend-contract` 可执行文件，导致下游重新打包失败的问题

</details>

<details>
<summary><strong> ✨ 新增功能 </strong></summary>

- 新增虚拟网卡设置的「DNS 模式」选项，支持配置 mihomo 系统 DNS 行为
- 新增「IP 信息」自动刷新开关，关闭后仍可手动刷新
- 新增 Muse AI 解锁检测，针对 Muse AI 特有的 Cloudflare 人机验证增加「Risky」状态标记

</details>

<details>
<summary><strong> 🚀 优化改进 </strong></summary>

- 优化「链式代理」：开启前需确认网速影响提示，空面板新增「关闭」按钮

**🖥️ Windows**

- Windows 系统代理默认绕过 `*.local` 域名，访问局域网设备的 `.local` 主机名时不再经过代理

</details>
