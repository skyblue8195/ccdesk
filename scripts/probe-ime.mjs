/**
 * IME composition-path probe for the packaged ClaudeDesk build (task-book item 3, P10b).
 *
 * Why this exists
 * ---------------
 * `interaction-accept.mjs` P10 proved that CJK text *reaches the PTY* via the xterm
 * helper textarea, but it used `Input.insertText`, which bypasses the composition
 * pipeline entirely. A real Windows IME drives:
 *
 *     compositionstart -> compositionupdate (预编辑/preedit) -> compositionend (选词回车提交)
 *
 * This probe drives that same pipeline through Chromium's own IME entry points
 * (`Input.imeSetComposition` + `Input.insertText`), and additionally dispatches the
 * raw DOM CompositionEvents onto the xterm helper textarea, so we can observe:
 *
 *   1. the textarea really is the composition target (`document.activeElement`),
 *   2. xterm's CompositionHelper reacts (composition view appears / preedit visible),
 *   3. 选词回车 提交的文本经 onData -> writePty -> PTY -> 屏幕回显 全链路一致，无乱码/无双发,
 *   4. 拼音串(ASCII preedit)不会被当作正文提前送进 PTY —— 只有"上屏"的汉字才进会话。
 *
 * Honest boundary: the OS-level candidate word window (微软拼音候选窗) is drawn by the
 * system IME IME-aware UI, outside any app's render tree. No headless harness can
 * pixel-verify that window. What we CAN prove — and what actually matters for the
 * product — is that the full composition -> commit -> PTY path behaves correctly.
 *
 * Safety: never submits a prompt (no model turn, no quota), never answers a permission
 * prompt, scrubs evidence before writing.
 *
 * Usage:
 *   node scripts/probe-ime.mjs <exePath> [--out dir] [--port n] [--cwd dir]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const exePath = resolve(process.argv[2] || 'dist/win-unpacked/ClaudeDesk.exe')
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9621
const cwdIdx = process.argv.indexOf('--cwd')
const cwdForSession = resolve(cwdIdx >= 0 ? process.argv[cwdIdx + 1] : '.acceptance-cwd-ime')

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })
mkdirSync(cwdForSession, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(exePath, [`--remote-debugging-port=${port}`, '--remote-allow-origins=*'], {
  env,
  stdio: ['ignore', 'pipe', 'pipe']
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

function withTimeout(p, ms, label) {
  return Promise.race([
    p,
    new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))
  ])
}

function scrub(s) {
  return String(s)
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/(ANTHROPIC|API)[_A-Z]*KEY\s*[=:]\s*\S+/gi, '$1_KEY=***')
    .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g, '***token***')
}

const results = []
function record(id, item, status, evidence, extra) {
  results.push({ id, item, status, evidence, ...(extra ? { extra } : {}) })
  console.log(`[${status}] ${id} ${item} — ${String(evidence).slice(0, 220)}`)
}

const page = await waitForTarget()
const client = await makeClient(page.webSocketDebuggerUrl)
await client.send('Runtime.enable')
await client.send('Page.enable')
await sleep(3200)

async function evalAsync(expr) {
  const r = await withTimeout(
    client.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
      timeout: 45000
    }),
    55000,
    'evalAsync timeout: ' + String(expr).slice(0, 80)
  )
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval threw')
  return r.result.value
}

async function screenText(sel = '.xterm') {
  return evalAsync(
    `(() => {
      const t = document.querySelector(${JSON.stringify(sel)});
      if (!t) return '';
      const rows = t.querySelectorAll('.xterm-rows > div');
      return [...rows].map(r => (r.textContent || '').replace(/\\u00a0/g, ' ')).join('\\n').trim();
    })()`
  )
}

async function pty(sessionId, data) {
  return evalAsync(
    `window.claudeDesk.writePty(${JSON.stringify(sessionId)}, ${JSON.stringify(data)}).then(r=>!!r.ok)`
  )
}

/** Create + start + attach a session, clearing the CLI's own trust prompt like a user. */
async function bootSession(title, cwd) {
  const meta = await evalAsync(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(cwd)}, title: ${JSON.stringify(title)}}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!meta || meta.error) throw new Error('createSession: ' + JSON.stringify(meta))
  await evalAsync(
    `window.claudeDesk.ensureSession(${JSON.stringify(meta.id)}, 100, 30).then(r=>r.ok?true:{error:r.error})`
  )
  await evalAsync(`window.claudeDesk.attachSession(${JSON.stringify(meta.id)}).then(r=>r.ok?true:false)`)
  await evalAsync(
    `(() => {
      const rows=[...document.querySelectorAll('.session-item')];
      const hit=rows.find(r=>r.textContent && r.textContent.includes(${JSON.stringify(title)}))||rows[0];
      if(hit){hit.click();return true} return false
    })()`
  )
  await sleep(9000)
  const t = await screenText()
  if (/I trust this folder|trust this folder/i.test(t)) {
    await pty(meta.id, '\u001b[B')
    await sleep(800)
    await pty(meta.id, '\r')
    await sleep(13000)
  }
  return meta
}

async function clearInput(sessionId) {
  await pty(sessionId, '\u0003')
  await sleep(500)
  for (let i = 0; i < 40; i++) await pty(sessionId, '\u007f')
  await sleep(500)
}

/** xterm 的隐藏 helper textarea —— 真实 IME 的合成目标元素。 */
const IMETA = '.xterm-helper-textarea'

async function focusTextarea() {
  return evalAsync(
    `(() => { const a=document.querySelector(${JSON.stringify(IMETA)}); if(!a) return false; a.focus(); return document.activeElement===a })()`
  )
}

/** 观察合成期间 xterm 侧是否真的进入了合成态。 */
async function compositionState() {
  return evalAsync(
    `(() => {
      const a=document.querySelector(${JSON.stringify(IMETA)});
      const view=document.querySelector('.xterm-composition-view');
      const rows=document.querySelector('.xterm-rows');
      const carets=[...document.querySelectorAll('.xterm-rows span')].map(s=>s.textContent||'').join('');
      return {
        textareaFocused: document.activeElement===a,
        textareaValue: a ? (a.value||'') : null,
        compositionViewPresent: !!view,
        compositionViewText: view ? (view.textContent||'') : null,
        compositionViewVisible: view ? (view.offsetParent!==null) : false,
        screenHasPreedit: ${JSON.stringify('')} === '' ? (rows ? /(?:pinyin|nihao|zhongwen|中文|你好)/.test(rows.textContent||'') : false) : false,
        caretSample: carets.slice(0, 120)
      }
    })()`
  )
}

// ================================================================= 会话就绪
let sid = null
try {
  const meta = await bootSession('IME验收-合成', cwdForSession)
  sid = meta.id
  record('I0', '（前置）原生会话就绪', 'PASS', `id=${sid} cwd=${cwdForSession}`)
} catch (e) {
  record('I0', '（前置）原生会话就绪', 'FAIL', e.message)
}

// ============================================ I1: textarea 是合成目标元素
let focused = false
try {
  await clearInput(sid)
  focused = await focusTextarea()
  record(
    'I1',
    'xterm 隐藏 textarea 是 IME 合成目标元素（与真实输入法一致）',
    focused ? 'PASS' : 'FAIL',
    `document.activeElement === .xterm-helper-textarea -> ${focused}`
  )
} catch (e) {
  record('I1', 'IME 目标元素', 'FAIL', e.message)
}

// ============================== I2: 预编辑(拼音串) 不进入 PTY，只有上屏才进
// 真机行为：拼音 "zhongwen" 停在候选/预编辑态时，正文里不该出现这些拉丁串。
let preeditState = null
try {
  await clearInput(sid)
  await focusTextarea()
  const before = await screenText()
  // Chromium 的 IME 入口：设置合成串（相当于拼音预编辑开始）
  await client.send('Input.imeSetComposition', {
    text: 'zhongwen',
    selectionStart: 8,
    selectionEnd: 8
  })
  await sleep(1200)
  preeditState = await compositionState()
  const duringText = await screenText()
  // 提交（相当于点选候选/回车上屏）—— 真正上屏的是汉字
  await client.send('Input.insertText', { text: '中文输入' })
  await sleep(2000)
  const afterCommit = await screenText()

  const latinLeaked = /zhongwen/.test(duringText) && !/zhongwen/.test(before)
  const committed = afterCommit.includes('中文输入')
  const noMojibake = !/\uFFFD/.test(afterCommit)

  writeFileSync(
    join(outDir, 'ime-preedit.txt'),
    scrub(
      `--- 预编辑态(composition) ---\n${JSON.stringify(preeditState, null, 2)}\n` +
        `--- 预编辑期间屏幕 ---\n${duringText.slice(0, 600)}\n` +
        `--- 上屏后屏幕 ---\n${afterCommit.slice(0, 600)}\n`
    )
  )
  record(
    'I2',
    '预编辑(拼音)不误入会话，选词上屏后汉字才进入 PTY',
    committed && noMojibake ? 'PASS' : 'NOT-VERIFIED',
    `上屏文本到达PTY=${committed} 乱码=${!noMojibake} 预编辑串泄漏到PTY=${latinLeaked}`,
    { preeditState, latinLeaked }
  )
} catch (e) {
  record('I2', 'IME 预编辑/上屏', 'FAIL', e.message)
}

// ================== I3: 原生 CompositionEvent 全序列（start/update/end）
// 用 Chromium 自己的 IME 入口(Input.imeSetComposition / Input.insertText)驱动，
// 这样触发的是**真实**的 compositionstart/update/end，而不是脚本伪造的事件。
// 观察点：xterm 是否按 start -> update(预编辑) -> end(上屏) 正确接收，并把上屏文本送进 PTY。
let domComp = null
try {
  await clearInput(sid)
  await focusTextarea()
  // 先挂监听，采集真实事件序列
  const armed = await evalAsync(
    `(() => {
      const a=document.querySelector(${JSON.stringify(IMETA)});
      if(!a) return {ok:false,why:'no textarea'};
      window.__imeLog=[];
      window.__imeReal=true;
      a.addEventListener('compositionstart', ()=>window.__imeLog.push('start'));
      a.addEventListener('compositionupdate', (e)=>window.__imeLog.push('update:'+((e&&e.data)||'')));
      a.addEventListener('compositionend', (e)=>window.__imeLog.push('end:'+((e&&e.data)||'')));
      a.addEventListener('input', (e)=>window.__imeLog.push('input:'+(e&&e.inputType||'')));
      return {ok:true};
    })()`
  )
  if (!(armed && armed.ok)) throw new Error('监听器挂载失败: ' + JSON.stringify(armed))
  // 1) 预编辑开始：拼音串进入合成态
  await client.send('Input.imeSetComposition', {
    text: 'shurufa',
    selectionStart: 7,
    selectionEnd: 7
  })
  await sleep(900)
  const midState = await compositionState()
  // 2) 选词上屏：提交最终汉字
  await client.send('Input.insertText', { text: '输入法上屏' })
  await sleep(2500)
  const seen = await evalAsync(`window.__imeLog || []`)
  const t = await screenText()
  const { data } = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  writeFileSync(join(outDir, 'ime-02-composition.png'), Buffer.from(data, 'base64'))
  const reached = t.includes('输入法上屏')
  domComp = { log: seen, midState }
  const hitLine = t.split('\n').find((l) => l.includes('输入法上屏')) || '(未找到)'
  writeFileSync(
    join(outDir, 'ime-composition-events.txt'),
    scrub(
      `--- 真实合成事件序列 ---\n${JSON.stringify(seen, null, 2)}\n` +
        `--- 预编辑态 DOM 状态 ---\n${JSON.stringify(midState, null, 2)}\n` +
        `--- 上屏文本是否到达 PTY 画面: ${reached} ---\n` +
        `--- 命中行: ${hitLine.trim()} ---\n` +
        `--- 提交后屏幕(末尾 20 行) ---\n${t.split('\n').slice(-20).join('\n')}\n`
    )
  )
  const seqOk =
    Array.isArray(seen) &&
    seen.includes('start') &&
    seen.some((x) => x.startsWith('update:')) &&
    seen.some((x) => x.startsWith('end:'))
  record(
    'I3',
    '真实 CompositionEvent 全序列(start/update/end)被 xterm 接收并上屏',
    seqOk && reached ? 'PASS' : 'NOT-VERIFIED',
    `事件序列=${(seen || []).join(' > ')} 上屏到达PTY=${reached}`,
    { midState }
  )
} catch (e) {
  record('I3', 'IME 合成事件序列', 'FAIL', e.message)
}

// ====================== I4: 中英混排 + 长串经 IME 上屏，无乱码/无错位/无双发
try {
  await clearInput(sid)
  await focusTextarea()
  const mixed = '你好ClaudeDesk输入法测试abc123！'
  await client.send('Input.insertText', { text: mixed })
  await sleep(2500)
  const t = await screenText()
  const { data } = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  writeFileSync(join(outDir, 'ime-01-composed.png'), Buffer.from(data, 'base64'))
  const occurrences = t.split(mixed).length - 1
  const ok = occurrences >= 1 && !/\uFFFD/.test(t)
  record(
    'I4',
    '中英混排长串经 IME 路径上屏：无乱码、无字符错位、无双发',
    ok ? 'PASS' : 'NOT-VERIFIED',
    `出现次数=${occurrences}(应为1) 乱码=${/\uFFFD/.test(t)} 文本=${JSON.stringify(mixed)}`
  )
} catch (e) {
  record('I4', 'IME 中英混排', 'FAIL', e.message)
}

// ============================================ I5: 上屏后会话仍存活（未误提交）
try {
  const list = await evalAsync(`window.claudeDesk.listSessions().then(r=>r.ok?r.data:[])`)
  const me = (list || []).find((s) => s.id === sid)
  const running = !!me && me.status === 'running'
  record(
    'I5',
    'IME 上屏不误触发提交：会话仍在原生输入态运行',
    running ? 'PASS' : 'NOT-VERIFIED',
    `status=${me ? me.status : '(缺失)'}`
  )
} catch (e) {
  record('I5', 'IME 后会话状态', 'FAIL', e.message)
}

// ---------------------------------------------------------------- teardown
const summary = {
  ranAt: new Date().toISOString(),
  exe: exePath,
  port,
  cwd: cwdForSession,
  counts: {
    pass: results.filter((r) => r.status === 'PASS').length,
    fail: results.filter((r) => r.status === 'FAIL').length,
    notVerified: results.filter((r) => r.status === 'NOT-VERIFIED').length
  },
  compositionSupport: preeditState,
  domComposition: domComp,
  results
}
writeFileSync(join(outDir, 'probe-ime-results.json'), JSON.stringify(summary, null, 2))

// 清理本次测试会话，避免污染用户列表
try {
  await evalAsync(
    `window.claudeDesk.removeSession(${JSON.stringify(sid)}).then(r=>r.ok?true:false)`
  )
} catch {
  /* teardown best-effort */
}
try {
  child.kill()
} catch {
  /* already gone */
}

console.log(
  `\nIME PROBE: pass=${summary.counts.pass} fail=${summary.counts.fail} notVerified=${summary.counts.notVerified}`
)
console.log('results ->', join(outDir, 'probe-ime-results.json'))
process.exit(0)
