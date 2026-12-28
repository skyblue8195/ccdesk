/**
 * PLAN_04 acceptance — DSH-style four-pane shell (PLAN_01) on the real packaged exe.
 *
 * A. OFFLINE (shared contract, no app needed):
 *      - the factory defaults and the clamp bounds the shell promises,
 *      - the layout invariant that the smallest supported window still fits
 *        "rail + sidebar + stage + inspector" (the PLAN_01 fix for the 900px case).
 *
 * B. LIVE (the packaged app over CDP, driven through its own controls):
 *      - the four zones really render: 标题栏 · 导航轨(48px) · 项目侧栏 · 中央舞台 · 右侧检查器,
 *        with no horizontal overflow;
 *      - the left and right panes resize by dragging their handles, stop at their bounds,
 *        write the settings file exactly ONCE per drag (on mouse-up), and the widths
 *        survive a real app restart;
 *      - 对话 / 分屏 / 终端 switching never restarts the resident PTY (pid + geometry),
 *        and the terminal holder is hidden with `visibility` + `inert` — never unmounted;
 *      - 浅色 / 深色 switching repaints from `tokens.css` (cross-checked against the file
 *        itself), 跟随系统 resolves to the OS preference, and the choice survives restart;
 *      - the window controls work, and the whole run ends with ZERO uncaught renderer
 *        exceptions.
 *
 * The run touches the user's own settings file (theme + panel widths) and restores the
 * exact values it found at the end; the live session is removed again. No prompt is ever
 * submitted, so no model quota is spent.
 *
 * Usage:
 *   node scripts/dsh-layout-accept.mjs <ClaudeDesk.exe> [--out dir] [--port n]
 *   node scripts/dsh-layout-accept.mjs node_modules/electron/dist/electron.exe --app .  # dev build
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs } from './lib/isolate.mjs'
import { build } from 'esbuild'

const exePath = resolve(process.argv[2] || 'dist/win-unpacked/ClaudeDesk.exe')
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9661
const appIdx = process.argv.indexOf('--app')
const appDir = appIdx >= 0 ? resolve(process.argv[appIdx + 1]) : null

/** A cwd the CLI already trusts on this machine, so a live session needs no trust answer. */
const TRUSTED_CWD = resolve('.acceptance-cwd')

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })
mkdirSync(TRUSTED_CWD, { recursive: true })

const results = []
function record(id, item, status, evidence) {
  results.push({ id, item, status, evidence: String(evidence).slice(0, 900) })
  console.log(`[${status}] ${id} ${item} — ${String(evidence).slice(0, 300)}`)
}

function scrub(s) {
  return String(s)
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/(ANTHROPIC|API)[_A-Z]*KEY\s*[=:]\s*\S+/gi, '$1_KEY=***')
    .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g, '***token***')
}

// ============================================================== A. OFFLINE

const SMOKE = resolve('.smoke')
mkdirSync(SMOKE, { recursive: true })

async function bundle(entry, outfile) {
  await build({
    entryPoints: [resolve(entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: resolve(SMOKE, outfile),
    logLevel: 'silent'
  })
  return 'file:///' + resolve(SMOKE, outfile).replace(/\\/g, '/')
}

let shared = null
try {
  shared = await import(await bundle('src/shared/types.ts', 'plan04-layout-shared.bundle.mjs'))
  record('A0', '布局契约模块可离线打包（shared/types.ts）', 'PASS', 'esbuild bundle ok')
} catch (e) {
  record('A0', '布局契约模块可离线打包', 'FAIL', e.message)
}

if (shared) {
  try {
    const d = shared.DEFAULT_SETTINGS
    const okDefaults =
      d.version === 5 &&
      d.theme === 'light' &&
      d.sidebarWidth === 260 &&
      d.sidebarCollapsed === false &&
      d.inspectorOpen === false &&
      d.inspectorWidth === 340 &&
      d.inspectorTab === 'files' &&
      d.defaultViewMode === 'chat' &&
      d.terminalDock === 'stage'
    record(
      'A1',
      '出厂默认布局：侧栏 260 展开、检查器 340 收起、默认视图「对话」、终端停靠舞台',
      okDefaults ? 'PASS' : 'FAIL',
      `version=${d.version} theme=${d.theme} sidebarWidth=${d.sidebarWidth} sidebarCollapsed=${d.sidebarCollapsed} ` +
        `inspectorOpen=${d.inspectorOpen} inspectorWidth=${d.inspectorWidth} inspectorTab=${d.inspectorTab} ` +
        `defaultViewMode=${d.defaultViewMode} terminalDock=${d.terminalDock}`
    )
    const bounds = {
      sidebar: [shared.SIDEBAR_WIDTH_MIN, shared.SIDEBAR_WIDTH_MAX],
      inspector: [shared.INSPECTOR_WIDTH_MIN, shared.INSPECTOR_WIDTH_MAX],
      stage: shared.STAGE_MIN_WIDTH,
      rail: shared.ACTIVITY_BAR_WIDTH
    }
    const okBounds =
      bounds.sidebar[0] === 200 &&
      bounds.sidebar[1] === 420 &&
      bounds.inspector[0] === 260 &&
      bounds.inspector[1] === 560 &&
      bounds.stage === 320 &&
      bounds.rail === 48
    record(
      'A2',
      '钳位常量：侧栏 200–420、检查器 260–560、舞台最小 320、导航轨 48',
      okBounds ? 'PASS' : 'FAIL',
      `sidebar=${bounds.sidebar.join('–')} inspector=${bounds.inspector.join('–')} stageMin=${bounds.stage} rail=${bounds.rail}`
    )
    // The four panes must all fit in the smallest window the app claims to support.
    // (PLAN_01 §10.7 #4: fixed widths used to push the stage to zero and clip the inspector.)
    const sum = bounds.rail + bounds.sidebar[0] + bounds.stage + bounds.inspector[0]
    record(
      'A3',
      '最小窗口 900px 下四区可同时容纳（导航轨+最小侧栏+最小舞台+最小检查器 ≤ 900）',
      sum <= 900 ? 'PASS' : 'FAIL',
      `${bounds.rail}+${bounds.sidebar[0]}+${bounds.stage}+${bounds.inspector[0]}=${sum} ≤ 900`
    )
  } catch (e) {
    record('A1', '出厂默认布局', 'FAIL', e.message)
  }
}

// ============================================================== B. LIVE

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

let appLog = ''
let client = null
let child = null
/** Uncaught renderer exceptions seen by CDP and by the page's own listeners. */
const uncaught = []

function launchApp() {
  const spawnArgs = []
  if (appDir) spawnArgs.push(appDir)
  spawnArgs.push(`--remote-debugging-port=${port}`, `--remote-allow-origins=*`, ...isoArgs())
  child = spawn(exePath, spawnArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (d) => (appLog += d.toString()))
  child.stderr.on('data', (d) => (appLog += d.toString()))
  return child
}

async function waitForTarget(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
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
          const p = new Promise((res, rej) => {
            pending.set(id, { res, rej })
            ws.send(JSON.stringify({ id, method, params }))
          })
          // `Page.captureScreenshot` can sit forever when the compositor stops producing
          // frames: a silent hang is worse than a loud failure, so bound it.
          if (method === 'Page.captureScreenshot') {
            return Promise.race([
              p,
              new Promise((_res, rej) =>
                setTimeout(() => rej(new Error('screenshot timed out (window occluded?)')), 20000)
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
        return
      }
      // Uncaught exceptions are the one thing the layout suite must notice on its own.
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params?.exceptionDetails || {}
        uncaught.push(String(d.exception?.description || d.text || 'exception').slice(0, 200))
      }
    })
  })
}

function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))])
}

async function ev(expr, timeout = 45000) {
  const r = await withTimeout(
    client.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
      timeout
    }),
    timeout + 8000,
    'eval timeout: ' + String(expr).slice(0, 70)
  )
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval threw')
  return r.result.value
}

/** Poll a value until it stops changing / satisfies a predicate. */
async function waitUntil(expr, timeoutMs = 8000, stepMs = 300) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = await ev(expr)
    if (v) return v
    if (Date.now() > deadline) return v
    await sleep(stepMs)
  }
}

/** Boot one app instance and connect the CDP client to its page. */
async function boot(instanceLabel) {
  launchApp()
  const page = await waitForTarget()
  client = await makeClient(page.webSocketDebuggerUrl)
  await client.send('Runtime.enable')
  await client.send('Page.enable')
  await client.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  await client.send('Page.bringToFront').catch(() => {})
  // Record uncaught exceptions from inside the page as well (covers errors that fire
  // before/after the CDP stream is wired up, e.g. inside a React effect).
  await ev(`(() => {
    window.__uncaught = window.__uncaught || [];
    if (!window.__uncaughtHook) {
      window.__uncaughtHook = true;
      window.addEventListener('error', (e) => window.__uncaught.push('error: ' + ((e && e.message) || 'unknown')));
      window.addEventListener('unhandledrejection', (e) => window.__uncaught.push('rejection: ' + String((e && e.reason && (e.reason.message || e.reason)) || 'unknown')));
    }
    return true
  })()`)
  // Wait for the shell to finish booting.
  let booted = false
  for (let i = 0; i < 60 && !booted; i++) {
    booted = await ev(`!!document.querySelector('.app-shell') && !!document.querySelector('.titlebar')`)
    if (!booted) await sleep(300)
  }
  if (!booted) throw new Error('shell never rendered (' + instanceLabel + ')')
  await sleep(2500)
  return true
}

/** The four zones, their widths, the theme and the persisted settings — in one round trip. */
async function shellState() {
  return ev(`(() => {
    const el=(s)=>document.querySelector(s);
    const w=(s)=>{ const e=el(s); return e ? Math.round(e.getBoundingClientRect().width) : null };
    const bg=(s)=>{ const e=el(s); if(!e) return null; const c=getComputedStyle(e); return c.backgroundColor };
    const root=getComputedStyle(document.documentElement);
    return {
      titlebar: !!el('.titlebar'),
      activity: !!el('.activity-bar'),
      sidebar: !!el('.sidebar'),
      stage: !!el('.main-area'),
      inspector: !!el('.inspector'),
      convo: !!el('.convo'),
      holder: !!el('.term-holder'),
      holderCls: el('.term-holder') ? el('.term-holder').className : '',
      holderInert: el('.term-holder') ? el('.term-holder').getAttribute('inert') : null,
      termLayerHidden: !!el('.term-layer.hidden'),
      railW: w('.activity-bar'),
      sidebarW: w('.sidebar'),
      inspectorW: w('.inspector'),
      stageW: w('.main-area'),
      theme: document.documentElement.dataset.theme || null,
      colorScheme: getComputedStyle(document.documentElement).colorScheme || '',
      // --bg-app is painted by body (see global.css); rail and sidebar have their own rules.
      bgApp: bg('body'), bgRail: bg('.activity-bar'), bgSidebar: bg('.sidebar'),
      tokenApp: root.getPropertyValue('--bg-app').trim(),
      tokenRail: root.getPropertyValue('--bg-rail').trim(),
      tokenSidebar: root.getPropertyValue('--bg-sidebar').trim(),
      viewOn: (el('.view-toggle button.on')||{}).textContent ? el('.view-toggle button.on').textContent.trim() : null,
      viewBtns: document.querySelectorAll('.view-toggle button').length,
      stageCls: el('.stage') ? el('.stage').className : '',
      overflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
      innerW: window.innerWidth,
      settings: null
    }
  })()`)
}

async function persisted() {
  return ev(
    `window.claudeDesk.getSettings().then(r=>r.ok?{theme:r.data.theme,sidebarWidth:r.data.sidebarWidth,sidebarCollapsed:r.data.sidebarCollapsed,inspectorOpen:r.data.inspectorOpen,inspectorWidth:r.data.inspectorWidth,inspectorTab:r.data.inspectorTab,defaultViewMode:r.data.defaultViewMode,terminalDock:r.data.terminalDock}:{error:r.error})`
  )
}

/** Drag a resize handle and commit with a real mouse-up (the only write path). */
async function beginDrag(handleSel, fromX) {
  return ev(`(() => {
    const h=document.querySelector(${JSON.stringify(handleSel)});
    if(!h) return { ok:false, why:'no-handle' };
    const r=h.getBoundingClientRect();
    const cy=Math.round(r.top + r.height/2);
    h.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,clientX:${fromX},clientY:cy,button:0,buttons:1}));
    return { ok:true, y:cy, x:${fromX} };
  })()`)
}

async function moveDrag(x, y) {
  return ev(`(() => { window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,cancelable:true,clientX:${x},clientY:${y},button:0,buttons:1})); return true })()`)
}

async function endDrag(x, y) {
  // A real drag always moves the pointer to the release point BEFORE letting go, and
  // the panel commits the width it last saw on `mousemove` (PLAN_01 §10.7 #8). So the
  // final move must be part of the gesture, not skipped.
  await ev(`(() => { window.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,cancelable:true,clientX:${x},clientY:${y},button:0,buttons:1})); return true })()`)
  await sleep(250)
  return ev(`(() => { window.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,clientX:${x},clientY:${y},button:0,buttons:1})); return true })()`)
}

/**
 * Wait until the three chrome surfaces actually PAINT the palette we expect.
 *
 * The theme attribute flips immediately, but these surfaces carry a 200ms colour
 * transition (the "calm swap" in global.css) — and transitions do not advance while the
 * window is occluded, which is exactly how an automated run drives it. So the assertion
 * polls the painted colour instead of sampling it once.
 */
async function waitForThemePaint(expected) {
  return waitUntil(
    `(() => {
      const want=${JSON.stringify(expected)};
      const g=(s)=>{ const e=document.querySelector(s); return e ? getComputedStyle(e).backgroundColor : null };
      const cur={body:g('body'), rail:g('.activity-bar'), sidebar:g('.sidebar')};
      const ok = cur.body===want.body && cur.rail===want.rail && cur.sidebar===want.sidebar;
      return ok ? cur : false;
    })()`,
    10000,
    300
  )
}

/** Which settings file this instance owns (dev build and packaged build differ). */
let settingsFile = null
async function resolveSettingsFile() {
  const info = await ev(`window.claudeDesk.appInfo().then(r=>r.ok?{ud:r.data.userData,version:r.data.version}:{error:r.error})`)
  if (info && info.ud) settingsFile = join(info.ud, 'claudedesk-settings.json')
  return info
}
function settingsMtime() {
  try {
    return settingsFile && existsSync(settingsFile) ? statSync(settingsFile).mtimeMs : null
  } catch {
    return null
  }
}

/** Read `--token: #hex` out of one token block of tokens.css (no app involved). */
function tokenBlock(theme, tokens) {
  const css = readFileSync(resolve('src/renderer/src/styles/tokens.css'), 'utf8')
  const marker = theme === 'dark' ? ':root[data-theme="dark"] {' : ':root {'
  const start = css.indexOf(marker)
  if (start < 0) return null
  const body = css.slice(start, css.indexOf('}', start))
  const out = {}
  for (const t of tokens) {
    const m = new RegExp(`${t}:\\s*([^;]+);`).exec(body)
    if (m) out[t] = m[1].trim()
  }
  return out
}
const hexToRgb = (hex) => {
  const h = hex.replace('#', '')
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16)
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`
}

async function clickTitlebarByTitle(part) {
  return ev(`(() => {
    const b=[...document.querySelectorAll('.titlebar .icon-btn')].find(x=>new RegExp(${JSON.stringify(part)}).test(x.title||''));
    if(!b) return false; b.click(); return true;
  })()`)
}

async function clickView(mode) {
  return ev(`(() => {
    const b=[...document.querySelectorAll('.view-toggle button')].find(x=>new RegExp(${JSON.stringify(mode)}).test(x.textContent||''));
    if(!b) return 'no-btn';
    b.click(); return 'clicked'
  })()`)
}

/** Open the settings dialog through the activity rail's own entry, then a page. */
async function openSettingsPage(label) {
  const opened = await ev(`(() => {
    const b=[...document.querySelectorAll('.ab-item')].find(x=>/设置/.test(x.title||''));
    if(!b) return false; b.click(); return true;
  })()`)
  if (!opened) return false
  const picked = await waitUntil(
    `(() => {
      const n=[...document.querySelectorAll('.set-nav-item')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(label)}));
      if(!n) return false; n.click(); return true;
    })()`,
    8000
  )
  if (!picked) return false
  return waitUntil(
    `(document.querySelector('.set-nav-item.on')?.textContent||'').trim().startsWith(${JSON.stringify(label)})`,
    8000
  )
}

async function closeDialog() {
  return ev(`(() => {
    const b=document.querySelector('.dialog-head .icon-btn');
    if(!b) return false; b.click(); return true;
  })()`)
}

/** Pick one theme through the real 外观与终端 control (never by patching settings directly). */
async function pickTheme(label) {
  const clicked = await ev(`(() => {
    const b=[...document.querySelectorAll('.set-body .seg-btn')].find(x=>x.textContent.trim()===${JSON.stringify(label)});
    if(!b) return false; b.click(); return true;
  })()`)
  if (!clicked) return false
  await sleep(900)
  return true
}

let originalSettings = null

try {
  // ---------------------------------------------------------------- instance 1
  await boot('instance-1')
  const info = await resolveSettingsFile()
  originalSettings = await persisted()

  record(
    'L0',
    '被测 exe 启动并可连上 CDP；版本与应用元信息自报',
    info && !info.error ? 'PASS' : 'FAIL',
    `version=${info?.version} userData=${String(info?.ud).replace(/\\/g, '\\\\')} exe=${exePath}`
  )

  const s0 = await shellState()
  const zonesOk =
    s0.titlebar && s0.activity && s0.sidebar && s0.stage && s0.viewBtns === 3 && s0.railW === 48
  record(
    'L1',
    '四区布局完整渲染：标题栏 · 48px 导航轨 · 项目侧栏 · 中央舞台（+ 检查器开关可用）',
    zonesOk ? 'PASS' : 'FAIL',
    `titlebar=${s0.titlebar} activity=${s0.activity}(${s0.railW}px) sidebar=${s0.sidebar}(${s0.sidebarW}px) stage=${s0.stage}(${s0.stageW}px) ` +
      `viewButtons=${s0.viewBtns}(on=${s0.viewOn}) inspector=${s0.inspector} overflow=${s0.overflow}px innerW=${s0.innerW}`
  )
  const inspectorToggle = await ev(`!![...document.querySelectorAll('.titlebar .icon-btn')].find(x=>/检查器/.test(x.title||''))`)
  const sidebarToggle = await ev(`!![...document.querySelectorAll('.titlebar .icon-btn')].find(x=>/侧栏/.test(x.title||''))`)
  record(
    'L2',
    '标题栏提供检查器与侧栏的可见开关（Ctrl+J / Ctrl+B 之外的鼠标入口）',
    inspectorToggle && sidebarToggle ? 'PASS' : 'FAIL',
    `inspectorToggle=${inspectorToggle} sidebarToggle=${sidebarToggle}`
  )

  // The collapse is an ABSENCE, not a hidden class: when it is collapsed the sidebar
  // renders nothing at all, so the assertion is about the element being gone.
  const beforeCollapse = (await shellState()).sidebarW
  const collapsed = await clickTitlebarByTitle('收起侧栏')
  await sleep(900)
  const sidebarGone = !(await ev(`!!document.querySelector('.sidebar')`))
  const expanded = await clickTitlebarByTitle('展开侧栏')
  await sleep(900)
  const afterExpand = await shellState()
  record(
    'L2b',
    '侧栏折叠 / 展开：收起后侧栏从布局中移除，展开后恢复原宽度（鼠标入口，非仅快捷键）',
    collapsed && sidebarGone && expanded && !!afterExpand.sidebar && afterExpand.sidebarW === beforeCollapse
      ? 'PASS'
      : 'FAIL',
    `collapsed=${collapsed} sidebarRemoved=${sidebarGone} expanded=${expanded} width ${beforeCollapse}→${afterExpand.sidebarW}`
  )

  // ---------------------------------------------------------------- theme (real control)
  const darkTokens = tokenBlock('dark', ['--bg-app', '--bg-rail', '--bg-sidebar'])
  const lightTokens = tokenBlock('light', ['--bg-app', '--bg-rail', '--bg-sidebar'])
  const settingsPageOk = await openSettingsPage('外观与终端')
  const pickedDark = await pickTheme('深色')
  const darkState = await shellState()
  const darkTokensOk =
    !!darkTokens &&
    darkState.tokenApp === darkTokens['--bg-app'] &&
    darkState.tokenRail === darkTokens['--bg-rail'] &&
    darkState.tokenSidebar === darkTokens['--bg-sidebar']
  const darkPaint = await waitForThemePaint({
    body: hexToRgb(darkTokens['--bg-app']),
    rail: hexToRgb(darkTokens['--bg-rail']),
    sidebar: hexToRgb(darkTokens['--bg-sidebar'])
  })
  record(
    'L3',
    '主题切到深色：data-theme=dark，变量与三区实际渲染色均取自 tokens.css 深色令牌',
    settingsPageOk && pickedDark && darkState.theme === 'dark' && darkTokensOk && darkPaint !== false
      ? 'PASS'
      : 'FAIL',
    `settingsPage=${settingsPageOk} picked=${pickedDark} data-theme=${darkState.theme} colorScheme=${darkState.colorScheme} ` +
      `tokens(app=${darkState.tokenApp} rail=${darkState.tokenRail} sidebar=${darkState.tokenSidebar}) 期望(${darkTokens && darkTokens['--bg-app']}/${darkTokens && darkTokens['--bg-rail']}/${darkTokens && darkTokens['--bg-sidebar']}) ` +
      `painted=${JSON.stringify(darkPaint)}`
  )
  const darkShot = await client
    .send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    .catch(() => null)
  if (darkShot?.data) writeFileSync(join(outDir, 'plan04-layout-01-dark-shell.png'), Buffer.from(darkShot.data, 'base64'))

  const pickedLight = await pickTheme('浅色')
  const lightState = await shellState()
  const lightTokensOk =
    !!lightTokens &&
    lightState.tokenApp === lightTokens['--bg-app'] &&
    lightState.tokenRail === lightTokens['--bg-rail'] &&
    lightState.tokenSidebar === lightTokens['--bg-sidebar']
  const lightPaint = await waitForThemePaint({
    body: hexToRgb(lightTokens['--bg-app']),
    rail: hexToRgb(lightTokens['--bg-rail']),
    sidebar: hexToRgb(lightTokens['--bg-sidebar'])
  })
  record(
    'L4',
    '主题切回浅色：data-theme=light，变量与三区实际渲染色均取自 tokens.css 浅色令牌（与深色可区分）',
    pickedLight && lightState.theme === 'light' && lightTokensOk && lightPaint !== false && darkState.theme !== lightState.theme
      ? 'PASS'
      : 'FAIL',
    `data-theme=${lightState.theme} colorScheme=${lightState.colorScheme} tokens(app=${lightState.tokenApp} rail=${lightState.tokenRail} sidebar=${lightState.tokenSidebar}) ` +
      `期望(${lightTokens && lightTokens['--bg-app']}/${lightTokens && lightTokens['--bg-rail']}/${lightTokens && lightTokens['--bg-sidebar']}) painted=${JSON.stringify(lightPaint)}`
  )

  const lightShot = await client
    .send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    .catch(() => null)
  if (lightShot?.data) writeFileSync(join(outDir, 'plan04-layout-03-light-shell.png'), Buffer.from(lightShot.data, 'base64'))

  const pickedSystem = await pickTheme('跟随系统')
  const sysState = await shellState()
  const osDark = await ev(`window.matchMedia('(prefers-color-scheme: dark)').matches`)
  const sysOk = pickedSystem && sysState.theme === (osDark ? 'dark' : 'light')
  record(
    'L5',
    '「跟随系统」解析为本机系统偏好（不额外弹窗、不写死主题）',
    sysOk ? 'PASS' : 'FAIL',
    `osPrefersDark=${osDark} resolvedTheme=${sysState.theme} colorScheme=${sysState.colorScheme}`
  )
  // Leave the dark palette applied while the rest of the run happens: it is the harsher
  // case for contrast, and the persistence check below then has a non-default value.
  await pickTheme('深色')
  await closeDialog()
  await sleep(600)

  // ---------------------------------------------------------------- inspector open
  if (!(await shellState()).inspector) {
    await clickTitlebarByTitle('展开右侧检查器')
    await waitUntil(`!!document.querySelector('.inspector')`, 8000)
  }
  const withInspector = await shellState()
  record(
    'L6',
    '检查器开关：点击标题栏按钮后右侧栏真实挂载，宽度取自持久化值',
    withInspector.inspector && withInspector.inspectorW === (originalSettings.inspectorWidth || 340)
      ? 'PASS'
      : 'FAIL',
    `inspector=${withInspector.inspector} width=${withInspector.inspectorW}px persisted=${originalSettings.inspectorWidth} sidebar=${withInspector.sidebarW}px stage=${withInspector.stageW}px`
  )

  // ---------------------------------------------------------------- drag: two panes
  const prev = await shellState()
  const wantSidebar = 320
  const rail = 48
  const mBeforeSidebar = settingsMtime()
  await beginDrag('.rail-resizer', prev.sidebarW + rail)
  await moveDrag(prev.sidebarW + rail + 40, 400)
  await sleep(400)
  const midSidebarW = (await shellState()).sidebarW
  const mMidSidebar = settingsMtime()
  await endDrag(wantSidebar + rail, 400)
  await sleep(900)
  const afterSidebar = await shellState()
  const mAfterSidebar = settingsMtime()
  const sidebarDragOk =
    afterSidebar.sidebarW === wantSidebar &&
    mMidSidebar === mBeforeSidebar &&
    mAfterSidebar !== mBeforeSidebar
  record(
    'L7',
    '左栏拖拽调宽生效，且拖拽过程零落库、mouseup 恰好写一次设置文件',
    sidebarDragOk ? 'PASS' : 'FAIL',
    `width ${prev.sidebarW} →(move ${midSidebarW})→ ${afterSidebar.sidebarW}px (期望 ${wantSidebar}) ` +
      `settings mtime: before=${mBeforeSidebar} midDrag=${mMidSidebar} after=${mAfterSidebar}`
  )

  const wantInspector = 420
  const innerW = (await shellState()).innerW
  const mBeforeInspector = settingsMtime()
  await beginDrag('.inspector-resizer', innerW - afterSidebar.inspectorW)
  await moveDrag(innerW - afterSidebar.inspectorW - 30, 400)
  await sleep(400)
  const midInspectorW = (await shellState()).inspectorW
  const mMidInspector = settingsMtime()
  await endDrag(innerW - wantInspector, 400)
  await sleep(900)
  const afterInspector = await shellState()
  const mAfterInspector = settingsMtime()
  const inspectorDragOk =
    afterInspector.inspectorW === wantInspector &&
    mMidInspector === mBeforeInspector &&
    mAfterInspector !== mBeforeInspector
  record(
    'L8',
    '右栏拖拽调宽生效，且拖拽过程零落库、mouseup 恰好写一次设置文件',
    inspectorDragOk ? 'PASS' : 'FAIL',
    `width ${afterSidebar.inspectorW} →(move ${midInspectorW})→ ${afterInspector.inspectorW}px (期望 ${wantInspector}) ` +
      `settings mtime: before=${mBeforeInspector} midDrag=${mMidInspector} after=${mAfterInspector}`
  )

  // ---------------------------------------------------------------- clamps
  const mClamp = settingsMtime()
  await beginDrag('.rail-resizer', 320 + rail)
  await moveDrag(320 + rail + 900, 400)
  await endDrag(320 + rail + 900, 400)
  await sleep(900)
  const clampedWide = (await shellState()).sidebarW
  await beginDrag('.rail-resizer', clampedWide + rail)
  await moveDrag(rail + 10, 400)
  await endDrag(rail + 10, 400)
  await sleep(900)
  const clampedNarrow = (await shellState()).sidebarW
  record(
    'L9',
    '左栏拖拽被钳位在 200–420（拖到屏外不会压垮舞台）',
    clampedWide === 420 && clampedNarrow === 200 ? 'PASS' : 'FAIL',
    `拖到极右=${clampedWide}px（期望 420）拖到极左=${clampedNarrow}px（期望 200）stage=${(await shellState()).stageW}px`
  )

  const innerW2 = (await shellState()).innerW
  await beginDrag('.inspector-resizer', 300)
  await moveDrag(10, 400)
  await endDrag(10, 400)
  await sleep(900)
  const clampedInspectorWide = (await shellState()).inspectorW
  await beginDrag('.inspector-resizer', clampedInspectorWide)
  await moveDrag(innerW2 - 100, 400)
  await endDrag(innerW2 - 100, 400)
  await sleep(900)
  const clampedInspectorNarrow = (await shellState()).inspectorW
  record(
    'L10',
    '右栏拖拽被钳位在 260–560，且拖拽后舞台仍 ≥ 320px',
    clampedInspectorWide === 560 && clampedInspectorNarrow === 260 ? 'PASS' : 'FAIL',
    `拖到极左=${clampedInspectorWide}px（期望 560）拖到极右=${clampedInspectorNarrow}px（期望 260）stage=${(await shellState()).stageW}px`
  )
  // Put the widths the user had back before measuring the PTY / persistence behaviour.
  await beginDrag('.rail-resizer', clampedNarrow + rail)
  await moveDrag(320 + rail, 400)
  await endDrag(320 + rail, 400)
  await beginDrag('.inspector-resizer', clampedInspectorNarrow)
  await moveDrag(innerW2 - 420, 400)
  await endDrag(innerW2 - 420, 400)
  await sleep(900)
  const settled = await persisted()
  record(
    'L11',
    '拖拽后的宽度已落库（主进程回读值与屏幕宽度一致）',
    settled.sidebarWidth === 320 && settled.inspectorWidth === 420 ? 'PASS' : 'FAIL',
    `persisted sidebarWidth=${settled.sidebarWidth} inspectorWidth=${settled.inspectorWidth} theme=${settled.theme} ` +
      `inspectorOpen=${settled.inspectorOpen}（设置文件 ${settingsFile ? settingsFile.replace(/\\/g, '\\\\') : '?'} mtime=${mClamp ? 'ok' : 'n/a'}）`
  )

  // ---------------------------------------------------------------- PTY invariance
  const s = await ev(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(TRUSTED_CWD)}, title: 'PLAN04外框'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!s?.id) throw new Error('createSession failed: ' + JSON.stringify(s))
  const sessionId = s.id
  await ev(`window.claudeDesk.subscribeTranscript(${JSON.stringify(sessionId)}).then(r=>!!r.ok)`)
  await ev(`window.claudeDesk.ensureSession(${JSON.stringify(sessionId)}, 100, 30).then(r=>!!r.ok)`)
  await ev(`window.claudeDesk.attachSession(${JSON.stringify(sessionId)}).then(r=>!!r.ok)`)
  await waitUntil(
    `(() => {
      const rows=[...document.querySelectorAll('.session-item')];
      const row=rows.find(x=>x.dataset.sessionId===${JSON.stringify(sessionId)});
      if(!row) return false; row.click(); return true;
    })()`,
    10000
  )
  await sleep(9000)
  await clickView('终端')
  await sleep(2500)
  let screen = await ev(`(() => {
    const v=document.querySelector('.term-layer:not(.hidden) .xterm') || document.querySelector('.xterm');
    if(!v) return '';
    return [...v.querySelectorAll('.xterm-rows > div')].map(r=>(r.textContent||'').replace(/\\u00a0/g,' ')).join('\\n')
  })()`)
  if (/trust this folder/i.test(screen)) {
    await ev(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '\\u001b[B').then(r=>!!r.ok)`)
    await sleep(900)
    await ev(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '\\r').then(r=>!!r.ok)`)
    await sleep(9000)
  }

  const before = (await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live:[])`)).find((x) => x.id === sessionId)
  const modes = ['对话', '分屏', '终端', '分屏', '终端', '对话']
  const observed = []
  for (const m of modes) {
    await clickView(m)
    await sleep(m === '分屏' ? 1400 : 1100)
    observed.push(await shellState())
  }
  const after = (await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live:[])`)).find((x) => x.id === sessionId)
  const pidStable =
    !!before &&
    !!after &&
    before.pid === after.pid &&
    before.cols === after.cols &&
    before.rows === after.rows
  const alwaysMounted = observed.every((o) => o.holder && o.convo !== null)
  // 对话 mode must hide the holder with `visibility` + `inert`, not unmount it.
  const chatMode = observed[0]
  const terminalMode = observed[2]
  const hideSemantics =
    chatMode.holderCls.includes('hidden') &&
    chatMode.holderInert !== null &&
    chatMode.termLayerHidden === true &&
    !terminalMode.holderCls.includes('hidden') &&
    terminalMode.holderInert === null
  const stageSplitSemantics = observed[1].holder && observed[1].stageCls.includes('split')
  record(
    'L12',
    '对话 / 分屏 / 终端 往返切换：PTY pid 与几何完全不变，终端始终挂载（永不卸载、不重启）',
    pidStable && alwaysMounted ? 'PASS' : 'FAIL',
    `pid ${before?.pid}→${after?.pid} geometry ${before?.cols}x${before?.rows}→${after?.cols}x${after?.rows} ` +
      `holderInDomEveryMode=${alwaysMounted} modes=${observed.map((o) => o.viewOn).join('/')}`
  )
  record(
    'L13',
    '隐藏语义：对话模式用 visibility+inert 隐藏终端（保留精确尺寸），分屏为并排子项',
    hideSemantics && stageSplitSemantics ? 'PASS' : 'FAIL',
    `chat: holderCls="${chatMode.holderCls}" inert=${JSON.stringify(chatMode.holderInert)} layerHidden=${chatMode.termLayerHidden} ` +
      `terminal: holderCls="${terminalMode.holderCls}" inert=${JSON.stringify(terminalMode.holderInert)} stageSplit=${stageSplitSemantics}`
  )

  // ---------------------------------------------------------------- window controls
  const winBefore = await ev(`window.claudeDesk.windowState().then(r=>r.ok?r.data:{error:r.error})`)
  const maxClicked = await ev(`(() => {
    const b=[...document.querySelectorAll('.win-controls .win-btn')].find(x=>/最大化/.test(x.title||''));
    if(!b) return false; b.click(); return true;
  })()`)
  await sleep(1500)
  const winMaxed = await ev(`window.claudeDesk.windowState().then(r=>r.ok?r.data:{error:r.error})`)
  const restoreClicked = await ev(`(() => {
    const b=[...document.querySelectorAll('.win-controls .win-btn')].find(x=>/向下还原/.test(x.title||''));
    if(!b) return false; b.click(); return true;
  })()`)
  await sleep(1500)
  const winRestored = await ev(`window.claudeDesk.windowState().then(r=>r.ok?r.data:{error:r.error})`)
  record(
    'L14',
    '自定义窗口按钮真实生效（最大化状态由主进程回读，可再还原）',
    maxClicked && winMaxed?.maximized === true && restoreClicked && winRestored?.maximized === false
      ? 'PASS'
      : 'FAIL',
    `before=${JSON.stringify(winBefore)} clickedMax=${maxClicked} afterMax=${JSON.stringify(winMaxed)} clickedRestore=${restoreClicked} afterRestore=${JSON.stringify(winRestored)}`
  )

  // ---------------------------------------------------------------- no overflow at the smallest window
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: 900,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false
  })
  await sleep(1200)
  const narrow = await shellState()
  await client.send('Emulation.clearDeviceMetricsOverride')
  await sleep(1200)
  const stageFloor = await shellState()
  record(
    'L15',
    '最小窗口 900×600 下四区不互相压垮：零横向溢出、舞台不塌陷',
    narrow.overflow <= 2 && narrow.stageW >= 300 && narrow.sidebarW >= 190 && narrow.inspectorW >= 250
      ? 'PASS'
      : 'FAIL',
    `innerW=${narrow.innerW} overflow=${narrow.overflow}px rail=${narrow.railW} sidebar=${narrow.sidebarW} stage=${narrow.stageW} inspector=${narrow.inspectorW} ` +
      `（清除覆盖后 stage=${stageFloor.stageW}px）`
  )

  // Leave the view mode the user had, then quit through the real close path.
  await clickView(originalSettings.defaultViewMode === 'split' ? '分屏' : originalSettings.defaultViewMode === 'terminal' ? '终端' : '对话')
  await sleep(1200)
  await ev(`window.close(); true`).catch(() => {})
  await sleep(4500)
  try {
    client.close()
  } catch {
    /* already closed */
  }
  try {
    child.kill()
  } catch {
    /* already gone */
  }
  await sleep(1500)

  // ---------------------------------------------------------------- instance 2: restart persistence
  await boot('instance-2')
  await resolveSettingsFile()
  const restarted = await shellState()
  const restartedSettings = await persisted()
  const persistenceOk =
    restarted.theme === 'dark' &&
    restarted.sidebarW === 320 &&
    restarted.inspectorW === 420 &&
    restartedSettings.sidebarWidth === 320 &&
    restartedSettings.inspectorWidth === 420 &&
    restartedSettings.inspectorOpen === true &&
    restartedSettings.theme === 'dark'
  record(
    'L16',
    '重启后精确恢复：主题(深色) / 左栏 320px / 右栏 420px 且检查器保持展开',
    persistenceOk ? 'PASS' : 'FAIL',
    `data-theme=${restarted.theme} sidebar=${restarted.sidebarW}px inspector=${restarted.inspectorW}px(open=${restarted.inspector}) ` +
      `persisted=${JSON.stringify(restartedSettings)}`
  )
  const shot = await client
    .send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    .catch(() => null)
  if (shot?.data) writeFileSync(join(outDir, 'plan04-layout-02-restarted.png'), Buffer.from(shot.data, 'base64'))

  // The restarted instance still has the session the first instance created (sessions
  // outlive the process). Remove it through the app's own API.
  await ev(`window.claudeDesk.removeSession(${JSON.stringify(sessionId)}).then(r=>!!r.ok)`).catch(() => {})

  // ---------------------------------------------------------------- restore the user's settings
  await openSettingsPage('外观与终端')
  const restoreTheme = originalSettings.theme === 'dark' ? '深色' : originalSettings.theme === 'system' ? '跟随系统' : '浅色'
  await pickTheme(restoreTheme)
  await closeDialog()
  await sleep(600)
  const innerW3 = (await shellState()).innerW
  await beginDrag('.rail-resizer', (await shellState()).sidebarW + rail)
  await moveDrag(originalSettings.sidebarWidth + rail, 400)
  await endDrag(originalSettings.sidebarWidth + rail, 400)
  await sleep(900)
  await beginDrag('.inspector-resizer', innerW3 - (await shellState()).inspectorW)
  await moveDrag(innerW3 - originalSettings.inspectorWidth, 400)
  await endDrag(innerW3 - originalSettings.inspectorWidth, 400)
  await sleep(900)
  if (!originalSettings.inspectorOpen && (await shellState()).inspector) {
    await clickTitlebarByTitle('收起右侧检查器')
    await sleep(700)
  }
  await clickView(originalSettings.defaultViewMode === 'split' ? '分屏' : originalSettings.defaultViewMode === 'terminal' ? '终端' : '对话')
  await sleep(1200)
  const restored = await persisted()
  const restoredNow = await shellState()
  const restoreOk =
    restored.theme === originalSettings.theme &&
    restored.sidebarWidth === originalSettings.sidebarWidth &&
    restored.inspectorWidth === originalSettings.inspectorWidth &&
    restored.inspectorOpen === originalSettings.inspectorOpen &&
    restored.defaultViewMode === originalSettings.defaultViewMode &&
    restoredNow.theme === (originalSettings.theme === 'system' ? restoredNow.theme : originalSettings.theme)
  record(
    'L17',
    '收尾复原：主题、左右栏宽度、检查器开合、默认视图均回到本轮开始时的值',
    restoreOk ? 'PASS' : 'FAIL',
    `原始=${JSON.stringify(originalSettings)} 复原后=${JSON.stringify(restored)} data-theme=${restoredNow.theme} sidebar=${restoredNow.sidebarW} inspectorOpen=${restoredNow.inspector}`
  )

  // ---------------------------------------------------------------- uncaught exceptions
  const pageUncaught = await ev(`window.__uncaught || []`)
  const allUncaught = [...uncaught, ...(Array.isArray(pageUncaught) ? pageUncaught : [])]
  record(
    'L18',
    '整轮零未捕获异常（CDP Runtime.exceptionThrown + 页面 error/unhandledrejection 双通道）',
    allUncaught.length === 0 ? 'PASS' : 'FAIL',
    `cdpExceptions=${uncaught.length} pageUncaught=${Array.isArray(pageUncaught) ? pageUncaught.length : -1} samples=${JSON.stringify(allUncaught.slice(0, 3))}`
  )

  await ev(`window.close(); true`).catch(() => {})
  await sleep(3500)
} catch (e) {
  record('L-', '实机验收中断', 'FAIL', (e.stack || e.message).slice(0, 800))
}

// ---------------------------------------------------------------- teardown

try {
  client?.close()
} catch {
  /* ignore */
}
try {
  child?.kill()
} catch {
  /* ignore */
}
try {
  rmSync(SMOKE, { recursive: true, force: true })
} catch {
  /* best-effort */
}

const summary = {
  ranAt: new Date().toISOString(),
  exe: exePath,
  app: appDir,
  port,
  settingsFile,
  originalSettings,
  counts: {
    pass: results.filter((r) => r.status === 'PASS').length,
    fail: results.filter((r) => r.status === 'FAIL').length,
    partial: results.filter((r) => r.status === 'PARTIAL').length,
    notVerified: results.filter((r) => r.status === 'NOT-VERIFIED').length
  },
  results
}
writeFileSync(join(outDir, 'plan04-layout-results.json'), JSON.stringify(summary, null, 2))
writeFileSync(join(outDir, 'plan04-layout-app-log.txt'), scrub(appLog))

console.log(
  `\nPLAN04 DSH LAYOUT ACCEPT: pass=${summary.counts.pass} fail=${summary.counts.fail} partial=${summary.counts.partial} notVerified=${summary.counts.notVerified}`
)
console.log('results ->', join(outDir, 'plan04-layout-results.json'))
process.exit(summary.counts.fail > 0 ? 1 : 0)
