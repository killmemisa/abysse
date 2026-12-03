import { useSimpleMode } from '@/hooks/use-simple-mode'
import { useVerge } from '@/hooks/use-verge'

/** The saved choice; the older deep check switch stands in until the new one is set. */
export const serverAdvancedChoice = (verge: IVergeConfig | undefined) =>
  verge?.abysse_server_advanced ?? verge?.abysse_deep_check === true

/**
 * The advanced server tools: the deep check, a subscription's TLS fingerprint and the
 * settings of single servers. Simple mode hides them; what they set keeps working.
 */
export function useServerAdvanced() {
  const { verge } = useVerge()
  const simple = useSimpleMode()
  return !simple && serverAdvancedChoice(verge)
}
