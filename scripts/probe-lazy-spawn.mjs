/**
 * Isolate one question: does merely CREATING a session spawn a CLI process
 * (without the user ever opening/activating it)?
 *
 * Why it matters: an unrequested CLI spawn would consume the user's quota and
 * contradict the task book's "spawn lazily" rule.
 *
 * Usage: node scripts/probe-lazy-spawn.mjs <exePath> [--port n]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const exePath = resolve(process.argv[2] || 'release3/win-unpacked/ClaudeDesk.exe')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9591
if (!existsSync(exePath)) {
  console.error('exe not found', exePath)
  process.exit(2)
}
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const outDir = resolve('docs/acceptance')
mkdirSync(outDir, { recursive: true })

const app = spawn(exePath, [`--remote-debugging-port=${port}`, '--remote-allow-origins=*'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
app.stdout.on('data', (d) => (log += d.toString()))
app.stderr.on('data', (d) => (log += d.toString()))

async function cdp(p, timeoutMs = 45000) {
  const dl = Date.now() + timeoutMs
  while (Date.now() < dl) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${p}/json/list`)).json()
      const pg = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (pg) return pg
    } catch {
      /* retry */
    }
    await sleep(400)
  }
  return null
}
function connect(wsUrl) {
  return new Promise((res_, rej_) => {
    const ws = new WebSocket(wsUrl)
    let nextId = 1
    const pending = new Map()
    ws.addEventListener('open', () =>
      res_({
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
    ws.addEventListener('error', () => rej_(new Error('ws error')))
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data.toString())
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id)
        pending.delete(m.id)
        m.error ? rej(new Error(m.error.message)) : res(m.result)
      }
    })
  })
}

const page = await cdp(port)
if (!page) {
  console.error('no CDP; log:\n' + log.slice(-1500))
  process.exit(3)
}
const client = await connect(page.webSocketDebuggerUrl)
await client.send('Runtime.enable')
await sleep(3000)
async function ev(expr) {
  const r = await client.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 60000 })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval failed')
  return r.result.value
}
async function snap() {
  return ev(`window.claudeDesk.diag().then(async d=>{
    const live=(d.ok&&d.data.live)?d.data.live:[];
    const ls=await window.claudeDesk.listSessions();
    return { liveCount: live.length, live,
      sessions: (ls.ok?ls.data:[]).map(s=>({title:s.title,status:s.status})) };
  })`)
}

const cwd = resolve('.acceptance-cwd')
mkdirSync(cwd, { recursive: true })

const before = await snap()
console.log('[before create] ' + JSON.stringify(before))

// Create two sessions and DO NOT ensure/attach/click anything.
await ev(`window.claudeDesk.createSession({cwd:${JSON.stringify(cwd)},title:'LAZY-1'}).then(r=>r.ok?r.data.id:null)`)
await ev(`window.claudeDesk.createSession({cwd:${JSON.stringify(cwd)},title:'LAZY-2'}).then(r=>r.ok?r.data.id:null)`)
await sleep(4000)
const justCreated = await snap()
console.log('[after create, no interaction] ' + JSON.stringify(justCreated))

await sleep(8000)
const longer = await snap()
console.log('[+8s, still no interaction]   ' + JSON.stringify(longer))

const spawned = longer.liveCount
const verdict = spawned === before.liveCount ? 'PASS' : 'FAIL'
console.log(`\n${verdict}: creating a session must NOT spawn a CLI process (liveBefore=${before.liveCount} liveAfter=${longer.liveCount})`)

writeFileSync(
  join(outDir, 'probe-lazy-spawn.json'),
  JSON.stringify({ at: new Date().toISOString(), before, justCreated, longer, verdict }, null, 2)
)

try {
  await ev(`window.claudeDesk.listSessions().then(async r=>{ if(!r.ok) return 0; for(const s of r.data){ try{await window.claudeDesk.stopSession(s.id)}catch{}; try{await window.claudeDesk.removeSession(s.id)}catch{} } return r.data.length })`)
} catch {
  /* ignore */
}
await sleep(1200)
try {
  client.close()
} catch {
  /* ignore */
}
app.kill()
await sleep(700)
process.exit(0)
