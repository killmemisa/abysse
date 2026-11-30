const paths = {
  layers: (
    <>
      <path d="M12 3.85 20 8.15 12 12.45 4 8.15Z" />
      <path d="m4 12 8 4.3 8-4.3" />
      <path d="m4 15.85 8 4.3 8-4.3" />
    </>
  ),
  'chevron-down': <path d="m6 9.5 6 6 6-6" />,
  close: <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />,
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.3" />
      <path d="m15.6 15.6 4.4 4.4" />
    </>
  ),
  sort: <path d="M5 7h14M5 12h9M5 17h4" />,
  edit: (
    <>
      <path d="M14.5 5.5 18.5 9.5" />
      <path d="M4.5 19.5 5.3 15.6 15.9 5a2 2 0 0 1 2.8 0l.3.3a2 2 0 0 1 0 2.8L8.4 18.7Z" />
    </>
  ),
  trash: (
    <path d="M4.5 7h15M10 4h4M6.5 7l.8 11.6a1.6 1.6 0 0 0 1.6 1.4h6.2a1.6 1.6 0 0 0 1.6-1.4L17.5 7M10 11v5M14 11v5" />
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="m5.5 12.5 4 4 9-9" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.4 2.4 3.4 5.4 3.4 8.5s-1 6.1-3.4 8.5c-2.4-2.4-3.4-5.4-3.4-8.5s1-6.1 3.4-8.5Z" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5M12 7.8v.2" />
    </>
  ),
  alert: (
    <>
      <path d="M12 4 21 19.5H3Z" />
      <path d="M12 10v4.5M12 17v.2" />
    </>
  ),
  'arrow-down': <path d="M12 6v12M7 13l5 5 5-5" />,
  'arrow-up': <path d="M12 18V6M7 11l5-5 5 5" />,
  direct: <path d="M4.5 12h14M13.5 7l5 5-5 5" />,
  grid: (
    <>
      <rect x="4" y="4" width="7" height="7" rx="2" />
      <rect x="13" y="4" width="7" height="7" rx="2" />
      <rect x="4" y="13" width="7" height="7" rx="2" />
      <rect x="13" y="13" width="7" height="7" rx="2" />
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
  // The Modules tab's icon (studio-icon.tsx).
  modules: (
    <>
      <rect x="3.75" y="3.75" width="7" height="7" rx="2" />
      <rect x="13.25" y="3.75" width="7" height="7" rx="2" />
      <rect x="3.75" y="13.25" width="7" height="7" rx="2" />
      <path d="M16.75 13.75v6M13.75 16.75h6" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
      <path d="M15.5 5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2" />
    </>
  ),
  app: (
    <>
      <rect x="3.75" y="4.75" width="16.5" height="14.5" rx="2.75" />
      <path d="M3.75 9.25h16.5" />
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
}

export function ModuleIcon({
  name,
  className = '',
}: {
  name: keyof typeof paths
  className?: string
}) {
  return (
    <svg className={`ic ${className}`} viewBox="0 0 24 24" aria-hidden="true">
      {paths[name]}
    </svg>
  )
}
