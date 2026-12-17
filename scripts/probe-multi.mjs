/**
 * Focused diagnostic: create two sessions in the SAME directory and report the
 * exact status/errorNote of each, so a multi-session spawn failure is not hidden
 * by a weak assertion.
 *
 * Usage: node scripts/probe-multi.mjs <exePath> [port]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const exePath = resolve(process.argv[2] || 'release/ClaudeDesk-win-x64/ClaudeDesk.exe')
const port = Number(process.argv[3] || 9455)
if (!existsSync(exePath)) {
  console.error('exe not found', exePath)
  process.exit(2)
}
const cwd = resolve('.acceptance-cwd')
mkdirSync(cwd, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(exePath, [`--remote-debugging-port=${port}`, '--remote-allow-origins=*'], {
  env,
  stdio: ['ignore', 'pipe', 'pipe']
})
let log = ''
child.stdout.on('data', (d) => (log += d))
child.stderr.on('data', (d) => (log += d))

async function waitTarget(t = 30000) {
  const end = Date.now() + t
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await r.json()
      const p = list.find((x) => x.type === 'page' && x.webSocketDebuggerUrl)
      if (p) return p
    } catch {
      /* retry */
    }
    await sleep(400)
  }
  throw new Error('no target')
}

const page = await waitTarget()
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  ws.addEventListener('open', res)
  ws.addEventListener('error', rej)
})
let id = 1
const pend = new Map()
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data.toString())
  if (m.id && pend.has(m.id)) {
    const { res, rej } = pend.get(m.id)
    pend.delete(m.id)
    m.error ? rej(new Error(m.error.message)) : res(m.result)
  }
})
function send(method, params = {}) {
  const i = id++
  return new Promise((res, rej) => {
    pend.set(i, { res, rej })
    ws.send(JSON.stringify({ id: i, method, params }))
  })
}
await send('Runtime.enable')
await sleep(3500)
async function ev(expr) {
  const r = await send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
    timeout: 60000
  })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval err')
  return r.result.value
}

const cwdJson = JSON.stringify(cwd)
const a = await ev(
  `window.claudeDesk.createSession({cwd:${cwdJson}, title:'probe-A'}).then(r=>r.ok?r.data:{error:r.error})`
)
const b = await ev(
  `window.claudeDesk.createSession({cwd:${cwdJson}, title:'probe-B'}).then(r=>r.ok?r.data:{error:r.error})`
)
console.log('created A=', a.id, ' B=', b.id)

const ra = await ev(
  `window.claudeDesk.ensureSession(${JSON.stringify(a.id)},100,30).then(r=>r.ok?{ok:true,meta:r.data.meta}:{ok:false,error:r.error})`
)
console.log('ensure A =>', JSON.stringify(ra))

const rb = await ev(
  `window.claudeDesk.ensureSession(${JSON.stringify(b.id)},100,30).then(r=>r.ok?{ok:true,meta:r.data.meta}:{ok:false,error:r.error})`
)
console.log('ensure B =>', JSON.stringify(rb))

await sleep(8000)
const list = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data:[])`)
for (const s of list) {
  if (s.id === a.id || s.id === b.id) {
    console.log(`session ${s.title} status=${s.status} exit=${s.exitCode} err=${s.errorNote || '-'} note=${s.note || '-'}`)
  }
}

// cleanup
for (const sid of [a.id, b.id]) {
  await ev(`window.claudeDesk.stopSession(${JSON.stringify(sid)}).then(()=>true)`)
  await ev(`window.claudeDesk.removeSession(${JSON.stringify(sid)}).then(()=>true)`)
}
ws.close()
try {
  child.kill()
} catch {
  /* ignore */
}
await sleep(500)
console.log('--- app log tail ---')
console.log(log.slice(-2000))
process.exit(0)
