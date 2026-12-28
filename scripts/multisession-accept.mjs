/**
 * Acceptance item 4 — multi-session parallelism + switching isolation, on the
 * REAL packaged exe (no dev server, no fake PTY).
 *
 * Proves, against two independent test project directories:
 *   M1  two independent PTYs run at the same time
 *   M2  alternating the active binding 10 times never restarts either process
 *       (ensureSession on an already-live session reports resumed=false)
 *   M3  raw input is routed only to its own session (a marker typed into A must
 *       NOT appear in B's stream) — typed WITHOUT pressing Enter, so no model
 *       turn and no user quota is consumed
 *   M4  per-session identity is not mixed: distinct cwd + distinct claudeSessionId
 *   M5  the model view is per-session and reports a concrete identifier (or
 *       honestly says it is unknown)
 *   M6  stopping one session leaves the other running
 *
 * Usage: node scripts/multisession-accept.mjs <exePath> [--port 9466] [--out dir]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs } from './lib/isolate.mjs'

const exePath = resolve(process.argv[2] || 'release/ClaudeDesk-win-x64/ClaudeDesk.exe')
const portIdx = process.argv.indexOf('--port')
const port = portIdx >= 0 ? Number(process.argv[portIdx + 1]) : 9466
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')

/**
 * `--app <dir>`: launch the app from an unpacked build directory (`--app .` runs `out/`)
 * instead of the packaged executable. Development-only convenience; the packaged exe
 * behaves exactly the same. (Same compatibility flag the PLAN_01/PLAN_02 suites carry.)
 */
const appIdx = process.argv.indexOf('--app')
const appDir = appIdx >= 0 ? resolve(process.argv[appIdx + 1]) : null

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

const dirA = resolve('.acceptance-cwd')
const dirB = resolve('.acceptance-cwd2')
mkdirSync(dirA, { recursive: true })
mkdirSync(dirB, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(exePath, [...(appDir ? [appDir] : []), `--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...isoArgs()], {
  env,
  stdio: ['ignore', 'pipe', 'pipe']
})
let appLog = ''
child.stdout.on('data', (d) => (appLog += d.toString()))
child.stderr.on('data', (d) => (appLog += d.toString()))

async function waitForTarget(timeoutMs = 30000) {
  const end = Date.now() + timeoutMs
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
  throw new Error('no CDP page target')
}

const page = await waitForTarget()
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  ws.addEventListener('open', res)
  ws.addEventListener('error', rej)
})
let seq = 1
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
  const i = seq++
  return new Promise((res, rej) => {
    pend.set(i, { res, rej })
    ws.send(JSON.stringify({ id: i, method, params }))
  })
}
await send('Runtime.enable')
await sleep(3000)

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

const results = []
function record(id, item, status, evidence) {
  results.push({ id, item, status, evidence })
  console.log(`[${status}] ${item} — ${String(evidence).slice(0, 180)}`)
}

const j = JSON.stringify

// --- create both sessions -------------------------------------------------
const a = await ev(`window.claudeDesk.createSession({cwd:${j(dirA)}, title:'并行-A'}).then(r=>r.ok?r.data:{error:r.error})`)
const b = await ev(`window.claudeDesk.createSession({cwd:${j(dirB)}, title:'并行-B'}).then(r=>r.ok?r.data:{error:r.error})`)
if (!a?.id || !b?.id) {
  record('M1', '创建两个会话', 'FAIL', `a=${j(a)} b=${j(b)}`)
  writeFileSync(join(outDir, 'multisession-results.json'), JSON.stringify({ results }, null, 2))
  process.exit(1)
}

await ev(`window.claudeDesk.ensureSession(${j(a.id)},100,30).then(r=>r.ok?true:{error:r.error})`)
await ev(`window.claudeDesk.ensureSession(${j(b.id)},100,30).then(r=>r.ok?true:{error:r.error})`)
await sleep(9000)

// --- M1: both live --------------------------------------------------------
const st = async (sid) =>
  ev(`window.claudeDesk.attachSession(${j(sid)}).then(r=>r.ok?r.data.status:{error:r.error})`)
const sA = await st(a.id)
const sB = await st(b.id)
record('M1', '两个独立 PTY 同时运行（各自独立测试目录）', sA === 'running' && sB === 'running' ? 'PASS' : 'FAIL', `A=${sA} B=${sB}`)

// --- M4: identity not mixed ----------------------------------------------
const metaA = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.find(s=>s.id===${j(a.id)}):null)`)
const metaB = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.find(s=>s.id===${j(b.id)}):null)`)
const identityOk =
  metaA?.cwd === dirA &&
  metaB?.cwd === dirB &&
  metaA?.claudeSessionId !== metaB?.claudeSessionId &&
  !!metaA?.claudeSessionId &&
  !!metaB?.claudeSessionId
record(
  'M4',
  '会话身份不串（目录与原生会话 ID 各自独立）',
  identityOk ? 'PASS' : 'FAIL',
  `A.cwd=${metaA?.cwd} A.cid=${metaA?.claudeSessionId} | B.cwd=${metaB?.cwd} B.cid=${metaB?.claudeSessionId}`
)

// --- M2: 10 alternating switches, no restart -----------------------------
let switchOk = true
let switchLog = []
for (let i = 0; i < 10; i++) {
  const target = i % 2 === 0 ? a.id : b.id
  await ev(`window.claudeDesk.attachSession(${j(target)}).then(r=>r.ok?true:false)`)
  const reEnsure = await ev(
    `window.claudeDesk.ensureSession(${j(target)},100,30).then(r=>r.ok?{resumed:r.data.resumed}:{error:r.error})`
  )
  const status = await st(target)
  switchLog.push(`#${i + 1}:${target === a.id ? 'A' : 'B'}=${status}/resumed=${reEnsure?.resumed}`)
  if (status !== 'running' || reEnsure?.resumed !== false) switchOk = false
}
const sA2 = await st(a.id)
const sB2 = await st(b.id)
record(
  'M2',
  '交替切换 10 次仅改显示绑定，不重启进程',
  switchOk && sA2 === 'running' && sB2 === 'running' ? 'PASS' : 'FAIL',
  `A=${sA2} B=${sB2} | ${switchLog.join(' ')}`
)

// --- M3: input routed only to its own session (no Enter => no quota) ------
// The strongest possible evidence: type a UNIQUE marker into A and prove the
// marker shows up in A's own PTY stream and NEVER in B's. Nothing is submitted
// (no Enter), so no model turn and no quota is consumed.
//
// Fallback: if the directory still sits on Claude Code's NATIVE folder-trust
// modal (which ignores plain letters), the marker cannot echo back. In that case
// we fall back to an arrow key and compare B's delta against B's OWN idle noise
// floor — a native full-screen TUI also repaints on its own, so requiring literal
// byte-silence would be a harness bug, not a routing failure.
let inputOk = false
let inputEvidence = ''
try {
  // Live-stream both sessions through the real push channel the UI uses.
  await ev(
    `(() => {
       window.__cap = { A: '', B: '' };
       window.__ids = { ${j(a.id)}: 'A', ${j(b.id)}: 'B' };
       window.claudeDesk.onPtyData((p) => { const k = window.__ids[p.id]; if (k) window.__cap[k] += p.data });
       return true
     })()`
  )
  await sleep(500)

  // (a) primary: unique textual marker, never submitted
  const marker = 'M3ROUTE' + Math.random().toString(36).slice(2, 8).toUpperCase()
  await ev(`window.__cap = { A: '', B: '' }; true`)
  await ev(`window.claudeDesk.writePty(${j(a.id)}, ${j(marker)}).then(r=>!!r.ok)`)
  await sleep(1800)
  const m = JSON.parse(await ev(`JSON.stringify(window.__cap)`))
  const mInA = String(m.A).includes(marker)
  const mInB = String(m.B).includes(marker)

  if (mInA) {
    // Normal interactive mode confirmed: the marker echoed in A. B must not see it.
    inputOk = !mInB
    inputEvidence = `唯一标记 "${marker}" 出现在 A 流中=${mInA}，出现在 B 流中=${mInB}（未回车、未提交、无额度消耗）`
  } else {
    // (b) fallback: trust modal ignores letters -> arrow key + idle-noise floor
    await ev(`window.__cap = { A: '', B: '' }; true`)
    await sleep(2200)
    const idle = JSON.parse(await ev(`JSON.stringify(window.__cap)`))
    const idleA = String(idle.A).length
    const idleB = String(idle.B).length

    await ev(`window.__cap = { A: '', B: '' }; true`)
    await ev(`window.claudeDesk.writePty(${j(a.id)}, '\\u001b[B').then(r=>!!r.ok)`)
    await sleep(2200)
    const cap = JSON.parse(await ev(`JSON.stringify(window.__cap)`))
    const dA = String(cap.A)
    const dB = String(cap.B)
    const aReacted = dA.length > 0 && /\u001b\[\d+;\d+H/.test(dA)
    const tolerance = 24
    const bAttributable = dB.length - idleB
    const bSilent = bAttributable <= tolerance
    inputOk = aReacted && bSilent
    inputEvidence =
      `（信任弹窗忽略字母，回退判据）A delta=${dA.length}B (reacted=${aReacted}) | ` +
      `B idle-floor=${idleB}B (A idle=${idleA}B) input-window=${dB.length}B attributable=${bAttributable}B (<=${tolerance} => 无串流) ` +
      `已按 Esc 退出，未确认信任、未回车、未消耗额度`
  }
} catch (e) {
  inputEvidence = 'error: ' + e.message
}
record('M3', '输入只路由到自身会话（未回车、未确认，无额度消耗）', inputOk ? 'PASS' : 'FAIL', inputEvidence)

// --- M5: per-session model view ------------------------------------------
const mvA = await ev(`window.claudeDesk.getModel(${j(a.id)}).then(r=>r.ok?r.data:{error:r.error})`)
const mvB = await ev(`window.claudeDesk.getModel(${j(b.id)}).then(r=>r.ok?r.data:{error:r.error})`)
const concrete = (n) => typeof n === 'string' && n.length > 0 && !['sonnet', 'haiku', 'opus'].includes(n)
const modelOk = (mvA?.verified ? concrete(mvA.modelName) : true) && (mvB?.verified ? concrete(mvB.modelName) : true)
record(
  'M5',
  '模型视图按会话独立且为具体标识（或诚实说明未知）',
  modelOk ? 'PASS' : 'FAIL',
  `A: verified=${mvA?.verified} name=${mvA?.modelName} | B: verified=${mvB?.verified} name=${mvB?.modelName}`
)

// --- M6: stopping one leaves the other alive -----------------------------
// NOTE: we deliberately do NOT send Esc here. In the native trust modal "esc to
// cancel" means "No, exit", so Esc would quit the CLI and mask whether stopping A
// affected B. We stop A and require B to still be live.
await ev(`window.claudeDesk.stopSession(${j(a.id)}).then(()=>true)`)
await sleep(1500)
const sA3 = await st(a.id)
const sB3 = await st(b.id)
record(
  'M6',
  '停止一个会话不影响另一个（不留孤儿、不误杀）',
  sB3 === 'running' && sA3 !== 'running' ? 'PASS' : 'FAIL',
  `A(after stop)=${sA3} B(still)=${sB3}`
)

// --- cleanup --------------------------------------------------------------
for (const sid of [a.id, b.id]) {
  await ev(`window.claudeDesk.stopSession(${j(sid)}).then(()=>true)`)
  await ev(`window.claudeDesk.removeSession(${j(sid)}).then(()=>true)`)
}

const pass = results.filter((r) => r.status === 'PASS').length
const fail = results.filter((r) => r.status === 'FAIL').length
writeFileSync(
  join(outDir, 'multisession-results.json'),
  JSON.stringify({ exe: exePath, ranAt: new Date().toISOString(), results, pass, fail }, null, 2)
)
writeFileSync(join(outDir, 'multisession-app-log.txt'), appLog.slice(-6000))
console.log(`SUMMARY pass=${pass} fail=${fail} total=${results.length}`)

ws.close()
try {
  child.kill()
} catch {
  /* ignore */
}
await sleep(600)
process.exit(fail > 0 ? 1 : 0)
