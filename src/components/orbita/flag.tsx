import { OrbitaIcon } from '@/components/profile/orbita-icon'

import { FLAG_CODES } from './flag-codes'

/**
 * lg: the server card and picker rows (30×20); md: 24×16; sm: tables and lists
 * (18×12); xs: inside a line of text (15×10). Without a size the place it stands
 * in decides, as the screens' stylesheets do for the flags they show.
 */
export type FlagSize = 'lg' | 'md' | 'sm' | 'xs'

/** A country's flag in the interface's one 3:2 frame; the globe when there is none. */
export function Flag({
  code,
  size,
}: {
  code: string | null | undefined
  size?: FlagSize
}) {
  const country = code?.toUpperCase() ?? ''
  const sized = size ? ` flag-${size}` : ''
  return FLAG_CODES.has(country) ? (
    <span className={`flag${sized}`}>
      <img
        src={`/flags/${country.toLowerCase()}.svg`}
        alt=""
        draggable={false}
        decoding="async"
      />
    </span>
  ) : (
    <span className={`flag flag-add${sized}`}>
      <OrbitaIcon name="globe" />
    </span>
  )
}
