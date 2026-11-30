# Abysse build notes

Abysse is a fork of Clash Verge Rev 2.5.9 for Windows x64 and macOS 26+ on Apple Silicon.
Upstream copyright notices and the GPL-3.0-only license are preserved; the history before the fork is
in the [Clash Verge Rev repository](https://github.com/clash-verge-rev/clash-verge-rev).

## Repository layout

- `src/` — the React interface.
- `src-tauri/` — the Rust application.
- `vendor/abysse-service/` — the system service, vendored from clash-verge-service-ipc v2.7.6
  (GPL-3.0). `UPSTREAM.txt` records its source and the Abysse changes.
- `native/network-icon/` — the optional Windows 11 taskbar module (Wi-Fi icon and clock).
- `crates/` — workspace crates inherited from Clash Verge Rev.
- `scripts/` — preparation and build scripts; `tests/` — browser stands of the interface.

## Inputs

`abysse-build.json` records the upstream revision, the service revision and the pinned Mihomo
1.19.34 archives with their SHA-256 digests. Both internal core slots receive the same stable
binary.

`pnpm prebuild` downloads the core and the GeoIP, ASN and geosite databases. The databases come
from the `latest` release of MetaCubeX/meta-rules-dat and are not version-pinned. Their sources
and licenses are listed in `src/public/THIRD_PARTY_NOTICES.md`.

The pictures of the Connections screen (`src/public/connection-icons/`) are a build input, not
part of the repository. Check out Dashboard Icons and Simple Icons at the revisions recorded in
`src/components/connection/icons/index.json`, then run:

```sh
node scripts/build-connection-icons.mjs --dashboard <dashboard-icons checkout> --simple <simple-icons checkout>
node scripts/build-connection-icons.mjs --check
```

Packing draws with Chromium through Playwright, located by `NODE_PATH` and `CHROMIUM_PATH`.

Inter Variable (SIL Open Font License 1.1) and the Twemoji Mozilla font (CC BY 4.0) are bundled.
Country flags are SVG files drawn from Twemoji by `scripts/build-flags.mjs`.

## Build on Windows x64

Install Node.js, pnpm, Rust and the Visual Studio C++ build tools. The Rust toolchain is selected
by `rust-toolchain.toml`, pnpm by `packageManager` in `package.json`.

```powershell
pnpm install --frozen-lockfile
pnpm prebuild
pnpm build
```

The installer is written under `target/release/bundle/nsis`. `pnpm build:fast` makes an
unoptimized build under `target/fast-release/bundle/nsis` instead. Neither preparing resources
nor building installs or starts the Windows service. No signing certificate is configured in
`src-tauri/tauri.windows.conf.json`, so the installer is unsigned.

## Build on macOS 26+ (Apple Silicon)

Build on an Apple Silicon Mac running macOS 26 or later, with the Xcode Command Line Tools
(`xcode-select --install`), native ARM64 Node.js 24, pnpm from `package.json` and Rust from
`rust-toolchain.toml`:

```sh
pnpm install --frozen-lockfile
pnpm build:macos
```

The command prepares the pinned ARM64 Mihomo core and the vendored service, then produces
`target/aarch64-apple-darwin/release/bundle/dmg/Abysse_<version>_aarch64.dmg`. It checks every
packaged executable's architecture, execute permissions and code signature. Intel and Rosetta
builds are not supported.

The default signature is ad hoc: a downloaded build may need **Open Anyway** in macOS
**Privacy & Security**, as it is not notarized. To distribute a notarized build, use a Developer
ID identity and notarization credentials through Tauri's standard Apple environment variables on
the build host; never put credentials in this repository. See
[Tauri's signing instructions](https://v2.tauri.app/distribute/sign/macos/).

Drag Abysse into Applications before launching. On first run it asks for administrator
permission to install its own launchd service, waits for the service and core, enables TUN and
restarts once. It keeps its own data directory
(`~/Library/Application Support/local.abysse.desktop`), service (`local.abysse.desktop.service`)
and `abysse:` links, and leaves the services of other clients alone.

## Windows Alpha edition

`pnpm build:alpha` packages a Windows x64 tester edition with its own application ID, settings
directory, service, named pipe, autostart task, URI scheme and TUN name. Its mixed port defaults
to 17898. Quit ordinary Abysse before starting Alpha: the editions share one core execution
guard so that two tunnels never run at once. Both services can stay installed.

## Local development

`pnpm dev:sidecar` starts the development application without installing its service. TUN needs
elevated rights or the development service: `pnpm dev:service` installs or updates it.

Release data lives in `%APPDATA%\local.abysse.desktop`, development data in the same name with
`.dev`. The Windows service, IPC endpoints, scheduled tasks and URI scheme use the Abysse names.
The default mixed port is 17897.

Windows DNS, routes and proxy settings are shared by every client. If another proxy client is
installed, turn off its TUN and system proxy and quit it before testing a connection in Abysse,
and do the same with Abysse before going back.

Do not run the vendored service's library tests unfiltered on a computer where Abysse is
installed: some of them open and delete files in `C:\ProgramData\abysse-service`.

## Updates

The Mihomo core is updated only on request, from System settings: the archive is verified
against the official MetaCubeX/mihomo release before it replaces the core, and the previous
version stays available for rollback. Application updates come with new releases.

## License and attribution

Based on <https://github.com/clash-verge-rev/clash-verge-rev>. The service source is included
under `vendor/abysse-service` with its provenance and license. See `LICENSE` for the
application's license and `src/public/THIRD_PARTY_NOTICES.md` for the bundled third-party
works. When sharing binaries, give recipients the corresponding source and license.
