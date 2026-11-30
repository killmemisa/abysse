import { ArrowBackRounded } from '@mui/icons-material'
import { Box, IconButton, Tooltip, Typography } from '@mui/material'
import React, { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router'

import { isSettingsTool } from '@/pages/_navigation-meta'

import { BaseErrorBoundary } from './base-error-boundary'

interface Props {
  title?: React.ReactNode // the page title
  header?: React.ReactNode // something behind title
  headerDivider?: boolean
  contentStyle?: React.CSSProperties
  children?: ReactNode
  full?: boolean
}

export const BasePage: React.FC<Props> = (props) => {
  const { title, header, headerDivider, contentStyle, full, children } = props
  const { pathname } = useLocation()
  const { t } = useTranslation()
  return (
    <BaseErrorBoundary>
      <div className={`base-page${headerDivider ? ' has-header-divider' : ''}`}>
        <header data-tauri-drag-region="true" style={{ userSelect: 'none' }}>
          <Box
            sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}
          >
            {isSettingsTool(pathname) && (
              <Tooltip title={t('settings.page.title')}>
                <IconButton
                  component={Link}
                  to="/settings?section=tools"
                  aria-label={t('settings.page.title')}
                >
                  <ArrowBackRounded />
                </IconButton>
              </Tooltip>
            )}
            <Typography variant="h5" data-tauri-drag-region="true">
              {title}
            </Typography>
          </Box>

          {header}
        </header>

        <div className={full ? 'base-container no-padding' : 'base-container'}>
          <section>
            <div className="base-content" style={contentStyle}>
              {children}
            </div>
          </section>
        </div>
      </div>
    </BaseErrorBoundary>
  )
}
