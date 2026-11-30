import { Box, Button, Typography } from '@mui/material'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { showNotice } from '@/services/notice-service'
import type { TranslationKey } from '@/types/generated/i18n-keys'

import { profileFailure } from './profile-feedback'

export function SubscriptionProxyNotice({
  name,
  message = 'settings.subscriptionUpdates.proxyFailed',
  retry,
  dismiss,
}: {
  name?: string
  message?: TranslationKey
  retry: () => Promise<unknown>
  dismiss: () => void
}) {
  const { t } = useTranslation()
  const [pending, setPending] = useState(false)
  const busyRef = useRef(false)
  const update = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setPending(true)
    try {
      await retry()
      dismiss()
      showNotice.success('settings.subscriptionUpdates.directSuccess')
    } catch (error) {
      showNotice.error(profileFailure(error))
    } finally {
      busyRef.current = false
      setPending(false)
    }
  }
  return (
    <Box>
      {name && <Typography sx={{ fontWeight: 600 }}>{name}</Typography>}
      <Typography>{t(message)}</Typography>
      <Typography variant="body2" sx={{ mt: 0.75, color: 'text.secondary' }}>
        {t('settings.subscriptionUpdates.directWarning')}
      </Typography>
      <Button
        size="small"
        variant="outlined"
        sx={{ mt: 1.5 }}
        disabled={pending}
        onClick={() => void update()}
      >
        {t('settings.subscriptionUpdates.directOnce')}
      </Button>
    </Box>
  )
}
