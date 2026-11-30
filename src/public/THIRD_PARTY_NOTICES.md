# Clash Verge Rev

Abysse is based on Clash Verge Rev v2.5.9 (https://github.com/clash-verge-rev/clash-verge-rev),
and its service on clash-verge-service-ipc v2.7.6
(https://github.com/clash-verge-rev/clash-verge-service-ipc), both licensed under the GNU General
Public License v3.0. Abysse is distributed under the same license; see LICENSE.

# Mihomo

The proxy core shipped as `abysse-mihomo` is the unmodified Mihomo v1.19.34 binary from the
official releases of https://github.com/MetaCubeX/mihomo, licensed under the GNU General Public
License v3.0. Its source is at https://github.com/MetaCubeX/mihomo/tree/v1.19.34; the archives and
their SHA-256 digests are recorded in `abysse-build.json`.

# Inter

The unmodified Inter Variable font is bundled from [rsms/inter](https://github.com/rsms/inter)
and used locally for the interface, including Latin and Cyrillic server names. The Windows setup
window embeds two static instances of it (weights 400 and 650, Latin and Cyrillic only), made by
`src-tauri/packages/windows/setup-ui/assets/make-fonts.py`.
Copyright (c) 2016 The Inter Project Authors. Licensed under the SIL Open Font License 1.1.
The complete license is included in [Inter-LICENSE.txt](./Inter-LICENSE.txt).
The pinned source URL is recorded in `src/assets/fonts/Inter-source.txt`.

# Twemoji

The Twemoji Mozilla colour font (`src/assets/fonts/Twemoji.Mozilla.ttf`) is bundled unmodified
for emoji in text. The country flags in `flags/` are drawn from its flag glyphs by
`scripts/build-flags.mjs`: the shapes and colours are converted to SVG, the round corners are made
square and every flag is fitted to one 3:2 frame.
Twemoji graphics copyright (c) Twitter, Inc and other contributors, licensed under
CC-BY 4.0 (https://creativecommons.org/licenses/by/4.0/).

# Fluid Simulations

The pressure projection, advection, splat and vorticity shader passes in
`src/components/abysse/cosmic/fluidShaders.ts` are adapted from Pavel Dobryakov's
[WebGL Fluid Simulation](https://github.com/PavelDoGreat/WebGL-Fluid-Simulation).
They are used by the home-screen smoke simulation.
The Three.js integration, smoke sources, surface rendering, ripple pass and application controls
are local adaptations. No analytics, promotion or remote runtime dependencies
from the upstream demo are included.

MIT License

Copyright (c) 2017 Pavel Dobryakov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

# Three.js

The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

# Dashboard Icons

The service and program pictures of the Connections screen come from Dashboard Icons
(https://github.com/homarr-labs/dashboard-icons, revision d767d7327db7f8ebd3715b552523f61889eea41c),
one picture per icon, each drawn into a box of 96 pixels and stored as WebP. Licensed under the Apache License, Version 2.0; the licence text is
shipped beside the pictures as connection-icons/DASHBOARD-ICONS-LICENSE.txt and is available at
http://www.apache.org/licenses/LICENSE-2.0. The logos remain trademarks of their owners.

# Simple Icons

The pictures of Battle.net, VK, Odnoklassniki, Mail.ru, Kinopoisk, Habr, Kaspersky, QIWI,
LiveJournal and Yandex Cloud are drawn from the glyphs of Simple Icons (https://github.com/simple-icons/simple-icons,
revision cd796c98565fc466923fc1128b962e133fa3c612), placed on a tile of the brand colour. Simple Icons
is released under CC0 1.0 Universal; its text is shipped as connection-icons/SIMPLE-ICONS-LICENSE.md.
The logos remain trademarks of their owners.

# ipregion

The region checks in `src-tauri/src/feat/region_check` are ported from the ipregion scripts
(https://github.com/vernette/ipregion and its fork https://github.com/Davoyan/ipregion).

MIT License

Copyright (c) 2024 Nikita Skryabin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

# world-atlas and Natural Earth

The coastlines and country shapes of the globe (`src/components/orbita/scene/geo-data.js`) are
generated by `scripts/build-orbita-geo.mjs` from world-atlas 2.0.2, countries-50m
(https://github.com/topojson/world-atlas), which is made from Natural Earth data
(https://www.naturalearthdata.com, public domain).

Copyright 2013-2019 Michael Bostock

Permission to use, copy, modify, and/or distribute this software for any purpose
with or without fee is hereby granted, provided that the above copyright notice
and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS
OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER
TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
THIS SOFTWARE.

# GeoIP, ASN and geosite databases

The installers include databases that `scripts/prebuild.mjs` downloads from the latest release of
MetaCubeX/meta-rules-dat (https://github.com/MetaCubeX/meta-rules-dat, GNU General Public
License v3.0):

- `Country.mmdb` and `geoip.dat` are the files of Loyalsoldier/geoip
  (https://github.com/Loyalsoldier/geoip), licensed under CC BY-SA 4.0 and the GNU General Public
  License v3.0, made from MaxMind GeoLite country data and the published address ranges of
  several services.
- `ASN.mmdb` is the MaxMind GeoLite ASN database, as republished by
  https://github.com/xishang0128/geoip.
- `geosite.dat` is built by MetaCubeX/meta-rules-dat from v2fly/domain-list-community
  (https://github.com/v2fly/domain-list-community, MIT License, Copyright (c) 2018-2019 V2Ray)
  and the other lists credited in its README.

This product includes GeoLite Data created by MaxMind, available from https://www.maxmind.com.
GeoLite data is provided under the GeoLite End User License Agreement
(https://www.maxmind.com/en/geolite/eula) and the Creative Commons Attribution-ShareAlike 4.0
International License (https://creativecommons.org/licenses/by-sa/4.0/).

While it runs, Abysse replaces these databases with fresh copies on its own, every 24 hours by
default; a user who turns off «Update GEO databases automatically» keeps an older copy at their own
responsibility.
