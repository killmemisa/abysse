# Abysse taskbar module: physical network icon and clock in another time zone

Windows 11 x64 only, both features opt-in, off by default. The host reads Windows adapter/WLAN
state and loads our own XAML Diagnostics TAP into the current user's Explorer. No
Windhawk, Explorer restart, registry patches, symbol download or network
configuration changes are used. Abysse copies the bundled helper and a versioned
DLL into its own cache before activation, so Explorer does not lock installer
resources. The installer ships the DLL under one name; its validated manifest
names the versioned cache copy after the DLL's SHA-256, which the application
checks before copying. The DLL is resolved beside that helper through the
manifest, not from an arbitrary path. The helper accepts control only over
inherited stdin and only from `abysse.exe` or `abysse-alpha.exe` of the same user.

Only a single connected physical uplink can select Wi-Fi. Multiple uplinks,
unavailable WLAN data, missing Abysse TUN, offline/airplane glyphs and unrecognized
taskbar layouts retain native rendering. SSIDs and addresses are never logged.
The original glyph and its bindings remain in place; an inert overlay substitutes
the visual only, preserving the original hit target and accessibility behavior.
On 22621 the glyph's `InnerTextBlock` sits in a `SystemTray.AdaptiveTextBlock` within
`SystemTray.TextIconContent` of a `NormalButton`, `AccentButton` or `OmniButton*`, and
the tray writes its text as Inlines, so `Text()` reads empty; the text is read from
both. The overlay goes into the nearest Grid below the icon content, over every cell,
at the glyph's laid-out box.

The clock shows the time and date of a Windows time zone the person chose, while the
system time zone stays as it is. The application sends the zone key; the host
resolves it with `EnumDynamicTimeZoneInformation` and the DLL converts with
`SystemTimeToTzSpecificLocalTimeEx`, so daylight time follows Windows' own rules for
each year. The tray clock keeps `TimeInnerTextBlock` and `DateInnerTextBlock` in a
StackPanel of `SystemTray.DateTimeIconContent`; an inert copy of that panel with the
zone's text is laid out over it in the same Grid while the original stays in place,
transparent. It draws only while the native lines read the system time in the
person's time format (the long format without seconds, the short pattern of the
regional settings, or with seconds) and short date, judged a minute either way;
another layout, another format or another taskbar keeps the native clock. The
calendar flyout, the clock's tooltip and the rest of Windows stay in the system zone.

While a feature is on and nothing is drawn, each Explorer UI thread writes what it
sees into its own report slot: the clock's native text (from `Text()` and from
Inlines) beside the system time in each format, and the tray's private-use glyphs
with their ancestors. The host passes this with its state, and the application
writes every change to the log; nothing personal, no SSIDs or addresses, goes there.

An expiring heartbeat restores rendering after the application/helper exits.
The DLL stays resident until Explorer exits, since unloading code referenced by
XAML callbacks is unsafe. Disabled instances only observe; no overlay remains.
The DLL also keeps its handle to the helper's section until then: a named section
lives only while a handle names it, so a helper that starts again (a setting turned
off and on, Abysse restarted) opens that same section, finds the Explorer it attached
to and does not attach again.
This is an experimental integration with shell layout, which Windows updates
can change. Live shell integration still requires explicit testing.

Build the helper, DLL and unit tests with `node scripts/build-network-icon.mjs`
(`--no-tests` skips the tests, as the release build does). It writes into
`src-tauri/resources`, or `src-tauri/resources-alpha` with `ABYSSE_CHANNEL=alpha`.
`abysse-network-icon-host.exe --probe` only reads adapter/signal state and does
not attach to Explorer.

API references and design research:
- Microsoft Windows SDK `xamlom.h`, IXamlDiagnostics and IVisualTreeService.
- https://learn.microsoft.com/windows/win32/api/xamlom/nf-xamlom-ivisualtreeservice-advisevisualtreechange
- https://github.com/m417z/UWPSpy (GPL-3.0), TAP activation/threading example.
- https://github.com/ramensoftware/windhawk-mods/blob/main/mods/taskbar-tray-system-icon-tweaks.wh.cpp
  (GPL-3.0), taskbar element names and glyph identifiers.

This module is original Abysse code under the repository's GPL-3.0 license.
