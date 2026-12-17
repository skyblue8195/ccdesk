/**
 * Probe: can the RENDERER drive a real OS window resize in Electron?
 *
 * Electron does not implement the CDP `Browser.*` window methods, so the acceptance
 * harness needs another way to resize the real window. This probe tests the three
 * candidate mechanisms and reports which one actually moves the OS window:
 *   1. window.resizeTo(w,h)            (renderer -> Chromium -> BrowserWindow)
 *   2. document.documentElement style  (layout only, no OS change)
 *   3. webFrame / electron API         (not available: sandbox + no nodeIntegration)
 *
 * Usage: node scripts/probe-resize.mjs <exePath> [--port n]
 */
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolve } from 'node:path'
import { existsSync } from 'node:fs'

const exePath = resolve(process.argv[2] || 'release/win-unpacked/ClaudeDesk.exe')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9741

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(exePath, [`--remote-debugging-port=${port}`, '--remote-allow-origins=*'], {
  env,
  stdio: ['ignore', 'pipe', 'pipe']
})

async function waitPage() {
  const deadline = Date.now() + 40000
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const p = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (p) return p
    } catch {
      /* retry */
    }
    await sleep(300)
  }
  return null
}

function connect(wsUrl) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl)
    let id = 1
    const pend = new Map()
    ws.addEventListener('open', () =>
      res({
        send(m, p = {}) {
          const i = id++
          return new Promise((a, b) => {
            pend.set(i, { a, b })
            ws.send(JSON.stringify({ id: i, method: m, params: p }))
          })
        }
      })
    )
    ws.addEventListener('error', () => rej(new Error('ws error')))
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data))
      if (m.id && pend.has(m.id)) {
        const { a, b } = pend.get(m.id)
        pend.delete(m.id)
        m.error ? b(new Error(m.error.message)) : a(m.result)
      }
    })
  })
}

const pageTarget = await waitPage()
if (!pageTarget) {
  console.error('no page target')
  process.exit(3)
}
const c = await connect(pageTarget.webSocketDebuggerUrl)
await c.send('Runtime.enable')
await sleep(3000)

async function ev(expr) {
  const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 30000 })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
  return r.result.value
}

const snap = () =>
  ev(`(()=>{
    const t=document.querySelector('.xterm');
    return {
      outer:[window.outerWidth,window.outerHeight],
      inner:[window.innerWidth,window.innerHeight],
      screen:[screen.width,screen.height],
      term:t?[t.clientWidth,t.clientHeight]:null,
      isPopup:false
    };
  })()`)

const before = await snap()
console.log('BEFORE', JSON.stringify(before))

// --- mechanism 1: window.resizeTo
await ev(`(()=>{try{window.resizeTo(1180,760)}catch(e){};return true})()`)
await sleep(2200)
const afterResizeTo = await snap()
console.log('AFTER resizeTo(1180,760)', JSON.stringify(afterResizeTo))
const resizeToWorked =
  afterResizeTo.outer[0] !== before.outer[0] && Math.abs(afterResizeTo.outer[0] - 1180) <= 20
console.log('resizeTo worked =', resizeToWorked)

// --- mechanism 1b: resizeBy
await ev(`(()=>{try{window.resizeBy(220,180)}catch(e){};return true})()`)
await sleep(2200)
const afterResizeBy = await snap()
console.log('AFTER resizeBy(220,180)', JSON.stringify(afterResizeBy))
const resizeByWorked = afterResizeBy.outer[0] !== afterResizeTo.outer[0]
console.log('resizeBy worked =', resizeByWorked)

console.log(
  'PROBE_RESULT ' +
    JSON.stringify({
      resizeToWorked,
      resizeByWorked,
      before: before.outer,
      afterResizeTo: afterResizeTo.outer,
      afterResizeBy: afterResizeBy.outer,
      termBefore: before.term,
      termAfter: afterResizeBy.term
    })
)

try {
  c.close?.()
} catch {
  /* ignore */
}
child.kill()
await sleep(1200)
process.exit(0)
