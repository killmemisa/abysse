import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

const hostTable = JSON.parse(
  readFileSync(
    new URL('../src/components/connection/icons/hosts.json', import.meta.url),
    'utf8',
  ),
)

const connection = (id, host, app, download = 1024) => ({
  id: String(id),
  metadata: {
    network: 'tcp',
    type: 'Tun',
    host,
    sourceIP: '198.18.0.1',
    sourcePort: String(40000 + id),
    destinationPort: '443',
    destinationIP: '203.0.113.' + (id % 250),
    process: app,
  },
  upload: 0,
  download,
  start: new Date(Date.now() - id * 1000).toISOString(),
  chains: ['Node', 'Abysse'],
  rule: 'Match',
  rulePayload: '',
})
const first = [
  connection(1, 'www.youtube.com', 'chrome.exe'),
  connection(2, 'rr3---sn-4g5e.googlevideo.com', 'chrome.exe'),
  connection(3, 'unknown.example', 'tool.exe'),
  connection(4, 'vk.com', ''),
  connection(5, 'api.github.com', 'Telegram.exe'),
]

test('Connections shows a service icon and a program icon, each on its own', {
  timeout: 180000,
}, async (t) => {
  const shell = syntheticBackend()
  const stream = { channel: null, index: 0 }
  const backend = {
    invoke: async (command, args) => {
      if (command === 'plugin:mihomo|ws_connections') {
        stream.channel = args.onMessage.id
        stream.index = 0
        return 1
      }
      return shell.invoke(command, args)
    },
  }
  const { page, origin, pageErrors } = await openSyntheticWebview(
    t,
    backend,
    process.env.ORBITA_DIST,
  )
  const requests = []
  page.on('request', (request) => {
    const at = request.url().indexOf('/connection-icons/')
    if (at >= 0) requests.push(request.url().slice(at + 18))
  })
  // A picture that does not decode, and one that is not there.
  await page.route('**/connection-icons/github.*', (route) =>
    route.fulfill({ status: 200, body: 'not a picture' }),
  )
  await page.route('**/connection-icons/telegram.*', (route) =>
    route.fulfill({ status: 404, body: '' }),
  )
  const push = (items) =>
    page.evaluate(
      ({ id, index, message }) =>
        window.__TAURI_INTERNALS__.runCallback(id, { message, index }),
      {
        id: stream.channel,
        index: stream.index++,
        message: { downloadTotal: 0, uploadTotal: 0, connections: items },
      },
    )
  const asked = (name) =>
    requests.filter((url) => url.startsWith(name + '.')).length

  await page.goto(origin + '/connections')
  const view = page.locator('.page-connections')
  await page.waitForFunction(
    () => window.syntheticResponses['plugin:mihomo|ws_connections'],
  )
  await push(first)
  const row = (host) => view.locator('.crow').filter({ hasText: host })
  await row('www.youtube.com').waitFor()
  const picture = (locator) =>
    locator.evaluate((image) => ({
      name: image.getAttribute('src').replace(/^.*\/([^/.]+)\.\w+$/, '$1'),
      drawn: image.complete && image.naturalWidth > 0,
    }))
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.page-connections .crow img')].every(
      (image) => image.complete,
    ),
  )

  // youtube.com in chrome.exe: the host gets YouTube, the program gets Chrome.
  const youtube = row('www.youtube.com')
  assert.deepEqual(await picture(youtube.locator('.host img')), {
    name: 'youtube',
    drawn: true,
  })
  assert.deepEqual(await picture(youtube.locator('.proc img')), {
    name: 'google-chrome',
    drawn: true,
  })
  // A known domain covers the hosts under it.
  assert.equal(
    (await picture(row('googlevideo.com').locator('.host img'))).name,
    'youtube',
  )

  // An unknown host keeps its letter; an unknown program with a name gets the neutral mark.
  const unknown = row('unknown.example')
  assert.equal(await unknown.locator('.host img').count(), 0)
  assert.equal(await unknown.locator('.host .host-ico').textContent(), 'U')
  assert.equal(await unknown.locator('.proc img').count(), 0)
  assert.equal(await unknown.locator('.proc .app-ico').count(), 1)
  assert.match(await unknown.locator('.proc').textContent(), /tool\.exe/)
  // No program name: a dash and no mark at all.
  const nameless = row('vk.com')
  assert.equal((await picture(nameless.locator('.host img'))).name, 'vk')
  assert.equal(await nameless.locator('.proc').count(), 0)
  assert.equal(await nameless.locator('.cell').nth(1).textContent(), '—')

  // A picture that does not decode or is missing: the text stays, the fallback of that cell shows.
  const broken = row('api.github.com')
  await broken.locator('.host .host-ico').waitFor()
  assert.equal(await broken.locator('.host img').count(), 0)
  assert.equal(await broken.locator('.host .host-ico').textContent(), 'A')
  assert.match(await broken.locator('.host').textContent(), /api\.github\.com/)
  await broken.locator('.proc .app-ico').waitFor()
  assert.match(await broken.locator('.proc').textContent(), /Telegram\.exe/)

  // Rows with the same icon share one picture, and speed updates ask for nothing again.
  assert.equal(asked('youtube'), 1)
  assert.equal(asked('google-chrome'), 1)
  const before = requests.length
  for (let step = 1; step <= 3; step += 1) {
    await page.waitForTimeout(1100)
    await push(
      first.map((item) => ({ ...item, download: item.download + step * 4096 })),
    )
  }
  await row('www.youtube.com').locator('.speed-cell b').waitFor()
  assert.equal(requests.length, before)
  assert.equal(asked('github'), 1)
  assert.equal(asked('telegram'), 1)
  if (process.env.ORBITA_SHOTS) {
    await page.waitForTimeout(8000)
    await page.screenshot({
      path: `${process.env.ORBITA_SHOTS}/icons-connections.png`,
    })
  }

  // Pictures are asked for as rows come into view, not for the whole list.
  const domains = Object.keys(hostTable)
  const many = domains.map((domain, index) =>
    connection(100 + index, domain, 'chrome.exe'),
  )
  const distinct = new Set(Object.values(hostTable)).size
  await push(many)
  await row(domains[0]).first().waitFor()
  await page.waitForTimeout(1500)
  const shown = new Set(requests.map((url) => url.replace(/\.\w+$/, ''))).size
  assert.ok(distinct > 150, 'the list names many different icons')
  assert.ok(
    shown < distinct / 2,
    `asked for ${shown} of ${distinct} icons before any scrolling`,
  )
  assert.deepEqual(pageErrors, [])
})
