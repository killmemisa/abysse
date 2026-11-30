// The values are the ones the backend saves: `SubscriptionRoute` in src-tauri/src/config/verge.rs.
export const subscriptionRoutes = [
  {
    value: 'vpn_first',
    label: 'settings.subscriptionUpdates.routes.vpnFirst',
    note: 'settings.subscriptionUpdates.routes.vpnFirstNote',
  },
  {
    value: 'vpn_only',
    label: 'settings.subscriptionUpdates.routes.vpnOnly',
    note: 'settings.subscriptionUpdates.routes.vpnOnlyNote',
  },
  {
    value: 'direct',
    label: 'settings.subscriptionUpdates.routes.direct',
    note: 'settings.subscriptionUpdates.routes.directNote',
  },
] as const

// The backend fills in the route in force when it loads the settings, so there is no default to
// repeat here: until the settings arrive no route is known.
export const getSubscriptionRoute = (config?: IVergeConfig) =>
  subscriptionRoutes.find(
    (route) => route.value === config?.abysse_subscription_route,
  )
