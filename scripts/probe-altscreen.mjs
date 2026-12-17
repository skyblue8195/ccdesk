/**
 * Probe: does Claude Code's native TUI use the ALTERNATE screen buffer?
 *
 * Why this matters: `interaction-accept.mjs` reported P14 as NOT-VERIFIED with
 * `scrollable=false` — the xterm viewport had no scrollback after a long line.
 * Before calling that a product defect we must know whether the native CLI
 * itself claims the alternate screen (`ESC [ ? 1049 h`). On the alternate
 * screen there IS no scrollback by definition — that is faithful native
 * behaviour, not something ClaudeDesk breaks.
 *
 * The probe attaches to the raw PTY byte stream via the preload event channel
 * and greps for the alternate-screen switch sequences:
 *   1049h / 1049l  (alt screen buffer + cursor save/restore)
 *   1047h / 47h    (older alternates)
 *   1000h/1002h/1003h/1006h (mouse reporting — also implies a full-screen TUI)
 *
 * Safety: read-only. Never writes to the PTY, so nothing is submitted.
 *
 * Usage: node scripts/probe-altscreen.mjs <exePath> [--port n]
 */
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolve, join } from 'node:path'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'

const exePath = resolve(process.argv[2] || 'release/win-unpacked/ClaudeDesk.exe')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9761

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

// Tap the raw PTY stream inside the renderer (read-only, no writes to the PTY).
await ev(`(()=>{
  window.__cap = { text:'', n:0, off:null };
  window.__cap.off = window.claudeDesk.onPtyData(p=>{
    window.__cap.n++;
    if (window.__cap.text.length < 400000) window.__cap.text += p.data;
  });
  return true;
})()`)

const sid = await ev(
  `window.claudeDesk.createSession({cwd:${JSON.stringify(cwdForSession)},title:'altscreen-probe'}).then(r=>r.ok?r.data.id:null)`
)
await ev(`window.claudeDesk.ensureSession(${JSON.stringify(sid)},120,30).then(r=>true)`)
// PTY output is only pushed to ATTACHED sessions (main-process guard), so attach
// the stream tap before the CLI paints its first frame.
const backlogLen = await ev(
  `window.claudeDesk.attachSession(${JSON.stringify(sid)}).then(r=>r.ok?String(r.data.backlog||'').length:-1)`
)
await sleep(11000)

const info = await ev(`(()=>{
  const t=window.__cap.text||'';
  const has=(seq)=>t.includes(seq);
  return {
    chunks: window.__cap.n,
    bytes: t.length,
    backlogLen: ${JSON.stringify(backlogLen)},
    alt1049: has('\\u001b[?1049h'),
    alt1049off: has('\\u001b[?1049l'),
    alt1047: has('\\u001b[?1047h'),
    alt47: has('\\u001b[?47h'),
    mouse1000: has('\\u001b[?1000h'),
    mouse1002: has('\\u001b[?1002h'),
    mouse1003: has('\\u001b[?1003h'),
    mouse1006: has('\\u001b[?1006h'),
    bracketedPaste: has('\\u001b[?2004h'),
    sample: t.slice(0, 300).replace(/\\u001b/g,'<ESC>')
  };
})()`)

console.log('ALTSCREEN_PROBE ' + JSON.stringify(info, null, 2))

// viewport scroll facts, for the record
const scroll = await ev(`(()=>{
  const v=document.querySelector('.xterm-viewport');
  return v?{scrollHeight:v.scrollHeight,clientHeight:v.clientHeight,scrollable:v.scrollHeight>v.clientHeight+4}:null;
})()`)
console.log('VIEWPORT ' + JSON.stringify(scroll))

writeFileSync(
  join('docs', 'acceptance', 'altscreen-probe.json'),
  JSON.stringify({ at: new Date().toISOString(), info, scroll }, null, 2)
)

// teardown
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
