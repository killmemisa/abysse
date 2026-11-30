import { useSyncExternalStore } from 'react'

/**
 * The sidebar's material (Settings → Appearance): matte glass over the scene,
 * or the former solid column. Kept on this computer, like the glass tuning.
 */
export type SidebarStyle = 'glass' | 'solid'

const STORAGE_KEY = 'abysse-sidebar-style'
const listeners = new Set<() => void>()

function read(): SidebarStyle {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'solid' ? 'solid' : 'glass'
  } catch {
    return 'glass'
  }
}

let current = read()

export function setSidebarStyle(style: SidebarStyle) {
  current = style
  try {
    if (style === 'glass') localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, style)
  } catch {
    // Without storage the choice lasts until the app closes.
  }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSidebarStyle() {
  return useSyncExternalStore(subscribe, () => current)
}
