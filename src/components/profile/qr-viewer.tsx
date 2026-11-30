import './profile-dialog.css'

import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from '@mui/material'
import { QRCodeSVG } from 'qrcode.react'
import { useTranslation } from 'react-i18next'

interface Props {
  open: boolean
  value: string
  title?: string
  onClose: () => void
}

export const QrViewer = (props: Props) => {
  const { open, value, title, onClose } = props
  const { t } = useTranslation()

  return (
    <Dialog
      className="abysse-profile-dialog abysse-qr-dialog"
      open={open}
      onClose={onClose}
      maxWidth={false}
    >
      <DialogTitle>{title ?? t('profiles.modals.qrViewer.title')}</DialogTitle>
      <DialogContent sx={{ pb: 3 }}>
        <Box
          sx={{
            display: 'flex',
            justifyContent: 'center',
            p: 2,
            bgcolor: '#fff',
            borderRadius: '9px',
          }}
        >
          <QRCodeSVG value={value} size={256} level="M" />
        </Box>
      </DialogContent>
      <DialogActions>
        <Button variant="outlined" onClick={onClose}>
          {t('shared.actions.close')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
