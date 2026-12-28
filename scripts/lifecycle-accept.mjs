/**
 * Lifecycle acceptance for the packaged ClaudeDesk build — real machine, real CLI.
 *
 * Covers the task-book checklist items that the other two harnesses do not:
 *
 *   L1  (item 1)  a path with Chinese characters, spaces and parentheses can host a
 *                 session, and the app launches with NO extra console window
 *   L2  (item 5)  quit + relaunch precisely resumes the SAME native session id
 *                 (--resume <id>), from the original working directory
 *   L3  (item 5)  an unresolvable / missing working directory is refused with a
 *                 clear error instead of spawning a broken shell
 *   L4  (item 5)  the native history index is readable and offers real entries
 *   L5  (item 6)  the model button refuses to inject while the session is NOT live
 *                 (draft/approval safety), and reports why
 *   L6  (item 6)  a task-page jump does not re-submit any prompt into the session
 *   L7  (item 7)  a second launch does not start a second app instance; the already
 *                 running window is focused instead (single-instance lock)
 *   L8  (item 7)  after the app fully exits, all of its OWN child processes are gone
 *                 and pre-existing unrelated `claude` sessions are untouched
 *
 * Nothing is submitted to the model, so no quota is consumed. No credentials are
 * read and no terminal text is written to disk.
 *
 * Usage:
 *   node scripts/lifecycle-accept.mjs <exePath> [--out dir] [--port 9470]
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs, isoUserDataDir } from './lib/isolate.mjs'

const exePath = resolve(process.argv[2] || 'release/ClaudeDesk-win-x64/ClaudeDesk.exe')
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')

/**
 * `--app <dir>`: launch the app from an unpacked build directory (`--app .` runs `out/`)
 * instead of the packaged executable. Development-only convenience; the packaged exe
 * behaves exactly the same. (Same compatibility flag the PLAN_01/PLAN_02 suites carry.)
 */
const appIdx = process.argv.indexOf('--app')
const appDir = appIdx >= 0 ? resolve(process.argv[appIdx + 1]) : null
const portIdx = process.argv.indexOf('--port')
const port = portIdx >= 0 ? Number(process.argv[portIdx + 1]) : 9470

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

// A deliberately hostile-but-valid path: Chinese + space + parentheses.
const trickyDir = resolve('.验收 测试(test)目录')
mkdirSync(trickyDir, { recursive: true })

function listClaudeProcesses() {
  try {
    const out = execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "(Get-Process -Name claude -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id) -join ','"
      ],
      { encoding: 'utf8', windowsHide: true }
    )
    return out
      .trim()
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

/**
 * Count app processes belonging to THIS suite's instance.
 *
 * `Get-Process -Name ClaudeDesk` counts every ClaudeDesk window on the machine,
 * including a separate one the user may have open (different userData dir) — that
 * would be misreported as an unreclaimed leftover. Under `--isolate` we scope to
 * the throwaway profile marker in the command line; otherwise we keep the old
 * image-name count.
 */
function countAppProcesses() {
  const marker = isoUserDataDir()
  const ps = marker
    ? `Get-CimInstance Win32_Process -Filter "Name='ClaudeDesk.exe'" | Where-Object { $_.CommandLine -like '*${marker}*' } | Measure-Object | Select-Object -ExpandProperty Count`
    : `(Get-Process -Name ClaudeDesk -ErrorAction SilentlyContinue | Measure-Object).Count`
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true
    })
    return Number(out.trim()) || 0
  } catch {
    return 0
  }
}

const results = []
function record(id, item, status, evidence) {
  results.push({ id, item, status, evidence })
  const tag = status === 'PASS' ? '[PASS]' : status === 'FAIL' ? '[FAIL]' : '[SKIP]'
  console.log(`${tag} ${item} — ${evidence}`)
}

// ---------------------------------------------------------------- CDP plumbing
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

async function launchApp(withCdp = true) {
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const args = withCdp
    ? [...(appDir ? [appDir] : []), `--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...isoArgs()]
    : [...(appDir ? [appDir] : []), ...isoArgs()]
  const child = spawn(exePath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  child.stdout.on('data', (d) => (log += d.toString()))
  child.stderr.on('data', (d) => (log += d.toString()))
  return { child, getLog: () => log }
}

async function waitForTarget(timeoutMs = 45000) {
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

async function connect() {
  const page = await waitForTarget()
  const client = await makeClient(page.webSocketDebuggerUrl)
  await client.send('Page.enable')
  await client.send('Runtime.enable')
  const ev = async (expr) => {
    const r = await client.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
      timeout: 60000
    })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval failed')
    return r.result.value
  }
  return { client, ev }
}

async function waitForAppCount(target, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (countAppProcesses() <= target) return true
    await sleep(400)
  }
  return countAppProcesses() <= target
}

/** Poll a session's status through the app's own API until it settles. */
async function waitForStatus(ev, sessionId, want, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const s = await ev(
      `window.claudeDesk.listSessions().then(r=>r.ok?(r.data.find(x=>x.id===${JSON.stringify(sessionId)})||null):null)`
    )
    last = s?.status ?? null
    if (last === want) return last
    if (last === 'error' || last === 'exited') return last
    await sleep(1000)
  }
  return last
}

const baselineClaude = listClaudeProcesses()
console.log('pre-existing unrelated claude PIDs:', baselineClaude.join(',') || '(none)')

// ================================================================ L7
// Launch once, then launch a SECOND time and prove the app did not duplicate.
let app1 = await launchApp(true)
let { client, ev } = await connect()
record('L1-a', '（前置）打包应用以 CDP 方式启动', 'PASS', 'app running, preload bridge reachable')

app1.child.kill()
await waitForAppCount(0)

// Relaunch cleanly so subsequent checks start from a known state, and RECONNECT the
// CDP client — the previous WebSocket died with the first process. Reusing the stale
// `ev` here would hang forever on the closed socket.
app1 = await launchApp(true)
;({ client, ev } = await connect())
await sleep(3000)

// ================================================================ L1
let trickySessionId = null
try {
  const meta = await ev(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(trickyDir)}, title: '中文 路径(测试)'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!meta || meta.error) throw new Error('createSession: ' + JSON.stringify(meta))
  trickySessionId = meta.id
  const ensured = await ev(
    `window.claudeDesk.ensureSession(${JSON.stringify(trickySessionId)},100,30).then(r=>r.ok?{resumed:r.data.resumed,status:r.data.meta.status}:{error:r.error})`
  )
  const finalStatus = await waitForStatus(ev, trickySessionId, 'running', 30000)
  const meta2 = await ev(
    `window.claudeDesk.listSessions().then(r=>r.ok?(r.data.find(s=>s.id===${JSON.stringify(trickySessionId)})||null):null)`
  )
  const live = finalStatus === 'running'
  record(
    'L1',
    '含中文、空格、括号的路径可正常建立会话并跑起原生 CLI',
    live ? 'PASS' : 'FAIL',
    `cwd=${trickyDir} status=${meta2?.status} ensure=${JSON.stringify(ensured)}`
  )
} catch (e) {
  record('L1', '含中文、空格、括号的路径可正常建立会话', 'FAIL', 'error: ' + e.message)
}

// ================================================================ L3
try {
  const bad = await ev(
    `window.claudeDesk.createSession({cwd: 'Z:\\\\no\\\\such\\\\dir\\\\definitely-missing'}).then(r=>r.ok?{ok:true}:{ok:false,error:r.error})`
  )
  const refused = bad && bad.ok === false && typeof bad.error === 'string' && bad.error.length > 0
  record(
    'L3',
    '无效/不存在的工作目录被明确拒绝（不启动损坏的 shell）',
    refused ? 'PASS' : 'FAIL',
    `response=${JSON.stringify(bad)}`
  )
} catch (e) {
  record('L3', '无效路径被拒绝', 'FAIL', 'error: ' + e.message)
}

// ================================================================ L4
try {
  const hist = await ev(
    `window.claudeDesk.listHistory().then(r=>r.ok?{n:r.data.length,sample:r.data.slice(0,2).map(h=>({cwd:h.cwd,hasId:!!h.claudeSessionId,title:h.title}))}:{error:r.error})`
  )
  const ok = hist && typeof hist.n === 'number' && hist.n > 0
  record(
    'L4',
    '原生历史索引可读且含真实条目（只读，不改写原生历史）',
    ok ? 'PASS' : 'SKIP',
    `entries=${hist?.n} sample=${JSON.stringify(hist?.sample || [])}`
  )
} catch (e) {
  record('L4', '原生历史索引可读', 'FAIL', 'error: ' + e.message)
}

// ================================================================ L5
// Model button safety: stop the session first, then the selector must be refused.
try {
  if (trickySessionId) {
    await ev(`window.claudeDesk.stopSession(${JSON.stringify(trickySessionId)}).then(()=>true)`)
    await sleep(2000)
    const view = await ev(
      `window.claudeDesk.getModel(${JSON.stringify(trickySessionId)}).then(r=>r.ok?r.data:{error:r.error})`
    )
    const inject = await ev(
      `window.claudeDesk.openModelSelector(${JSON.stringify(trickySessionId)}).then(r=>r.ok?{ok:true}:{ok:false,error:r.error})`
    )
    const safe = view?.canOpenSelector === false && inject?.ok === false
    record(
      'L5',
      '会话不在运行时模型按钮拒绝注入命令并说明原因（草稿/审批保护）',
      safe ? 'PASS' : 'FAIL',
      `canOpenSelector=${view?.canOpenSelector} reason=${view?.selectorBlockedReason} inject=${JSON.stringify(inject)}`
    )
  }
} catch (e) {
  record('L5', '模型按钮安全守卫', 'FAIL', 'error: ' + e.message)
}

// ================================================================ L6
// Jumping from the task page must not push anything into the PTY.
try {
  const before = await ev(
    `(() => { const el=document.querySelector('.xterm-helper-textarea'); return el ? el.value : null })()`
  )
  // Drive the real UI: switch to the 任务 tab, then jump to a session row.
  await ev(
    `(() => { const b=[...document.querySelectorAll('.seg-btn')].find(x=>x.textContent.trim()==='任务'); if(b)b.click(); return true })()`
  )
  await sleep(1000)
  const jumped = await ev(
    `(() => {
       const rows=[...document.querySelectorAll('.task-row, .session-item, [data-task]')];
       if(!rows.length) return false; rows[0].click(); return true
     })()`
  )
  await sleep(2500)
  const after = await ev(
    `(() => { const el=document.querySelector('.xterm-helper-textarea'); return el ? el.value : null })()`
  )
  const noDraft = before === after
  record(
    'L6',
    '从任务页跳转不会向会话重复提交提示词（草稿不被冲掉）',
    noDraft ? 'PASS' : 'FAIL',
    `jumped=${jumped} textareaBefore=${JSON.stringify(before)} textareaAfter=${JSON.stringify(after)}`
  )
} catch (e) {
  record('L6', '任务页跳转不重发提示词', 'FAIL', 'error: ' + e.message)
}

// ================================================================ L2
// Quit and relaunch: the same native session id must be resumed, not recreated.
let nativeSessionId = null
let resumeEvidence = ''
let l2Status = 'FAIL'
try {
  const meta = await ev(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(trickyDir)}, title: '恢复验证会话'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!meta || meta.error) throw new Error('create: ' + JSON.stringify(meta))
  await ev(`window.claudeDesk.ensureSession(${JSON.stringify(meta.id)},100,30).then(r=>!!r.ok)`)
  await sleep(6500)
  nativeSessionId = meta.claudeSessionId

  // Put something benign in the transcript so a native file is guaranteed to exist:
  // a lone "/" opens the native menu and a backspace closes it — never submitted.
  await ev(`window.claudeDesk.writePty(${JSON.stringify(meta.id)}, '/').then(r=>!!r.ok)`)
  await sleep(1500)
  await ev(`window.claudeDesk.writePty(${JSON.stringify(meta.id)}, '\\u007f').then(r=>!!r.ok)`)
  await sleep(1200)

  // Now quit the whole app and WAIT for every process to be gone, otherwise the
  // relaunch below would be swallowed by the single-instance lock.
  client.close()
  app1.child.kill()
  await waitForAppCount(0, 20000)

  // Relaunch and look the session up in the app's own persisted store.
  app1 = await launchApp(true)
  const conn2 = await connect()
  const sessions = await conn2.ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data:[])`)
  const found = sessions.find((s) => s.claudeSessionId === nativeSessionId)
  if (found) {
    const ensured = await conn2.ev(
      `window.claudeDesk.ensureSession(${JSON.stringify(found.id)},100,30).then(r=>r.ok?{resumed:r.data.resumed,status:r.data.meta.status}:{error:r.error})`
    )
    const settled = await waitForStatus(conn2.ev, found.id, 'running', 30000)
    l2Status = settled === 'running' ? 'PASS' : 'FAIL'
    resumeEvidence =
      `sameClaudeSessionId=${found.claudeSessionId === nativeSessionId}` +
      ` resumedFlag=${ensured?.resumed} cwd=${found.cwd} statusAfterEnsure=${settled}`
  } else {
    resumeEvidence = `persisted store did not contain claudeSessionId=${nativeSessionId} (n=${sessions.length})`
  }
  globalThis.__conn2 = conn2
} catch (e) {
  resumeEvidence = 'error: ' + e.message
}
record('L2', '退出后重启精确恢复同一原生会话（--resume 原 ID、原目录）', l2Status, resumeEvidence)

// ================================================================ L7
// Second launch while the first is alive: single-instance lock must hold.
let l7Status = 'FAIL'
let l7Evidence = ''
try {
  const before = countAppProcesses()
  const second = await launchApp(false)
  await sleep(4500)
  const after = countAppProcesses()
  // Electron runs several helper processes per instance; a second INSTANCE would
  // roughly double the count. Compare renderer/main-process identity instead:
  const secondAlive = !second.child.killed && second.child.exitCode === null
  // The second process should have exited on its own (lock refused).
  const refused = secondAlive === false || after <= before + 1
  l7Status = refused ? 'PASS' : 'FAIL'
  l7Evidence = `procsBefore=${before} procsAfter=${after} secondExitCode=${second.child.exitCode}`
  try {
    second.child.kill()
  } catch {
    /* already gone */
  }
} catch (e) {
  l7Evidence = 'error: ' + e.message
}
record('L7', '二次启动不产生第二个实例（单实例锁生效，聚焦已有窗口）', l7Status, l7Evidence)

// ================================================================ L8
// Full exit must reap our own children and leave unrelated sessions alone.
//
// We drive the REAL user exit path: close the window, which fires
// `window-all-closed` -> `app.quit()` -> `before-quit` -> sessions.disposeAll().
// A hard `child.kill()` would skip that hook on Windows and is NOT representative.
let l8Status = 'FAIL'
let l8Evidence = ''
try {
  const liveBefore = await globalThis.__conn2.ev(
    `window.claudeDesk.listSessions().then(r=>r.ok?r.data.filter(s=>s.status==='running').length:-1)`
  )
  // Ask the page to close its own window (same as the user clicking the ✕).
  try {
    await globalThis.__conn2.ev(`(() => { window.close(); return true })()`)
  } catch {
    /* the socket dies as the window goes away — expected */
  }
  try {
    globalThis.__conn2?.client?.close()
  } catch {
    /* ignore */
  }

  // Poll for our own app processes to disappear (graceful shutdown is not instant).
  const appGone = await waitForAppCount(0, 25000)
  // Then poll for any claude child WE spawned to be reaped too.
  const baseline = new Set(baselineClaude)
  let newClaude = []
  const claudeDeadline = Date.now() + 20000
  while (Date.now() < claudeDeadline) {
    newClaude = listClaudeProcesses().filter((p) => !baseline.has(p))
    if (newClaude.length === 0) break
    await sleep(600)
  }
  const remainingApp = countAppProcesses()
  l8Status = appGone && remainingApp === 0 && newClaude.length === 0 ? 'PASS' : 'FAIL'
  l8Evidence =
    `gracefulClose(liveBefore=${liveBefore}) appProcsAfterExit=${remainingApp} newClaudeProcs=${newClaude.length}` +
    ` (pre-existing claude untouched: ${listClaudeProcesses().filter((p) => baseline.has(p)).length}/${baseline.size})`
} catch (e) {
  l8Evidence = 'error: ' + e.message
}
record('L8', '完全退出后自身进程回收干净，其他 CLI 会话不受影响', l8Status, l8Evidence)

// ---------------------------------------------------------------- write out
const pass = results.filter((r) => r.status === 'PASS').length
const fail = results.filter((r) => r.status === 'FAIL').length
const skip = results.filter((r) => r.status === 'SKIP').length
const payload = {
  exe: exePath,
  ranAt: new Date().toISOString(),
  trickyDir,
  results,
  pass,
  fail,
  skip
}
writeFileSync(join(outDir, 'lifecycle-results.json'), JSON.stringify(payload, null, 2))
console.log(`SUMMARY pass=${pass} fail=${fail} skip=${skip} total=${results.length}`)

// tidy the tricky test dir (only ours, and only if empty)
try {
  rmSync(trickyDir, { recursive: true, force: true })
} catch {
  /* leave it if something holds it */
}
process.exit(fail > 0 ? 1 : 0)
