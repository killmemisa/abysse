import type { KillSwitchState } from '@/services/bindings'
import type { KillSwitchSnapshot } from '@/store/kill-switch'
import type { TranslationKey } from '@/types/generated/i18n-keys'

export type KillSwitchCondition = {
  id: 'service' | 'tunRequested' | 'tun' | 'core' | 'session'
  met: boolean
  label: TranslationKey
}

export type KillSwitchView = {
  checked: boolean
  /** Enabling needs every condition; turning off never does. */
  canToggle: boolean
  conditions: KillSwitchCondition[]
  saved: TranslationKey
  lastOperation: TranslationKey
  /** A sentence about what is still owed, or why nothing is known. */
  note: TranslationKey | null
  /** Shown with an acknowledged block: the acknowledgement is not a measurement. */
  evidence: boolean
  release: boolean
}

const UNKNOWN = {
  checked: false,
  canToggle: false,
  conditions: [],
  note: null,
  evidence: false,
  release: false,
} satisfies Partial<KillSwitchView>

const serviceAnswers = (state: KillSwitchState) =>
  state.service === 'compatible' || state.service === 'incompatible'

function conditions(state: KillSwitchState): KillSwitchCondition[] {
  const rows: KillSwitchCondition[] = [
    {
      id: 'service',
      met: state.service === 'compatible',
      label: `settings.killSwitch.conditions.service.${state.service}`,
    },
    {
      id: 'tunRequested',
      met: state.tunRequested,
      label: state.tunRequested
        ? 'settings.killSwitch.conditions.tunRequested.on'
        : 'settings.killSwitch.conditions.tunRequested.off',
    },
  ]
  // Without the TUN choice the runtime row would only repeat the row above.
  if (state.tunRequested) {
    rows.push({
      id: 'tun',
      met: state.tun === 'ready',
      label: `settings.killSwitch.conditions.tun.${state.tun}`,
    })
  }
  rows.push({
    id: 'core',
    met: state.core === 'serviceRunning',
    label: `settings.killSwitch.conditions.core.${state.core}`,
  })
  // The backend also checks that the service controls this very core session.
  if (rows.every((row) => row.met) && !state.canEnable) {
    rows.push({
      id: 'session',
      met: false,
      label: 'settings.killSwitch.conditions.session',
    })
  }
  return rows
}

function note(state: KillSwitchState): TranslationKey | null {
  if (!state.needsRecovery) return null
  if (state.lastOperation === 'applied')
    return 'settings.killSwitch.recovery.stillApplied'
  return state.selected && state.tunRequested
    ? 'settings.killSwitch.recovery.notConfirmed'
    : 'settings.killSwitch.recovery.pending'
}

function describeReady(state: KillSwitchState): KillSwitchView {
  return {
    checked: state.selected,
    canToggle: state.selected || state.canEnable,
    conditions: conditions(state),
    saved: state.selected
      ? 'settings.killSwitch.state.savedOn'
      : 'settings.killSwitch.state.savedOff',
    // A silent service confirms nothing, whatever it acknowledged earlier.
    lastOperation: serviceAnswers(state)
      ? `settings.killSwitch.state.${state.lastOperation}`
      : 'settings.killSwitch.state.unreachable',
    note: note(state),
    evidence: state.lastOperation === 'applied',
    release:
      state.selected || state.needsRecovery || state.lastOperation === 'applied',
  }
}

/** What the settings panel may claim for one store snapshot. */
export function describeKillSwitch(snapshot: KillSwitchSnapshot): KillSwitchView {
  if (snapshot.phase === 'ready') return describeReady(snapshot.state)
  if (snapshot.phase === 'unreachable') {
    return {
      ...UNKNOWN,
      saved: 'settings.killSwitch.state.unreachable',
      lastOperation: 'settings.killSwitch.state.unreachable',
      note: 'settings.killSwitch.unreachable',
      // The request may still get through; the user must not be left without it.
      release: true,
    }
  }
  const pending =
    `settings.killSwitch.state.${snapshot.phase}` satisfies TranslationKey
  return { ...UNKNOWN, saved: pending, lastOperation: pending }
}
