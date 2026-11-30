// Serves this folder, drives headless Edge/Chrome through a real plan, saves screenshots and fails on console errors.
// Usage: node scripts/browser-check.mjs [region=京都] [country=JP]
import { createServer } from 'node:http'
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, extname, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const [region = '京都', country = 'JP'] = process.argv.slice(2)
const BROWSERS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]
const browserPath = BROWSERS.find(existsSync)
if (!browserPath) throw new Error('No Edge/Chrome found')

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.md': 'text/markdown; charset=utf-8' }
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  try {
    const body = await readFile(join(root, path === '/' ? 'index.html' : path))
    res.writeHead(200, { 'Content-Type': MIME[extname(path)] ?? 'text/html; charset=utf-8' }).end(body)
  } catch {
    res.writeHead(404).end('not found')
  }
}).listen(0)
const port = server.address().port
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const profile = await mkdtemp(join(tmpdir(), 'tp-browser-'))
const debugPort = 9300 + Math.floor(Math.random() * 500)
const browser = spawn(browserPath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--disable-extensions', '--disable-component-extensions-with-background-pages',
  `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' })

let target
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200)
  target = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null)
}
if (!target) throw new Error('browser did not expose a page target')

const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
let nextId = 0
const pending = new Map()
const problems = []
const networkFailures = []
ws.onmessage = ({ data }) => {
  const msg = JSON.parse(data)
  if (msg.id) return pending.get(msg.id)?.(msg)
  if (msg.method === 'Runtime.exceptionThrown') problems.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`)
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
    const text = `console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`.split('\n')[0]
    ;(msg.params.type === 'warning' && text.includes('ApiError') ? networkFailures : problems).push(text)
  }
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    const { text, url = '' } = msg.params.entry
    const thirdParty = url !== '' && !url.startsWith('http://localhost')
    ;(thirdParty && text.startsWith("Failed to load resource") ? networkFailures : problems).push(`[${msg.params.entry.source}] ${text} ${url}`)
  }
}
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)))
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value
const waitFor = async (expression, timeoutMs, label) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const v = await evaluate(expression)
    if (v) return v
    await sleep(500)
  }
  throw new Error(`timed out waiting for ${label}`)
}
const tilesSettled = `!!document.querySelector('.leaflet-tile-loaded') && !document.querySelector('.leaflet-tile:not(.leaflet-tile-loaded)')`
const shot = async (file, width, height, fullPage = false) => {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 })
  await sleep(800)
  if (fullPage) {
    const { cssContentSize } = await send('Page.getLayoutMetrics')
    height = Math.min(6000, Math.ceil(cssContentSize.height))
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true })
  }
  await waitFor(tilesSettled, 10000, 'map tiles').catch(() => console.log('  (some map tiles still loading)'))
  await sleep(500)
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(root, file), Buffer.from(data, 'base64'))
  console.log(`saved ${file} (${width}x${height})`)
}

try {
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: `http://localhost:${port}/` })
  await waitFor(`document.readyState === 'complete' && document.querySelectorAll('#country option').length > 100`, 15000, 'form to initialise')
  console.log('page loaded; countries:', await evaluate(`document.querySelectorAll('#country optgroup:last-child option').length`),
    '| leaflet:', await evaluate(`typeof L !== 'undefined' && !!document.querySelector('.leaflet-container')`))
  await shot('screenshot-empty.png', 1440, 960)

  await evaluate(`(() => { const s = document.getElementById('country'); s.value = ${JSON.stringify(country)}; const r = document.getElementById('region'); r.value = ${JSON.stringify(region)}; r.dispatchEvent(new Event('input', { bubbles: true })) })()`)
  const first = await waitFor(`document.querySelector('#region-list li')?.textContent`, 20000, 'region suggestions')
  console.log('first suggestion:', first.trim())
  await evaluate(`document.querySelector('#region-list li').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`)
  console.log('region hint:', await evaluate(`document.getElementById('region-hint').textContent`))

  let outcome = ''
  for (let attempt = 1; attempt <= 3 && outcome !== 'done'; attempt++) {
    if (attempt > 1) {
      console.log('waiting 45s before pressing 重新規劃 again, as the error message asks')
      await sleep(45000)
    }
    const t0 = Date.now()
    await evaluate(`document.getElementById('submit').click()`)
    outcome = await waitFor(`(() => {
      const err = document.querySelector('#progress li.error small'); if (err) return 'error: ' + err.textContent
      const routes = document.querySelector('#progress [data-step=routes]'); return routes && /done|warn/.test(routes.className) ? 'done' : ''
    })()`, 300000, 'planning to finish')
    console.log(`attempt ${attempt}: planning finished in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${outcome}`)
    if (outcome !== 'done') await shot('screenshot-error.png', 1440, 960)
  }
  console.log('progress:\n ' + (await evaluate(`[...document.querySelectorAll('#progress li')].map(li => li.className + ' | ' + li.querySelector('.text').innerText.replace(/\\n/g, ' — ')).join('\\n ')`)))
  console.log('itinerary:\n ' + (await evaluate(`[...document.querySelectorAll('article.day')].map(a => a.querySelector('h3').innerText + ' | ' + [...a.querySelectorAll('.entry')].map(e => e.querySelector('time').innerText + ' ' + e.querySelector('.name').innerText.split('\\n')[0]).join(' / ')).join('\\n ')`)))
  console.log('map markers:', await evaluate(`document.querySelectorAll('.leaflet-marker-icon').length`), '| route lines:', await evaluate(`document.querySelectorAll('path.leaflet-interactive').length`))

  await evaluate(`document.querySelector('.entry')?.click()`)
  console.log('click entry -> popup open:', await waitFor(`!!document.querySelector('.leaflet-popup')`, 5000, 'popup').catch(() => false))
  await shot('screenshot.png', 1440, 960)
  await evaluate(`document.querySelector('.day-tabs [data-day="1"]')?.click()`)
  console.log('day tab 2 -> visible day cards:', await evaluate(`[...document.querySelectorAll('article.day')].filter(a => !a.hidden).length`))
  await evaluate(`document.querySelector('.day-tabs [data-day="all"]')?.click()`)
  await shot('screenshot-mobile.png', 390, 844, true)

  await send('Emulation.clearDeviceMetricsOverride')
  await send('Page.reload')
  await waitFor(`document.querySelectorAll('article.day').length > 0`, 15000, 'restored plan')
  console.log('after reload, restored note:', await evaluate(`document.querySelector('.notes li')?.textContent`))
} finally {
  console.log(networkFailures.length ? `third-party network failures, not app errors (${networkFailures.length}):\n  ${networkFailures.join('\n  ')}` : 'third-party network failures: none')
  console.log(problems.length ? `console problems (${problems.length}):\n  ${problems.join('\n  ')}` : 'console problems: none')
  ws.close()
  browser.kill()
  server.close()
  await sleep(500)
  await rm(profile, { recursive: true, force: true }).catch(() => {})
  process.exitCode = problems.length ? 1 : process.exitCode
}
