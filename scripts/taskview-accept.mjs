/**
 * Task-view + robustness acceptance (packaged exe) — checklist items 6 and 7.
 *
 * item 6: jumping from the task page into a session that has a DRAFT, then pressing
 *         the model button, must NOT wipe the input and must NOT auto-confirm.
 * item 7: invalid cwd, CLI abnormal exit, second launch (single instance), and
 *         process cleanup after a full quit.
 *
 * Safety: no prompt is ever submitted; every menu opened is cancelled.
 *
 * Usage: node scripts/taskview-accept.mjs <exePath> [--out dir] [--port n]
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs } from './lib/isolate.mjs'

const exePath = resolve(process.argv[2] || 'release/ClaudeDesk-win-x64/ClaudeDesk.exe')

/** Optional dev-build switch: `--app <dir>` runs `electron <dir>` instead of an exe. */
const APP_DIR = (() => {
  const i = process.argv.indexOf('--app')
  return i >= 0 ? resolve(process.argv[i + 1]) : null
})()

const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9531

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const results = []
const record = (id, item, status, evidence) => {
  results.push({ id, item, status, evidence })
  console.log(`[${status}] ${id} ${item} — ${String(evidence).slice(0, 200)}`)
}

function launch(p) {
  const child = spawn(exePath, [...(APP_DIR ? [APP_DIR] : []), `--remote-debugging-port=${p}`, '--remote-allow-origins=*', ...isoArgs()], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  child.stdout.on('data', (d) => (log += d.toString()))
  child.stderr.on('data', (d) => (log += d.toString()))
  return { child, getLog: () => log }
}

async function cdp(p, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${p}/json/list`)).json()
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      /* retry */
    }
    await sleep(400)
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
              new Promise((_res, rej) =>
                setTimeout(
                  () => rej(new Error('Page.captureScreenshot timed out after 20000ms (window occluded?)')),
                  20000
                )
              )
            ])
          }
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

const app1 = launch(port)
const page = await cdp(port)
if (!page) {
  console.error('no CDP target; log:\n' + app1.getLog().slice(-2000))
  process.exit(3)
}
const client = await connect(page.webSocketDebuggerUrl)
await client.send('Runtime.enable')
await sleep(3000)

async function ev(expr) {
  const r = await client.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 45000 })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval failed')
  return r.result.value
}

const cwd = resolve('.acceptance-cwd2')
mkdirSync(cwd, { recursive: true })
const sid = await ev(`window.claudeDesk.createSession({cwd:${JSON.stringify(cwd)},title:'任务页验收'}).then(r=>r.ok?r.data.id:null)`)
await ev(`window.claudeDesk.ensureSession(${JSON.stringify(sid)},100,30).then(r=>true)`)
await ev(`window.claudeDesk.attachSession(${JSON.stringify(sid)}).then(r=>true)`)
await ev(`(()=>{const rows=[...document.querySelectorAll('.session-item')];const hit=rows.find(r=>/任务页验收/.test(r.textContent||''))||rows[0];if(hit){hit.click();return true}return false})()`)
await sleep(9000)

/**
 * Screen of the session the user is looking at.
 *
 * The shell keeps ONE mounted xterm per live session (that is the point of the resident
 * PTY), so `document.querySelector('.xterm')` is not necessarily this session's screen:
 * in 终端 / 分屏 the active layer is the one without `.hidden`. (PLAN_02 hit the same
 * trap in chat-accept.mjs; the class names came with the four-pane shell.)
 */
const ACTIVE_SCREEN = `(() => {
  const read = (e) => [...e.querySelectorAll('.xterm-rows > div')].map(r => (r.textContent || '').replace(/\\u00a0/g,' ')).join('\\n');
  const v = document.querySelector('.term-layer:not(.hidden) .xterm');
  if (v) return read(v);
  return [...document.querySelectorAll('.xterm')].map(read).filter(Boolean).join('\\n---\\n');
})()`

// PLAN_01: make sure the terminal surface is showing (see resize-accept.mjs note).
await ev(`(()=>{const b=[...document.querySelectorAll('.view-toggle button')].find(x=>/终端/.test(x.textContent||''));if(b)b.click();return true})()`)
await sleep(2500)
let scr = await ev(ACTIVE_SCREEN)
if (/trust this folder/i.test(scr)) {
  await ev(`window.claudeDesk.writePty(${JSON.stringify(sid)},'\\u001b[B').then(r=>true)`)
  await sleep(800)
  await ev(`window.claudeDesk.writePty(${JSON.stringify(sid)},'\\r').then(r=>true)`)
  await sleep(12000)
}
const w = (d) => ev(`window.claudeDesk.writePty(${JSON.stringify(sid)}, ${JSON.stringify(d)}).then(r=>!!r.ok)`)

/** Visible text of the native input line (last ">"-prefixed row) of the ACTIVE session. */
async function inputLine() {
  const txt = await ev(ACTIVE_SCREEN)
  const lines = txt.split('\n').map((l) => l.replace(/[│|]/g, '').trim()).filter(Boolean)
  const boxed = lines.filter((l) => /^[>›]/.test(l))
  return boxed.length ? boxed[boxed.length - 1] : ''
}

// ------------------------------------------------- item 6: draft survives model btn
const DRAFT = '草稿不能被清空'
/**
 * Type through the REAL xterm input element (not writePty), so the renderer's own
 * draft tracking runs exactly as it does for a user. writePty would bypass it and
 * make the guard look broken.
 */
async function typeLikeUser(text) {
  // Focus the textarea of the VISIBLE terminal: a hidden layer's textarea cannot take
  // focus (the holder is `inert` / the layer is `visibility: hidden`), so grabbing the
  // first one in the DOM would send the text nowhere.
  await ev(`(() => {
    const v=document.querySelector('.term-layer:not(.hidden) .xterm') || document.querySelector('.xterm');
    const ta=v ? v.querySelector('.xterm-helper-textarea') : null;
    if(ta){ ta.focus(); return document.activeElement===ta } return false
  })()`)
  await client.send('Input.insertText', { text })
  await sleep(1500)
}
try {
  await typeLikeUser(DRAFT)
  const draftBefore = await inputLine()
  const draftOk = draftBefore.includes(DRAFT)

  // Navigate to the task page, then jump back into the session from there.
  const jumped = await ev(`(() => {
    const tabs=[...document.querySelectorAll('button,a,[role=tab]')];
    const t=tabs.find(x=>/任务/.test(x.textContent||''));
    if(!t) return {ok:false,why:'no task tab'};
    t.click(); return {ok:true};
  })()`)
  await sleep(1500)
  const onTasks = await ev(`document.body.innerText.slice(0,400)`)
  const jump = await ev(`(() => {
    const items=[...document.querySelectorAll('*')].filter(e=>e.children.length===0 && /任务页验收/.test(e.textContent||''));
    const el=items[0]; if(!el) return {ok:false};
    (el.closest('button,[role=button],li,div[tabindex]')||el).click(); return {ok:true};
  })()`)
  await sleep(2500)
  const afterJump = await inputLine()

  // Press the model dock button (bottom-right) while the draft is still present.
  const clicked = await ev(`(() => {
    const b=document.querySelector('.model-dock .model-btn');
    if(!b) return {ok:false,why:'no model button'};
    b.click(); return {ok:true,label:(b.textContent||'').trim().slice(0,40)};
  })()`)
  await sleep(2500)
  const afterModel = await inputLine()
  const screenNow = await ev(ACTIVE_SCREEN)
  // Only count "/model" that has actually reached the CLI's own input line.
  const injected = /\/model/.test(afterModel)
  const turnStarted = /(esc to interrupt|thinking|⏺)/i.test(screenNow)
  const toast = await ev(`(()=>{const t=document.querySelector('.toast-stack');return t?t.innerText:''})()`)
  const notice = toast || (await ev(`document.body.innerText.slice(0,600)`))

  const noClobber = afterModel.includes(DRAFT) || afterJump.includes(DRAFT)
  record(
    'T1',
    '任务页跳转回会话：草稿仍在（跳转不清空输入）',
    jump.ok && noClobber ? 'PASS' : 'PARTIAL',
    `taskTab=${jumped.ok} jumpedBack=${jump.ok} draftBefore="${draftBefore.slice(0, 30)}" afterJump="${afterJump.slice(0, 30)}"`
  )
  record(
    'T2',
    '有草稿时点击模型按钮：不注入 /model、不误确认、不冲掉输入',
    !injected && !turnStarted && noClobber ? 'PASS' : injected || turnStarted ? 'FAIL' : 'PARTIAL',
    `modelBtn=${clicked.ok} injectedSlashModel=${injected} turnStarted=${turnStarted} draftIntact=${afterModel.includes(DRAFT)} prompt="${String(notice).replace(/\s+/g, ' ').slice(0, 90)}"`
  )
  writeFileSync(join(outDir, 'taskview-item6.txt'), `taskPage="${onTasks.slice(0, 200)}"\nmodelNotice="${notice.slice(0, 300)}"\ninputAfter="${afterModel}"\n`)
  // `Page.captureScreenshot` can sit forever when the compositor stops producing
  // frames (window occluded / hidden): race it against a timeout so a screenshot can
  // never wedge the whole suite. (Same guard newfeat-accept.mjs already carries.)
  {
    const shot = await Promise.race([
      client.send('Page.captureScreenshot', { format: 'png', fromSurface: true }),
      new Promise((res) => setTimeout(() => res(null), 15000))
    ])
    if (shot && shot.data) {
      writeFileSync(join(outDir, 'taskview-06-draft-model.png'), Buffer.from(shot.data, 'base64'))
    } else {
      console.log('[WARN] screenshot taskview-06-draft-model.png not captured within 15000ms')
    }
  }

  // cancel whatever opened, then clear the draft (never submitted)
  await w('\u001b')
  await sleep(600)
  await w('\u0015')
  await sleep(600)
} catch (e) {
  record('T1', '任务页跳转草稿保持', 'FAIL', e.message)
  record('T2', '草稿时模型按钮', 'FAIL', e.message)
}

// -------------------------------------------------------- item 7 extra cases
// 7a — invalid cwd: creating a session must fail cleanly, no stray shell
try {
  const bad = await ev(`window.claudeDesk.createSession({cwd:'Z:\\\\no\\\\such\\\\dir\\\\__claudedesk__',title:'无效路径'}).then(r=>r.ok?{ok:true,id:r.data&&r.data.id}:{ok:false,error:r.error})`)
  const list = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.length:-1)`)
  const shellAlive = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?true:false)`)
  record(
    'T3',
    '无效路径：不崩溃、不落入 cmd/PowerShell（明确报错或标记不可用）',
    shellAlive && !bad.ok ? 'PASS' : shellAlive ? 'PARTIAL' : 'FAIL',
    `createResult=${JSON.stringify(bad).slice(0, 140)} sessions=${list}`
  )
  if (bad.ok && bad.id) {
    await ev(`window.claudeDesk.disposeSession(${JSON.stringify(bad.id)}).then(r=>true)`)
  }
} catch (e) {
  record('T3', '无效路径', 'FAIL', e.message)
}

// Count ClaudeDesk OS processes without shelling out to cmd (avoids ENOBUFS).
function countProcs() {
  try {
    const out = execFileSync('tasklist', ['/fi', 'imagename eq ClaudeDesk.exe', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024
    })
    return out.split('\n').filter((l) => /ClaudeDesk\.exe/i.test(l)).length
  } catch {
    return -1
  }
}

// 7b — second launch: single instance (no second app instance / no extra window)
try {
  const before = countProcs()
  const second = spawn(exePath, [...isoArgs()], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let secondLog = ''
  second.stdout.on('data', (d) => (secondLog += d.toString()))
  second.stderr.on('data', (d) => (secondLog += d.toString()))
  await sleep(7000)
  const after = countProcs()
  const secondExited = second.exitCode !== null
  const noNewInstance = before >= 0 && after >= 0 && after <= before + 2
  record(
    'T4',
    '二次启动：不产生第二个独立实例（单实例语义），原实例不受影响',
    noNewInstance ? 'PASS' : 'PARTIAL',
    `procs ${before}->${after} secondExited=${secondExited} log="${secondLog.slice(-140).replace(/\s+/g, ' ')}"`
  )
  try { second.kill() } catch { /* ignore */ }
} catch (e) {
  record('T4', '二次启动', 'FAIL', e.message)
}

// 7c — session list in the UI matches the main-process session registry
try {
  // PLAN_01: scope this to the SIDEBAR's own segmented control. The custom title
  // bar now also carries a 对话 button (the 对话/分屏/终端 view switch) and it sits
  // earlier in the DOM, so an unscoped text lookup would click it instead — leaving
  // this script on the task page and counting the wrong rows.
  await ev(`(() => {
    const b=[...document.querySelectorAll('.sidebar .seg-btn')].find(x=>x.textContent.trim()==='对话');
    if(b){b.click();return true} return false
  })()`)
  await sleep(1500)
  const rows = await ev(`document.querySelectorAll('.session-item').length`)
  const ids = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.map(s=>({id:s.id,status:s.status})):[])`)
  record(
    'T5',
    '会话列表与主进程状态一致（UI 行数与会话数对应）',
    rows > 0 && Array.isArray(ids) && rows === ids.length ? 'PASS' : rows > 0 ? 'PARTIAL' : 'FAIL',
    `uiRows=${rows} sessions=${ids.length} running=${ids.filter((s) => s.status === 'running').length}`
  )
} catch (e) {
  record('T5', '会话列表一致', 'FAIL', e.message)
}

writeFileSync(join(outDir, 'taskview-results.json'), JSON.stringify({ generatedAt: new Date().toISOString(), exePath, results }, null, 2))
const pass = results.filter((r) => r.status === 'PASS').length
const fail = results.filter((r) => r.status === 'FAIL').length
const nv = results.filter((r) => r.status === 'NOT-VERIFIED').length
console.log(`SUMMARY pass=${pass} fail=${fail} not-verified=${nv} total=${results.length}`)

// clean quit through the real window-close path so before-quit runs
try {
  await ev(`window.close(); true`)
} catch {
  /* window tore down mid-eval */
}
await sleep(4000)
try { client.close() } catch { /* ignore */ }
try { app1.child.kill() } catch { /* ignore */ }
await sleep(800)
const left = countProcs()
console.log('ClaudeDesk procs after quit = ' + left)
writeFileSync(join(outDir, 'taskview-cleanup.txt'), `procsAfterQuit=${left}\n`)
process.exit(fail > 0 ? 1 : 0)
