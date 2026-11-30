import { Box, MenuItem, Select } from '@mui/material'
import { type ReactNode, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Switch, TooltipIcon } from '@/components/base'
import { ProviderMark } from '@/components/shared/provider-mark'
import {
  providerMark,
  useProviderSettings,
} from '@/hooks/use-provider-settings'
import { useVerge } from '@/hooks/use-verge'
import { showNotice } from '@/services/notice-service'
import {
  getSubscriptionInterval,
  subscriptionIntervals,
} from '@/utils/subscription-interval'
import {
  getSubscriptionRoute,
  subscriptionRoutes,
} from '@/utils/subscription-route'

import { SettingItem, SettingList } from './mods/setting-comp'

export function SettingSubscriptionUpdates({
  children,
}: {
  children?: ReactNode
}) {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const [saving, setSaving] = useState(false)
  const lockedRef = useRef(false)
  const enabled = verge?.abysse_subscription_auto_update ?? true
  const minutes = getSubscriptionInterval(verge)
  const route = getSubscriptionRoute(verge)
  const { providerSettings, resetProviderSetting, setProviderSettingsAllowed } =
    useProviderSettings()
  const routeMark = providerMark(
    providerSettings,
    (values) => values.subscription_route,
    route?.value ?? '',
  )
  const save = async (patch: Partial<IVergeConfig>) => {
    if (lockedRef.current) return
    lockedRef.current = true
    setSaving(true)
    try {
      await patchVerge(patch)
    } catch (error) {
      showNotice.error(error)
    } finally {
      lockedRef.current = false
      setSaving(false)
    }
  }
  return (
    <SettingList title={t('settings.subscriptionUpdates.title')}>
      <SettingItem
        label={t('settings.subscriptionUpdates.enabled')}
        actions={
          <TooltipIcon title={t('settings.subscriptionUpdates.description')} />
        }
      >
        <Switch
          checked={enabled}
          disabled={!verge || saving}
          onChange={(_, checked) =>
            void save({ abysse_subscription_auto_update: checked })
          }
          slotProps={{
            input: { 'aria-label': t('settings.subscriptionUpdates.enabled') },
          }}
        />
      </SettingItem>
      <SettingItem
        label={t('settings.subscriptionUpdates.interval')}
        actions={
          <TooltipIcon
            title={t('settings.subscriptionUpdates.inheritDescription')}
          />
        }
      >
        <Select
          size="small"
          value={minutes}
          disabled={!verge || !enabled || saving}
          onChange={(event) =>
            void save({
              abysse_subscription_interval_minutes: Number(event.target.value),
            })
          }
          sx={{
            width: 140,
            '& .MuiSelect-select': { pl: 1.25, pr: '26px !important' },
          }}
          inputProps={{
            'aria-label': t('settings.subscriptionUpdates.interval'),
          }}
        >
          {subscriptionIntervals.map((option) => (
            <MenuItem key={option.minutes} value={option.minutes}>
              {t(option.label)}
            </MenuItem>
          ))}
          {!subscriptionIntervals.some(
            (option) => option.minutes === minutes,
          ) && (
            <MenuItem value={minutes}>
              {minutes} {t('settings.subscriptionUpdates.minutes')}
            </MenuItem>
          )}
        </Select>
      </SettingItem>
      <SettingItem
        label={
          <>
            {t('settings.subscriptionUpdates.route')}
            <ProviderMark
              state={routeMark}
              disabled={saving}
              onReset={() => void resetProviderSetting('subscription_route')}
            />
          </>
        }
        secondary={route && t(route.note)}
        actions={
          <TooltipIcon
            title={t('settings.subscriptionUpdates.routeDescription')}
          />
        }
      >
        <Select
          size="small"
          value={route?.value ?? ''}
          disabled={!verge || saving}
          onChange={(event) =>
            void save({ abysse_subscription_route: event.target.value })
          }
          renderValue={() => route && t(route.label)}
          sx={{
            width: 230,
            '& .MuiSelect-select': { pl: 1.25, pr: '26px !important' },
          }}
          inputProps={{
            'aria-label': t('settings.subscriptionUpdates.route'),
          }}
        >
          {subscriptionRoutes.map((option) => (
            <MenuItem
              key={option.value}
              value={option.value}
              sx={{ display: 'block', maxWidth: 340, whiteSpace: 'normal' }}
            >
              {t(option.label)}
              <Box
                component="small"
                sx={{ display: 'block', color: 'text.secondary', fontSize: 12 }}
              >
                {t(option.note)}
              </Box>
            </MenuItem>
          ))}
        </Select>
      </SettingItem>
      <SettingItem
        label={t('settings.providerSettings.allow')}
        actions={
          <TooltipIcon
            title={t('settings.providerSettings.allowDescription')}
          />
        }
      >
        <Switch
          checked={providerSettings?.allowed ?? true}
          disabled={!providerSettings}
          onChange={(_, checked) => void setProviderSettingsAllowed(checked)}
          slotProps={{
            input: { 'aria-label': t('settings.providerSettings.allow') },
          }}
        />
      </SettingItem>
      {children}
    </SettingList>
  )
}
