/**
 * Probe: is wheel input over the terminal forwarded to the native CLI?
 *
 * Background: `probe-altscreen.mjs` proved the native Claude Code TUI claims the
 * ALTERNATE screen buffer (`ESC[?1049h`) and turns on mouse reporting
 * (`ESC[?1000h/1002h/1003h/1006h`). On the alternate screen a terminal has NO
 * host scrollback by design — the same is true in Windows Terminal — so the
 * P14 "viewport not scrollable" result is faithful native behaviour, not a bug.
 *
 * What a correct implementation must still do is forward wheel events to the CLI
 * so its own scrolling works. xterm.js does that by encoding the wheel as an
 * SGR mouse report (ESC [ < b ; x ; y M) and emitting it through onData, which
 * SessionTerminal forwards with writePty(). This probe observes exactly that.
 *
 * Method: wrap window.claudeDesk.writePty in the renderer, dispatch a real wheel
 * event over the xterm, and inspect the bytes the terminal tried to send.
 *
 * Safety: read-only w.r.t. the CLI. The wheel bytes are counts, never prompts.
 *
 * Usage: node scripts/probe-wheel.mjs <exePath> [--port n]
 */
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolve, join } from 'node:path'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'

const exePath = resolve(process.argv[2] || 'release/win-unpacked/ClaudeDesk.exe')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9781

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
const cwdForSession = resolve('.acceptance-cwd')
mkdirSync(cwdForSession, { recursive: true })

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
  const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 60000 })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
  return r.result.value
}

// Wrap writePty BEFORE the terminal mounts so no wheel bytes are missed.
await ev(`(()=>{
  window.__w = { calls:0, bytes:'', wheelReports:0 };
  const orig = window.claudeDesk.writePty.bind(window.claudeDesk);
  window.claudeDesk.writePty = (id,data)=>{
    window.__w.calls++;
    if(window.__w.bytes.length < 20000) window.__w.bytes += data;
    // SGR mouse report: ESC [ < b ; x ; y (M|m). Wheel buttons are 64 (up) / 65 (down).
    const m = String(data).match(/\\u001b\\[<(6[45]);\\d+;\\d+[Mm]/g);
    if(m) window.__w.wheelReports += m.length;
    return orig(id,data);
  };
  return true;
})()`)

const sid = await ev(
  `window.claudeDesk.createSession({cwd:${JSON.stringify(cwdForSession)},title:'wheel-probe'}).then(r=>r.ok?r.data.id:null)`
)
await ev(`window.claudeDesk.ensureSession(${JSON.stringify(sid)},120,30).then(r=>true)`)
await ev(`window.claudeDesk.attachSession(${JSON.stringify(sid)}).then(r=>true)`)
await sleep(5000)
// mount the xterm in the UI
await ev(`(()=>{
  const t=[...document.querySelectorAll('.session-item,.tab-scroll .tab')].find(e=>/wheel-probe/.test(e.textContent||''));
  if(t)t.click(); return !!t;
})()`)
await sleep(5000)

const mounted = await ev(`!!document.querySelector('.xterm')`)

// Coordinates over the terminal, for a REAL (trusted) wheel event.
const rect = await ev(`(()=>{
  const v=document.querySelector('.xterm-viewport')||document.querySelector('.xterm');
  if(!v) return null;
  const r=v.getBoundingClientRect();
  return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2), w:Math.round(r.width), h:Math.round(r.height),
          scrollHeight:v.scrollHeight, clientHeight:v.clientHeight};
})()`)

// Dispatch through CDP so the event goes through the browser's real input
// pipeline (a synthetic dispatchEvent does not reach xterm's viewport listener,
// which is a SIBLING of .xterm-screen rather than an ancestor).
if (rect) {
  for (let i = 0; i < 3; i++) {
    await c.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: rect.x,
      y: rect.y,
      deltaX: 0,
      deltaY: -120,
      pointerType: 'mouse'
    })
    await sleep(120)
  }
  for (let i = 0; i < 3; i++) {
    await c.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: rect.x,
      y: rect.y,
      deltaX: 0,
      deltaY: 120,
      pointerType: 'mouse'
    })
    await sleep(120)
  }
}
await sleep(2000)

const w = await ev(`(()=>({calls:window.__w.calls, wheelReports:window.__w.wheelReports, tail:window.__w.bytes.slice(-160).replace(/\\u001b/g,'<ESC>')}))()`)
console.log("WHEEL_PROBE " + JSON.stringify({ mounted, rect, ...w }, null, 2))

writeFileSync(
  join('docs', 'acceptance', 'wheel-probe.json'),
  JSON.stringify({ at: new Date().toISOString(), mounted, ...w }, null, 2)
)

await ev(`window.claudeDesk.stopSession(${JSON.stringify(sid)}).then(r=>true)`).catch(() => {})
await sleep(1200)
await ev(`window.claudeDesk.removeSession(${JSON.stringify(sid)}).then(r=>true)`).catch(() => {})
await sleep(800)

try {
  c.close?.()
} catch {
  /* ignore */
}
child.kill()
await sleep(1200)
process.exit(0)
