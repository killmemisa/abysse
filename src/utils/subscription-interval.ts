export const subscriptionIntervals = [
  { minutes: 0, label: 'settings.subscriptionUpdates.default' },
  { minutes: 30, label: 'settings.subscriptionUpdates.halfHour' },
  { minutes: 60, label: 'settings.subscriptionUpdates.oneHour' },
  { minutes: 120, label: 'settings.subscriptionUpdates.twoHours' },
  { minutes: 360, label: 'settings.subscriptionUpdates.sixHours' },
  { minutes: 720, label: 'settings.subscriptionUpdates.twelveHours' },
  { minutes: 1440, label: 'settings.subscriptionUpdates.day' },
] as const

export const getSubscriptionInterval = (config?: IVergeConfig) =>
  config?.abysse_subscription_interval_minutes ??
  (config?.abysse_subscription_interval_hours != null
    ? Math.min(168, Math.max(1, config.abysse_subscription_interval_hours)) * 60
    : 0)
