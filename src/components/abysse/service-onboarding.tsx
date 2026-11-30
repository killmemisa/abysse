import { useTranslation } from 'react-i18next'

import brandIcon from '@/assets/image/orbita-brand.png'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import type { useServiceOnboarding } from '@/hooks/use-service-onboarding'
import { errorDetail } from '@/services/notice-service'
import {
  ServiceSetupError,
  type ServiceSetupErrorCode,
  type ServiceSetupPhase,
} from '@/services/service-onboarding'

import './service-onboarding.css'

const phaseKeys = {
  checking: 'home.serviceOnboarding.checking',
  installing: 'home.serviceOnboarding.installing',
  starting: 'home.serviceOnboarding.starting',
  connecting: 'home.serviceOnboarding.connecting',
  restarting: 'home.serviceOnboarding.restarting',
} as const satisfies Record<ServiceSetupPhase, string>

const errorKeys = {
  stateUnavailable: 'home.serviceOnboarding.stateUnavailable',
  permissionDeclined: 'home.serviceOnboarding.permissionDeclined',
  serviceNotReady: 'home.serviceOnboarding.serviceNotReady',
  coreNotReady: 'home.serviceOnboarding.coreNotReady',
  tunNotReady: 'home.serviceOnboarding.tunNotReady',
  restartIncomplete: 'home.serviceOnboarding.restartIncomplete',
  busy: 'shared.feedback.errors.configUpdateBusy',
} as const satisfies Record<ServiceSetupErrorCode, string>

/** What the installation does, in the order it happens. */
const steps = [
  { key: 'home.serviceOnboarding.permission', icon: 'shield' },
  { key: 'home.serviceOnboarding.restart', icon: 'refresh' },
  { key: 'home.serviceOnboarding.manual', icon: 'network' },
] as const

// The step a phase belongs to, and the step a failure stopped at.
const phaseStep = {
  checking: 0,
  installing: 0,
  restarting: 1,
  starting: 2,
  connecting: 2,
} as const satisfies Record<ServiceSetupPhase, number>

const errorStep = {
  stateUnavailable: 0,
  permissionDeclined: 0,
  serviceNotReady: 0,
  busy: 0,
  restartIncomplete: 1,
  coreNotReady: 2,
  tunNotReady: 2,
} as const satisfies Record<ServiceSetupErrorCode, number>

const isPhase = (status: string): status is ServiceSetupPhase =>
  status in phaseKeys

export function ServiceOnboarding({
  setup,
}: {
  setup: ReturnType<typeof useServiceOnboarding>
}) {
  const { t } = useTranslation()
  const { status, error } = setup
  const phase = isPhase(status) ? status : undefined
  const failed = status === 'error'
  const setupError = error instanceof ServiceSetupError ? error : undefined
  const busyLabel = phase && t(phaseKeys[phase])
  const errorText = setupError
    ? t(errorKeys[setupError.code])
    : t('home.serviceOnboarding.failed')
  const detail = errorDetail(error)
  const showDetail = detail && detail !== setupError?.code
  const reached = phase
    ? phaseStep[phase]
    : failed && setupError
      ? errorStep[setupError.code]
      : undefined
  const stepState = (index: number) =>
    reached === undefined
      ? undefined
      : index < reached
        ? 'done'
        : index > reached
          ? 'pending'
          : failed
            ? 'failed'
            : 'current'

  return (
    <main className="abysse-service-setup">
      <section
        className="abysse-service-card glass"
        aria-labelledby="abysse-service-title"
      >
        <header className="abysse-service-head">
          <span className="abysse-service-logo">
            <img src={brandIcon} alt="" />
          </span>
          <div>
            <p className="abysse-service-eyebrow">
              {t('home.serviceOnboarding.welcome')}
            </p>
            <h1 id="abysse-service-title">
              {setup.installationRequired
                ? t('home.serviceOnboarding.heading')
                : t('home.serviceOnboarding.checkTitle')}
            </h1>
          </div>
        </header>
        {setup.installationRequired && (
          <>
            <p className="abysse-service-description">
              {t('home.serviceOnboarding.description')}
            </p>
            <ol className="chain abysse-service-steps">
              {steps.map((step, index) => {
                const state = stepState(index)
                return (
                  <li
                    key={step.key}
                    className="chain-step"
                    data-step={state}
                    aria-current={state === 'current' ? 'step' : undefined}
                  >
                    <span className="chain-dot">
                      <OrbitaIcon
                        name={
                          state === 'done'
                            ? 'check'
                            : state === 'failed'
                              ? 'alert'
                              : step.icon
                        }
                      />
                    </span>
                    <span>{t(step.key)}</span>
                  </li>
                )
              })}
            </ol>
          </>
        )}
        {failed && (
          <div className="abysse-service-error" role="alert">
            <OrbitaIcon name="alert" />
            <div>
              <p>{errorText}</p>
              {showDetail && <small>{detail}</small>}
            </div>
          </div>
        )}
        {/* Stays focusable while the setup runs, so focus is still here for a retry. */}
        <button
          className={`btn abysse-service-action ${phase ? 'btn-ghost is-busy' : 'btn-primary'}`}
          type="button"
          aria-disabled={phase ? true : undefined}
          onClick={() => {
            if (phase) return
            void (failed ? setup.retry() : setup.install())
          }}
        >
          {phase ? (
            <span className="spinner" aria-hidden="true" />
          ) : (
            <OrbitaIcon name={failed ? 'refresh' : 'shield'} />
          )}
          <span>
            {busyLabel ||
              (failed
                ? t('home.serviceOnboarding.retry')
                : t('home.serviceOnboarding.install'))}
          </span>
        </button>
        <p className="sr-only" role="status">
          {busyLabel}
        </p>
      </section>
    </main>
  )
}
