import { useTranslation } from 'react-i18next'

import type { ProviderMarkState } from '@/hooks/use-provider-settings'

export function ProviderMark({
  state,
  disabled,
  onReset,
}: {
  state: ProviderMarkState
  disabled?: boolean
  onReset: () => void
}) {
  const { t } = useTranslation()
  if (state === 'managed')
    return (
      <span
        className="chip chip-accent"
        data-provider-mark="managed"
        title={t('shared.providerSettings.setBySubscriptionHint')}
      >
        {t('shared.providerSettings.setBySubscription')}
      </span>
    )
  if (state === 'differs')
    return (
      <button
        type="button"
        className="chip"
        data-provider-mark="differs"
        disabled={disabled}
        title={t('shared.providerSettings.useSubscriptionValueHint')}
        onClick={onReset}
      >
        {t('shared.providerSettings.useSubscriptionValue')}
      </button>
    )
  return null
}
