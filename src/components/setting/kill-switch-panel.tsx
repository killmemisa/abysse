import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import '@/components/orbita/orbita.css'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { ProviderMark } from '@/components/shared/provider-mark'
import {
  providerMark,
  useProviderSettings,
} from '@/hooks/use-provider-settings'
import { useVerge } from '@/hooks/use-verge'
import { errorDetail } from '@/services/notice-service'
import {
  invalidateKillSwitchState,
  setKillSwitchEnabled,
  useKillSwitchState,
  type KillSwitchSnapshot,
} from '@/store/kill-switch'
import type { TranslationKey } from '@/types/generated/i18n-keys'
import getSystem from '@/utils/get-system'

import { describeKillSwitch } from './kill-switch-view'
import './kill-switch-panel.css'

const READING_GRACE_MS = 1500
// The service filters exist only on Windows.
const LOCAL_NETWORK_CHOICE = getSystem() === 'windows'

/**
 * The store drops its confirmation at the start of every periodic read. The
 * panel keeps the last answer through a read that returns promptly, and shows
 * the unknown state only for one that stays unanswered.
 */
function useSettledSnapshot(snapshot: KillSwitchSnapshot) {
  const [held, setHeld] = useState(snapshot)
  const [overdue, setOverdue] = useState(false)
  if (snapshot.phase !== 'reading' && held !== snapshot) {
    setHeld(snapshot)
    setOverdue(false)
  }
  useEffect(() => {
    if (snapshot.phase !== 'reading') return
    const timer = window.setTimeout(() => setOverdue(true), READING_GRACE_MS)
    return () => window.clearTimeout(timer)
  }, [snapshot])
  return snapshot.phase === 'reading' && !overdue ? held : snapshot
}

export function KillSwitchPanel() {
  const { t } = useTranslation()
  const snapshot = useSettledSnapshot(useKillSwitchState())
  const view = describeKillSwitch(snapshot)
  const { verge, patchVerge } = useVerge()
  const { providerSettings, resetProviderSetting } = useProviderSettings()
  const offered = providerSettings?.offered.kill_switch
  const mark =
    snapshot.phase === 'ready'
      ? providerMark(
          providerSettings,
          (values) => values.kill_switch,
          snapshot.state.selected,
        )
      : null
  const [intent, setIntent] = useState<boolean | null>(null)
  const [lanIntent, setLanIntent] = useState<boolean | null>(null)
  const [failure, setFailure] = useState<{
    key: TranslationKey
    detail: string
  } | null>(null)
  const busy = intent !== null || lanIntent !== null

  const apply = async (enabled: boolean) => {
    if (busy) return
    setIntent(enabled)
    setFailure(null)
    try {
      await setKillSwitchEnabled(enabled)
    } catch (error) {
      setFailure({
        key: enabled
          ? 'settings.killSwitch.errors.enable'
          : 'settings.killSwitch.errors.release',
        detail: errorDetail(error),
      })
    } finally {
      setIntent(null)
    }
  }

  const applyOffered = async () => {
    if (busy || offered == null) return
    setIntent(offered)
    setFailure(null)
    try {
      await resetProviderSetting('kill_switch', true)
    } catch (error) {
      setFailure({
        key: offered
          ? 'settings.killSwitch.errors.enable'
          : 'settings.killSwitch.errors.release',
        detail: errorDetail(error),
      })
    } finally {
      setIntent(null)
      invalidateKillSwitchState()
    }
  }

  const applyLan = async (allowed: boolean) => {
    if (busy) return
    setLanIntent(allowed)
    setFailure(null)
    try {
      await patchVerge({ abysse_kill_switch_lan: allowed })
    } catch (error) {
      setFailure({
        key: 'settings.killSwitch.errors.localNetwork',
        detail: errorDetail(error),
      })
    } finally {
      setLanIntent(null)
    }
  }

  return (
    <section className="orbita ks-panel" aria-labelledby="ks-title">
      <div className="sgroup glass">
        <div className="srow-set">
          <span className="ks-symbol">
            <OrbitaIcon name="shield" />
          </span>
          <div className="srow-set-copy">
            <strong id="ks-title">
              {t('settings.killSwitch.headline')}
              <span className="chip">Kill switch</span>
              <ProviderMark
                state={mark}
                disabled={busy || !view.canToggle}
                onReset={() => void applyOffered()}
              />
            </strong>
            <small>{t('settings.killSwitch.summary')}</small>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              aria-label={t('settings.killSwitch.headline')}
              checked={intent ?? view.checked}
              disabled={busy || !view.canToggle}
              onChange={(event) => void apply(event.target.checked)}
            />
            <span />
          </label>
        </div>

        {LOCAL_NETWORK_CHOICE && (
          <div className="srow-set">
            <div className="srow-set-copy">
              <strong id="ks-lan-title">
                {t('settings.killSwitch.localNetwork.title')}
              </strong>
              <small>
                {t(
                  view.checked
                    ? 'settings.killSwitch.localNetwork.hint'
                    : 'settings.killSwitch.localNetwork.inactive',
                )}
              </small>
            </div>
            <label className="switch">
              <input
                type="checkbox"
                role="switch"
                aria-labelledby="ks-lan-title"
                checked={lanIntent ?? verge?.abysse_kill_switch_lan ?? true}
                disabled={busy || !verge || !view.checked}
                onChange={(event) => void applyLan(event.target.checked)}
              />
              <span />
            </label>
          </div>
        )}

        {view.conditions.length > 0 && (
          <div className="srow-set ks-block">
            <div className="ks-block-title">
              {t('settings.killSwitch.conditions.title')}
            </div>
            <ul className="ks-conditions">
              {view.conditions.map((condition) => (
                <li key={condition.id} data-met={condition.met}>
                  <OrbitaIcon name={condition.met ? 'check' : 'alert'} />
                  <span>{t(condition.label)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="srow-set ks-block">
          <dl className="kv ks-state">
            <dt>{t('settings.killSwitch.state.saved')}</dt>
            <dd data-field="saved">{t(view.saved)}</dd>
            <dt>{t('settings.killSwitch.state.lastOperation')}</dt>
            <dd data-field="last-operation">{t(view.lastOperation)}</dd>
          </dl>
          {view.evidence && (
            <p className="ks-note">{t('settings.killSwitch.evidence')}</p>
          )}
          {view.note && (
            <p className="ks-note is-warn" role="status">
              {t(view.note)}
            </p>
          )}
          {failure && (
            <p className="ks-note is-bad" role="alert">
              {t(failure.key, { detail: failure.detail })}
            </p>
          )}
        </div>

        {view.release && (
          <div className="srow-set">
            <div className="srow-set-copy">
              <strong>{t('settings.killSwitch.release.title')}</strong>
              <small>{t('settings.killSwitch.release.hint')}</small>
            </div>
            <button
              className="btn btn-danger btn-sm"
              type="button"
              disabled={busy}
              onClick={() => void apply(false)}
            >
              {t('settings.killSwitch.release.action')}
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
