import { ReactNode, useEffect } from 'react'
import { ErrorBoundary, FallbackProps } from 'react-error-boundary'
import { useTranslation } from 'react-i18next'
import { useRouteError } from 'react-router'

import { StudioIcon } from '@/components/abysse/studio-icon'
import { reportFrontendError } from '@/services/frontend-diagnostics'
import { errorDetail } from '@/services/notice-service'

function ErrorFallback({ error }: Pick<FallbackProps, 'error'>) {
  const { t } = useTranslation()
  const errorMessage = errorDetail(error)
  const errorStack = error instanceof Error ? error.stack : undefined

  return (
    <div role="alert" className="abysse-error-panel">
      <h4>
        <StudioIcon name="error" />
        {t('shared.feedback.errors.unexpected')}
      </h4>

      <pre>{errorMessage}</pre>

      <button type="button" onClick={() => window.location.reload()}>
        {t('shared.actions.refreshPage')}
      </button>

      {errorStack && (
        <details title={t('shared.feedback.errors.stack')}>
          <summary>{t('shared.feedback.errors.stack')}</summary>
          <pre>{errorStack}</pre>
        </details>
      )}
    </div>
  )
}

interface Props {
  children?: ReactNode
}

export const BaseErrorBoundary = ({ children }: Props) => {
  return (
    <ErrorBoundary
      FallbackComponent={ErrorFallback}
      onError={(error, info) =>
        reportFrontendError('react', error, info.componentStack || '')
      }
    >
      {children}
    </ErrorBoundary>
  )
}

export function RouteErrorBoundary() {
  const error = useRouteError()
  useEffect(() => reportFrontendError('router', error), [error])
  return <ErrorFallback error={error} />
}
