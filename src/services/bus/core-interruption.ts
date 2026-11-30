import type { VergeEventPayloads } from '@/services/contract'

export type CoreInterruption = VergeEventPayloads['abysse://core-interrupted']

let lastIncident = 0n
let present: ((event: CoreInterruption) => void) | undefined
const pending: CoreInterruption[] = []

/** One presenter in the main WebView owns card/OS-fallback selection. */
export function onCoreInterruption(listener: (event: CoreInterruption) => void) {
  if (present) throw new Error('A core interruption presenter is already registered')
  present = listener
  for (const incident of pending.splice(0)) listener(incident)
  return () => {
    if (present === listener) present = undefined
  }
}

export function deliverCoreInterruption(event: CoreInterruption) {
  const id = BigInt(event.id)
  if (id <= lastIncident) return
  lastIncident = id
  if (present) present(event)
  else pending.push(event)
}
