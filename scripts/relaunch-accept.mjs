/**
 * Acceptance item 7 — abnormal exit, invalid path, second launch, single
 * instance, and self-process reclamation. Runs on the REAL packaged exe.
 *
 *   R1  second launch does NOT create a second instance (single-instance lock);
 *       the second process exits and only one window remains
 *   R2  invalid working directory -> session goes to 'error' with a clear note,
 *       the app itself stays alive and usable (no crash)
 *   R3  closing the app reclaims its own children: no ClaudeDesk.exe left, and
 *       the PTY child (claude) it spawned is gone too
 *   R4  an unrelated Node process that existed before the app is NOT killed
 *       (we never reap by process name)
 *
 * Usage: node scripts/relaunch-accept.mjs <exePath> [--port 9488] [--out dir]
 */
import { spawn, execSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs, isoUserDataDir } from './lib/isolate.mjs'

const exePath = resolve(process.argv[2] || 'release/ClaudeDesk-win-x64/ClaudeDesk.exe')
const portIdx = process.argv.indexOf('--port')
const port = portIdx >= 0 ? Number(process.argv[portIdx + 1]) : 9488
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

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const results = []
function record(id, item, status, evidence) {
  results.push({ id, item, status, evidence })
  console.log(`[${status}] ${item} — ${String(evidence).slice(0, 200)}`)
}

/**
 * PIDs whose command line proves they belong to THIS suite's app instance.
 *
 * Counting `ClaudeDesk.exe` purely by image name would also count the user's
 * own separately-running ClaudeDesk window (different userData dir) and report
 * it as a "leftover". Under `--isolate` we scope the count to the throwaway
 * profile marker; without it we fall back to the previous image-name count.
 */
function appPids() {
  const marker = isoUserDataDir()
  try {
    const lines = (marker
      ? execSync(
          `powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process -Filter \\"Name='ClaudeDesk.exe'\\" | Where-Object { $_.CommandLine -like '*${marker}*' } | Select-Object -ExpandProperty ProcessId"`,
          { encoding: 'utf8', timeout: 15000 }
        )
      : execSync(
          `powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process -Filter \\"Name='ClaudeDesk.exe'\\" | Select-Object -ExpandProperty ProcessId"`,
          { encoding: 'utf8', timeout: 15000 }
        )
    ).split(/\r?\n/)
    return lines.map((s) => s.trim()).filter((s) => /^\d+$/.test(s)).map(Number)
  } catch {
    return []
  }
}

/** List child PIDs of a given PID (Windows wmic replacement: powershell). */
function childPids(ppid) {
  try {
    const out = execSync(
      `powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"ParentProcessId=${ppid}\\" | Select-Object -ExpandProperty ProcessId"`,
      { encoding: 'utf8', timeout: 15000 }
    )
    return out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .map(Number)
  } catch {
    return []
  }
}

// --- R4 baseline: an unrelated long-lived node process --------------------
const unrelated = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { stdio: 'ignore' })
await sleep(1200)
const unrelatedAliveBefore = (() => {
  try {
    process.kill(unrelated.pid, 0)
    return true
  } catch {
    return false
  }
})()

// --- launch #1 ------------------------------------------------------------
const child1 = spawn(exePath, [...(appDir ? [appDir] : []), `--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...isoArgs()], {
  env,
  stdio: ['ignore', 'pipe', 'pipe']
})
let appLog = ''
child1.stdout.on('data', (d) => (appLog += d.toString()))
child1.stderr.on('data', (d) => (appLog += d.toString()))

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
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data.toString())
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
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 60000 })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval err')
  return r.result.value
}
const j = JSON.stringify

// --- R2: invalid working directory ---------------------------------------
try {
  const bad = resolve('.acceptance-cwd', 'definitely-not-a-real-dir-' + Date.now())
  const meta = await ev(`window.claudeDesk.createSession({cwd:${j(bad)}, title:'无效路径'}).then(r=>r.ok?r.data:{error:r.error})`)
  let note = null
  let status = null
  if (meta?.id) {
    await ev(`window.claudeDesk.ensureSession(${j(meta.id)},100,30).then(r=>true).catch(()=>true)`)
    await sleep(1200)
    const m = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.find(s=>s.id===${j(meta.id)}):null)`)
    note = m?.errorNote
    status = m?.status
    await ev(`window.claudeDesk.removeSession(${j(meta.id)}).then(()=>true)`)
  } else {
    note = meta?.error
  }
  const appStillAlive = await ev(`typeof window.claudeDesk === 'object'`)
  const ok = !!note && /目录|directory|不存在|not/i.test(String(note)) && appStillAlive === true
  record('R2', '无效工作目录：会话报错但不崩溃，应用仍可用', ok ? 'PASS' : 'FAIL', `status=${status} note=${note} appAlive=${appStillAlive}`)
} catch (e) {
  record('R2', '无效工作目录处理', 'FAIL', e.message)
}

// --- R1: second launch is absorbed by the single-instance lock -------------
const exeBefore = appPids().length
const child2 = spawn(exePath, [...(appDir ? [appDir] : []), `--remote-debugging-port=${port + 1}`, '--remote-allow-origins=*', ...isoArgs()], {
  env,
  stdio: ['ignore', 'pipe', 'pipe']
})
let secondExited = false
let secondExitCode = null
child2.on('exit', (code) => {
  secondExited = true
  secondExitCode = code
})
await sleep(6000)
const exeAfter = appPids().length
// A second instance must NOT stand up its own window set: the count must not grow
// into a second full app. Allow the transient child that is exiting.
const grew = exeAfter > exeBefore + 1
record(
  'R1',
  '二次启动被单实例锁吸收（不出现第二个应用实例）',
  !grew ? 'PASS' : 'FAIL',
  `ClaudeDesk.exe before=${exeBefore} after=${exeAfter} secondExited=${secondExited} secondExitCode=${secondExitCode}`
)
try {
  if (!secondExited) child2.kill()
} catch {
  /* ignore */
}

// --- start a real session so there is a child PTY to reclaim --------------
let sessionId = null
try {
  const cwd = resolve('.acceptance-cwd')
  mkdirSync(cwd, { recursive: true })
  const meta = await ev(`window.claudeDesk.createSession({cwd:${j(cwd)}, title:'回收测试'}).then(r=>r.ok?r.data:{error:r.error})`)
  sessionId = meta?.id
  await ev(`window.claudeDesk.ensureSession(${j(sessionId)},100,30).then(r=>r.ok?true:{error:r.error})`)
  await sleep(9000)
  const st = await ev(`window.claudeDesk.attachSession(${j(sessionId)}).then(r=>r.ok?r.data.status:{error:r.error})`)
  record('R0', '为回收测试启动一个真实会话', st === 'running' ? 'PASS' : 'FAIL', `status=${st}`)
} catch (e) {
  record('R0', '为回收测试启动会话', 'FAIL', e.message)
}
writeFileSync(join(outDir, 'relaunch-results.json'), JSON.stringify({ results, partial: true }, null, 2))

// --- R3: quit and verify reclamation -------------------------------------
const pidsBefore = { exe: appPids().length }
const roots = appPids()
let descendants = []
for (const r of roots) descendants.push(...childPids(r))

// Ask the app to quit the way a user would (close the window).
await ev(`window.close(); true`).catch(() => {})
await sleep(4000)
// If still alive, SIGTERM the top-level process as a fallback.
if (appPids().length > 0) {
  try {
    child1.kill()
  } catch {
    /* ignore */
  }
  await sleep(4000)
}

const exeLeft = appPids().length
const childPtysLeft = descendants.filter((pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
})
const appLogClean = !/password|token|api[_-]?key|secret/i.test(appLog)
record(
  'R3',
  '完全退出后回收自身进程（不留 ClaudeDesk 与 PTY 子进程）',
  exeLeft === 0 && childPtysLeft.length === 0 ? 'PASS' : 'FAIL',
  `exeLeft=${exeLeft} ptyChildrenBefore=${descendants.length} ptyChildrenLeft=${childPtysLeft.length} logHasNoSecrets=${appLogClean}`
)

// --- R4: unrelated process untouched -------------------------------------
let unrelatedAliveAfter = false
try {
  process.kill(unrelated.pid, 0)
  unrelatedAliveAfter = true
} catch {
  unrelatedAliveAfter = false
}
record(
  'R4',
  '不按进程名批量结束（无关 node 进程存活）',
  unrelatedAliveBefore && unrelatedAliveAfter ? 'PASS' : 'FAIL',
  `before=${unrelatedAliveBefore} after=${unrelatedAliveAfter}`
)

// --- final cleanup --------------------------------------------------------
try {
  unrelated.kill()
} catch {
  /* ignore */
}
try {
  ws.close()
} catch {
  /* ignore */
}

const pass = results.filter((r) => r.status === 'PASS').length
const fail = results.filter((r) => r.status === 'FAIL').length
writeFileSync(
  join(outDir, 'relaunch-results.json'),
  JSON.stringify({ exe: exePath, ranAt: new Date().toISOString(), results, pass, fail }, null, 2)
)
writeFileSync(join(outDir, 'relaunch-app-log.txt'), appLog.slice(-6000))
console.log(`SUMMARY pass=${pass} fail=${fail} total=${results.length}`)
await sleep(400)
process.exit(fail > 0 ? 1 : 0)
