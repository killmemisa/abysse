export const navigationItems = {
  diagnostics: { label: 'home.abysse.diagnostics', path: '/diagnostics' },
  home: { label: 'layout.components.navigation.tabs.home', path: '/' },
  proxies: {
    label: 'layout.components.navigation.tabs.proxies',
    path: '/proxies',
  },
  profiles: {
    label: 'layout.components.navigation.tabs.profiles',
    path: '/profile',
  },
  modules: {
    label: 'layout.components.navigation.tabs.modules',
    path: '/modules',
  },
  connections: {
    label: 'layout.components.navigation.tabs.connections',
    path: '/connections',
  },
  region: {
    label: 'layout.components.navigation.tabs.region',
    path: '/region',
  },
  rules: { label: 'layout.components.navigation.tabs.rules', path: '/rules' },
  logs: { label: 'layout.components.navigation.tabs.logs', path: '/logs' },
  unlock: {
    label: 'layout.components.navigation.tabs.unlock',
    path: '/unlock',
  },
  settings: {
    label: 'layout.components.navigation.tabs.settings',
    path: '/settings',
  },
} as const

export const settingsTools = [
  navigationItems.proxies,
  navigationItems.rules,
  navigationItems.diagnostics,
]

export const isSettingsTool = (path: string) =>
  settingsTools.some((tool) => tool.path === path)
