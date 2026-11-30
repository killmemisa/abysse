import assert from 'node:assert/strict'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

// A scene drawn on every refresh of a fast monitor, or behind a hidden page,
// shows in no other suite: only as the graphics card's load.
test('the scene draws by the state of its window', {
  timeout: 120000,
}, async (t) => {
  const { page, origin } = await openSyntheticWebview(
    t,
    syntheticBackend(),
    process.env.ORBITA_DIST,
  )
  await page.addInitScript(() => {
    const seen = (window.sceneCalls = { frames: 0, callbacks: 0 })
    const ask = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (run) =>
      ask((now) => {
        seen.callbacks++
        run(now)
      })
    const bind = WebGL2RenderingContext.prototype.bindFramebuffer
    WebGL2RenderingContext.prototype.bindFramebuffer = function (target, fb) {
      if (fb === null) seen.frames++
      return bind.call(this, target, fb)
    }
  })
  const rate = async (ms) => {
    const at = () =>
      page.evaluate(() => ({ ...window.sceneCalls, now: performance.now() }))
    const a = await at()
    await page.waitForTimeout(ms)
    const b = await at()
    const seconds = (b.now - a.now) / 1000
    return {
      frames: (b.frames - a.frames) / seconds,
      callbacks: (b.callbacks - a.callbacks) / seconds,
    }
  }
  const setHidden = (hidden) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => value,
      })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)

  await page.goto(origin + '/')
  await page.locator('.page-home .orb').waitFor()
  // Software WebGL needs several seconds to bake the planet.
  await page.waitForTimeout(6000)

  // About 60 a second in front (75 on a 75 Hz monitor), whatever the refresh.
  const front = await rate(2500)
  assert.ok(
    front.frames > 0 && front.frames < 80,
    `in front: ${front.frames.toFixed(1)} frames a second`,
  )
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await page.waitForTimeout(300)
  // Behind other windows it plays out what was moving, at 30 a second, then
  // sleeps as a minimized window does; a change wakes it for a while.
  const behind = await rate(1500)
  assert.ok(
    behind.frames > 0 && behind.frames < 36,
    `behind other windows: ${behind.frames.toFixed(1)} frames a second`,
  )
  await page.waitForTimeout(3000)
  assert.deepEqual(await rate(1500), { frames: 0, callbacks: 0 })
  await page.setViewportSize({ width: 1180, height: 850 })
  await page.waitForTimeout(300)
  assert.ok((await rate(1000)).frames > 0, 'a change behind wakes it')
  await page.waitForTimeout(4000)
  assert.deepEqual(await rate(1500), { frames: 0, callbacks: 0 })
  await setHidden(true)
  await page.waitForTimeout(300)
  assert.deepEqual(await rate(1500), { frames: 0, callbacks: 0 })
  await setHidden(false)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.waitForTimeout(300)
  assert.ok((await rate(1500)).frames > 0, 'draws again once shown')
})
