import { useVerge } from '@/hooks/use-verge'

/**
 * Simple mode only hides the advanced places of the interface: what they set
 * keeps working.
 */
export function useSimpleMode() {
  const { verge } = useVerge()
  return verge?.abysse_simple_mode === true
}
