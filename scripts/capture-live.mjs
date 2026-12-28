/**
 * Real-machine screenshot capture for the packaged ClaudeDesk build — LIVE variant.
 *
 * Unlike capture.mjs (which only photographs the idle shell), this script drives the
 * packaged app through the SAME narrow bridge the UI uses to stand up a real Claude
 * Code session, selects it, lets the CLI paint its native UI, then photographs:
 *
 *   01-boot            idle shell
 *   02-session   a live native Claude Code session in the centre pane
 *   03-slash-menu      the native "/" command menu (opened by a real keystroke)
 *   04-model-dock      close-up of the bottom-right model control + real model name
 *   05-history         native history dialog
 *   06-settings        settings dialog
 *
 * It only types "/" and a backspace — no prompt is submitted, so no model turn (and no
 * user quota) is consumed. It never reads credentials and never prints terminal text.
 *
 * Usage:
 *   node scripts/capture-live.mjs <exePath> <outDir> [--port 9338]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs } from './lib/isolate.mjs'

const exePath = resolve(process.argv[2] || 'release-build/win-unpacked/ClaudeDesk.exe')
const outDir = resolve(process.argv[3] || 'docs/screenshots')
const portArgIdx = process.argv.indexOf('--port')
const port = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : 9338

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

const cwdForSession = resolve('.acceptance-cwd')
mkdirSync(cwdForSession, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const child = spawn(exePath, [`--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...isoArgs()], {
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

/**
 * Capture a screenshot with a hard timeout.
 *
 * `Page.captureScreenshot` can sit forever when the compositor stops producing
 * frames (window occluded / hidden behind another window) — the acceptance
 * suites already guard against this; this capture script needs the same guard so
 * a wedged frame can never hang the whole run. On timeout we record and skip the
 * shot instead of writing a placeholder image.
 */
async function shot(name, timeoutMs = 12000) {
  try {
    // Ask the renderer to raise its own window first: the packaged window often
    // starts occluded behind the terminal, which makes the compositor stop
    // producing frames and wedges captureScreenshot.
    await client.send('Page.bringToFront').catch(() => {})
    await sleep(400)
    const { data } = await Promise.race([
      client.send('Page.captureScreenshot', { format: 'png', fromSurface: true }),
      sleep(timeoutMs).then(() => {
        throw new Error('captureScreenshot timed out (window occluded)')
      })
    ])
    const file = join(outDir, `${name}.png`)
    writeFileSync(file, Buffer.from(data, 'base64'))
    console.log('saved', file)
  } catch (e) {
    console.log(`[WARN] screenshot ${name}.png not captured — ${e.message}`)
  }
}

// Land on a settled idle state first.
await sleep(3500)
await shot('01-boot')

// --- stand up a real native session --------------------------------------
let sessionId = null
try {
  const meta = await evalAsync(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(cwdForSession)}, title: '原生会话演示'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (meta && !meta.error) {
    sessionId = meta.id
    console.log('created session', sessionId)
    // The rail refreshes on the status push; click the row to bind the view.
    await sleep(1500)
    await evalAsync(
      `(() => {
        const rows = [...document.querySelectorAll('.session-item')];
        const hit = rows.find(r => /原生会话演示/.test(r.textContent||'')) || rows[0];
        if (hit) { hit.click(); return true }
        return false
      })()`
    )
    // Let the terminal mount, fit and spawn the PTY, then let the CLI paint.
    await sleep(9000)
    await shot('02-session')

    // --- open the NATIVE slash-command menu with a real keystroke --------
    await evalAsync(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '/').then(r=>!!r.ok)`)
    await sleep(2200)
    await shot('03-slash-menu')

    // Back out of the menu without submitting anything.
    await evalAsync(`window.claudeDesk.writePty(${JSON.stringify(sessionId)}, '\\u007f').then(r=>!!r.ok)`)
    await sleep(600)

    // --- model dock close-up ---------------------------------------------
    const box = await evalAsync(
      `(() => { const el=document.querySelector('.model-dock'); if(!el) return null; const r=el.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height} })()`
    )
    if (box && box.w > 0) {
      const pad = 10
      const clip = {
        x: Math.max(0, box.x - pad),
        y: Math.max(0, box.y - pad),
        width: Math.min(1800, box.w + pad * 2),
        height: box.h + pad * 2,
        scale: 2
      }
      try {
        const { data } = await Promise.race([
          client.send('Page.captureScreenshot', { format: 'png', fromSurface: true, clip }),
          sleep(12000).then(() => {
            throw new Error('captureScreenshot timed out (window occluded)')
          })
        ])
        writeFileSync(join(outDir, '04-model-dock.png'), Buffer.from(data, 'base64'))
        console.log('saved', join(outDir, '04-model-dock.png'))
      } catch (e) {
        console.log(`[WARN] screenshot 04-model-dock.png not captured — ${e.message}`)
      }
    }

    const modelView = await evalAsync(
      `window.claudeDesk.getModel(${JSON.stringify(sessionId)}).then(r=>r.ok?r.data:{error:r.error})`
    )
    writeFileSync(join(outDir, 'model-view.json'), JSON.stringify(modelView, null, 2))
    console.log('model view:', JSON.stringify(modelView))
  } else {
    console.warn('session not created:', JSON.stringify(meta))
  }
} catch (e) {
  console.warn('live session capture failed:', e.message)
}

// --- open the history dialog ---------------------------------------------
try {
  await evalAsync(
    `(() => { const b=document.querySelector('.rail-foot button[title*="历史"]'); if(b){b.click();return true} return false })()`
  )
  await sleep(1500)
  await shot('05-history')
  await evalAsync(`(() => { const c=document.querySelector('.dialog-close, .dlg-close, [title="关闭"]'); if(c)c.click(); return true })()`)
  await sleep(600)
} catch (e) {
  console.warn('history capture failed', e.message)
}

// --- open the settings dialog --------------------------------------------
try {
  await evalAsync(
    `(() => { const b=document.querySelector('.rail-foot button[title*="设置"]'); if(b){b.click();return true} return false })()`
  )
  await sleep(1400)
  await shot('06-settings')
} catch (e) {
  console.warn('settings capture failed', e.message)
}

// --- collect a small state dump as evidence ------------------------------
try {
  const info = await client.send('Runtime.evaluate', {
    expression: `JSON.stringify({
      title: document.title,
      theme: document.documentElement.getAttribute('data-theme'),
      railWidth: (document.querySelector('.rail')||{}).clientWidth || 0,
      hasModelDock: !!document.querySelector('.model-dock'),
      modelLabel: (document.querySelector('.model-label')||{}).textContent || null,
      sessionCount: document.querySelectorAll('.session-item').length
    })`,
    returnByValue: true
  })
  writeFileSync(join(outDir, 'app-state.json'), JSON.stringify(JSON.parse(info.result.value), null, 2))
  console.log('state:', info.result.value)
} catch (e) {
  console.warn('state dump failed', e.message)
}

// --- tidy up the demo session (does not touch the user's own sessions) ----
try {
  if (sessionId) await evalAsync(`window.claudeDesk.stopSession(${JSON.stringify(sessionId)}).then(()=>true)`)
} catch {
  /* ignore */
}

writeFileSync(join(outDir, 'app-log.txt'), appLog.slice(-8000))
client.close()
try {
  child.kill()
} catch {
  /* ignore */
}
await sleep(800)
console.log('done')
process.exit(0)
