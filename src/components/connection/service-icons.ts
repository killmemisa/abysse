import hostTable from './icons/hosts.json'
import catalog from './icons/index.json'
import processTable from './icons/processes.json'

export interface IconTables {
  /** Domain → icon. A domain stands for itself and for every host under it. */
  hosts: Readonly<Record<string, string>>
  /** Executable name, lower case, without `.exe` → icon. */
  processes: Readonly<Record<string, string>>
  /** Icons that exist in the local collection. */
  icons: ReadonlySet<string>
}

const ADDRESS = /^[\d.]+$|:/u

/**
 * Picks icons for the two columns of a connection. The pictures are shared;
 * the questions are not: a host is matched by its domain, a process by the
 * name of its executable, and neither looks at the other. Only listed domains
 * and programs get a picture: a name that merely resembles an icon's is left
 * alone, since a wrong brand is worse than none.
 */
export function createIconResolver(tables: IconTables) {
  const hostCache = new Map<string, string | null>()
  const processCache = new Map<string, string | null>()
  const existing = (name: string | undefined) =>
    name && tables.icons.has(name) ? name : null

  function matchHost(host: string) {
    const name = host.trim().toLowerCase().replace(/\.$/u, '')
    if (!name || ADDRESS.test(name)) return null
    const labels = name.split('.')
    // The host itself, then each domain above it, down to the registered one.
    for (let from = 0; from < labels.length - 1; from += 1) {
      const icon = existing(tables.hosts[labels.slice(from).join('.')])
      if (icon) return icon
    }
    return null
  }

  function matchProcess(process: string) {
    const file = process.trim().split(/[\\/]/u).pop() ?? ''
    return existing(tables.processes[file.toLowerCase().replace(/\.exe$/u, '')])
  }

  const cached =
    (cache: Map<string, string | null>, match: (key: string) => string | null) =>
    (key: string | null | undefined) => {
      if (!key) return null
      let icon = cache.get(key)
      if (icon === undefined) {
        icon = match(key)
        cache.set(key, icon)
      }
      return icon
    }

  return {
    host: cached(hostCache, matchHost),
    process: cached(processCache, matchProcess),
  }
}

const local = createIconResolver({
  hosts: hostTable,
  processes: processTable,
  icons: new Set<string>(catalog.icons),
})

/** The icon of the service a host belongs to, when the local collection has one. */
export const hostIcon = local.host
/** The icon of the program an executable belongs to, when the local collection has one. */
export const processIcon = local.process
/** Where the picture of an icon is served from: a file shipped with the app. */
export const iconUrl = (name: string) =>
  `/connection-icons/${name}.${catalog.format}`
