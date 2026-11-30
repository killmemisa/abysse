import { getKillSwitchState, setKillSwitchPreference } from './cmds'
import { mutate } from './mutate'

export const readKillSwitchState = () => getKillSwitchState()

export async function applyKillSwitchIntent(enabled: boolean) {
  const result = await mutate(() => setKillSwitchPreference(enabled), {
    id: 'patch-verge-config',
    revalidate: [['getVergeConfig']],
    errorNotice: false,
  })
  return result.value
}
