import CircularProgress from '@mui/material/CircularProgress'
import React, { ReactNode, useState } from 'react'

import { OrbitaIcon } from '@/components/profile/orbita-icon'
import isAsyncFunction from '@/utils/is-async-function'

interface ItemProps {
  label: ReactNode
  extra?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  secondary?: ReactNode
  onClick?: () => void | Promise<any>
}

export const SettingItem: React.FC<ItemProps> = ({
  label,
  extra,
  actions,
  children,
  secondary,
  onClick,
}) => {
  const [isLoading, setIsLoading] = useState(false)
  const handleClick = () => {
    if (!onClick) return
    if (isAsyncFunction(onClick)) {
      setIsLoading(true)
      onClick()!.finally(() => setIsLoading(false))
    } else {
      onClick()
    }
  }
  const copy = (
    <span className="srow-set-copy">
      <strong>{label}</strong>
      {secondary && <small>{secondary}</small>}
    </span>
  )
  const side = actions ?? extra
  const mark = isLoading ? (
    <CircularProgress color="inherit" size={16} />
  ) : (
    <OrbitaIcon name="chevron" />
  )

  if (!onClick)
    return (
      <div className="srow-set">
        {copy}
        <div className="row-actions">
          {side}
          {children}
        </div>
      </div>
    )
  // A row that opens something is one button; its own extra controls stay outside it.
  if (!side)
    return (
      <button
        type="button"
        className="srow-set srow-link"
        onClick={handleClick}
        disabled={isLoading}
      >
        {copy}
        {mark}
      </button>
    )
  return (
    <div className="srow-set srow-link is-split">
      <button
        type="button"
        className="srow-link-main"
        onClick={handleClick}
        disabled={isLoading}
      >
        {copy}
      </button>
      <span className="row-actions">{side}</span>
      {mark}
    </div>
  )
}

export const SettingList: React.FC<{
  title?: string
  children: ReactNode
}> = ({ title, children }) => (
  <div className="sgroup glass">
    {title && <div className="sgroup-title">{title}</div>}
    {children}
  </div>
)
