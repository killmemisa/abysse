# Privacy

**Applies to:** Abysse, a fork of Clash Verge Rev 2.5.9 for Windows x64
and macOS (Apple Silicon), version 1.1.3 of this source tree.

**Last updated:** 2026-12-03

This document describes what the application code does with your data. It was
written by reading the source, not by capturing network traffic, and it covers
the application itself. It does not cover the Mihomo core's own behavior beyond
what the application configures, the Windows service, the system WebView, or
third-party servers. It is not a legal policy.

## 1. Summary

- The source contains no telemetry, analytics, crash reporting or advertising
  code, and no account system. Every outbound request that the application code
  makes itself is listed in Section 2.
- Configuration, subscriptions, logs and backups are stored on your own device
  (Section 3). Nothing is uploaded unless you configure WebDAV and start an
  upload (Section 2.10).
- Several requests happen without any action from you: downloading
  subscriptions on a schedule when an interval is known, updating GEO
  databases, Abysse Ping tests, checking GitHub for a new version of Abysse,
  one lookup of your own IP address after the first subscription is added,
  and, while the Home page is open and the VPN is on, checks of the selected
  server and a lookup of its exit address (Sections 2.7 and 2.8). Section 5
  lists the switches.
- A new version of Abysse is downloaded and installed only when you agree, and
  only if its signature matches the key built into the application
  (Section 2.6).

## 2. Network connections made by the application

### 2.1 Subscription downloads

When you add a subscription, refresh it, or a scheduled refresh runs, the
application downloads the subscription URL you supplied. Its default
`User-Agent` is `abysse/<version>`; a per-subscription custom `User-Agent`
replaces it. If the response is not a usable profile, the application makes a
second request to the same address with `/mihomo` appended to the path.

One setting, "How subscriptions are updated", chooses the route for all
subscriptions and for the HTTP proxy providers inside them, which the core
downloads. "VPN first, then directly" (the default) asks through the VPN, via
the currently selected server, and makes one direct attempt when that brings
no subscription; a scheduled refresh first retries the VPN up to three times,
20 seconds apart. "VPN only" never asks directly; when it fails, an "Update
directly" button makes one direct attempt without changing the setting.
"Direct only" always asks directly. There are no per-subscription routes.
While the core runs, both kinds of request pass through local inbounds of the
core reserved for Abysse (Section 2.12).

The subscription provider sees your IP address (or the VPN server's address
when the request goes through the VPN), the request URL, the `User-Agent`, and
the device headers of Section 2.2 if they are enabled. A subscription URL that
contains a user name and password is sent as HTTP Basic authentication.

A scheduled refresh requires an interval: either one set globally, one set on
the subscription, or one announced by the provider in its
`profile-update-interval` header. With no interval, nothing repeats. The
global switch "Update subscriptions and providers automatically" is on by
default.

The response headers can also carry an announcement (`announce`), an HTTPS
support link (`support-url`) and settings for Abysse: the main button action
(`abysse-main-button`), the route above (`abysse-subscription-route`), on
Windows the kill switch (`abysse-kill-switch`), and routes of built-in modules
(`abysse-module-<id>`: as the subscription's rules decide, through one of its
groups, directly or blocked). While "Let the subscription configure Abysse" is
on (default), the active subscription's values apply to those settings unless
you have changed them yourself, so a provider can make subscription updates go
directly, turn the kill switch off or send a module's traffic past the VPN.
Other `abysse-` headers are ignored.

### 2.2 Device headers (HWID)

The setting "Send HWID to subscriptions" is on by default. When it is on, a
subscription request carries these headers, which exist only on Windows and
macOS:

- `x-hwid`: the first 16 hexadecimal characters of the SHA-256 of the Windows
  `MachineGuid` (registry), or of the macOS `IOPlatformUUID`. The raw value is
  not sent.
- `x-device-os`: `Windows` or `macOS`.
- `x-ver-os`: the Windows display version or build number, or the macOS product
  version.
- `x-device-model`: the Windows product name, or the macOS hardware model.

They are sent only when the subscription URL is HTTPS, and only to that URL's
own scheme, host and port. A redirect to another host (or to plain HTTP) is
followed without them, and the previous URL is not forwarded as a `Referer`.
On other platforms no device headers exist. A provider can answer with a
device-limit or "not supported" header, which the application reports as an
error. Turning the setting off sends none of these headers. The HWID is also
displayed in Settings so you can copy it.

Requests that the Mihomo core makes for proxy or rule providers listed inside a
profile are made by the core, not by this code, and the application adds no
device headers to them.

### 2.3 GEO databases

When "Update GEO databases automatically" is on (default), the application
asks the core to update its GEO databases, at most once per chosen interval
(default 24 hours), and again when you press "Update GEO databases". The core
downloads them from its standard addresses: a subscription cannot change them,
since the application drops a profile's `geox-url`. The profile's own
`geo-auto-update` is forced off.

### 2.4 Proxy core updates (on request only)

The application contacts `https://api.github.com/repos/MetaCubeX/mihomo/releases`
to look for a stable Mihomo release only when you press the check button, and
downloads `https://github.com/MetaCubeX/mihomo/releases/download/...` only when
you start the update. It tries the core first, through a local inbound reserved
for Abysse that follows your profile's rules, then the system proxy, then a
direct connection.

### 2.5 Group and test icons

A proxy group in a profile can name an icon by `http` or `https` URL. When a
profile's "Edit Proxy Groups" editor shows such a group, the application
downloads the icon into its icon cache with a timeout and a size limit, along
the same route as subscription downloads, and never past the VPN while the kill
switch holds. The interface shows only the cached copy and never loads the
icon's URL itself. Icons set for the test sites of the Diagnostics page are
saved but neither shown nor downloaded.

### 2.6 Application updates

After the core starts, and then every six hours, the application downloads
`https://github.com/killmemisa/abysse/releases/latest/download/latest.json`,
which describes the newest release; GitHub serves it from its file storage.
The switch "Check for updates automatically" (on by default) turns the
scheduled checks off, and "Check for Updates" checks at any time. The request
goes through the VPN first while the core runs one and, when that fails and the
kill switch is off, directly; with the kill switch on, nothing goes out
directly. It carries `User-Agent: tauri-plugin-updater/2.14.1` and no
identifier of the device or the user. GitHub sees your IP address, or the VPN
server's when the request goes through the VPN.

A newer version is only offered. Its package (the installer on Windows,
`Abysse.app.tar.gz` on macOS) is downloaded from the same release by the same
route when you press the button, and installed when you confirm. The
application checks the package's signature, which also covers its version
number, against the public key built into it, and refuses a package that does
not match.

### 2.7 IP information card

The Home page shows the provider and place of your own IP address and of the
selected server's exit address, and by default the globe draws you at the place
of your address ("Country on the globe" in Settings). The application looks
these up itself, asking `ipwho.is`, `ipinfo.io`, `ipapi.co` and `api.ip.sb` in
turn until one answers, with a generic browser `User-Agent`. By design these
services see and return the address the request comes from.

- Your own address is asked past the VPN: once, a few seconds after the first
  subscription is added or when the Home page opens with an active
  subscription while nothing has been found yet, whatever the globe setting;
  again each time the proxy starts if "Look up my address on every connection"
  is on (off by default); and when you press "Find again" in Settings or
  refresh its card. The answer is kept in `local-network.json` (Section 3).
- The selected server's exit address is asked through that server while the
  Home page is open and the VPN is on, at most once per 30 minutes for each
  server unless you refresh its card.

### 2.8 Latency tests and Abysse Ping

Testing a server asks the core to fetch a test URL through that server: with
Abysse Ping (on by default), the "Check URL" setting or, when empty,
`https://cp.cloudflare.com/generate_204`; without it, the group's own test URL,
that setting, or `http://cp.cloudflare.com/generate_204`. Abysse Ping also runs
one test at startup and one after a new subscription is activated. While the
Home page is open and the VPN is on outside direct mode, the application asks
the core every minute (more often while it fails) whether the selected server
answers, using the group's test URL, the "Check URL" setting or
`https://cp.cloudflare.com/generate_204`; the Home page then calls the VPN
connected only after this check passes. Other periodic tests of the current
server happen only if automatic delay detection is turned on (off by default,
paused while Abysse Ping is on) or, without Abysse Ping, when a profile's
groups or providers schedule health checks of their own; Abysse Ping turns
those off. The "Advanced server settings" switch (off by default) adds the deep
check: when you start it from the server list or from a server's menu, it
downloads 1 MB from `https://speed.cloudflare.com/__down?bytes=1048576` through
each listed server in turn, or through that one server. The sites on the Diagnostics page (Apple, GitHub, Google, YouTube by
default) are tested only when you run them, through the core while the system
proxy or TUN is on and directly otherwise.

### 2.9 Streaming and AI availability test

On the "Access to services" tab of the Region check page, only when you start
it, the application requests the services being tested (for example Netflix,
Disney+, YouTube, Spotify, TikTok, Prime Video, Bilibili, OpenAI, Claude,
Gemini) through the core, via a local inbound reserved for Abysse that follows
your profile's rules, using a generic browser `User-Agent`. It does not verify
server certificates. Results are kept in the web view's local storage.

The "Region" tab of that page, also only when you start it, sends all its
requests through the one server you choose: it asks services such as ipify,
icanhazip and Cloudflare for the server's exit address, sends that address to
GeoIP services (for example RIPE, ipinfo.io, ipapi.co and MaxMind's demo), and
checks platforms, CDNs and AI services (for example Google, YouTube, Netflix,
Steam, OpenAI and Anthropic) for the country they see or whether they work
there, with browser `User-Agent`s. The country it finds is kept in
`region-exits.json` (Section 3).

### 2.10 WebDAV backup

Disabled until you enter a WebDAV address, user name and password. Uploading,
listing, restoring and deleting then contact exactly that server, with HTTP
Basic authentication, and a `User-Agent` of the form
`abysse/<version> (<os> WebDAV-Client)`. The application does not require HTTPS
for this address. Archives go to the folder `abysse-backup` on the server
(`abysse-backup-alpha` and `abysse-backup-dev` for the other editions). Uploads
happen only when you press the button; automatic backups are local only
(Section 4).

### 2.11 Links and deep links

Links in the interface open in your default browser only when you click them;
the browser then contacts that site. A subscription's home page and support
links, taken from the provider's `profile-web-page-url` and `support-url`
headers, are among them. An `abysse://install-config?url=...` link does not
import anything by itself: the application shows the address and asks you to
confirm before it downloads the subscription.

### 2.12 Local listeners and DNS

The core's proxy ports (default 17897, plus 17898 and 17899 if you enable the
SOCKS and HTTP ports) listen only while the system proxy is on, and then only on
loopback, even with LAN access on. Otherwise they are closed, unless you open
the local port for programs set up by hand: port 17897 then requires a password
and also answers your LAN when LAN access is on. The core's TCP external
controller is never opened: the application reaches the core through a local
named pipe on Windows and a Unix socket on macOS. The application also
binds an embedded server on `127.0.0.1` for single-instance control and PAC
files, and adds local inbounds of the core on `127.0.0.1`, protected by random
passwords, that only its own requests use (Section 2). The core's DNS settings
come from your profile, except that a profile which turns DNS on without
listing a `nameserver` gets `https://1.1.1.1/dns-query` and
`https://8.8.8.8/dns-query`, asked along the routing rules, and the system's
resolvers for names that leave directly; on macOS while TUN is on, `system`
resolvers are replaced with the network's own DNS servers, or with those two
when they cannot be read. When you enable the DNS override (off by default) the
application writes its own DNS settings into the core configuration. By
default they ask the same two resolvers along the routing rules and the
system's resolvers for the servers' own addresses and for names that leave
directly, with no DNS listener. Settings still at the defaults of earlier
versions (Chinese resolvers and a listener on `:53`) are moved to these once.

## 3. Data stored on your device

Everything lives in one directory named `local.abysse.desktop` inside the
platform's per-user data directory (`local.abysse.desktop.alpha` for the Alpha
edition, `local.abysse.desktop.dev` for development builds). It contains:

- `verge.yaml`: application settings. The WebDAV address, user name and
  password are stored encrypted with AES-256-GCM. The key is the file
  `.encryption_key` in the same directory, so this protects against casual
  reading, not against someone who can read the whole directory.
- `profiles.yaml` and `profiles/`: your subscriptions, including each
  subscription URL (often with a personal token), and the downloaded profile
  files with proxy servers, ports, passwords and identifiers, in plain text.
  `profiles.yaml` also keeps what you changed on single servers (labels and
  edited settings, which may include passwords) and a subscription's chosen TLS
  fingerprint.
- `config.yaml`: core settings, including the external controller secret. A
  random 64-character secret is generated on first start; an empty value or the
  old built-in `set-your-secret` is replaced.
- `abysse.yaml`, `abysse-check.yaml`: generated runtime configuration derived
  from the profile and settings. `dns_config.yaml`: DNS override settings.
- `local-network.json`: your own IP address with its provider, place,
  coordinates and time zone, as last looked up (Section 2.7).
  `region-exits.json`: the exit countries that region checks found for your
  servers. `provider-settings.json`: which settings the subscription set and
  which ones you changed yourself (Section 2.1).
- `logs/` (Section 4), `icons/` (cached icons), `core-updates/` (downloaded
  cores), `updates/` (the last downloaded Abysse update), `abysse-backup/`
  (local backups), `geodata-updates.yaml` (GEO update history), and the core's
  own files such as `cache.db`.

The application does not restrict this directory's permissions itself: it
inherits them from its parent.

## 4. Logs and backups

Application logs go to `logs/` and core logs to `logs/sidecar` or
`logs/service` (`service-logs/service` on macOS). The default application log
level is `info`; the core is configured with `log-level: info`, so core logs
can contain requested domain names and addresses. Subscription URLs in
application errors and log lines are masked: credentials, path segments, query
values and fragments are replaced with `***`. Errors from the interface are
redacted for URLs, bearer tokens and common credential field names before they
are logged. Log files rotate at 128 KB and 8 of them are kept by default. The
setting "Limit log storage" (on by default) caps these at 1 MB and 8 files,
cuts each entry at 16 KB and deletes the oldest log files once the log folder
holds more than 50 MB or 128 files; it does not delete by age. Separately,
"Auto Log Clean" (default 7 days) deletes dated log files older than the chosen
age. Logs are never sent anywhere by the application, but review them before
sharing: this masking does not cover every possible message and the core's own
logs are not masked.

A backup archive contains `profiles/`, `profiles.yaml`, `config.yaml`,
`verge.yaml` and `dns_config.yaml`. The WebDAV address, user name and password
are removed from `verge.yaml` first. Everything else is included, so a backup
holds your subscription URLs, proxy credentials and the external controller
secret in plain text. Local backups (in `abysse-backup/`) are created when you
press the button, when a global Merge or Script is saved (on by default, newest
20 automatic archives kept), and on a schedule if you enable it. The same
archive is what you upload to WebDAV.

## 5. Your controls

- "Send HWID to subscriptions" (General settings): turns off Section 2.2.
- "Update subscriptions and providers automatically", the per-subscription
  auto-update switch, "How subscriptions are updated" and "Let the
  subscription configure Abysse" (Section 2.1).
- "Update GEO databases automatically" (Settings, Core): off stops scheduled
  GEO downloads.
- Abysse Ping switch, test URL, automatic delay detection and the deep check
  button.
- "Check for updates automatically": off stops the scheduled update checks of
  Section 2.6.
- "Look up my address on every connection" (General settings, off by default).
  The first lookup of your own address in Section 2.7 has no switch.
- "Limit log storage", "Auto Log Clean", and automatic backup on change or on a
  schedule.
- WebDAV stays inactive without server details.
- Deleting the data directory removes everything stored by the application.

## 6. Known limitations

- The data directory inherits its parent's permissions and is not closed to
  other local users by the application.
- Local backups, WebDAV archives and profiles hold subscription URLs and proxy
  credentials unencrypted; the WebDAV address is not required to be HTTPS.
- Core updates are verified against the GitHub digest of the official release,
  not against an independent signature. The application's executables are not
  code-signed. Application updates carry a signature of the maintainer's update
  key (Section 2.6), which is not an operating-system code signature.
- The local inbounds that Abysse's own requests use (Section 2.12) are on ports
  that are chosen ahead of time and are not checked for ownership when used.
- If the core exits unexpectedly while the application is running without the
  service, the application clears the system proxy and traffic then goes
  directly.
- Sharing a server, only when you ask, copies its link or YAML, with its
  password or UUID, to the clipboard, where other programs can read it, or
  shows the link as a QR code.

## 7. Attribution

Abysse is based on Clash Verge Rev (<https://github.com/clash-verge-rev/clash-verge-rev>)
under the GPL-3.0-only license; see `LICENSE`. The upstream project has no
connection to this fork and does not receive data from it.
