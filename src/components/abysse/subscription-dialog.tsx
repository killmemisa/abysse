import {
  Alert,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Typography,
} from '@mui/material'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { fetchProfilesIntoCache } from '@/hooks/use-profiles'
import { useAppRefreshers } from '@/providers/app-data-context'
import { enhanceProfiles, importProfile } from '@/services/cmds'
import { subscriptionErrorKey } from '@/services/notice-service'
import { isSubscriptionProxyError } from '@/services/subscription-proxy'
import { isValidUrl } from '@/utils/network'

import { StudioIcon } from './studio-icon'
import { SubscriptionInput } from './subscription-input'

export function SubscriptionDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const { refreshAll } = useAppRefreshers()
  const [url, setUrl] = useState('')
  const [pending, setPending] = useState(false)
  const [imported, setImported] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  const [proxyFailed, setProxyFailed] = useState(false)
  const busyRef = useRef(false)

  const close = () => {
    if (!busyRef.current) onClose()
  }

  const submit = async (directOnce = false) => {
    if (busyRef.current) return
    const subscriptionUrl = url.trim()
    if (!imported && !isValidUrl(subscriptionUrl)) {
      setError(t('profiles.page.feedback.errors.invalidUrl'))
      return
    }
    busyRef.current = true
    setPending(true)
    setRetrying(imported)
    setError('')
    setProxyFailed(false)
    let saved = imported
    try {
      if (!saved) {
        await importProfile(subscriptionUrl, undefined, directOnce)
        saved = true
        setImported(true)
      }
      // Retry activation without importing a duplicate after a validation failure.
      const activated = await enhanceProfiles()
      await fetchProfilesIntoCache()
      await refreshAll()
      if (!activated) {
        setError(t('home.abysse.subscriptionActivationError'))
        return
      }
      onClose()
    } catch (error) {
      setProxyFailed(isSubscriptionProxyError(error))
      const subscriptionKey = subscriptionErrorKey(error)
      setError(
        subscriptionKey
          ? t(subscriptionKey)
          : t(
              saved
                ? 'home.abysse.subscriptionActivationError'
                : 'profiles.page.feedback.errors.importFailed',
            ),
      )
    } finally {
      busyRef.current = false
      setPending(false)
    }
  }

  const paste = async () => {
    try {
      const value = await readText()
      if (busyRef.current) return
      setUrl(value?.trim() || '')
      setError('')
    } catch {
      setError(t('home.abysse.subscriptionPasteError'))
    }
  }

  return (
    <Dialog
      open
      onClose={close}
      fullWidth
      maxWidth="sm"
      className="abysse-subscription-dialog"
      aria-labelledby="abysse-subscription-title"
    >
      <DialogTitle id="abysse-subscription-title">
        {t('home.abysse.addSubscription')}
        <IconButton
          size="small"
          aria-label={t('shared.actions.close')}
          disabled={pending}
          onClick={close}
        >
          <StudioIcon name="close" />
        </IconButton>
      </DialogTitle>
      <DialogContent>
        <Typography className="abysse-subscription-hint">
          {t('home.abysse.subscriptionHint')}
        </Typography>
        <SubscriptionInput
          autoFocus
          value={url}
          onChange={(value) => {
            setUrl(value)
            setError('')
          }}
          onPaste={() => void paste()}
          onSubmit={() => void submit()}
          disabled={pending}
          loading={pending}
          readOnly={imported}
          // The first activation follows the import in the same run: nothing is retried yet.
          submitLabel={
            imported && (!pending || retrying)
              ? t('home.abysse.subscriptionRetryActivation')
              : undefined
          }
        />
        {error && <Alert severity="error">{error}</Alert>}
        {proxyFailed && <Alert severity="warning" sx={{ mt: 1 }}>
          {t('settings.subscriptionUpdates.directWarning')}
          <Button disabled={pending} onClick={() => void submit(true)}>
            {t('settings.subscriptionUpdates.directOnce')}
          </Button>
        </Alert>}
      </DialogContent>
    </Dialog>
  )
}
