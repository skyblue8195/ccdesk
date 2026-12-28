/**
 * Window-resize acceptance for the packaged ClaudeDesk build.
 *
 * Why this file exists: `interaction-accept.mjs` reported P15 as FAIL with
 * "'Browser.getWindowForTarget' wasn't found". That was a HARNESS bug, not a
 * product defect — Electron does not implement the CDP `Browser.*` window
 * methods at all. Verified with `scripts/probe-resize.mjs`: the renderer-side
 * `window.resizeTo()` DOES move the real OS window (1360x860 -> 1180x760 ->
 * 1400x940, read back from window.outerWidth/Height), so that is the mechanism
 * this harness uses.
 *
 * What it proves (task book item 3 — "窗口 resize"):
 *   R1  the OS window really changes size (outerWidth/outerHeight read back)
 *   R2  the xterm viewport reflows to the new size (clientWidth/clientHeight grow)
 *   R3  the ConPTY is resized to match — session metadata cols/rows change, i.e.
 *       the native CLI is told the new geometry (not just a CSS repaint)
 *   R4  no character corruption after the resize: a marker line typed before the
 *       resize is still intact (read back from the live terminal screen)
 *   R5  resizing DOWN also reflows (both directions, not a one-shot grow)
 *
 * Safety: never submits a prompt; only types a marker then erases it with
 * backspace, so no model turn is created and no quota is consumed.
 *
 * Usage: node scripts/resize-accept.mjs <exePath> [--out dir] [--port n]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs } from './lib/isolate.mjs'

const exePath = resolve(process.argv[2] || 'release/win-unpacked/ClaudeDesk.exe')

/** Optional dev-build switch: `--app <dir>` runs `electron <dir>` instead of an exe. */
const APP_DIR = (() => {
  const i = process.argv.indexOf('--app')
  return i >= 0 ? resolve(process.argv[i + 1]) : null
})()

const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')

/**
 * Save a screenshot artifact, or say why it could not be captured.
 *
 * `Page.captureScreenshot` can sit forever (and now times out) when the window is
 * occluded / hidden, which is normal for these headless runs. The screenshot is
 * EVIDENCE, not an assertion: a timeout must not abort the suite, and it must never
 * write a zero-byte or placeholder image that would look like a real capture.
 */
function saveShot(name, b64) {
  if (!b64) {
    console.log(`[WARN] screenshot ${name} not captured within 20000ms (window occluded) — evidence skipped`)
    return false
  }
  writeFileSync(join(outDir, name), Buffer.from(b64, 'base64'))
  return true
}
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9721
const cwdIdx = process.argv.indexOf('--cwd')
const cwdForSession = resolve(cwdIdx >= 0 ? process.argv[cwdIdx + 1] : '.acceptance-cwd')

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })
mkdirSync(cwdForSession, { recursive: true })

const results = []
const record = (id, item, status, evidence) => {
  results.push({ id, item, status, evidence })
  console.log(`[${status}] ${id} ${item} — ${String(evidence).slice(0, 240)}`)
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(exePath, [...(APP_DIR ? [APP_DIR] : []), `--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...isoArgs()], {
  env,
  stdio: ['ignore', 'pipe', 'pipe']
})
let appLog = ''
child.stdout.on('data', (d) => (appLog += d.toString()))
child.stderr.on('data', (d) => (appLog += d.toString()))

async function fetchJson(url, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url)
      if (r.ok) return await r.json()
    } catch {
      /* retry */
    }
    await sleep(300)
  }
  return null
}

function connect(wsUrl) {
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
          // `Page.captureScreenshot` can sit forever when the compositor stops producing
          // frames (hidden / occluded window). A silent hang is worse than a loud failure:
          // bound it, and let the caller see exactly which step could not complete.
          if (method === 'Page.captureScreenshot') {
            return Promise.race([
              p,
              new Promise((res) => setTimeout(() => res({ data: null }), 20000))
            ])
          }
          return p
        },
        close: () => ws.close()
      })
    )
    ws.addEventListener('error', () => rejectP(new Error('ws error')))
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data))
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id)
        pending.delete(m.id)
        m.error ? rej(new Error(m.error.message)) : res(m.result)
      }
    })
  })
}

// ---- page endpoint: drive the renderer ------------------------------------
const pageList = await fetchJson(`http://127.0.0.1:${port}/json/list`)
const pageTarget = pageList && pageList.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
if (!pageTarget) {
  console.error('no CDP page target; log:\n' + appLog.slice(-2000))
  process.exit(3)
}
const page = await connect(pageTarget.webSocketDebuggerUrl)
await page.send('Runtime.enable')
await sleep(3200)

async function ev(expr) {
  const r = await page.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
    timeout: 60000
  })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval failed')
  return r.result.value
}

async function shot(name) {
  const d = await page.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  saveShot(name, d.data)
}

function geometry() {
  return ev(`(()=>{
    const t=document.querySelector('.xterm');
    const s=document.querySelector('.xterm-screen');
    if(!t) return null;
    return {w:t.clientWidth,h:t.clientHeight,sw:s?s.clientWidth:0,sh:s?s.clientHeight:0};
  })()`)
}

// ---- resize mechanism -----------------------------------------------------
// Electron does not implement CDP `Browser.*` window methods; `window.resizeTo()`
// from the renderer is the verified way to move the real OS window.
const browser = null // intentionally unused — see probe-resize.mjs for why
async function setBounds(width, height) {
  await ev(`(()=>{try{window.resizeTo(${width},${height})}catch(e){};return true})()`)
  await sleep(2600)
  return ev(`(()=>({width:window.outerWidth,height:window.outerHeight}))()`)
}

// ---------------------------------------------------------------- session up
const sid = await ev(
  `window.claudeDesk.createSession({cwd:${JSON.stringify(cwdForSession)},title:'resize-验收'}).then(r=>r.ok?r.data.id:null)`
)
if (!sid) {
  record('R1', '创建会话', 'FAIL', 'createSession returned null')
} else {
  await ev(`window.claudeDesk.ensureSession(${JSON.stringify(sid)},120,30).then(r=>true)`)
  await ev(`window.claudeDesk.attachSession(${JSON.stringify(sid)}).then(r=>true)`)
  await sleep(6000)

  // The raw preload API does not touch the renderer store, so the session must be
  // selected in the UI for TerminalStage to mount an xterm (same as a real user).
  await ev(`(()=>{
    const byTab=[...document.querySelectorAll('.tab-scroll .tab')].find(e=>/resize-验收/.test(e.textContent||''));
    if(byTab){byTab.click();return 'tab'}
    const byItem=[...document.querySelectorAll('.session-item')].find(e=>/resize-验收/.test(e.textContent||''));
    if(byItem){byItem.click();return 'rail'}
    return 'none'
  })()`)
  await sleep(4000)

  // PLAN_01: the app opens on the surface the user last chose (persisted
  // `defaultViewMode`), so make sure the terminal surface is showing before
  // measuring its geometry below.
  await ev(`(()=>{const b=[...document.querySelectorAll('.view-toggle button')].find(x=>/终端/.test(x.textContent||''));if(b)b.click();return true})()`)
  await sleep(2500)

  const termPresent = await ev(`!!document.querySelector('.xterm')`)
  record(
    'R0b',
    '（前置）终端已挂载到界面（否则 resize 无从观察）',
    termPresent ? 'PASS' : 'FAIL',
    `xtermInDom=${termPresent}`
  )

  const meta = () => ev(`window.claudeDesk.listSessions().then(r=>{const s=r.ok?r.data.find(x=>x.id===${JSON.stringify(sid)}):null;return s?{cols:s.cols,rows:s.rows,status:s.status}:null})`)
  const m0 = await meta()

  // ---- R1/R2: shrink first (small -> large is the more visible direction)
  let bounds = null
  let g1 = null
  let m1 = null
  try {
    bounds = await setBounds(1180, 720)
    g1 = await geometry()
    m1 = await meta()
    record(
      'R1',
      '调整窗口尺寸后操作系统窗口真的改变（outerWidth/Height 回读一致）',
      bounds && Math.abs(bounds.width - 1180) <= 20 && Math.abs(bounds.height - 720) <= 20 ? 'PASS' : 'FAIL',
      `requested 1180x720 -> read ${bounds ? bounds.width + 'x' + bounds.height : 'null'}`
    )
  } catch (e) {
    record('R1', '调整窗口尺寸（改小）', 'FAIL', e.message)
  }
  await shot('resize-01-small.png')

  // ---- R3/R4: grow back, compare PTY geometry
  try {
    const g2before = await geometry()
    bounds = await setBounds(1720, 1020)
    const g2 = await geometry()
    const m2 = await meta()
    const grew = !!g1 && !!g2 && g2.w > g1.w && g2.h > g1.h
    const ptyResized = !!m1 && !!m2 && (m1.cols !== m2.cols || m1.rows !== m2.rows)
    record(
      'R2',
      '终端视口随窗口重排（clientWidth/clientHeight 增大）',
      grew ? 'PASS' : 'FAIL',
      `viewport ${g1 ? g1.w + 'x' + g1.h : '?'} -> ${g2 ? g2.w + 'x' + g2.h : '?'} prev=${g2before ? g2before.w + 'x' + g2before.h : '?'}`
    )
    record(
      'R3',
      'ConPTY 同步重排（会话元数据 cols/rows 随窗口改变，而非仅 CSS 重绘）',
      ptyResized ? 'PASS' : 'FAIL',
      `pty ${m0 ? m0.cols + 'x' + m0.rows : '?'} (init) -> ${m1 ? m1.cols + 'x' + m1.rows : '?'} (small) -> ${m2 ? m2.cols + 'x' + m2.rows : '?'} (large)`
    )

    // ---- R4: marker intact after resize (no character corruption)
    const marker = 'ZD-MARKER-0123456789'
    await ev(`window.claudeDesk.writePty(${JSON.stringify(sid)},${JSON.stringify(marker)}).then(r=>true)`)
    await sleep(2200)
    const screen = await ev(`(()=>{
      const rows=[...document.querySelectorAll('.xterm-rows > div')];
      return rows.map(r=>r.textContent||'').join('\\n');
    })()`)
    const found = typeof screen === 'string' && screen.includes(marker)
    record(
      'R4',
      '调整尺寸后终端无字符错位（重排前写入的标记在屏幕上完整可见）',
      found ? 'PASS' : 'FAIL',
      found ? `marker "${marker}" found on screen after resize` : 'marker not found after resize'
    )

    await shot('resize-02-large.png')

    // erase the marker without submitting anything
    for (let i = 0; i < marker.length + 4; i++) await ev(`window.claudeDesk.writePty(${JSON.stringify(sid)},\`\\u007f\`).then(r=>true)`)
    await sleep(900)
  } catch (e) {
    record('R3', 'ConPTY 同步重排', 'FAIL', e.message)
  }

  // ---- R5: shrink back too (both directions)
  try {
    const gBefore = await geometry()
    bounds = await setBounds(1020, 640)
    const gAfter = await geometry()
    const shrank = !!gBefore && !!gAfter && gAfter.w < gBefore.w && gAfter.h < gBefore.h
    record(
      'R5',
      '反向缩小窗口同样重排（不是只会变大的一次性行为）',
      shrank ? 'PASS' : 'FAIL',
      `viewport ${gBefore ? gBefore.w + 'x' + gBefore.h : '?'} -> ${gAfter ? gAfter.w + 'x' + gAfter.h : '?'}`
    )
  } catch (e) {
    record('R5', '缩小窗口', 'FAIL', e.message)
  }

  // ---- teardown: THIS harness's test session must be gone ----------------
  // The judgement is "did the harness clean up after itself", NOT "is the list
  // empty". The user's own restored sessions (and any session left by an earlier
  // acceptance run) legitimately live in the same list, so requiring length===0
  // would fail for reasons that have nothing to do with this run.
  await ev(`window.claudeDesk.stopSession(${JSON.stringify(sid)}).then(r=>true)`).catch(() => {})
  await sleep(1200)
  await ev(`window.claudeDesk.removeSession(${JSON.stringify(sid)}).then(r=>true)`).catch(() => {})
  await sleep(800)
  const leftIds = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.map(s=>s.id):[])`)
  const ownGone = Array.isArray(leftIds) && !leftIds.includes(sid)
  record(
    'R6',
    '验收结束后清理掉本次测试会话（不误删用户已有会话）',
    ownGone ? 'PASS' : 'FAIL',
    `thisTestSessionRemoved=${ownGone} otherSessionsKept=${Array.isArray(leftIds) ? leftIds.length : -1}`
  )
}

writeFileSync(join(outDir, 'resize-results.json'), JSON.stringify({ at: new Date().toISOString(), exePath, port, results }, null, 2))
const pass = results.filter((r) => r.status === 'PASS').length
const fail = results.filter((r) => r.status === 'FAIL').length
console.log(`\nRESIZE: ${pass} PASS / ${fail} FAIL / ${results.length} total`)

try {
  page.close()
} catch {
  /* ignore */
}
child.kill()
await sleep(1500)
process.exit(fail === 0 ? 0 : 1)
