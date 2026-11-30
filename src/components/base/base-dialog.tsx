import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  type SxProps,
  type Theme,
} from '@mui/material'
import { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { OrbitaIcon } from '@/components/profile/orbita-icon'

import './base-dialog.css'

interface Props {
  className?: string
  title: ReactNode
  open: boolean
  okBtn?: ReactNode
  cancelBtn?: ReactNode
  disableEnforceFocus?: boolean
  disableOk?: boolean
  /** Keeps the OK button in place but unclickable; `disableOk` hides it. */
  okDisabled?: boolean
  disableCancel?: boolean
  disableFooter?: boolean
  contentSx?: SxProps<Theme>
  children?: ReactNode
  loading?: boolean
  onOk?: () => void
  onCancel?: () => void
  onClose?: () => void
}

export interface DialogRef {
  open: () => void
  close: () => void
}

/** The mockup's sheet: a head with the title and a close button, a scrolling body, a footer. */
export const BaseDialog: React.FC<Props> = ({
  open,
  className,
  title,
  children,
  okBtn,
  cancelBtn,
  disableEnforceFocus,
  contentSx,
  disableCancel,
  disableOk,
  okDisabled,
  disableFooter,
  loading,
  onOk,
  onCancel,
  onClose,
}) => {
  const { t } = useTranslation()
  return (
    <Dialog
      className={className ? `orbita-dialog ${className}` : 'orbita-dialog'}
      open={open}
      onClose={onClose}
      disableEnforceFocus={disableEnforceFocus}
    >
      <div className="orbita-sheet-head">
        <DialogTitle>{title}</DialogTitle>
        {onClose && (
          <IconButton
            className="orbita-sheet-close"
            aria-label={t('shared.actions.close')}
            onClick={() => onClose()}
          >
            <OrbitaIcon name="close" />
          </IconButton>
        )}
      </div>

      <DialogContent sx={contentSx}>{children}</DialogContent>

      {!disableFooter && (
        <DialogActions>
          {!disableCancel && (
            <Button variant="outlined" onClick={onCancel}>
              {cancelBtn}
            </Button>
          )}
          {!disableOk && (
            <Button
              loading={loading}
              disabled={okDisabled}
              variant="contained"
              onClick={onOk}
            >
              {okBtn}
            </Button>
          )}
        </DialogActions>
      )}
    </Dialog>
  )
}
