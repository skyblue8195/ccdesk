/**
 * Real-machine screenshot capture for the packaged ClaudeDesk build — REAL STATES.
 *
 * Drives the packaged exe through the same narrow bridge the UI uses and photographs
 * genuinely distinct states, dumping text evidence next to each shot so the result is
 * verifiable without eyeballing pixels:
 *
 *   01-boot             idle shell (light theme)
 *   02-native-trust     a live native Claude Code session showing the CLI's OWN trust
 *                       prompt  -> evidence that ClaudeDesk never auto-confirms
 *   03-cli-ready        after the harness (playing the user) answers that prompt,
 *                       the native Claude Code main UI
 *   04-slash-menu       the native "/" command menu, opened by a real keystroke
 *   05-model-dock       close-up of the bottom-right model control (real model name)
 *   06-tasks            task tab
 *   07-history          native history dialog
 *   08-settings         settings dialog
 *   09-about            about / diagnostics dialog
 *
 * The harness types "/" and backspace only — no prompt is ever submitted, so no model
 * turn and no user quota is consumed. It never reads credentials and never prints
 * terminal text into logs (evidence dumps are scrubbed of anything key-shaped).
 *
 * Usage:
 *   node scripts/capture-real.mjs <exePath> <outDir> [--port 9552]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const exePath = resolve(process.argv[2] || 'release/ClaudeDesk-win-x64/ClaudeDesk.exe')
const outDir = resolve(process.argv[3] || 'docs/screenshots')
const portArgIdx = process.argv.indexOf('--port')
const port = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : 9552

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

const cwdForSession = resolve('.acceptance-cwd')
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

async function waitForTarget(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = ''
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const targets = await res.json()
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
      lastErr = `targets=${targets.map((t) => t.type).join(',')}`
    } catch (e) {
      lastErr = e.message
    }
    await sleep(500)
  }
  console.error('--- child output so far ---')
  console.error(appLog.slice(-4000))
  console.error('--- last poll error ---', lastErr)
  throw new Error('timed out waiting for CDP page target')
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

const page = await waitForTarget()
const client = await makeClient(page.webSocketDebuggerUrl)
await client.send('Page.enable')
await client.send('Runtime.enable')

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

const notes = []
function note(text) {
  notes.push(text)
  console.log('•', text)
}

async function shot(name) {
  const { data } = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, 'base64'))
  console.log('saved', `${name}.png`)
}

async function shotClip(name, box, pad = 10, scale = 2) {
  const clip = {
    x: Math.max(0, box.x - pad),
    y: Math.max(0, box.y - pad),
    width: Math.min(2000, box.w + pad * 2),
    height: box.h + pad * 2,
    scale
  }
  const { data } = await client.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    clip
  })
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, 'base64'))
  console.log('saved', `${name}.png`)
}

/** Visible text of the active xterm screen (rows joined). Read-only, not persisted raw. */
async function screenText() {
  return evalAsync(
    `(() => {
      const t = document.querySelector('.xterm');
      if (!t) return '';
      const rows = t.querySelectorAll('.xterm-rows > div');
      return [...rows].map(r => (r.textContent || '').replace(/\\u00a0/g, ' ')).join('\\n').trim();
    })()`
  )
}

/** Scrub anything key-shaped before writing evidence to disk. */
function scrub(s) {
  return String(s)
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/(ANTHROPIC|API)[_A-Z]*KEY\s*[=:]\s*\S+/gi, '$1_KEY=***')
    .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g, '***token***')
}

// ---------------------------------------------------------------- 01 boot
await sleep(3500)
await shot('01-boot')
note('01-boot: 浅色主界面，未开任何会话')

// ------------------------------------------------- 02/03 native session
let sessionId = null
try {
  const meta = await evalAsync(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(cwdForSession)}, title: '原生会话演示'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!meta || meta.error) throw new Error('createSession failed: ' + JSON.stringify(meta))
  sessionId = meta.id
  console.log('created session', sessionId)

  await sleep(1200)
  await evalAsync(
    `(() => {
      const rows = [...document.querySelectorAll('.session-item')];
      const hit = rows.find(r => /原生会话演示/.test(r.textContent||'')) || rows[0];
      if (hit) { hit.click(); return true }
      return false
    })()`
  )
  await sleep(9000)

  // 02 — the CLI's own trust prompt (ClaudeDesk deliberately does NOT answer it)
  const t02 = await screenText()
  await shot('02-native-trust')
  writeFileSync(
    join(outDir, '02-native-trust.evidence.txt'),
    scrub(
      `原生 CLI 自己的信任确认（ClaudeDesk 不自动确认）\n` +
        `hasTrustPrompt=${/trust|信任/i.test(t02)}\n` +
        `hasNoOption=${/No,\s*exit/i.test(t02)}\n` +
        `--- 终端可见文本（截断）---\n${t02.slice(0, 1200)}\n`
    )
  )
  note(`02-native-trust: 原生信任提示出现=${/trust|信任/i.test(t02)}（证明未自动确认）`)

  // The harness plays the *user* here: walk the native selector down to
  // "Yes, I trust this folder" and confirm. The product itself never does this — it
  // only forwards the very keystrokes the user typed; there is no auto-confirm path.
  if (/trust|信任/i.test(t02)) {
    const trustDir = cwdForSession
    // The menu opens with "> No, exit" highlighted, so Down moves to the Yes row.
    await evalAsync(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '\\u001b[B').then(r=>!!r.ok)`)
    await sleep(700)
    const tSelected = await screenText()
    const yesHighlighted = /Yes,\s*I\s*trust/i.test(tSelected)
    await evalAsync(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '\\r').then(r=>!!r.ok)`)
    note(
      `harness（以用户身份）在原生界面下移到「Yes, I trust this folder」并回车（选中态=${yesHighlighted}）；目录=${trustDir}`
    )
    await sleep(12000)
  }

  // 03 — native Claude Code main UI
  const t03 = await screenText()
  await shot('03-cli-ready')
  writeFileSync(
    join(outDir, '03-cli-ready.evidence.txt'),
    scrub(
      `原生 Claude Code 主界面（信任确认后）\n` +
        `trustPromptGone=${!/trust this folder/i.test(t03)}\n` +
        `--- 终端可见文本（截断）---\n${t03.slice(0, 1200)}\n`
    )
  )
  note(`03-cli-ready: 已进入原生主界面`)

  // 04 — native slash menu via a real keystroke
  await evalAsync(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '/').then(r=>!!r.ok)`)
  await sleep(2600)
  const t04 = await screenText()
  await shot('04-slash-menu')
  writeFileSync(
    join(outDir, '04-slash-menu.evidence.txt'),
    scrub(`原生 "/" 命令菜单（真实按键触发，未回车）\n--- 终端可见文本（截断）---\n${t04.slice(0, 1600)}\n`)
  )
  const menuHits = ['/help', '/model', '/status', '/resume', '/clear', '/compact'].filter((c) =>
    t04.includes(c)
  )
  note(`04-slash-menu: 菜单中可见命令 ${menuHits.join(' ') || '(未见常见命令，见 evidence)'}`)

  // Leave the menu without submitting anything.
  await evalAsync(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '\\u007f').then(r=>!!r.ok)`)
  await sleep(500)
  await evalAsync(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '\\u001b').then(r=>!!r.ok)`)
  await sleep(900)

  // 05 — model dock close-up
  const box = await evalAsync(
    `(() => { const el=document.querySelector('.model-dock'); if(!el) return null; const r=el.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height} })()`
  )
  if (box && box.w > 0) await shotClip('05-model-dock', box)
  const modelView = await evalAsync(
    `window.claudeDesk.getModel(${JSON.stringify(sessionId)}).then(r=>r.ok?r.data:{error:r.error})`
  )
  writeFileSync(
    join(outDir, '05-model-dock.evidence.json'),
    JSON.stringify({ modelView, dockLabel: await evalAsync(`(document.querySelector('.model-label')||{}).textContent||null`) }, null, 2)
  )
  note(`05-model-dock: ${JSON.stringify(modelView)}`)
} catch (e) {
  note('live session capture failed: ' + e.message)
}

// ---------------------------------------------------------------- 06 tasks
try {
  const ok = await evalAsync(
    `(() => {
      const b=[...document.querySelectorAll('.seg-btn')].find(x=>x.textContent.trim()==='任务');
      if(b){b.click();return true} return false
    })()`
  )
  await sleep(1200)
  await shot('06-tasks')
  note(`06-tasks: 任务页签已打开=${ok}`)
} catch (e) {
  note('tasks capture failed: ' + e.message)
}

// ---------------------------------------------------------------- 07 history
try {
  // back to chats so the dialog overlay reads naturally
  await evalAsync(
    `(() => { const b=[...document.querySelectorAll('.seg-btn')].find(x=>x.textContent.trim()==='对话'); if(b)b.click(); return true })()`
  )
  await sleep(600)
  const ok = await evalAsync(
    `(() => { const b=document.querySelector('.rail-foot button[title*="历史"]'); if(b){b.click();return true} return false })()`
  )
  await sleep(2200)
  await shot('07-history')
  const titles = await evalAsync(
    `(() => [...document.querySelectorAll('.dialog-title')].map(e=>e.textContent))()`
  )
  writeFileSync(join(outDir, '07-history.evidence.txt'), `opened=${ok} dialogTitles=${JSON.stringify(titles)}\n`)
  note(`07-history: opened=${ok} titles=${JSON.stringify(titles)}`)
  await evalAsync(
    `(() => { const c=[...document.querySelectorAll('.dialog-head .icon-btn')].find(b=>b.title==='关闭'); if(c)c.click(); return true })()`
  )
  await sleep(700)
} catch (e) {
  note('history capture failed: ' + e.message)
}

// ---------------------------------------------------------------- 08 settings
try {
  const ok = await evalAsync(
    `(() => { const b=document.querySelector('.rail-foot button[title*="设置"]'); if(b){b.click();return true} return false })()`
  )
  await sleep(1600)
  await shot('08-settings')
  note(`08-settings: opened=${ok}`)
  await evalAsync(
    `(() => { const c=[...document.querySelectorAll('.dialog-head .icon-btn')].find(b=>b.title==='关闭'); if(c)c.click(); return true })()`
  )
  await sleep(700)
} catch (e) {
  note('settings capture failed: ' + e.message)
}

// ---------------------------------------------------------------- 09 about
try {
  const ok = await evalAsync(
    `(() => { const b=document.querySelector('.rail-foot button[title*="关于"]'); if(b){b.click();return true} return false })()`
  )
  await sleep(2000)
  await shot('09-about')
  note(`09-about: opened=${ok}`)
} catch (e) {
  note('about capture failed: ' + e.message)
}

// ---------------------------------------------------------------- state + log
let state = null
try {
  state = await evalAsync(
    `JSON.stringify({
      title: document.title,
      theme: document.documentElement.getAttribute('data-theme'),
      railWidth: (document.querySelector('.rail')||{}).clientWidth || 0,
      hasModelDock: !!document.querySelector('.model-dock'),
      modelLabel: (document.querySelector('.model-label')||{}).textContent || null,
      sessionCount: document.querySelectorAll('.session-item').length
    })`
  )
  writeFileSync(join(outDir, 'app-state.json'), JSON.stringify(JSON.parse(state), null, 2))
} catch (e) {
  note('state dump failed: ' + e.message)
}

writeFileSync(join(outDir, 'capture-notes.txt'), notes.join('\n') + '\n')
writeFileSync(join(outDir, 'app-log.txt'), scrub(appLog.slice(-4000)))

// tidy up the demo session (does not touch the user's own sessions)
try {
  if (sessionId) await evalAsync(`window.claudeDesk.stopSession(${JSON.stringify(sessionId)}).then(()=>true)`)
} catch {
  /* ignore */
}

client.close()
try {
  child.kill()
} catch {
  /* ignore */
}
await sleep(900)
console.log('done')
process.exit(0)
