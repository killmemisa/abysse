import i18n from 'i18next'

import { hostIcon, processIcon } from '@/components/connection/service-icons'
import { cachedNodeLabel } from '@/components/home/tool-format'
import { declaredCountry } from '@/components/orbita/countries'
import { serverLabel, type ServerMarks } from '@/hooks/use-server-marks'
import type {
  BuiltinModule,
  RouteAction,
  RouteStatus,
  RoutingModule,
  RoutingModulesView,
} from '@/services/routing-modules'

type Category =
  | 'ai'
  | 'aiOpenai'
  | 'aiGoogle'
  | 'googleServices'
  | 'mail'
  | 'video'
  | 'code'
  | 'messenger'
  | 'photoVideo'
  | 'social'
  | 'music'
  | 'streams'
  | 'games'
  | 'communities'
  | 'voiceChats'
  | 'appsServices'
  | 'region'
  | 'browser'
  | 'blocking'
  | 'custom'
  | 'service'

const categoryLabel = (category: Category) =>
  i18n.t(($) => $.modules.presentation.category[category])

const badges: Record<
  string,
  [mark: string, hue: number, category: Category, icon: string | null]
> = {
  claude: ['Cl', 22, 'ai', 'claude-ai'],
  chatgpt: ['Gp', 164, 'aiOpenai', 'chatgpt'],
  gemini: ['Ge', 218, 'aiGoogle', 'google-gemini'],
  google: ['Go', 217, 'googleServices', 'google'],
  gmail: ['Gm', 4, 'mail', 'gmail'],
  youtube: ['Yt', 4, 'video', 'youtube'],
  tiktok: ['Tk', 348, 'video', 'tiktok'],
  github: ['Gh', 262, 'code', 'github'],
  telegram: ['Tg', 199, 'messenger', 'telegram'],
  whatsapp: ['Wa', 150, 'messenger', 'whatsapp'],
  instagram: ['Ig', 318, 'photoVideo', 'instagram'],
  facebook: ['Fb', 221, 'social', 'facebook'],
  spotify: ['Sp', 141, 'music', 'spotify'],
  twitch: ['Tw', 266, 'streams', 'twitch'],
  steam: ['St', 208, 'games', 'steam'],
  epicgames: ['Eg', 230, 'games', 'epic-games'],
  battlenet: ['Bn', 210, 'games', 'battle-net'],
  minecraft: ['Mc', 96, 'games', 'minecraft'],
  reddit: ['Rd', 18, 'communities', 'reddit'],
  discord: ['Dc', 234, 'voiceChats', 'discord'],
  adobe: ['Ad', 356, 'appsServices', 'adobe'],
  russia: ['Ru', 212, 'region', null],
  'russia-apps': ['Ru', 354, 'region', null],
  'ru-browser': ['Br', 42, 'browser', 'yandex'],
  'yandex-telemetry': ['Tm', 2, 'blocking', null],
}

/** The module whose programs are the browser chosen in settings. */
export const RU_BROWSER = 'ru-browser'

/** Pictures of the browsers the module can send past the VPN, from the Connections collection. */
const browserIcons: Record<string, string> = {
  yandex: 'yandex',
  chrome: 'google-chrome',
  edge: 'microsoft-edge',
  firefox: 'firefox',
  opera: 'opera',
  'opera-gx': 'opera',
  brave: 'brave',
  vivaldi: 'vivaldi',
}

export const browserIcon = (id: string | undefined) =>
  (id && browserIcons[id]) || 'yandex'

/** Built-in modules named by what they cover rather than by a brand, in the interface language. */
const namedInLanguage: Record<string, () => string> = {
  russia: () => i18n.t(($) => $.modules.presentation.names.russia),
  'russia-apps': () => i18n.t(($) => $.modules.presentation.names.russiaApps),
  'ru-browser': () => i18n.t(($) => $.modules.presentation.names.ruBrowser),
  'yandex-telemetry': () =>
    i18n.t(($) => $.modules.presentation.names.yandexTelemetry),
}

/** A custom module shows the picture of the first site or program it names that has one. */
function customIcon(custom: NonNullable<RoutingModule['custom']>) {
  for (const domain of [...custom.domains, ...custom.domainSuffixes]) {
    const icon = hostIcon(domain.replace(/^[*.]+/u, ''))
    if (icon) return icon
  }
  for (const process of custom.processes) {
    const icon = processIcon(process)
    if (icon) return icon
  }
  return null
}

export function moduleInfo(row: RoutingModule, catalog: BuiltinModule[]) {
  const builtin = catalog.find((item) => item.id === row.id)
  const name =
    row.custom?.name ?? namedInLanguage[row.id]?.() ?? builtin?.name ?? row.id
  const custom = row.custom
  const conditions = custom
    ? [...custom.domains, ...custom.domainSuffixes, ...custom.processes].join(
        ', ',
      )
    : [
        builtin?.geosite,
        ...(builtin?.extraGeosites ?? []),
        ...(builtin?.domains ?? []),
        ...(builtin?.processes ?? []),
        ...(builtin?.ipCidrs ?? []),
      ]
        .filter(Boolean)
        .join(', ')
  const [mark, hue, categoryId, builtinIcon] = badges[row.id] ?? [
    Array.from(name).slice(0, 2).join(''),
    280,
    custom ? 'custom' : 'service',
    null,
  ]
  const icon = custom ? customIcon(custom) : builtinIcon
  const category = categoryLabel(categoryId)
  return { name, mark, hue, category, conditions, icon }
}

/**
 * A subscription target as the interface names it: the person's label, else the declared
 * country in the interface language instead of the flag emoji, which Windows draws as letters.
 */
export function targetLabel(name: string, marks?: ServerMarks) {
  return serverLabel(name, i18n.resolvedLanguage || 'en', marks, cachedNodeLabel)
}

/** The country a node's name declares; groups keep their own icon. */
export function targetCountry(target: { name: string; kind: string }) {
  return target.kind === 'node' ? declaredCountry(target.name) : null
}

export type RuleGroup = {
  kind: 'sites' | 'programs' | 'networks'
  lines: string[]
}

/**
 * What a built-in module matches, as the rule lines src-tauri/src/enhance/routing.rs
 * puts in front of the subscription's rules (the route is appended to each line).
 */
export function builtinRules(
  module: BuiltinModule,
  /** The browser module's path patterns, which come from the browser chosen in settings. */
  paths: readonly string[] = [],
): RuleGroup[] {
  const excluded = [
    ...module.excludeGeosites.map((name) => `(NOT,((GEOSITE,${name})))`),
    ...module.excludeDomains.map(
      (domain) => `(NOT,((DOMAIN-SUFFIX,${domain})))`,
    ),
  ].join(',')
  const site = (geosite: string) =>
    excluded ? `AND,((GEOSITE,${geosite}),${excluded})` : `GEOSITE,${geosite}`
  const program = (name: string) => {
    const foreign = module.processExclusions.find(
      ([shared]) => shared.toLowerCase() === name.toLowerCase(),
    )
    return foreign
      ? `AND,((PROCESS-NAME,${name}),(NOT,((PROCESS-PATH-WILDCARD,${foreign[1]}))))`
      : `PROCESS-NAME,${name}`
  }
  const groups: RuleGroup[] = [
    {
      kind: 'sites',
      lines: [
        ...[module.geosite, ...module.extraGeosites].filter(Boolean).map(site),
        ...module.domains.map((domain) => `DOMAIN-SUFFIX,${domain}`),
      ],
    },
    {
      kind: 'programs',
      lines: [
        ...module.processes.map(program),
        ...paths.map((path) => `PROCESS-PATH-WILDCARD,${path}`),
      ],
    },
    {
      kind: 'networks',
      lines: module.ipCidrs.map(
        (cidr) => `${cidr.includes(':') ? 'IP-CIDR6' : 'IP-CIDR'},${cidr}`,
      ),
    },
  ]
  return groups.filter((group) => group.lines.length > 0)
}

export function targetStatus(
  row: RoutingModule,
  view: RoutingModulesView,
): RouteStatus {
  const action = row.action
  if (action.kind !== 'target') return 'ready'
  if (view.inventoryError) return 'unavailable'
  const saved = view.settings.modules.find((item) => item.id === row.id)?.action
  if (
    saved?.kind === 'target' &&
    saved.name === action.name &&
    saved.targetKind === action.targetKind &&
    saved.provider === action.provider
  ) {
    return view.statuses[row.id] ?? 'unavailable'
  }
  const exists = view.inventory.targets.some(
    (item) =>
      item.name === action.name &&
      item.kind === action.targetKind &&
      item.provider === action.provider,
  )
  if (exists) return 'ready'
  return view.inventory.complete ? 'missing' : 'unavailable'
}

/** `marks`: the running subscription's labels, when the card belongs to it. */
export function routeInfo(
  action: RouteAction,
  status: RouteStatus,
  marks?: ServerMarks,
) {
  switch (action.kind) {
    case 'subscription':
      return {
        kind: 'subscription',
        icon: 'layers',
        code: null,
        title: i18n.t(($) => $.modules.routes.subscription),
        note: i18n.t(($) => $.modules.presentation.chosenBySubscription),
      } as const
    case 'direct':
      return {
        kind: 'direct',
        icon: 'direct',
        code: null,
        title: i18n.t(($) => $.modules.routes.direct),
        note: i18n.t(($) => $.modules.presentation.directNote),
      } as const
    case 'block':
      return {
        kind: 'block',
        icon: 'ban',
        code: null,
        title: i18n.t(($) => $.modules.routes.block),
        note: i18n.t(($) => $.modules.presentation.blockNote),
      } as const
    case 'target': {
      const isGroup = action.targetKind === 'group'
      const kind = isGroup ? 'group' : action.provider ? 'member' : 'server'
      const origin = isGroup
        ? i18n.t(($) => $.modules.presentation.group)
        : action.provider
          ? i18n.t(($) => $.modules.presentation.provider, {
              name: action.provider,
            })
          : i18n.t(($) => $.modules.presentation.server)
      return {
        kind:
          status === 'missing'
            ? 'gone'
            : status === 'unavailable'
              ? 'unknown'
              : kind,
        icon: isGroup ? 'grid' : 'globe',
        code: targetCountry({ name: action.name, kind: action.targetKind }),
        title: targetLabel(action.name, action.provider ? undefined : marks),
        note:
          status === 'missing'
            ? isGroup
              ? i18n.t(($) => $.modules.presentation.groupGone)
              : i18n.t(($) => $.modules.presentation.serverGone)
            : status === 'unavailable'
              ? i18n.t(($) => $.modules.presentation.unavailable)
              : origin,
      } as const
    }
  }
}
