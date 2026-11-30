import type { SVGProps } from 'react'

const paths = {
  network: (
    <>
      <rect x="8" y="2" width="8" height="6" rx="1" />
      <rect x="2" y="16" width="6" height="6" rx="1" />
      <rect x="16" y="16" width="6" height="6" rx="1" />
      <path d="M12 8v4M5 16v-4h14v4" />
    </>
  ),
  home: (
    <path d="M4.5 10.2 12 4l7.5 6.2V19a1 1 0 0 1-1 1h-4v-5.25a1 1 0 0 0-1-1h-3a1 1 0 0 0-1 1V20h-4a1 1 0 0 1-1-1Z" />
  ),
  profiles: (
    <>
      <path d="M12 3.85 20 8.15 12 12.45 4 8.15Z" />
      <path d="m4 12 8 4.3 8-4.3" />
      <path d="m4 15.85 8 4.3 8-4.3" />
    </>
  ),
  connections: (
    <>
      <circle cx="6" cy="5.75" r="2.25" />
      <circle cx="18" cy="18.25" r="2.25" />
      <path d="M8.25 5.75h6.5a3.125 3.125 0 0 1 0 6.25h-5.5a3.125 3.125 0 0 0 0 6.25h6.5" />
    </>
  ),
  region: (
    <>
      <circle cx="12" cy="12" r="8.25" />
      <path d="M3.75 12h16.5M12 3.75c2.4 2.3 3.6 5.05 3.6 8.25s-1.2 5.95-3.6 8.25c-2.4-2.3-3.6-5.05-3.6-8.25s1.2-5.95 3.6-8.25Z" />
    </>
  ),
  modules: (
    <>
      <rect x="3.75" y="3.75" width="7" height="7" rx="2" />
      <rect x="13.25" y="3.75" width="7" height="7" rx="2" />
      <rect x="3.75" y="13.25" width="7" height="7" rx="2" />
      <path d="M16.75 13.75v6M13.75 16.75h6" />
    </>
  ),
  activity: <path d="M2 12h4l3-9 6 18 3-9h4" />,
  bolt: <path d="m13 2-9 12h7l-1 8 10-13h-7l1-7" />,
  sort: <path d="M4 6h16M4 12h10M4 18h4" />,
  sortOrder: <path d="M7 4v16m-4-4 4 4 4-4M14 5h7M14 10h5M14 15h3" />,
  play: <path d="m6 3 15 9-15 9Z" />,
  pause: <path d="M5 4h4v16H5ZM15 4h4v16h-4Z" />,
  logs: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <path d="m7.5 9.5 2.5 2.5-2.5 2.5" />
      <path d="M12.5 14.5h4" />
    </>
  ),
  settings: (
    <>
      <path d="M3.75 7h8M16.25 7h4M3.75 17h4M12.25 17h8" />
      <circle cx="14" cy="7" r="2.25" />
      <circle cx="10" cy="17" r="2.25" />
    </>
  ),
  minus: <path d="M6 12h12" />,
  square: <rect x="6" y="6" width="12" height="12" rx="2" />,
  restore: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="1" />
      <path d="M16 8V4H4v12h4" />
    </>
  ),
  close: <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />,
  restart: <path d="M5 5v14M10 5l10 7-10 7Z" />,
  refresh: <path d="M21 12a9 9 0 1 1-9-9c2.5 0 4.9 1 6.7 2.8L21 8M21 3v5h-5" />,
  file: <path d="M14 3H5v18h14V8l-5-5ZM14 3v5h5M8 12h8M8 16h6" />,
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  checkSquare: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  minusSquare: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8 12h8" />
    </>
  ),
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="3" />,
  grip: (
    <path
      d="M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01"
      strokeWidth="3"
    />
  ),
  warning: <path d="m12 3 10 18H2L12 3ZM12 9v5M12 17h.01" />,
  error: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m9 9 6 6m-6 0 6-6" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  link: (
    <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2" />
  ),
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
  clipboard: (
    <>
      <rect x="8" y="3" width="8" height="4" rx="1" />
      <path d="M8 5H5v16h14V5h-3M8 12h8M8 16h5" />
    </>
  ),
  moveTop: <path d="M4 3h16M12 21V7m-5 5 5-5 5 5" />,
  moveBottom: <path d="M4 21h16M12 3v14m-5-5 5 5 5-5" />,
  undo: <path d="M3 4v6h6M3 10l4-4a8 8 0 1 1-1 12" />,
  expand: <path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5" />,
  collapse: <path d="M3 8h5V3M16 3v5h5M8 21v-5H3M21 16h-5v5" />,
  format: <path d="M9 4H5v16h4M15 4h4v16h-4M10 9h4M10 15h4" />,
  trash: <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7" />,
  download: <path d="M12 3v13m-6-6 6 6 6-6M4 21h16" />,
  upload: <path d="M12 17V4m-6 6 6-6 6 6M4 21h16" />,
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </>
  ),
  list: <path d="M8 5h13M8 12h13M8 19h13M3 5h.01M3 12h.01M3 19h.01" />,
  table: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M3 14h18M9 4v16" />
    </>
  ),
  columns: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16M15 4v16" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7h.01" />
    </>
  ),
  chevron: <path d="m9 5 7 7-7 7" />,
  palette: (
    <>
      <circle cx="13" cy="6" r=".5" />
      <circle cx="8" cy="8" r=".5" />
      <circle cx="6" cy="13" r=".5" />
      <path d="M12 3a9 9 0 1 0 0 18c3 0 1-4 3-4h2a4 4 0 0 0 4-4A10 10 0 0 0 12 3Z" />
    </>
  ),
  monitor: (
    <>
      <rect x="3" y="3" width="18" height="13" rx="2" />
      <path d="M12 16v5M8 21h8" />
    </>
  ),
} satisfies Record<string, React.ReactNode>

export function StudioIcon({
  name,
  ...props
}: SVGProps<SVGSVGElement> & { name: keyof typeof paths }) {
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {paths[name]}
    </svg>
  )
}
