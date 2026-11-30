import {
  answerDeepLinkImport,
  getPendingDeepLinkImport,
  type DeepLinkImportRequest,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'

type Subscriber = () => void

let request: DeepLinkImportRequest | null = null
// Reads can settle out of order; only the newest may replace what is shown.
let reads = 0
const subscribers = new Set<Subscriber>()

const show = (next: DeepLinkImportRequest | null) => {
  request = next
  subscribers.forEach((subscriber) => subscriber())
}

/** Re-read the import the backend holds for an answer; its nudge is empty. */
export const readDeepLinkImport = () => {
  const read = ++reads
  void getPendingDeepLinkImport()
    .then((pending) => {
      if (read === reads) show(pending)
    })
    .catch((error) => {
      console.error('Failed to read the pending deep link import', error)
    })
}

/** Nothing is imported unless `accept` is true for the pending request. */
export const answerDeepLinkImportRequest = (id: number, accept: boolean) => {
  // A read in flight may still carry the request being answered.
  reads += 1
  show(null)
  void mutate(() => answerDeepLinkImport(id, accept), {
    id: 'answer-deep-link-import',
  })
    .catch(() => {})
    // An undelivered answer leaves the request pending; a newer link may
    // have arrived after it.
    .finally(readDeepLinkImport)
}

export const subscribeDeepLinkImport = (subscriber: Subscriber) => {
  subscribers.add(subscriber)
  return () => {
    subscribers.delete(subscriber)
  }
}

export const getDeepLinkImport = () => request
