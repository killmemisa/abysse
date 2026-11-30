import { Alert, Typography } from '@mui/material'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseDialog } from '@/components/base'
import {
  answerDeepLinkImportRequest,
  getDeepLinkImport,
  subscribeDeepLinkImport,
} from '@/services/deep-link-import'

// A click already on its way when a request appears must not accept it.
const ARM_DELAY_MS = 1000

export const DeepLinkImportDialog = () => {
  const { t } = useTranslation()
  const request = useSyncExternalStore(
    subscribeDeepLinkImport,
    getDeepLinkImport,
  )
  const [armedId, setArmedId] = useState<number | null>(null)
  const requestId = request?.id
  useEffect(() => {
    if (requestId === undefined) return
    const timer = setTimeout(() => setArmedId(requestId), ARM_DELAY_MS)
    return () => clearTimeout(timer)
  }, [requestId])
  if (!request) return null

  const armed = armedId === request.id
  const answer = (accept: boolean) =>
    answerDeepLinkImportRequest(request.id, accept)

  return (
    <BaseDialog
      open
      title={t('profiles.modals.confirmImport.title')}
      okBtn={t('profiles.page.actions.import')}
      cancelBtn={t('shared.actions.cancel')}
      okDisabled={!armed}
      onOk={() => {
        if (armed) answer(true)
      }}
      onCancel={() => answer(false)}
      onClose={() => answer(false)}
    >
      <Alert severity="warning" sx={{ mb: 1.5 }}>
        {t('profiles.modals.confirmImport.message')}
      </Alert>
      <Typography variant="body2" color="text.secondary">
        {t('profiles.modals.profileForm.fields.subscriptionUrl')}
      </Typography>
      <Typography
        variant="body2"
        sx={{ maxHeight: 96, overflowY: 'auto', wordBreak: 'break-all' }}
      >
        {request.url}
      </Typography>
      {request.name && (
        <>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            {t('shared.labels.name')}
          </Typography>
          <Typography variant="body2" sx={{ wordBreak: 'break-word' }}>
            {request.name}
          </Typography>
        </>
      )}
    </BaseDialog>
  )
}
