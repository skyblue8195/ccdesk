/**
 * Proof-of-concept: launch the packaged exe under an ISOLATED --user-data-dir so the
 * acceptance suites can run even while the user's own ClaudeDesk instance is up
 * (app.requestSingleInstanceLock() is keyed on the userData directory).
 *
 * Read-only: it only starts the app on a temp profile, reads appInfo(), then stops it.
 * Nothing is written to the user's real profile (~/.claude untouched; temp dir removed).
 *
 * Usage:
 *   node scripts/probe-isolated-launch.mjs "dist/win-unpacked/ClaudeDesk.exe" --port 9721
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const exePath = process.argv[2] || 'dist/win-unpacked/ClaudeDesk.exe'
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9721

const ud = path.join(os.tmpdir(), `claudedesk-isolated-probe-${Date.now()}`)
fs.mkdirSync(ud, { recursive: true })
console.log('isolated userData =', ud)

const child = spawn(exePath, [`--remote-debugging-port=${port}`, '--remote-allow-origins=*', `--user-data-dir=${ud}`], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: false
})
let out = ''
child.stdout.on('data', (d) => (out += d))
child.stderr.on('data', (d) => (out += d))
let exited = null
child.on('exit', (code) => (exited = code))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function cdpTargets() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`)
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

let page = null
for (let i = 0; i < 40; i++) {
  await sleep(500)
  if (exited !== null) break
  const targets = await cdpTargets()
  page = targets && targets.find((t) => t.type === 'page' && t.url.includes('index.html'))
  if (page) break
}

function makeWs(url) {
  const ws = new WebSocket(url)
  let id = 0
  const pending = new Map()
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.id && pending.has(m.id)) {
      pending.get(m.id)(m)
      pending.delete(m.id)
    }
  })
  const ready = new Promise((res) => ws.addEventListener('open', () => res()))
  const send = (method, params) =>
    new Promise((res) => {
      const mid = ++id
      pending.set(mid, res)
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }))
    })
  return { ready, send, close: () => ws.close() }
}

let result = { launched: exited === null, passedSingleInstance: false }
if (page) {
  const c = makeWs(page.webSocketDebuggerUrl)
  await c.ready
  await c.send('Runtime.enable')
  const r = await c.send('Runtime.evaluate', {
    expression: `window.claudeDesk ? window.claudeDesk.appInfo().then(x=>x.ok?JSON.stringify({ud:x.data.userData,version:x.data.version}):('err:'+x.error)) : Promise.resolve('no-bridge')`,
    awaitPromise: true,
    returnByValue: true
  })
  result.appInfo = r.result && r.result.result && r.result.result.value
  c.close()
}

// Stop the probe instance only (never the user's own instance).
//
// IMPORTANT: for the *portable / NSIS* artefacts the process we spawned is an
// outer wrapper that re-execs the real app; killing the child handle can leave
// the inner Electron processes alive. So we reap by ISOLATED PROFILE MARKER
// (`--user-data-dir=<temp>`), which can only ever match this probe run — never
// the user's own instance (that one is on the real Roaming profile).
import { execFileSync } from 'node:child_process'
function reapByProfile(marker) {
  if (!marker) return
  try {
    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='ClaudeDesk.exe'" | Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
      ],
      { stdio: 'ignore', windowsHide: true, timeout: 20000 }
    )
  } catch {
    /* best effort */
  }
}
try { child.kill() } catch {}
reapByProfile(ud)
await sleep(2500)
reapByProfile(ud)
await sleep(1500)

result.exitCode = exited
console.log(JSON.stringify(result, null, 2))

// Cleanup the temp profile (best-effort; ignore locks).
try { fs.rmSync(ud, { recursive: true, force: true, maxRetries: 3 }) } catch (e) {
  console.log('temp profile left behind (locked):', ud, e.message)
}
process.exit(0)
