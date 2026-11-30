import { memo, useSyncExternalStore, type ReactNode } from 'react'

import { iconUrl } from './service-icons'

// Pictures that are missing or do not decode. They are not asked for again,
// and every cell that would show one shows its fallback instead.
const unusable = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function markUnusable(name: string) {
  if (unusable.has(name)) return
  unusable.add(name)
  version += 1
  for (const listener of listeners) listener()
}

/**
 * The picture of a service from the local collection, or the fallback when
 * there is none. Cells showing the same icon use one address, so the web view
 * decodes the picture once; a row keeps its element while its numbers change.
 */
export const ServiceIcon = memo(function ServiceIcon({
  name,
  fallback,
  large = false,
}: {
  name: string | null
  fallback: ReactNode
  large?: boolean
}) {
  useSyncExternalStore(subscribe, () => version)
  if (!name || unusable.has(name)) return fallback
  return (
    <img
      className={large ? 'svc-ico is-large' : 'svc-ico'}
      src={iconUrl(name)}
      alt=""
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => markUnusable(name)}
    />
  )
})
