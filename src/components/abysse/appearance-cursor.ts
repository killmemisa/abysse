// Rounded reference silhouette; both states keep the same geometry and hotspot.
const arrow =
  'M4 3.8C3.95 3 4.65 2.6 5.3 3L20.5 12.2C21.55 12.85 21.1 14.4 19.9 14.45L13.5 14.65C12.9 14.67 12.4 14.95 12.05 15.45L7.2 21C6.65 21.8 5.45 21.45 5.4 20.45Z'

function cursorImage(
  fill: string,
  outline: string,
  fallback: 'default' | 'pointer',
) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"><g transform="rotate(-12 12 12)"><path d="${arrow}" fill="${fill}" stroke="#101015" stroke-width="2.8" stroke-linejoin="round"/><path d="${arrow}" fill="${fill}" stroke="${outline}" stroke-width="1.5" stroke-linejoin="round"/></g></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 2 3, ${fallback}`
}

export function cursorStyleString(
  enabled: boolean,
  _hue: number,
  _lightness: number,
): string {
  if (!enabled) return ''
  return [
    `--app-cursor-default:${cursorImage('#101015', '#f3eff8', 'default')}`,
    `--app-cursor-pointer:${cursorImage('#101015', '#f3eff8', 'pointer')}`,
  ].join(';')
}
