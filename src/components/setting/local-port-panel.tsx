import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { StudioIcon } from '@/components/abysse/studio-icon'
import { DialogRef, TooltipIcon } from '@/components/base'
import '@/components/orbita/orbita.css'
import { OrbitaIcon } from '@/components/profile/orbita-icon'
import { useClash, useClashInfo } from '@/hooks/use-clash'
import { useVerge } from '@/hooks/use-verge'
import { localPortAnswers } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { useQuery } from '@/services/query-client'
import type { TranslationKey } from '@/types/generated/i18n-keys'
import getSystem from '@/utils/get-system'

import './local-port-panel.css'
import { NetworkInterfaceViewer } from './mods/network-interface-viewer'

type PortState = 'closed' | 'password' | 'open'
/** What the panel shows: the saved state, unless the port that should be open does not answer. */
type ShownState = PortState | 'unavailable'

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'

function randomPassword() {
  return Array.from(
    crypto.getRandomValues(new Uint8Array(24)),
    (byte) => ALPHABET[byte % ALPHABET.length],
  ).join('')
}

const STATE_CHIP: Record<ShownState, string> = {
  closed: 'chip chip-ok',
  password: 'chip chip-accent',
  open: 'chip chip-warn',
  unavailable: 'chip chip-bad',
}

/** The local proxy port: closed unless the system proxy needs it or the user opens it with a password. */
export function LocalPortPanel() {
  const { t } = useTranslation()
  const { verge, patchVerge } = useVerge()
  const { clashInfo } = useClashInfo()
  const { clash, mutateClash, patchClash } = useClash()
  const [busy, setBusy] = useState(false)
  const [lanBusy, setLanBusy] = useState(false)
  const [shown, setShown] = useState(false)
  const networkRef = useRef<DialogRef>(null)

  const port = verge?.verge_mixed_port ?? clashInfo?.mixed_port ?? 17897
  const systemProxy = verge?.enable_system_proxy === true
  const open = verge?.abysse_local_port_open === true
  const password = verge?.abysse_local_port_password ?? ''
  const state: PortState = systemProxy
    ? 'open'
    : open && password
      ? 'password'
      : 'closed'
  const canToggle = !systemProxy
  // The settings say what the core was asked to open, not what it opened: a busy port or a
  // stopped core leaves nothing listening behind a state that reads "open".
  const { data: answers } = useQuery({
    queryKey: ['localPortAnswers', port, state, password],
    queryFn: localPortAnswers,
    enabled: !!verge && state !== 'closed' && !busy,
    refetchInterval: 3000,
  })
  if (!verge) return null
  const view: ShownState = state !== 'closed' && answers === false ? 'unavailable' : state

  const apply = async (patch: Parameters<typeof patchVerge>[0]) => {
    if (busy) return
    setBusy(true)
    try {
      await patchVerge(patch)
    } catch (error) {
      showNotice.error(error)
    } finally {
      setBusy(false)
    }
  }

  const setLan = async (allow: boolean) => {
    if (lanBusy) return
    setLanBusy(true)
    void mutateClash((old) => old && { ...old, 'allow-lan': allow }, false)
    try {
      await patchClash({ 'allow-lan': allow })
    } catch (error) {
      void mutateClash()
      showNotice.error(error)
    } finally {
      setLanBusy(false)
    }
  }

  const copy = async () => {
    try {
      await writeText(`http://abysse:${password}@127.0.0.1:${port}`)
      showNotice.success('shared.feedback.notifications.common.copySuccess', 1000)
    } catch (error) {
      showNotice.error(error)
    }
  }

  const lan = view === 'password' && clash?.['allow-lan'] === true
  const hint: TranslationKey = lan
    ? 'settings.localPort.hint.passwordLan'
    : `settings.localPort.hint.${view}`
  return (
    <section className="orbita lp-panel" aria-labelledby="local-port-title">
      <div className="sgroup glass">
        <div className="srow-set">
          <span className="lp-symbol">
            <OrbitaIcon name="network" />
          </span>
          <div className="srow-set-copy">
            <strong id="local-port-title">
              {t('settings.localPort.title', { port })}
            </strong>
            <small>
              {t(hint)}
              {lan &&
                getSystem() === 'windows' &&
                ` ${t('settings.localPort.hint.privateNetwork')}`}
            </small>
          </div>
          <span className={STATE_CHIP[view]} data-field="local-port-state">
            {t(`settings.localPort.state.${view}`)}
          </span>
        </div>

        <div className="srow-set">
          <div className="srow-set-copy">
            <strong id="local-port-open-title">
              {t('settings.localPort.open.title')}
            </strong>
            <small>
              {t(
                canToggle
                  ? 'settings.localPort.open.hint'
                  : 'settings.localPort.open.unavailable',
              )}
            </small>
          </div>
          <label className="switch">
            <input
              type="checkbox"
              role="switch"
              aria-labelledby="local-port-open-title"
              checked={open && canToggle}
              disabled={busy || !canToggle}
              onChange={(event) =>
                void apply({ abysse_local_port_open: event.target.checked })
              }
            />
            <span />
          </label>
        </div>

        {state === 'password' && (
          <div className="srow-set">
            <div className="srow-set-copy">
              <strong>{t('settings.localPort.credentials.title')}</strong>
              <small className="lp-credentials" data-field="local-port-credentials">
                abysse · {shown ? password : '•'.repeat(12)}
              </small>
            </div>
            <span className="row-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShown(!shown)}
              >
                {t(
                  shown
                    ? 'settings.localPort.credentials.hide'
                    : 'settings.localPort.credentials.show',
                )}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copy()}>
                {t('settings.localPort.credentials.copy')}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                onClick={() =>
                  void apply({ abysse_local_port_password: randomPassword() })
                }
              >
                {t('settings.localPort.credentials.change')}
              </button>
            </span>
          </div>
        )}

        {state === 'password' && (
          <div className="srow-set">
            <div className="srow-set-copy">
              <strong id="local-port-lan-title">
                {t('settings.localPort.lan.title')}
              </strong>
              <small>{t('settings.localPort.lan.hint')}</small>
            </div>
            <span className="row-actions">
              <TooltipIcon
                title={t('settings.sections.clash.form.tooltips.networkInterface')}
                onClick={() => networkRef.current?.open()}
              >
                <StudioIcon name="network" />
              </TooltipIcon>
              <label className="switch">
                <input
                  type="checkbox"
                  role="switch"
                  aria-labelledby="local-port-lan-title"
                  checked={clash?.['allow-lan'] === true}
                  disabled={lanBusy || busy}
                  onChange={(event) => void setLan(event.target.checked)}
                />
                <span />
              </label>
            </span>
          </div>
        )}
      </div>
      <NetworkInterfaceViewer ref={networkRef} />
    </section>
  )
}
