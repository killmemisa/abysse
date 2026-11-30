import type { ComponentProps } from 'react'

import { BaseDialog } from '@/components/base'

import './setting-dialog.css'

export function SettingDialog({
  className = '',
  ...props
}: ComponentProps<typeof BaseDialog>) {
  return (
    <BaseDialog {...props} className={`abysse-settings-dialog ${className}`} />
  )
}
