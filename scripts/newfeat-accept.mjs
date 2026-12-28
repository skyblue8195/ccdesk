/**
 * Runtime acceptance for the two newest user requests, driven through the REAL
 * packaged exe over CDP (renderer click/visibility, not a mock).
 *
 *   A. 顶部对话预览支持删除 — every tab renders a 关闭 button whose click removes
 *      exactly that tab (other tabs untouched) and never restarts a live PTY.
 *   B. 对话模式 — the 终端 / 对话 toggle exists, switching to 对话 renders
 *      ConversationView (.convo / .convo-body) while the terminal stays MOUNTED
 *      but hidden (.term-holder.hidden), and switching back restores it.
 *   C. 运营商 — the bottom-right dock shows a 运营商 pill (clicking it opens the
 *      运营商/模型 dialog listing dsh-derived operators with bindable state).
 *
 * Safety: no prompt is submitted; the 对话 view is read-only; no secrets are written.
 *
 * Usage: node scripts/newfeat-accept.mjs <exePath> [--out dir] [--port n] [--isolate]
 *
 * `--isolate` launches the exe under a THROWAWAY profile (temp `--user-data-dir`).
 * `app.requestSingleInstanceLock()` is keyed on that directory, so this both (a) lets
 * the suite run while the user's own instance is up, and (b) starts with an EMPTY tab
 * strip — which is the only way N4 (the empty-state note) can ever be judged without
 * destroying the user's own sessions. The throwaway profile is deleted at teardown;
 * `~/.claude` (user-level CLI config) and the user's real `%APPDATA%\claudedesk` are
 * never touched.
 */
import { spawn } from 'node:child_process'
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
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9561

/**
 * `--isolate` runs the suite on a throwaway profile (see `scripts/lib/isolate.mjs`):
 * an empty `--user-data-dir` means (1) the single-instance lock is keyed to a different
 * directory, so the suite can run while the user's own ClaudeDesk is open, and (2) the tab
 * strip starts empty, so N4 (empty-state note) is actually reachable. Nothing in the user's
 * real profile is read or written. The throwaway dir is removed at process exit.
 */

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
  console.log(`[${status}] ${id} ${item} — ${String(evidence).slice(0, 240)}`)
}

function launch(p) {
  const args = [...(APP_DIR ? [APP_DIR] : []), `--remote-debugging-port=${p}`, '--remote-allow-origins=*', ...isoArgs()]
  const child = spawn(exePath, args, {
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

const app = launch(port)
const page = await cdp(port)
if (!page) {
  console.error('no CDP target; log:\n' + app.getLog().slice(-2000))
  process.exit(3)
}
const client = await connect(page.webSocketDebuggerUrl)
await client.send('Runtime.enable')
await sleep(3000)

async function ev(expr) {
  const r = await client.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
    timeout: 60000
  })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval failed')
  return r.result.value
}

/**
 * Capture a screenshot.
 *
 * `Page.captureScreenshot` can sit forever when the compositor stops producing frames
 * for an occluded window (measured: it hung a whole run on this machine), so this
 * bounds the wait and reports the miss instead of stalling the whole suite.
 */
async function shot(name, timeoutMs = 15000) {
  const r = await Promise.race([
    client.send('Page.captureScreenshot', { format: 'png', fromSurface: true }),
    new Promise((res) => setTimeout(() => res(null), timeoutMs))
  ])
  if (!r || !r.data) {
    console.log(`[WARN] screenshot ${name} not captured within ${timeoutMs}ms (window likely occluded)`)
    return false
  }
  writeFileSync(join(outDir, name), Buffer.from(r.data, 'base64'))
  return true
}

// UI theme -> light so the screenshot carries no dark-theme artifacts.
await ev(`(()=>{try{localStorage.setItem('claudedesk.settings', JSON.stringify({theme:'light'}))}catch{};return true})()`)

// ---------------------------------------------------------------- build 3 sessions
const cwds = ['alpha', 'beta', 'gamma'].map((n) => resolve('.acceptance-cwd2', n))
for (const c of cwds) mkdirSync(c, { recursive: true })

const ids = []
// The sessions that were already in the list before this run started. The teardown
// below must leave every one of them alone: those are the USER's own sessions, and an
// earlier version of this script removed whatever it found (which is exactly what it
// must never do).
const preexistingIds = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.map(s=>s.id):[])`)
for (let i = 0; i < cwds.length; i++) {
  const id = await ev(
    `window.claudeDesk.createSession({cwd:${JSON.stringify(cwds[i])},title:'标签${i + 1}'}).then(r=>r.ok?r.data.id:null)`
  )
  ids.push(id)
}
// Start TWO of them so the "no restart on delete" claim is exercised on a live PTY.
await ev(`window.claudeDesk.ensureSession(${JSON.stringify(ids[0])},120,30).then(r=>true)`)
await ev(`window.claudeDesk.ensureSession(${JSON.stringify(ids[1])},120,30).then(r=>true)`)
await ev(`window.claudeDesk.attachSession(${JSON.stringify(ids[0])}).then(r=>true)`)
await sleep(6000)

const lives0 = await ev(`window.claudeDesk.diag().then(r=>r.ok?(r.data.live||[]):[])`)

// ---------------------------------------------------------------- A. tab delete
const tabsBefore = await ev(`(()=>{const t=[...document.querySelectorAll('.tab-scroll .tab')];return t.map(e=>({title:(e.querySelector('.tab-label')||{}).textContent||'',hasClose:!!e.querySelector('.tab-close')}))})()`)
record(
  'N1',
  '顶部每个对话标签都带「关闭」按钮',
  tabsBefore.length > 0 && tabsBefore.every((t) => t.hasClose) ? 'PASS' : 'FAIL',
  `tabs=${tabsBefore.length} closeButtons=${tabsBefore.filter((t) => t.hasClose).length} titles=${tabsBefore.map((t) => t.title).join('|')}`
)

// Select the live session first, then click that tab's close button.
await ev(`(()=>{const t=[...document.querySelectorAll('.tab-scroll .tab')].find(e=>/标签1/.test(e.textContent||''));if(t)t.click();return true})()`)
await sleep(1200)
await shot('newfeat-01-tabs-with-close.png')

const before = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.map(s=>({id:s.id,title:s.title,status:s.status})):[])`)
// Record the OTHER live session's pid: it must be unchanged after the delete.
const otherId = lives0.map((l) => l.id).find((x) => x !== ids[0])
const otherPidBefore = (lives0.find((l) => l.id === otherId) || {}).pid ?? null

await ev(`(()=>{const t=[...document.querySelectorAll('.tab-scroll .tab')].find(e=>/标签1/.test(e.textContent||''));const b=t&&t.querySelector('.tab-close');if(b){b.click();return true}return false})()`)
await sleep(2500)
const after = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.map(s=>({id:s.id,title:s.title,status:s.status})):[])`)
const gone = !after.some((s) => s.title === '标签1')
const kept = after.filter((s) => s.title === '标签2' || s.title === '标签3').length
record(
  'N2',
  '点击标签关闭按钮：仅移除该对话，其它对话保留',
  gone && kept === 2 ? 'PASS' : 'FAIL',
  `before=${before.length} after=${after.length} removedTarget=${gone} othersKept=${kept}/2`
)

// The remaining live session must still run on the SAME pid (delete ≠ restart).
const lives1 = await ev(`window.claudeDesk.diag().then(r=>r.ok?(r.data.live||[]):[])`)
const otherPidAfter = (lives1.find((l) => l.id === otherId) || {}).pid ?? null
record(
  'N3',
  '删除一个标签不重启其它会话（存活会话 PID 完全不变）',
  lives1.length === 1 && otherPidAfter !== null && otherPidAfter === otherPidBefore ? 'PASS' : 'FAIL',
  `liveBefore=${JSON.stringify(lives0)} liveAfter=${JSON.stringify(lives1)} otherPid ${otherPidBefore} -> ${otherPidAfter} unchanged=${otherPidBefore === otherPidAfter}`
)

// Close THIS RUN's own tabs.
//
// NOTE (PLAN_04): closing a tab is not a view-only action in this app — `closeTab`
// calls `doRemove`, i.e. the session is taken out of the ClaudeDesk list. So the
// script must only ever close the tabs it created itself: an earlier version swept
// "obviously test-ish" titles as well, which removed sessions the user actually had
// (a title is user-editable text, not an ownership marker).
async function closeTabsMatching(re) {
  const closed = await ev(`(()=>{
    const t=[...document.querySelectorAll('.tab-scroll .tab')].find(x=>/${re}/.test((x.querySelector('.tab-label')||{}).textContent||''));
    const b=t&&t.querySelector('.tab-close'); if(b){b.click();return true} return false
  })()`)
  await sleep(1100)
  return closed
}
for (const t of ['标签2', '标签3']) await closeTabsMatching(t)
// The empty-state note can only be judged once the strip is genuinely empty. This
// machine has the user's own sessions in the strip, and they must NOT be closed just
// to reach that state, so N4 is reported as NOT-VERIFIED with that reason spelled out.
const emptied = await ev(`(()=>{const s=document.querySelector('.tab-strip-empty');return s?s.textContent.trim():null})()`)
const tabCountNow = await ev(`document.querySelectorAll('.tab-scroll .tab').length`)
// PASS  = strip emptied AND the empty-state note showed
// NOT-VERIFIED = strip could not be emptied without touching what may be a real
//                user session (we refuse to guess).
const n4 =
  emptied && tabCountNow === 0
    ? 'PASS'
    : tabCountNow === 0
      ? 'FAIL'
      : 'NOT-VERIFIED'
record(
  'N4',
  '全部关闭后显示空状态提示（而不是空白/报错）',
  n4,
  `remainingTabs=${tabCountNow} emptyNote="${emptied}"` +
    (n4 === 'NOT-VERIFIED' ? '（标签栏仍有非本次测试的会话，未在无损前提下强制清空）' : '')
)

// ---------------------------------------------------------------- rebuild for B/C
const idA = await ev(`window.claudeDesk.createSession({cwd:${JSON.stringify(cwds[0])},title:'模式验收'}).then(r=>r.ok?r.data.id:null)`)
await ev(`window.claudeDesk.ensureSession(${JSON.stringify(idA)},120,30).then(r=>true)`)
await ev(`window.claudeDesk.attachSession(${JSON.stringify(idA)}).then(r=>true)`)
await ev(`(()=>{const t=[...document.querySelectorAll('.tab-scroll .tab')].find(e=>/模式验收/.test(e.textContent||''));if(t)t.click();return true})()`)
await sleep(7000)

// ---------------------------------------------------------------- B. 对话模式
// PLAN_01 moved the mode control into the custom title bar and made it three-way
// (对话 / 分屏 / 终端), and the app now OPENS on whatever `defaultViewMode` the
// user last chose. So establish a terminal baseline explicitly first: the
// assertion below then proves the switch in both directions instead of relying on
// the process's startup mode.
await ev(`(()=>{const b=[...document.querySelectorAll('.view-toggle button')].find(x=>/终端/.test(x.textContent||''));if(b){b.click();return true}return false})()`)
await sleep(2500)
const toggle = await ev(`(()=>{const v=document.querySelector('.view-toggle');if(!v)return null;return [...v.querySelectorAll('button')].map(b=>b.textContent.trim())})()`)
const preState = await ev(
  `(()=>({holder:!!document.querySelector('.term-holder'),hidden:!!document.querySelector('.term-holder.hidden'),convo:!!document.querySelector('.convo')}))()`
)
await ev(`(()=>{const b=[...document.querySelectorAll('.view-toggle button')].find(x=>/对话/.test(x.textContent||''));if(b){b.click();return true}return false})()`)
await sleep(3500)
const convoState = await ev(
  `(()=>{const c=document.querySelector('.convo');const h=document.querySelector('.term-holder');const x=document.querySelector('.xterm');
    return {convo:!!c, badge:(document.querySelector('.convo-badge')||{}).textContent||'', body:(document.querySelector('.convo-body')||{}).textContent||'',
      holderMounted:!!h, holderHidden:!!(h&&h.classList.contains('hidden')), xtermStillMounted:!!x,
      turns:document.querySelectorAll('.convo-turn').length, empty:!!document.querySelector('.convo-empty')}})()`
)
await shot('newfeat-02-conversation-mode.png')

const hasChatBtn = !!(toggle || []).some((t) => /对话/.test(t))
const hasTermBtn = !!(toggle || []).some((t) => /终端/.test(t))
record(
  'N5',
  '终端 / 对话（+ 分屏）模式切换控件存在且可切换',
  toggle && toggle.length >= 2 && hasChatBtn && hasTermBtn && preState.convo === false && convoState.convo
    ? 'PASS'
    : 'FAIL',
  `buttons=[${(toggle || []).join('|')}] convoBefore=${preState.convo} convoAfter=${convoState.convo} badge="${convoState.badge}"`
)
record(
  'N6',
  '切到对话模式：终端保持挂载仅隐藏（不卸载 → 不扰动运行中的会话）',
  convoState.holderMounted && convoState.holderHidden && convoState.xtermStillMounted ? 'PASS' : 'FAIL',
  `termHolderMounted=${convoState.holderMounted} hidden=${convoState.holderHidden} xtermStillInDom=${convoState.xtermStillMounted}`
)
const convoHonest = convoState.turns > 0 || convoState.empty
record(
  'N7',
  '对话模式渲染历史消息，或诚实给出空状态（不伪造内容）',
  convoHonest ? 'PASS' : 'FAIL',
  `turns=${convoState.turns} emptyStateShown=${convoState.empty} bodySample="${String(convoState.body).replace(/\s+/g, ' ').slice(0, 120)}"`
)

// switch back to terminal
await ev(`(()=>{const b=[...document.querySelectorAll('.view-toggle button')].find(x=>/终端/.test(x.textContent||''));if(b){b.click();return true}return false})()`)
await sleep(2000)
const back = await ev(
  `(()=>({convo:!!document.querySelector('.convo'),hidden:!!document.querySelector('.term-holder.hidden')}))()`
)
record(
  'N8',
  '切回终端模式：对话视图卸载，终端重新可见',
  !back.convo && !back.hidden ? 'PASS' : 'PARTIAL',
  `convoAfterBack=${back.convo} terminalHidden=${back.hidden}`
)

// ---------------------------------------------------------------- C. 运营商
const dock = await ev(
  `(()=>{const p=document.querySelector('.model-dock .provider-btn');const m=document.querySelector('.model-dock .model-btn');
    return {providerPill:!!p, k:(p&&p.querySelector('.provider-k')||{}).textContent||'', v:(p&&p.querySelector('.provider-v')||{}).textContent||'',
            bound:!!(p&&p.classList.contains('bound')), modelLabel:(m&&(m.querySelector('.model-label')||{}).textContent||''), modelButton:!!m}})()`
)
record(
  'N9',
  '右下角运营商控件显示真实运营商（或诚实标「未识别」），并显示模型名',
  dock.providerPill && (dock.v.length > 0) && dock.modelButton ? 'PASS' : 'FAIL',
  `pill=${dock.providerPill} key="${dock.k}" value="${dock.v}" bound=${dock.bound} model="${dock.modelLabel}"`
)

const dlg = await ev(`(()=>{const p=document.querySelector('.model-dock .provider-btn');if(!p)return {ok:false};p.click();return {ok:true}})()`)
await sleep(2500)
const provDlg = await ev(
  `(()=>{const rows=[...document.querySelectorAll('.dialog .prov-row')];
    return {open:!!document.querySelector('.dialog'), rows:rows.length,
      names:rows.map(r=>(r.querySelector('.prov-name')||{}).textContent||''),
      disabled:rows.filter(r=>r.classList.contains('disabled')).length,
      tags:rows.map(r=>{const t=r.querySelector('.tag');return t?t.textContent.trim():''}),
      chips:document.querySelectorAll('.dialog .model-chip').length,
      title:(document.querySelector('.dialog-title')||{}).textContent||''}})()`
)
await shot('newfeat-03-provider-dialog.png')
record(
  'N10',
  '点击运营商：弹出切换面板，列出从 dsh 读取的运营商与其可绑定状态',
  dlg.ok && provDlg.open && provDlg.rows > 0 ? 'PASS' : 'FAIL',
  `rows=${provDlg.rows} names=[${provDlg.names.join('|')}] disabledRows=${provDlg.disabled} modelChips=${provDlg.chips} tags=[${provDlg.tags.join('|')}] title="${provDlg.title}"`
)

// gather the raw provider registry for the record
const providerRaw = await ev(
  `window.claudeDesk.listProviders().then(r=>r.ok?r.data.map(p=>({id:p.id,name:p.name,bindable:p.bindable,credentialPresent:p.credentialPresent,models:(p.models||[]).length,note:p.note})):[])`
)
writeFileSync(
  join(outDir, 'newfeat-providers.json'),
  JSON.stringify({ at: new Date().toISOString(), providers: providerRaw }, null, 2)
)

// close the dialog without binding anything
await ev(
  `(()=>{const b=[...document.querySelectorAll('.dialog button')].find(x=>/关闭|取消/.test(x.textContent||''));if(b){b.click();return true}return false})()`
)
await sleep(600)

// ---------------------------------------------------------------- teardown
// Leave no trace: stop and REMOVE only the sessions THIS RUN created, so the user's
// tab strip is not filled with acceptance tabs — and so the user's OWN sessions are
// never touched. (PLAN_04 fixed this: the old teardown removed every session in the
// list, which wiped the user's real sessions from the sidebar.)
try {
  const created = [...ids, idA].filter(Boolean)
  await ev(`window.claudeDesk.listSessions().then(async r=>{
    if(!r.ok) return 0;
    const created=${JSON.stringify(created)};
    for(const s of r.data){
      if(created.indexOf(s.id) < 0) continue;
      try{ await window.claudeDesk.stopSession(s.id) }catch{}
      try{ await window.claudeDesk.removeSession(s.id) }catch{}
    }
    return r.data.length
  })`)
} catch {
  /* ignore */
}
await sleep(1500)
const createdIds = [...ids, idA].filter(Boolean)
const afterIds = await ev(`window.claudeDesk.listSessions().then(r=>r.ok?r.data.map(s=>s.id):[])`)
const createdLeft = createdIds.filter((id) => afterIds.includes(id))
const survived = preexistingIds.filter((id) => afterIds.includes(id))
record(
  'N11',
  '验收结束后自动清理：只移除本次运行创建的测试会话，既有会话原样保留',
  createdLeft.length === 0 && survived.length === preexistingIds.length ? 'PASS' : 'FAIL',
  `created=${createdIds.length} createdLeft=${createdLeft.length} preexisting=${preexistingIds.length} survived=${survived.length} remainingTotal=${afterIds.length}`
)

writeFileSync(
  join(outDir, 'newfeat-results.json'),
  JSON.stringify({ at: new Date().toISOString(), exePath, port, results }, null, 2)
)
writeFileSync(join(outDir, 'newfeat-app-log.txt'), app.getLog().slice(-4000))

// ---------------------------------------------------------------- summary
const pass = results.filter((r) => r.status === 'PASS').length
console.log('\n=== SUMMARY ===')
for (const r of results) console.log(`${r.status.padEnd(8)} ${r.id} ${r.item}`)
console.log(`PASS ${pass}/${results.length}`)

try {
  client.close()
} catch {
  /* ignore */
}
app.child.kill()
await sleep(800)
process.exit(0)
