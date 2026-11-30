import * as commands from '@/services/cmds'
import { mutate } from '@/services/mutate'

export type { CoreUpdateState, CoreUpdateCheck, CoreUpgradeReport } from '@/services/bindings'

export const getCoreUpdateState = () =>
  commands.getCoreUpdateState()

export const checkCoreUpdate = () =>
  commands.checkCoreUpdate()

export const installCoreUpdate = (expectedVersion: string) =>
  mutate(() => commands.installCoreUpdate(expectedVersion), {
    id: 'core-update',
    errorNotice: false,
  }).then((result) => result.value)

export const rollbackCoreUpdate = () =>
  mutate(() => commands.rollbackCoreUpdate(), {
    id: 'core-update',
    errorNotice: false,
  }).then((result) => result.value)
