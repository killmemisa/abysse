import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'

import '@/components/orbita/tools.css'
import { OrbitaIcon } from '@/components/profile/orbita-icon'

import { TOOLS_PATH } from './tool-format'

/** The head of a tool page: the way back to Settings, the title and what the tool does. */
export function ToolHead({
  title,
  summary,
  children,
}: {
  title: string
  summary: ReactNode
  children?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <header className="page-head">
      <div>
        <Link
          to={TOOLS_PATH}
          className="tool-back"
          title={t('tools.backHint')}
          aria-label={t('tools.backHint')}
        >
          <OrbitaIcon name="chevron" />
          {t('settings.page.title')}
        </Link>
        <h2>{title}</h2>
        <p>{summary}</p>
      </div>
      {children && <div className="head-actions">{children}</div>}
    </header>
  )
}
