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
  /** Stands at the start of the footer, apart from Cancel and OK. */
  footerStart?: ReactNode
  /** While work is under way: Cancel, the close button and Esc do nothing. */
  locked?: boolean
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
  footerStart,
  locked,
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
      onClose={locked ? undefined : onClose}
      disableEnforceFocus={disableEnforceFocus}
    >
      <div className="orbita-sheet-head">
        <DialogTitle>{title}</DialogTitle>
        {onClose && (
          <IconButton
            className="orbita-sheet-close"
            aria-label={t('shared.actions.close')}
            disabled={locked}
            onClick={() => onClose()}
          >
            <OrbitaIcon name="close" />
          </IconButton>
        )}
      </div>

      <DialogContent sx={contentSx}>{children}</DialogContent>

      {!disableFooter && (
        <DialogActions>
          {footerStart && (
            <span className="orbita-sheet-foot-start">{footerStart}</span>
          )}
          {!disableCancel && (
            <Button variant="outlined" disabled={locked} onClick={onCancel}>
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
