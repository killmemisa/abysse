// Icon geometry from the Orbita v2 mockup: one 24-unit grid centred on 12.
const paths = {
  layers: (
    <>
      <path d="M12 3.85 20 8.15 12 12.45 4 8.15Z" />
      <path d="m4 12 8 4.3 8-4.3" />
      <path d="m4 15.85 8 4.3 8-4.3" />
    </>
  ),
  refresh: (
    <>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.3-5.4" />
      <path d="M19.6 4.6v4.2h-4.2" />
    </>
  ),
  'chevron-down': <path d="m6 9.5 6 6 6-6" />,
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
      <path d="M15.5 5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2" />
    </>
  ),
  edit: (
    <>
      <path d="M14.5 5.5 18.5 9.5" />
      <path d="M4.5 19.5 5.3 15.6 15.9 5a2 2 0 0 1 2.8 0l.3.3a2 2 0 0 1 0 2.8L8.4 18.7Z" />
    </>
  ),
  more: <path d="M6 12h.01M12 12h.01M18 12h.01" strokeWidth="2.6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  file: (
    <>
      <path d="M7 3.5h6.5L18 8v12.5H7Z" />
      <path d="M13.5 3.5V8H18" />
    </>
  ),
  folder: (
    <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 1 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 1 0 5.7 5.7l1-1" />
    </>
  ),
  clipboard: (
    <>
      <rect x="5.5" y="5" width="13" height="15.5" rx="2.5" />
      <path d="M9 5V4.2c0-.4.3-.7.7-.7h4.6c.4 0 .7.3.7.7V5" />
      <path d="M9 11h6M9 15h4" />
    </>
  ),
  qr: (
    <>
      <rect x="4" y="4" width="6" height="6" rx="1" />
      <rect x="14" y="4" width="6" height="6" rx="1" />
      <rect x="4" y="14" width="6" height="6" rx="1" />
      <path d="M14 14h2.5v2.5M20 14v.01M14 20h.01M17.5 20H20v-3" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.5 5 6.4v5.3c0 4.3 3 7.6 7 8.8 4-1.2 7-4.5 7-8.8V6.4Z" />
      <path d="m9 12 2.2 2.2L15.2 10" />
    </>
  ),
  direct: <path d="M4.5 12h14M13.5 7l5 5-5 5" />,
  sort: <path d="M5 7h14M5 12h9M5 17h4" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.4 2.4 3.4 5.4 3.4 8.5s-1 6.1-3.4 8.5c-2.4-2.4-3.4-5.4-3.4-8.5s1-6.1 3.4-8.5Z" />
    </>
  ),
  grid: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="2" />
      <rect x="13" y="4" width="7" height="7" rx="2" />
      <rect x="4" y="13" width="7" height="7" rx="2" />
      <rect x="13" y="13" width="7" height="7" rx="2" />
    </>
  ),
  // The Modules tab's icon (studio-icon.tsx): three tiles and a plus.
  modules: (
    <>
      <rect x="3.75" y="3.75" width="7" height="7" rx="2" />
      <rect x="13.25" y="3.75" width="7" height="7" rx="2" />
      <rect x="3.75" y="13.25" width="7" height="7" rx="2" />
      <path d="M16.75 13.75v6M13.75 16.75h6" />
    </>
  ),
  external: (
    <>
      <path d="M13.5 4.5h6v6M19.5 4.5l-8 8" />
      <path d="M17.5 14v4a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18V8A1.5 1.5 0 0 1 6 6.5h4" />
    </>
  ),
  logs: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <path d="m7.5 9.5 2.5 2.5-2.5 2.5" />
      <path d="M12.5 14.5h4" />
    </>
  ),
  trash: (
    <path d="M4.5 7h15M10 4h4M6.5 7l.8 11.6a1.6 1.6 0 0 0 1.6 1.4h6.2a1.6 1.6 0 0 0 1.6-1.4L17.5 7M10 11v5M14 11v5" />
  ),
  alert: (
    <>
      <path d="M12 4 21 19.5H3Z" />
      <path d="M12 10v4.5M12 17v.2" />
    </>
  ),
  check: <path d="m5.5 12.5 4 4 9-9" />,
  power: (
    <>
      <path d="M12 3.2v8.3" />
      <path d="M6.6 6.4a8 8 0 1 0 10.8 0" />
    </>
  ),
  chevron: <path d="m9.5 6 6 6-6 6" />,
  close: <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />,
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.3" />
      <path d="m15.6 15.6 4.4 4.4" />
    </>
  ),
  bolt: <path d="M13.2 3 5.5 13.4h5.8L10.6 21l7.9-10.6h-5.9Z" />,
  down: <path d="M12 4.5v15M6.5 14 12 19.5 17.5 14" />,
  up: <path d="M12 19.5v-15M6.5 10 12 4.5 17.5 10" />,
  pause: <path d="M9 5.5v13M15 5.5v13" />,
  play: <path d="M8 5.5v13l10.5-6.5Z" />,
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="2.5" />,
  route: (
    <>
      <circle cx="6" cy="5.75" r="2.25" />
      <circle cx="18" cy="18.25" r="2.25" />
      <path d="M8.25 5.75h6.5a3.125 3.125 0 0 1 0 6.25h-5.5a3.125 3.125 0 0 0 0 6.25h6.5" />
    </>
  ),
  cpu: (
    <>
      <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
      <path d="M9.5 3.5v3M14.5 3.5v3M9.5 17.5v3M14.5 17.5v3M3.5 9.5h3M3.5 14.5h3M17.5 9.5h3M17.5 14.5h3" />
    </>
  ),
  network: (
    <>
      <circle cx="12" cy="5.5" r="2" />
      <circle cx="5.5" cy="18" r="2" />
      <circle cx="18.5" cy="18" r="2" />
      <path d="M12 7.5v4.5M12 12l-5.2 4.4M12 12l5.2 4.4" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5M12 7.8v.2" />
    </>
  ),
  keyboard: (
    <>
      <rect x="3" y="6.5" width="18" height="11" rx="2.5" />
      <path d="M7 10.5h.01M10.5 10.5h.01M14 10.5h.01M17 10.5h.01M8 14h8" />
    </>
  ),
  reset: (
    <>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.3-5.4" />
      <path d="M4.4 4.6v4.2h4.2" />
    </>
  ),
  ban: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m6 6 12 12" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  'eye-off': (
    <>
      <path d="M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.4 16.4 0 0 1-2.6 3.4M6.6 7.3C4 9 2.5 12 2.5 12S6 18.5 12 18.5a9.3 9.3 0 0 0 4.7-1.3" />
      <path d="M9.9 9.9a2.8 2.8 0 0 0 4 4" />
      <path d="m4 4 16 16" />
    </>
  ),
  'arrow-down': <path d="M12 6v12M7 13l5 5 5-5" />,
  'arrow-up': <path d="M12 18V6M7 11l5-5 5 5" />,
  grip: (
    <path d="M9 6.5h.01M15 6.5h.01M9 12h.01M15 12h.01M9 17.5h.01M15 17.5h.01" strokeWidth="2.6" />
  ),
  pin: (
    <>
      <path d="M8.5 4h7M10 4v5.5l-3 4h10l-3-4V4" />
      <path d="M12 13.5v6" />
    </>
  ),
}

export type OrbitaIconName = keyof typeof paths

export function OrbitaIcon({
  name,
  className = '',
}: {
  name: OrbitaIconName
  className?: string
}) {
  return (
    <svg className={`ic ${className}`} viewBox="0 0 24 24" aria-hidden="true">
      {paths[name]}
    </svg>
  )
}
