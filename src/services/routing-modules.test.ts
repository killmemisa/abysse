import { beforeEach, expect, it, vi } from 'vitest'

import { useRoutingModules } from '@/hooks/use-routing-modules'
import { getRoutingModules } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { revalidateQueries, useQuery } from '@/services/query-client'
import {
  createCustomRoutingModule,
  type RoutingModulesView,
  routeThroughTarget,
  saveRoutingModules,
} from '@/services/routing-modules'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@/services/query-client', () => ({
  revalidateQueries: vi.fn(),
  useQuery: vi.fn(),
}))
vi.mock('@/services/notice-service', () => ({ showNotice: { error: vi.fn() } }))

beforeEach(() => vi.clearAllMocks())

it('disables reads without a selected profile and keeps switched profiles in separate query entries', async () => {
  useRoutingModules(null)
  useRoutingModules('A')
  useRoutingModules('B')
  const [none, a, b] = vi
    .mocked(useQuery)
    .mock.calls.map(([options]) => options)
  expect(none.enabled).toBe(false)
  expect(a.queryKey).toEqual(['getRoutingModules', 'A'])
  expect(b.queryKey).toEqual(['getRoutingModules', 'B'])
  await b.queryFn()
  await a.queryFn()
  expect(invoke.mock.calls).toEqual([
    ['get_routing_modules', { profileUid: 'B' }],
    ['get_routing_modules', { profileUid: 'A' }],
  ])
})

it('pins a tab edit to the original profile and revision, and preserves a stale-save error for the card', async () => {
  const original = {
    profileUid: 'A',
    settings: {
      revision: 7,
      modules: [
        {
          id: 'claude',
          action: { kind: 'subscription' },
          custom: null,
          pin: null,
        },
      ],
    },
  } satisfies Pick<RoutingModulesView, 'profileUid' | 'settings'>
  const custom = createCustomRoutingModule(
    {
      name: 'Chat',
      enabled: true,
      domains: ['chat.example'],
      domainSuffixes: [],
      processes: [],
    },
    routeThroughTarget({ kind: 'node', name: 'Third', provider: 'office' }),
  )
  const modules = [custom, ...original.settings.modules]
  const saved: RoutingModulesView = {
    ...original,
    settings: { revision: 8, modules },
    active: false,
    catalog: [],
    inventory: {
      targets: [],
      complete: true,
      ruleMode: true,
      rules: [],
      autoIndex: 0,
      placements: [],
    },
    statuses: {},
    inventoryError: null,
    applyError: null,
  }
  const stale = { code: 'ROUTING_MODULES_STALE', detail: 'Reload profile A' }
  invoke
    .mockResolvedValueOnce({ ...saved, settings: original.settings })
    .mockResolvedValueOnce(saved)
    .mockRejectedValueOnce(stale)

  const opened = await getRoutingModules('A')
  expect(await saveRoutingModules(opened, modules)).toEqual(saved)
  await expect(saveRoutingModules(original, modules)).rejects.toBe(stale)

  expect(custom.id).toMatch(/^custom-/)
  expect(custom.action).toEqual({
    kind: 'target',
    targetKind: 'node',
    name: 'Third',
    provider: 'office',
  })
  expect(invoke).toHaveBeenNthCalledWith(1, 'get_routing_modules', {
    profileUid: 'A',
  })
  expect(invoke).toHaveBeenLastCalledWith('save_routing_modules', {
    profileUid: 'A',
    settings: { revision: 7, modules },
  })
  expect(revalidateQueries).toHaveBeenCalledExactlyOnceWith([
    ['getRoutingModules', 'A'],
  ])
  expect(showNotice.error).not.toHaveBeenCalled()
})
