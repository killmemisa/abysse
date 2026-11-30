const names = [
  'Claude',
  'ChatGPT (OpenAI)',
  'Gemini',
  'Google',
  'Gmail',
  'YouTube',
  'GitHub',
  'Telegram',
  'WhatsApp',
  'Instagram',
  'Facebook',
  'Spotify',
  'Twitch',
  'Steam',
  'Reddit',
  'Discord',
  'Adobe',
]
const catalog = names.map((name) => {
  const id = name.split(' ')[0].toLowerCase()
  return {
    id,
    name,
    geosite: id,
    processes: [],
    ipCidrs: [],
    extraGeosites: [],
    domains: [],
    excludeGeosites: [],
    excludeDomains: [],
    processExclusions: [],
    switchable: false,
    directByDefault: false,
  }
})

// The Russian shelf as the catalog has it (src-tauri/src/config/routing_modules/catalog.rs).
const russianCatalog = [
  ['russia', 'Russian sites', { geosite: 'category-ru' }],
  ['russia-apps', 'Russian apps', { processes: ['YandexDisk2.exe'], on: true }],
  ['ru-browser', 'Browser for Russian sites', { on: true, first: true }],
  [
    'yandex-telemetry',
    'Yandex telemetry',
    {
      domains: ['mc.yandex.ru', 'report.appmetrica.yandex.net'],
      on: true,
      blocks: true,
    },
  ],
].map(([id, name, options]) => ({
  id,
  name,
  geosite: options.geosite ?? '',
  processes: options.processes ?? [],
  ipCidrs: [],
  extraGeosites: [],
  domains: options.domains ?? [],
  excludeGeosites: [],
  excludeDomains: [],
  processExclusions: [],
  switchable: true,
  directByDefault: !!options.on,
  blocking: !!options.blocks,
  forRussia: true,
  first: !!options.first,
}))

const yandexPath = '*\\yandex\\yandexbrowser\\application\\browser.exe'
const chromePath = '*\\google\\chrome\\application\\chrome.exe'

export const targets = [
  { kind: 'node', name: 'DE · Berlin 1', provider: null },
  { kind: 'node', name: 'DE · Berlin 2', provider: 'Europa' },
  { kind: 'group', name: 'US · New York', provider: null },
]

// The subscription's rules: its leading direct ones stay above the modules.
export const subscriptionRules = [
  'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
  'DOMAIN-SUFFIX,local,DIRECT',
  'DOMAIN-SUFFIX,example.com,DE · Berlin 1',
  'GEOIP,RU,DIRECT',
  'MATCH,US · New York',
]

function defaultModule(entry) {
  const on = entry.directByDefault
  return {
    id: entry.id,
    custom: null,
    action: {
      kind: on ? (entry.blocking ? 'block' : 'direct') : 'subscription',
    },
    pin: entry.blocking ? { kind: 'top' } : null,
  }
}

function profile(profileUid, catalog) {
  const modules = catalog.map(defaultModule)
  // The browser module goes first, as add_missing_builtins places it.
  modules.sort((a, b) => (b.id === 'ru-browser') - (a.id === 'ru-browser'))
  return {
    profileUid,
    active: profileUid === 'A',
    catalog,
    settings: {
      revision: 0,
      modules,
    },
    inventory: {
      targets: structuredClone(targets),
      ruleMode: true,
      complete: true,
      rules: [...subscriptionRules],
      autoIndex: 2,
      placements: [],
    },
    statuses: Object.fromEntries(catalog.map(({ id }) => [id, 'ready'])),
    inventoryError: null,
    applyError: null,
  }
}

export function syntheticBackend({ russia = false } = {}) {
  const shelf = russia ? [...catalog, ...russianCatalog] : catalog
  const ruBrowsers = {
    chosen: 'yandex',
    browsers: [
      {
        id: 'yandex',
        name: 'Yandex Browser',
        installed: true,
        systemDefault: false,
      },
      {
        id: 'chrome',
        name: 'Google Chrome',
        installed: true,
        systemDefault: true,
      },
      {
        id: 'edge',
        name: 'Microsoft Edge',
        installed: true,
        systemDefault: false,
      },
      {
        id: 'firefox',
        name: 'Firefox',
        installed: false,
        systemDefault: false,
      },
      { id: 'brave', name: 'Brave', installed: false, systemDefault: false },
      {
        id: 'vivaldi',
        name: 'Vivaldi',
        installed: false,
        systemDefault: false,
      },
    ],
    patterns: [yandexPath],
  }
  const profiles = {
    current: 'A',
    items: [
      { type: 'remote', uid: 'A', name: 'Профиль A' },
      { type: 'local', uid: 'B', name: 'Профиль B' },
      { type: 'merge', uid: 'merge', name: 'Служебный merge' },
    ],
  }
  const views = { A: profile('A', shelf), B: profile('B', shelf) }
  const calls = []
  const control = { failNext: null, pauseNext: null }
  async function invoke(command, args) {
    switch (command) {
      case 'get_profiles':
        return profiles
      case 'get_routing_modules':
        calls.push({ command, ...args })
        return views[args.profileUid]
      case 'save_routing_modules': {
        calls.push({ command, ...args })
        const { profileUid, settings } = args
        await control.pauseNext
        control.pauseNext = null
        if (control.failNext) {
          const failure = control.failNext
          control.failNext = null
          throw failure
        }
        const view = views[profileUid]
        if (view.settings.revision !== settings.revision) {
          throw {
            code: 'ROUTING_MODULES_STALE',
            detail: 'Снимок подписки устарел',
          }
        }
        view.settings = {
          modules: settings.modules,
          revision: settings.revision + 1,
        }
        view.statuses = Object.fromEntries(
          settings.modules.map((row) => [row.id, 'ready']),
        )
        return view
      }
      case 'get_ru_browsers':
        calls.push({ command })
        return structuredClone(ruBrowsers)
      case 'set_ru_browser':
        calls.push({ command, ...args })
        ruBrowsers.chosen = args.id
        ruBrowsers.patterns =
          args.id === 'yandex' ? [yandexPath] : [chromePath, yandexPath]
        return structuredClone(ruBrowsers)
      case 'get_verge_config':
        return {
          language: 'ru',
          theme_mode: 'dark',
          abysse_cosmic_enabled: true,
          abysse_ping: false,
        }
      case 'get_runtime_state':
        return {
          mode: 'NotRunning',
          service: 'ready',
          serviceUsable: true,
          opInFlight: false,
          tunCapable: true,
          serviceNeedsAttention: false,
        }
      case 'get_pending_failures':
        return []
      case 'get_sidecar_failure':
        return { revision: 0, detail: null }
      case 'get_proxy_view':
        return {
          schemaVersion: 1,
          groups: [],
          records: {},
          standalone: [],
          providers: [],
        }
      case 'get_runtime_config':
      case 'get_system_proxy':
        return {}
      case 'plugin:window|is_decorated':
        return false
      case 'plugin:window|is_visible':
        return true
      default:
        return null
    }
  }
  return { views, calls, control, invoke, ruBrowsers }
}
