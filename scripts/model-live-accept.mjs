/**
 * Model live-readback acceptance (closes the "模型实时回流未实现" limitation).
 *
 * What is being proven
 * --------------------
 * The right-hand model control used to show only the CONFIGURED model
 * (`~/.claude/settings.json` env.ANTHROPIC_MODEL). It could not reflect a model the
 * user picked inside the native `/model` selector. This suite proves the control now
 * shows the model the session's newest turn ACTUALLY used, read from the CLI's own
 * transcript — and that this is done without fabricating anything.
 *
 * Three independent parts:
 *   A. unit: the REAL `readTranscriptModel` (compiled from src/main/transcript.ts)
 *      is run against this machine's real transcripts. It must return a concrete
 *      model equal to the newest id the raw file itself carries.
 *   B. negative: a file with no concrete id and a missing file must both return null
 *      (the code must NOT invent a value).
 *   C. end-to-end: launch the packaged exe and require `getModel()` to report a
 *      non-null `liveModel`, a matching label, and a truthful sourceNote.
 *
 * Safety: part C starts a real session but never sends a prompt, so no model turn /
 * quota is consumed. Isolated profile; reaped on exit by scripts/lib/isolate.mjs.
 *
 * Usage:
 *   node scripts/model-live-accept.mjs <exePath> [--out dir] [--port n] [--isolate]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync, statSync, openSync, readSync, closeSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs, isoEnabled } from './lib/isolate.mjs'
import { loadRealTranscriptModule, realTranscripts } from './lib/model-live.mjs'

const exePath = resolve(process.argv[2] || 'dist/win-unpacked/ClaudeDesk.exe')
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9644

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

const results = []
const record = (id, item, status, evidence) => {
  results.push({ id, item, status, evidence: String(evidence).slice(0, 600) })
  console.log(`[${status}] ${id} ${item} — ${String(evidence).slice(0, 220)}`)
}

/** The newest concrete model id the RAW file carries (independent oracle). */
function rawNewestModel(file) {
  const size = statSync(file).size
  const start = Math.max(0, size - 256 * 1024)
  const buf = Buffer.alloc(size - start)
  const fd = openSync(file, 'r')
  try { readSync(fd, buf, 0, buf.length, start) } finally { closeSync(fd) }
  const lines = buf.toString('utf8').split('\n')
  if (start > 0) lines.shift()
  let last = null
  for (const line of lines) {
    if (!line.trim()) continue
    let o
    try { o = JSON.parse(line) } catch { continue }
    if (o.isSidechain === true) continue
    const req = typeof o.requestedModel === 'string' ? o.requestedModel.trim() : ''
    const echo = typeof o.message?.model === 'string' ? String(o.message.model).trim() : ''
    if (req || echo) last = req || echo
  }
  return last
}

// ---------------------------------------------------------------- A/B: unit tests
let transcriptMod = null
let cleanupMod = () => {}
try {
  const loaded = await loadRealTranscriptModule()
  transcriptMod = loaded.mod
  cleanupMod = loaded.cleanup
  record('L1', '从源码编译并导出真实 readTranscriptModel', 'PASS',
    `readTranscriptModel=${typeof transcriptMod.readTranscriptModel} projectSlug=${typeof transcriptMod.projectSlug}`)
} catch (e) {
  record('L1', '编译真实 transcript 模块', 'FAIL', e.message)
}

if (transcriptMod) {
  try {
    const slug = transcriptMod.projectSlug('E:\\Desktop\\ClaudeDesk')
    record('L2', 'cwd -> 项目 slug 规则正确', slug === 'E--Desktop-ClaudeDesk' ? 'PASS' : 'FAIL',
      `E:\\Desktop\\ClaudeDesk -> ${slug}`)
  } catch (e) {
    record('L2', 'slug 规则', 'FAIL', e.message)
  }

  const files = realTranscripts(20)
  record('L3', '本机存在真实转录可供检验', files.length > 0 ? 'PASS' : 'NOT-VERIFIED',
    `found=${files.length} newest=${files[0]?.file || '—'}`)

  let matched = 0
  let checked = 0
  let sample = null
  for (const f of files.slice(0, 12)) {
    // Read the cwd the rows themselves record, so the lookup exercises the REAL
    // cwd->slug pair via transcriptPath, not just the tail reader.
    let cwd = null
    try {
      const head = readFileSync(f.file, 'utf8').split('\n').slice(0, 40)
      for (const line of head) {
        if (!line.trim()) continue
        try {
          const o = JSON.parse(line)
          if (typeof o.cwd === 'string' && o.cwd) { cwd = o.cwd; break }
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    if (!cwd) continue

    const rawModel = rawNewestModel(f.file)
    checked++
    let got = null
    try {
      got = await transcriptMod.readTranscriptModel(cwd, f.claudeSessionId)
    } catch (e) {
      record(`A${checked}`, 'readTranscriptModel 抛出异常', 'FAIL', e.message)
      continue
    }
    if (rawModel && got?.model === rawModel) {
      matched++
      if (!sample) sample = { cwd, id: f.claudeSessionId, model: got.model }
    } else if (!rawModel && got === null) {
      matched++
    } else {
      record(`A${checked}`, '与原始文件尾部不一致', 'FAIL',
        `raw=${rawModel} got=${got?.model} cwd=${cwd}`)
    }
  }
  record('L4', '真实函数返回与原始文件尾部完全一致（未伪造）',
    checked > 0 && matched === checked ? 'PASS' : checked > 0 ? 'FAIL' : 'NOT-VERIFIED',
    `checked=${checked} matched=${matched} sample=${JSON.stringify(sample)}`)

  try {
    const dir = mkdtempSync(join(tmpdir(), 'cd-live-neg-'))
    writeFileSync(join(dir, 'empty.jsonl'),
      JSON.stringify({ type: 'user', cwd: dir, message: { role: 'user', content: 'hi' } }) + '\n', 'utf8')
    const r = await transcriptMod.readTranscriptModel(dir, 'empty')
    record('L5', '转录无具体模型标识时如实返回 null（不伪造）',
      r === null ? 'PASS' : 'FAIL', `result=${JSON.stringify(r)}`)
    const missing = await transcriptMod.readTranscriptModel(join(dir, 'nope'), 'does-not-exist-xyz')
    record('L6', '转录文件不存在时如实返回 null', missing === null ? 'PASS' : 'FAIL',
      `result=${JSON.stringify(missing)}`)
    rmSync(dir, { recursive: true, force: true })
  } catch (e) {
    record('L5', '负例：无标识', 'FAIL', e.message)
  }
}

// -------------------------------------------------- C: end-to-end on packaged exe
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const spawnArgs = [`--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...isoArgs()]
const child = spawn(exePath, spawnArgs, {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true
})
let appLog = ''
child.stdout.on('data', (d) => (appLog += d.toString()))
child.stderr.on('data', (d) => (appLog += d.toString()))

async function waitForTarget(timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await res.json()
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch { /* retry */ }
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
          const p = new Promise((res, rej) => {
            pending.set(id, { res, rej })
            ws.send(JSON.stringify({ id, method, params }))
          })
          return p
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

function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))])
}

let client = null
try {
  const page = await waitForTarget()
  client = await makeClient(page.webSocketDebuggerUrl)
  await client.send('Runtime.enable')
  await client.send('Page.enable')
  await sleep(3200)

  const evalAsync = async (expr) => {
    const r = await withTimeout(
      client.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 45000 }),
      55000, 'evalAsync timeout: ' + String(expr).slice(0, 80)
    )
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval threw')
    return r.result.value
  }

  const cwd = resolve('.')

  // ---- C1: a restored session WITH real history must report a concrete liveModel.
  // This is the actual scenario the feature exists for: reading back which model a
  // session really used, without relying on the (stale) configured value.
  const history = await evalAsync(`window.claudeDesk.listHistory().then(r=>r.ok?r.data:{error:r.error})`)
  if (!Array.isArray(history) || history.length === 0) {
    record('L7', '本机存在可恢复的历史会话', 'NOT-VERIFIED', 'listHistory 为空')
  } else {
    const pick = history.find((h) => typeof h.cwd === 'string' && h.cwd) || history[0]
    const restored = await evalAsync(
      `window.claudeDesk.restoreSession({claudeSessionId:${JSON.stringify(pick.claudeSessionId)},cwd:${JSON.stringify(pick.cwd)},title:'模型回读验收(历史)'}).then(r=>r.ok?r.data:{error:r.error})`
    )
    if (!restored || restored.error) throw new Error('restoreSession: ' + JSON.stringify(restored))
    await sleep(1200)
    const view = await evalAsync(
      `window.claudeDesk.getModel(${JSON.stringify(restored.id)}).then(r=>r.ok?r.data:{error:r.error})`
    )
    if (!view || view.error) throw new Error('getModel(history): ' + JSON.stringify(view))

    const concrete = typeof view.liveModel === 'string' && view.liveModel.length > 0 &&
      !['sonnet', 'haiku', 'opus'].includes(view.liveModel)
    record('L7', '有真实历史的会话回读到具体 liveModel（未伪造）', concrete ? 'PASS' : 'FAIL',
      `liveModel=${view.liveModel} at=${view.liveModelAt} modelName=${view.modelName} differs=${view.liveModelDiffers} src=${view.liveModelSource}`)
    record('L8', '展示标签优先采用真实 liveModel', view.modelName === view.liveModel ? 'PASS' : 'FAIL',
      `modelName=${view.modelName} liveModel=${view.liveModel}`)
    record('L9', '来源说明如实标注读自转录', /转录/.test(String(view.sourceNote)) ? 'PASS' : 'FAIL',
      String(view.sourceNote).slice(0, 160))
    record('L10', 'liveModelSource 指向真实转录文件',
      typeof view.liveModelSource === 'string' && /\.jsonl$/.test(view.liveModelSource) ? 'PASS' : 'FAIL',
      String(view.liveModelSource))
  }

  // ---- C2: a BRAND-NEW session (no completed turn yet) must NOT fabricate a value.
  // liveModel must be null and the view must fall back honestly to the configured
  // model — proving the control never invents an "actual" model out of thin air.
  const meta = await evalAsync(
    `window.claudeDesk.createSession({cwd:${JSON.stringify(cwd)},title:'模型回读验收(新)'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!meta || meta.error) throw new Error('createSession: ' + JSON.stringify(meta))
  await evalAsync(`window.claudeDesk.ensureSession(${JSON.stringify(meta.id)},100,30).then(r=>r.ok?true:{error:r.error})`)
  await sleep(9000) // let the CLI start; it will NOT have answered a turn yet
  const fresh = await evalAsync(
    `window.claudeDesk.getModel(${JSON.stringify(meta.id)}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!fresh || fresh.error) throw new Error('getModel(fresh): ' + JSON.stringify(fresh))
  record('L11', '无已完成回合的新会话如实返回 liveModel=null（不伪造）',
    fresh.liveModel === null ? 'PASS' : 'FAIL',
    `liveModel=${JSON.stringify(fresh.liveModel)} modelName=${fresh.modelName} verified=${fresh.verified}`)
  record('L12', '新会话缺失 live 值时回落到配置模型且仍诚实',
    (fresh.liveModel === null && typeof fresh.modelName === 'string' && fresh.modelName.length > 0)
      ? 'PASS' : 'FAIL',
    `modelName=${fresh.modelName} note=${String(fresh.sourceNote).slice(0, 120)}`)
} catch (e) {
  record('L7', '端到端模型回读', 'FAIL', e.message.slice(0, 300))
} finally {
  try { if (client) client.close() } catch { /* ignore */ }
  try { child.kill() } catch { /* ignore */ }
}

cleanupMod()

mkdirSync(outDir, { recursive: true })
const pass = results.filter((r) => r.status === 'PASS').length
const fail = results.filter((r) => r.status === 'FAIL').length
const notVerified = results.filter((r) => r.status === 'NOT-VERIFIED').length
const outFile = join(outDir, 'model-live-results.json')
writeFileSync(outFile, JSON.stringify({
  suite: 'model-live-accept',
  exe: exePath,
  isolated: isoEnabled(),
  at: new Date().toISOString(),
  pass, fail, notVerified,
  results
}, null, 2), 'utf8')
console.log(`\nmodel-live-accept: ${pass} PASS / ${fail} FAIL / ${notVerified} NOT-VERIFIED`)
console.log('results ->', outFile)
process.exit(fail > 0 ? 1 : 0)
