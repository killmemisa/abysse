import { expect, test, vi } from 'vitest'

vi.mock('@/hooks/use-verge', () => ({ useVerge: () => ({ verge: undefined }) }))
vi.mock('./appearance-glass', () => ({ applyGlassTuning: () => {} }))

const { normalizeAppearance, SCENE_BRIGHTNESS, STYLES, styleTone } = await import(
  './appearance'
)

const read = (verge: Partial<IVergeConfig>) =>
  normalizeAppearance(verge as IVergeConfig)

test('the light variant of earlier versions reads as Dreamcore, not as the standard style', () => {
  expect(STYLES).toEqual(['standard', 'monochrome'])
  expect(read({ abysse_style: 'monochrome-light' }).abysse_style).toBe('monochrome')
  expect(read({ abysse_style: 'monochrome' }).abysse_style).toBe('monochrome')
  expect(read({ abysse_style: 'something else' }).abysse_style).toBe('standard')
  expect(read({}).abysse_style).toBe('standard')
  expect(styleTone('monochrome')).toEqual({ mono: true })
  expect(styleTone('standard')).toEqual({ mono: false })
})

test('the scene brightness runs from 40 to 100 %, full when unset', () => {
  expect(SCENE_BRIGHTNESS).toEqual({ min: 0.4, max: 1 })
  expect(read({}).abysse_scene_brightness).toBe(1)
  expect(read({ abysse_scene_brightness: null }).abysse_scene_brightness).toBe(1)
  expect(read({ abysse_scene_brightness: 0.7 }).abysse_scene_brightness).toBe(0.7)
  expect(read({ abysse_scene_brightness: 0.1 }).abysse_scene_brightness).toBe(0.4)
  expect(read({ abysse_scene_brightness: 3 }).abysse_scene_brightness).toBe(1)
  expect(read({ abysse_scene_brightness: Number.NaN }).abysse_scene_brightness).toBe(1)
})
