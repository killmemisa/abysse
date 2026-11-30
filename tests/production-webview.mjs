import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import process from 'node:process'

import { preview } from 'vite'

// Playwright can be supplied by the test runner through NODE_PATH.
const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

export async function openSyntheticWebview(t, backend, outDir = '../dist') {
  const server = await preview({
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0, open: false },
  })
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--disable-background-networking'],
  })
  t.after(() => browser.close())
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
    locale: 'ru-RU',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(5000)
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    return url.origin === origin
      ? route.continue()
      : route.abort('blockedbyclient')
  })
  await page.routeWebSocket('**/*', (socket) => socket.close())
  await page.exposeFunction('syntheticIpc', async (cmd, args) => {
    try {
      return { data: await backend.invoke(cmd, args) }
    } catch (error) {
      return { error }
    }
  })
  const tauriMocks = await readFile(
    require.resolve('@tauri-apps/api/mocks'),
    'utf8',
  )
  await page.addInitScript({
    content: `(() => {
    const exports = {}
    ${tauriMocks}
    window.syntheticResponses = Object.create(null)
    exports.mockWindows('main')
    exports.mockConvertFileSrc('windows')
    exports.mockIPC(async (cmd, args) => {
      const result = await window.syntheticIpc(cmd, args)
      window.syntheticResponses[cmd] = (window.syntheticResponses[cmd] || 0) + 1
      if (result.error) throw result.error
      return result.data
    }, { shouldMockEvents: true })
  })()`,
  })
  return { page, origin, pageErrors }
}
