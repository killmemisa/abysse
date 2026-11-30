// Nonvisual integration example for the Abysse settings and notification UI.
import { onCoreInterruption, type CoreInterruption } from '@/services/bus'
import {
  getKillSwitchSnapshot,
  refreshKillSwitchState,
  setKillSwitchEnabled,
  useKillSwitchState,
  type KillSwitchSnapshot,
} from '@/store/kill-switch'

// In settings, read const view = useKillSwitchState(). Mounting requests a
// fresh observation. If the window is only hidden, refresh when it reopens.
// Read view.state.selected in the ready phase. canEnable gates activation.
// Keep release available even when the service core has already stopped.
export { refreshKillSwitchState, setKillSwitchEnabled, useKillSwitchState }

// On an explicit choice, await setKillSwitchEnabled(true) or
// setKillSwitchEnabled(false). An error rejects the promise. The store
// re-reads the service before settling. Render the observed result.

type CardPresenter = {
  open: (incident: CoreInterruption) => void
  update: (incidentId: string, current: KillSwitchSnapshot) => void
}

// The desktop notice for an interruption (the Abysse card, or the system
// notification without a main window) is presented by the backend and needs
// nothing from here. This remains the hook for reactions inside the main
// window: register once at its root, alongside the existing useEventBus.
export function connectCoreNotifications(cards: CardPresenter) {
  let mounted = true
  const unsubscribe = onCoreInterruption((incident) => {
    cards.open(incident)
    void refreshKillSwitchState().then(() => {
      if (mounted) cards.update(incident.id, getKillSwitchSnapshot())
    })
  })
  return () => {
    mounted = false
    unsubscribe()
  }
}

// For reading/applying/unreachable or lastOperation === 'unknown', show
// that confirmation is pending or unavailable. needsRecovery indicates an
// outstanding obligation. 'applied' and 'released' describe the service's
// last acknowledged operation for this owner. Traffic is not measured here.
