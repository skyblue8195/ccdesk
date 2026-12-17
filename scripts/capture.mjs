/**
 * Real-machine screenshot capture for the packaged ClaudeDesk build.
 *
 * Strategy:
 *   1. Launch the built exe with a remote-debugging port.
 *   2. Wait for the CDP target list to expose the renderer page.
 *   3. Attach over the built-in WebSocket (Node >= 22) and call Page.captureScreenshot.
 *   4. Optionally evaluate a small JS snippet first so we can drive UI state.
 *
 * Usage:
 *   node scripts/capture.mjs <exePath> <outDir> [--port 9333]
 *
 * No third-party dependency is used on purpose: the packaged app must be verified on
 * the real machine, and adding a browser-automation library just to take a picture
 * would be overkill (and heavier than the thing being verified).
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const exePath = resolve(process.argv[2] || 'release/win-unpacked/ClaudeDesk.exe')
const outDir = resolve(process.argv[3] || 'docs/screenshots')
const portArgIdx = process.argv.indexOf('--port')
const port = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : 9333

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE // host may leak this in; the app guards against it too

const child = spawn(exePath, [`--remote-debugging-port=${port}`, '--remote-allow-origins=*'], {
  env,
  detached: false,
  stdio: ['ignore', 'pipe', 'pipe']
})
let appLog = ''
child.stdout.on('data', (d) => (appLog += d.toString()))
child.stderr.on('data', (d) => (appLog += d.toString()))
child.on('exit', (code) => console.log(`[app exited] code=${code}`))

async function waitForTarget(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const targets = await res.json()
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      /* not up yet */
    }
    await sleep(500)
  }
  throw new Error('timed out waiting for CDP page target')
}

function makeClient(wsUrl) {
  return new Promise((resolveP, rejectP) => {
    const ws = new WebSocket(wsUrl)
    let nextId = 1
    const pending = new Map()
    ws.addEventListener('open', () =>
      resolveP({
        send(method, params = {}) {
          const id = nextId++
          return new Promise((res, rej) => {
            pending.set(id, { res, rej })
            ws.send(JSON.stringify({ id, method, params }))
          })
        },
        close: () => ws.close()
      })
    )
    ws.addEventListener('error', () => rejectP(new Error('websocket error')))
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString())
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result)
      }
    })
  })
}

const shots = [
  { name: '01-boot', prep: null, waitMs: 3500 },
  {
    name: '02-new-session-dialog',
    prep: () =>
      `(() => { const b=[...document.querySelectorAll('button')].find(x=>/新建|New/.test(x.textContent||'')); b&&b.click(); return true })()`,
    waitMs: 1200
  },
  { name: '03-settings', prep: null, waitMs: 600 },
  { name: '04-history', prep: null, waitMs: 600 },
  { name: '05-about', prep: null, waitMs: 600 }
]

const page = await waitForTarget()
const client = await makeClient(page.webSocketDebuggerUrl)
await client.send('Page.enable')
await client.send('Runtime.enable')

// Land on a settled visual state first.
await sleep(3000)

for (const shot of shots) {
  if (shot.prep) {
    try {
      await client.send('Runtime.evaluate', { expression: shot.prep(), awaitPromise: false })
    } catch (e) {
      console.warn('prep failed for', shot.name, e.message)
    }
  }
  await sleep(shot.waitMs)
  const { data } = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  const file = join(outDir, `${shot.name}.png`)
  writeFileSync(file, Buffer.from(data, 'base64'))
  console.log('saved', file)
}

// Collect a bit of app state as evidence for the acceptance table.
try {
  const info = await client.send('Runtime.evaluate', {
    expression: `JSON.stringify({
      title: document.title,
      theme: document.documentElement.getAttribute('data-theme'),
      hasRail: !!document.querySelector('[data-rail], .rail, aside'),
      bodyText: (document.body.innerText||'').slice(0,600)
    })`,
    returnByValue: true
  })
  const dump = join(outDir, 'app-state.json')
  writeFileSync(dump, JSON.stringify(JSON.parse(info.result.value), null, 2))
  console.log('saved', dump)
} catch (e) {
  console.warn('state dump failed', e.message)
}

client.close()
try {
  child.kill()
} catch {
  /* ignore */
}
await sleep(800)
writeFileSync(join(outDir, 'app-log.txt'), appLog.slice(-8000))
console.log('done')
process.exit(0)
