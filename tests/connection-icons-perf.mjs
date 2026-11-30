// Measures the Connections screen on one long artificial list. Not a pass/fail suite:
//   ORBITA_DIST=<dist> PERF_LABEL=icons node --test tests/connection-icons-perf.mjs
// prints one `PERF {...}` line. Run it against a build with the icon collection and against a
// build whose icon index is empty (letters only) to compare the two on the same list.
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { test } from 'node:test'

import { syntheticBackend } from './modules-ui-fixture.mjs'
import { openSyntheticWebview } from './production-webview.mjs'

const COUNT = Number(process.env.PERF_COUNT || 5000)
const read = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../src/components/connection/icons/${name}.json`, import.meta.url),
      'utf8',
    ),
  )
const domains = Object.keys(read('hosts'))
const programs = Object.keys(read('processes'))

// The same list on every run: seven of ten hosts and most programs are known ones.
function connections(tick) {
  const list = []
  for (let id = 0; id < COUNT; id += 1) {
    const known = id % 10 < 7
    const host = known
      ? `edge${id % 7}.${domains[(id * 13) % domains.length]}`
      : `host${id % 900}.example`
    const program =
      id % 20 === 0
        ? ''
        : id % 6 === 0
          ? `tool${id % 40}.exe`
          : `${programs[(id * 7) % programs.length]}.exe`
    list.push({
      id: String(id),
      metadata: {
        network: id % 5 ? 'tcp' : 'udp',
        type: 'Tun',
        host,
        sourceIP: '198.18.0.1',
        sourcePort: String(20000 + (id % 40000)),
        destinationPort: '443',
        destinationIP: `203.0.${id % 250}.${(id * 3) % 250}`,
        process: program,
      },
      upload: id * 10 + tick * 100,
      download: id * 1000 + tick * (id % 9) * 4096,
      start: new Date(1794000000000 - id * 700).toISOString(),
      chains: [`Node ${id % 12}`, 'Abysse'],
      rule: 'Match',
      rulePayload: '',
    })
  }
  return { downloadTotal: tick * 1e6, uploadTotal: tick * 1e5, connections: list }
}

function workingSet() {
  try {
    const sum = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        "(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*playwright_chromiumdev_profile*' } | Measure-Object WorkingSetSize -Sum).Sum",
      ],
      { encoding: 'utf8' },
    )
    return Math.round(Number(sum.trim()) / 1048576)
  } catch {
    return null
  }
}

test('measure the Connections screen on a long list', {
  timeout: 300000,
}, async (t) => {
  const shell = syntheticBackend()
  const stream = { channel: null, index: 0, opened: null }
  const live = {}
  let tick = 0
  const push = () =>
    live.page.evaluate(
      ({ id, index, message }) =>
        window.__TAURI_INTERNALS__.runCallback(id, { message, index }),
      { id: stream.channel, index: stream.index++, message: connections(tick++) },
    )
  const backend = {
    invoke: async (command, args) => {
      if (command === 'plugin:mihomo|ws_connections') {
        stream.channel = args.onMessage.id
        stream.index = 0
        // The core answers a new subscriber with the whole list at once.
        setTimeout(() => void push().catch(() => {}), 0)
        return 1
      }
      if (command === 'get_clash_logs') return []
      return shell.invoke(command, args)
    },
  }
  const { page, origin } = await openSyntheticWebview(
    t,
    backend,
    process.env.ORBITA_DIST,
  )
  live.page = page
  page.setDefaultTimeout(60000)
  const pictures = { asked: 0, bytes: 0 }
  page.on('response', async (response) => {
    if (!response.url().includes('/connection-icons/')) return
    pictures.asked += 1
    pictures.bytes += (await response.body().catch(() => Buffer.alloc(0))).length
  })
  const session = await page.context().newCDPSession(page)
  await session.send('Performance.enable')
  const heap = async () => {
    await session.send('HeapProfiler.collectGarbage')
    const { metrics } = await session.send('Performance.getMetrics')
    const value = (name) => metrics.find((metric) => metric.name === name)?.value
    return {
      jsHeapMiB: +(value('JSHeapUsedSize') / 1048576).toFixed(1),
      nodes: value('Nodes'),
    }
  }

  await page.goto(origin + '/logs')
  await page.locator('.page-logs').waitFor()
  // The scene finishes its start-up work before anything is timed.
  await page.waitForTimeout(9000)
  const idle = { ...(await heap()), workingSetMiB: workingSet() }

  // First opening: from the click to rows on screen with their pictures settled.
  const started = Date.now()
  await page.getByRole('link', { name: 'Соединения', exact: true }).click()
  await page.waitForFunction(
    () => {
      const rows = document.querySelectorAll('.page-connections .crow')
      return (
        rows.length > 0 &&
        [...document.querySelectorAll('.page-connections .crow img')].every(
          (image) => image.complete,
        )
      )
    },
    undefined,
    { polling: 'raf' },
  )
  const firstOpenMs = Date.now() - started
  const afterOpen = { asked: pictures.asked }

  // Scrolling through the list while the core keeps sending updated numbers.
  const updates = setInterval(() => void push().catch(() => {}), 1000)
  const scroll = await page.evaluate(async () => {
    const list = document.querySelector('.page-connections .table > div:not(.trow)')
    const frames = []
    let last = performance.now()
    const until = last + 6000
    await new Promise((resolve) => {
      const step = (now) => {
        frames.push(now - last)
        last = now
        list.scrollTop += 90
        if (now < until) requestAnimationFrame(step)
        else resolve()
      }
      requestAnimationFrame(step)
    })
    frames.shift()
    frames.sort((a, b) => a - b)
    const at = (share) => frames[Math.min(frames.length - 1, Math.floor(frames.length * share))]
    return {
      frames: frames.length,
      averageMs: +(frames.reduce((sum, value) => sum + value, 0) / frames.length).toFixed(1),
      p95Ms: +at(0.95).toFixed(1),
      worstMs: +frames.at(-1).toFixed(1),
      over33Ms: frames.filter((value) => value > 33.4).length,
      scrolledPx: Math.round(list.scrollTop),
    }
  })
  clearInterval(updates)
  await page.waitForTimeout(1500)
  const after = { ...(await heap()), workingSetMiB: workingSet() }

  console.log(
    'PERF ' +
      JSON.stringify({
        label: process.env.PERF_LABEL || '',
        connections: COUNT,
        firstOpenMs,
        picturesAtOpen: afterOpen.asked,
        scroll,
        picturesAsked: pictures.asked,
        pictureBytes: pictures.bytes,
        idle,
        after,
      }),
  )
})
