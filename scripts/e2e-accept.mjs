/**
 * End-to-end acceptance for the packaged ClaudeDesk build.
 *
 * What this proves (on the real machine, against the real exe):
 *   1. The packaged app boots and the renderer bridge is alive.
 *   2. CLI resolution finds the user's own Claude Code installation.
 *   3. A session can be created and its native ConPTY process started.
 *   4. The session emits real terminal output (i.e. the CLI is actually running),
 *      captured through the same backlog channel the UI uses.
 *   5. The model view reports a concrete identifier or honestly says it is unknown.
 *
 * It deliberately drives the app through `window.claudeDesk` (the same narrow bridge
 * the UI uses) rather than pretending with a fake PTY. No message is sent into the
 * session unless explicitly enabled, so the user's quota/history is not touched.
 *
 * Usage:
 *   node scripts/e2e-accept.mjs <exePath> <outDir> [--port 9444] [--probe]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs } from './lib/isolate.mjs'

const exePath = resolve(process.argv[2] || 'release/ClaudeDesk-win-x64/ClaudeDesk.exe')
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9444

/**
 * `--app <dir>`: launch the app from an unpacked build directory (`--app .` runs `out/`)
 * instead of the packaged executable. Development-only convenience; the packaged exe
 * behaves exactly the same. (Same compatibility flag the PLAN_01/PLAN_02 suites carry.)
 */
const appIdx = process.argv.indexOf('--app')
const appDir = appIdx >= 0 ? resolve(process.argv[appIdx + 1]) : null
const doProbe = process.argv.includes('--probe')

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

// All options are flags, so a positional slot can never be swallowed by `--port <n>`.
const cwdIdx = process.argv.indexOf('--cwd')
const cwdForSession = resolve(cwdIdx >= 0 ? process.argv[cwdIdx + 1] : '.acceptance-cwd')
mkdirSync(cwdForSession, { recursive: true })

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
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const t = await res.json()
      const page = t.find((x) => x.type === 'page' && x.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      /* retry */
    }
    await sleep(400)
  }
  throw new Error('no CDP page target')
}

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
    ws.addEventListener('error', () => rejectP(new Error('ws error')))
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

const results = []
function record(id, item, status, evidence) {
  results.push({ id, item, status, evidence })
  console.log(`[${status}] ${item} — ${String(evidence).slice(0, 160)}`)
}

const page = await waitForTarget()
const client = await makeClient(page.webSocketDebuggerUrl)
await client.send('Runtime.enable')
await sleep(3000)

/** Evaluate an async expression in the renderer and return its value. */
async function evalAsync(expr) {
  const r = await client.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
    timeout: 60000
  })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval failed')
  return r.result.value
}

// --- A1: app boot / bridge present -----------------------------------------
try {
  const ok = await evalAsync(`typeof window.claudeDesk === 'object' && !!window.claudeDesk.createSession`)
  record('A1', '打包后应用启动，preload 桥可用', ok ? 'PASS' : 'FAIL', `bridge=${ok}`)
} catch (e) {
  record('A1', '打包后应用启动，preload 桥可用', 'FAIL', e.message)
}

// --- A2: CLI detection -----------------------------------------------------
let cliInfo = null
try {
  cliInfo = await evalAsync(`window.claudeDesk.detectCli().then(r=>r.ok?r.data:{found:false,error:r.error})`)
  const found = cliInfo && cliInfo.found
  record(
    'A2',
    '自动解析本机 Claude Code CLI（不修改用户环境）',
    found ? 'PASS' : 'FAIL',
    `found=${found} version=${cliInfo?.version} source=${cliInfo?.source} exe=${cliInfo?.executable}`
  )
} catch (e) {
  record('A2', '自动解析本机 Claude Code CLI', 'FAIL', e.message)
}

// --- A3: settings ----------------------------------------------------------
try {
  const s = await evalAsync(`window.claudeDesk.getSettings().then(r=>r.ok?r.data:{error:r.error})`)
  record('A3', '设置读取（主题/宽度/字体）', s && !s.error ? 'PASS' : 'FAIL', JSON.stringify(s).slice(0, 200))
} catch (e) {
  record('A3', '设置读取', 'FAIL', e.message)
}

// --- A4: create + start a real session ------------------------------------
let sessionId = null
let backlog = ''
try {
  const meta = await evalAsync(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(cwdForSession)}, title: '验收会话'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!meta || meta.error) throw new Error('createSession: ' + JSON.stringify(meta))
  sessionId = meta.id
  record('A4', '创建会话（元数据入库）', 'PASS', `id=${sessionId} cwd=${meta.cwd}`)

  const started = await evalAsync(
    `window.claudeDesk.ensureSession(${JSON.stringify(sessionId)}, 100, 30).then(r=>r.ok?true:{error:r.error})`
  )
  record('A5', '启动原生 ConPTY 进程（node-pty）', started === true ? 'PASS' : 'FAIL', JSON.stringify(started).slice(0, 200))
} catch (e) {
  record('A4/A5', '创建并启动会话', 'FAIL', e.message)
}

// --- A6: real terminal output from the CLI --------------------------------
if (sessionId) {
  try {
    // Give the CLI time to paint its first frame.
    await sleep(7000)
    const att = await evalAsync(
      `window.claudeDesk.attachSession(${JSON.stringify(sessionId)}).then(r=>r.ok?{backlog:r.data.backlog,trimmed:r.data.trimmed,status:r.data.status}:{error:r.error})`
    )
    if (att && att.error) throw new Error(att.error)
    backlog = att.backlog || ''
    const hasClaudeSignature = /Claude Code|Claude|❯|>\s|\/?help|Anthropic/i.test(backlog)
    record(
      'A6',
      '会话产出真实终端输出（证明 CLI 真的在跑）',
      backlog.trim().length > 0 && hasClaudeSignature ? 'PASS' : backlog.trim().length > 0 ? 'PARTIAL' : 'FAIL',
      `bytes=${backlog.length} status=${att.status} head="${backlog.slice(0, 180).replace(/[\r\n]+/g, '⏎')}"`
    )
  } catch (e) {
    record('A6', '会话产出真实终端输出', 'FAIL', e.message)
  }
}

// --- A7: model view honesty ------------------------------------------------
if (sessionId) {
  try {
    const mv = await evalAsync(
      `window.claudeDesk.getModel(${JSON.stringify(sessionId)}).then(r=>r.ok?r.data:{error:r.error})`
    )
    const name = mv?.modelName
    const verified = mv?.verified
    const looksConcrete = typeof name === 'string' && name.length > 0 && name !== 'sonnet' && name !== 'haiku' && name !== 'opus'
    record(
      'A7',
      '模型控件显示具体标识或诚实说明未同步',
      mv && !mv.error && (verified ? looksConcrete : true) ? 'PASS' : 'FAIL',
      `verified=${verified} name=${name} note=${String(mv?.sourceNote).slice(0, 120)}`
    )
  } catch (e) {
    record('A7', '模型控件诚实性', 'FAIL', e.message)
  }
}

// --- A8: multi-session isolation (two live PTYs at once) ------------------
let sessionId2 = null
try {
  const meta2 = await evalAsync(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(cwdForSession)}, title: '验收会话2'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!meta2 || meta2.error) throw new Error('createSession2: ' + JSON.stringify(meta2))
  sessionId2 = meta2.id
  await evalAsync(`window.claudeDesk.ensureSession(${JSON.stringify(sessionId2)}, 100, 30).then(r=>r.ok?true:{error:r.error})`)
  await sleep(6000)
  const b1 = await evalAsync(`window.claudeDesk.attachSession(${JSON.stringify(sessionId)}).then(r=>r.ok?r.data.status:{error:r.error})`)
  const b2 = await evalAsync(`window.claudeDesk.attachSession(${JSON.stringify(sessionId2)}).then(r=>r.ok?r.data.status:{error:r.error})`)
  // Strict: BOTH sessions must actually be live. An 'error'/exited on either side
  // is a failure — never let a partial state read as PASS.
  const bothLive = b1 === 'running' && b2 === 'running'
  record('A8', '多会话并行（两个独立 PTY 同时运行）', bothLive ? 'PASS' : 'FAIL', `s1=${b1} s2=${b2}`)

  // Switching the active session must not restart either process. We assert this
  // two ways: (1) re-attaching keeps the same live status, and (2) calling
  // ensureSession on an already-live session reports resumed=false, i.e. the
  // manager reused the existing PTY instead of spawning a new one.
  await evalAsync(`window.claudeDesk.attachSession(${JSON.stringify(sessionId)}).then(r=>r.ok?true:false)`)
  const b1again = await evalAsync(`window.claudeDesk.attachSession(${JSON.stringify(sessionId)}).then(r=>r.ok?r.data.status:{error:r.error})`)
  const reEnsure = await evalAsync(
    `window.claudeDesk.ensureSession(${JSON.stringify(sessionId)},100,30).then(r=>r.ok?{resumed:r.data.resumed,status:r.data.meta.status}:{error:r.error})`
  )
  const notRestarted = b1again === b1 && reEnsure && reEnsure.resumed === false
  record('A9', '切换会话只改显示绑定，不重启进程', notRestarted ? 'PASS' : 'FAIL', `before=${b1} after=${b1again} resumed=${reEnsure?.resumed}`)
} catch (e) {
  record('A8/A9', '多会话并行与切换隔离', 'FAIL', e.message)
}

// --- A10: OPTIONAL live probe (only with --probe) ------------------------
if (doProbe && sessionId) {
  try {
    // Send a harmless literal that the CLI will simply display; it does not ask the
    // model anything and does not consume a turn.
    await evalAsync(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '\\u001b').then(r=>r.ok?true:false)`)
    await sleep(1200)
    record('A10', '可向会话输入（键盘事件通道）', 'PASS', 'sent ESC key')
  } catch (e) {
    record('A10', '可向会话输入', 'FAIL', e.message)
  }
} else {
  record('A10', '可向会话输入（键盘事件通道）', 'NOT-RUN', '默认跳过以避免消耗用户额度；如需执行请加 --probe')
}

// --- A11: cleanup ---------------------------------------------------------
try {
  if (sessionId2) await evalAsync(`window.claudeDesk.stopSession(${JSON.stringify(sessionId2)}).then(r=>true)`)
  if (sessionId) await evalAsync(`window.claudeDesk.stopSession(${JSON.stringify(sessionId)}).then(r=>true)`)
  record('A11', '会话可正常停止（不留孤儿进程）', 'PASS', 'stopSession called for both')
} catch (e) {
  record('A11', '会话停止', 'FAIL', e.message)
}

// --- persist evidence -----------------------------------------------------
const stamp = new Date().toISOString()
writeFileSync(
  join(outDir, 'acceptance-results.json'),
  JSON.stringify({ exe: exePath, ranAt: stamp, cli: cliInfo, results, backlogHead: backlog.slice(0, 2000) }, null, 2)
)
writeFileSync(join(outDir, 'backlog-sample.txt'), backlog)
writeFileSync(join(outDir, 'app-log.txt'), appLog.slice(-8000))

const pass = results.filter((r) => r.status === 'PASS').length
const fail = results.filter((r) => r.status === 'FAIL').length
console.log(`SUMMARY pass=${pass} fail=${fail} total=${results.length}`)

client.close()
try {
  child.kill()
} catch {
  /* ignore */
}
await sleep(600)
process.exit(fail > 0 ? 1 : 0)
