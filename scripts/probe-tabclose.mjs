/**
 * Focused probe: does closing a tab EVER spawn/restart a process?
 *
 * Reports the full session table (id/title/status/pid) at each step so an unexpected
 * "starting" session is attributed to a concrete cause instead of being guessed at.
 *
 * Usage: node scripts/probe-tabclose.mjs <exePath> [--port n]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const exePath = resolve(process.argv[2] || 'release3/win-unpacked/ClaudeDesk.exe')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9581
if (!existsSync(exePath)) {
  console.error('exe not found', exePath)
  process.exit(2)
}
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const outDir = resolve('docs/acceptance')
mkdirSync(outDir, { recursive: true })

function launch(p) {
  const child = spawn(exePath, [`--remote-debugging-port=${p}`, '--remote-allow-origins=*'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let log = ''
  child.stdout.on('data', (d) => (log += d.toString()))
  child.stderr.on('data', (d) => (log += d.toString()))
  return { child, getLog: () => log }
}
async function cdp(p, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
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

const app = launch(port)
const page = await cdp(port)
if (!page) {
  console.error('no CDP; log:\n' + app.getLog().slice(-1500))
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

/** Full table: title + status + live pid for every session. */
async function table() {
  return ev(`window.claudeDesk.diag().then(async d=>{
    const live = (d.ok && d.data.live) ? d.data.live : [];
    const ls = await window.claudeDesk.listSessions();
    const arr = ls.ok ? ls.data : [];
    return arr.map(s=>({title:s.title, status:s.status, id:s.id.slice(0,10),
      pid:(live.find(l=>l.id===s.id)||{}).pid ?? null}));
  })`)
}

const cwd = resolve('.acceptance-cwd')
mkdirSync(cwd, { recursive: true })

// Build exactly two sessions; start only the first.
const idA = await ev(`window.claudeDesk.createSession({cwd:${JSON.stringify(cwd)},title:'PROBE-A'}).then(r=>r.ok?r.data.id:null)`)
const idB = await ev(`window.claudeDesk.createSession({cwd:${JSON.stringify(cwd)},title:'PROBE-B'}).then(r=>r.ok?r.data.id:null)`)
await ev(`window.claudeDesk.ensureSession(${JSON.stringify(idA)},120,30).then(r=>true)`)
await sleep(7000)

const t0 = await table()
console.log('\n[after ensure A] ' + JSON.stringify(t0, null, 0))

// Select A via the tab strip, then close A's tab.
await ev(`(()=>{const t=[...document.querySelectorAll('.tab-scroll .tab')].find(e=>/PROBE-A/.test(e.textContent||''));if(t)t.click();return !!t})()`)
await sleep(1500)
const t1 = await table()
console.log('[after selecting A] ' + JSON.stringify(t1, null, 0))

await ev(`(()=>{const t=[...document.querySelectorAll('.tab-scroll .tab')].find(e=>/PROBE-A/.test(e.textContent||''));const b=t&&t.querySelector('.tab-close');if(b){b.click();return true}return false})()`)
await sleep(3000)
const t2 = await table()
console.log('[after closing A]   ' + JSON.stringify(t2, null, 0))

await sleep(5000)
const t3 = await table()
console.log('[+5s later]         ' + JSON.stringify(t3, null, 0))

const pidA0 = (t1.find((s) => s.title === 'PROBE-A') || {}).pid
const pidB0 = (t1.find((s) => s.title === 'PROBE-B') || {}).pid
const afterTitles = t3.map((s) => `${s.title}:${s.status}:${s.pid}`)
const bStayed = (t3.find((s) => s.title === 'PROBE-B') || {}).pid === pidB0

const report = {
  at: new Date().toISOString(),
  steps: { afterEnsure: t0, afterSelect: t1, afterClose: t2, plus5s: t3 },
  pidA0,
  pidB0,
  bPidUnchanged: bStayed,
  sessionsAfterClose: afterTitles
}
writeFileSync(join(outDir, 'probe-tabclose.json'), JSON.stringify(report, null, 2))
console.log('\nPROBE-B pid before=' + pidB0 + ' after=' + (t3.find((s) => s.title === 'PROBE-B') || {}).pid + ' unchanged=' + bStayed)
console.log('PROBE-A still present=' + t3.some((s) => s.title === 'PROBE-A'))
console.log('any unexpected session spawned=' + t3.filter((s) => !/PROBE-/.test(s.title)).length)

// cleanup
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
app.child.kill()
await sleep(700)
process.exit(0)
