/**
 * Diagnostic v3 for input-routing isolation.
 *
 * Discovery from v2: a fresh test directory lands on Claude Code's NATIVE
 * folder-trust prompt ("No, exit / Yes, I trust this folder"). That is correct
 * behaviour — ClaudeDesk must NOT auto-confirm on the user's behalf — but it
 * means plain letters are ignored by the modal, so v1/v2 could not observe an echo.
 *
 * This variant exploits the modal itself as an observability instrument: the
 * highlighted row is rendered with a leading ">" marker. Pressing Down in A only
 * must flip A's highlight to "Yes, I trust this folder" while B keeps its
 * highlight on "No, exit". Nothing is confirmed, nothing is trusted, no config is
 * touched, no Enter is pressed and no model turn is consumed.
 *
 * Usage: node scripts/probe-echo.mjs <exePath> [port]
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const exePath = resolve(process.argv[2] || 'release/ClaudeDesk-win-x64/ClaudeDesk.exe')
const port = Number(process.argv[3] || 9479)
if (!existsSync(exePath)) {
  console.error('exe not found', exePath)
  process.exit(2)
}
const dirA = resolve('.acceptance-cwd')
const dirB = resolve('.acceptance-cwd2')
mkdirSync(dirA, { recursive: true })
mkdirSync(dirB, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(exePath, [`--remote-debugging-port=${port}`, '--remote-allow-origins=*'], {
  env,
  stdio: ['ignore', 'pipe', 'pipe']
})

async function waitTarget(t = 30000) {
  const end = Date.now() + t
  while (Date.now() < end) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`)
      const list = await r.json()
      const p = list.find((x) => x.type === 'page' && x.webSocketDebuggerUrl)
      if (p) return p
    } catch {
      /* retry */
    }
    await sleep(400)
  }
  throw new Error('no target')
}
const page = await waitTarget()
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  ws.addEventListener('open', res)
  ws.addEventListener('error', rej)
})
let seq = 1
const pend = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data.toString())
  if (m.id && pend.has(m.id)) {
    const { res, rej } = pend.get(m.id)
    pend.delete(m.id)
    m.error ? rej(new Error(m.error.message)) : res(m.result)
  }
})
function send(method, params = {}) {
  const i = seq++
  return new Promise((res, rej) => {
    pend.set(i, { res, rej })
    ws.send(JSON.stringify({ id: i, method, params }))
  })
}
await send('Runtime.enable')
await sleep(3000)
async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 60000 })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval err')
  return r.result.value
}
const j = JSON.stringify

await ev(
  `(() => {
     window.__cap = { A: '', B: '' };
     window.__ids = {};
     window.claudeDesk.onPtyData((p) => { const k = window.__ids[p.id]; if (k) window.__cap[k] += p.data });
     return true
   })()`
)

const a = await ev(`window.claudeDesk.createSession({cwd:${j(dirA)}, title:'route-A'}).then(r=>r.ok?r.data:{error:r.error})`)
const b = await ev(`window.claudeDesk.createSession({cwd:${j(dirB)}, title:'route-B'}).then(r=>r.ok?r.data:{error:r.error})`)
await ev(`window.__ids[${j(a.id)}]='A'; window.__ids[${j(b.id)}]='B'; true`)

await ev(`window.claudeDesk.attachSession(${j(a.id)}).then(()=>true)`)
await ev(`window.claudeDesk.attachSession(${j(b.id)}).then(()=>true)`)
await ev(`window.claudeDesk.ensureSession(${j(a.id)},100,30).then(r=>r.ok?true:{error:r.error})`)
await ev(`window.claudeDesk.ensureSession(${j(b.id)},100,30).then(r=>r.ok?true:{error:r.error})`)
await sleep(11000)

/** Strip ANSI so we can read the modal rows as plain text. */
function plain(s) {
  return s
    .replace(/\u001b\][^\u0007]*\u0007/g, '')
    .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '')
    .replace(/\u001b[()][AB012]/g, '')
}

const cap0 = JSON.parse(await ev(`JSON.stringify(window.__cap)`))
const a0 = plain(cap0.A)
const b0 = plain(cap0.B)
console.log('=== BASELINE ===')
console.log('A modal rows:', JSON.stringify((a0.match(/>[^\r\n]*|[^\r\n]*trust this folder/g) || []).slice(-4)))
console.log('B modal rows:', JSON.stringify((b0.match(/>[^\r\n]*|[^\r\n]*trust this folder/g) || []).slice(-4)))

// Reset accumulator, then press Down in A only.
await ev(`window.__cap = { A: '', B: '' }; true`)
await ev(`window.claudeDesk.writePty(${j(a.id)}, '\\u001b[B').then(r=>!!r.ok)`)
await sleep(2200)

const cap1 = JSON.parse(await ev(`JSON.stringify(window.__cap)`))
const a1 = plain(cap1.A)
const b1 = plain(cap1.B)
console.log('=== AFTER Down in A ===')
console.log('A delta len:', cap1.A.length, 'B delta len:', cap1.B.length)
console.log('A delta rows:', JSON.stringify((a1.match(/>[^\r\n]*|[^\r\n]*trust this folder/g) || []).slice(-4)))
console.log('B delta rows:', JSON.stringify((b1.match(/>[^\r\n]*|[^\r\n]*trust this folder/g) || []).slice(-4)))

const aMoved = /Yes, I trust this folder/.test(a1) || /No, exit/.test(a1)
const bQuiet = cap1.B.length === 0
console.log()
console.log('RESULT  A reacted to Down (input reached A):', aMoved)
console.log('RESULT  B received NOTHING (no cross-talk):', bQuiet, `(B delta bytes=${cap1.B.length})`)

writeFileSync(join('docs/acceptance', 'route-delta-A.txt'), cap1.A)
writeFileSync(join('docs/acceptance', 'route-delta-B.txt'), cap1.B)
writeFileSync(join('docs/acceptance', 'route-baseline-A.txt'), cap0.A)
writeFileSync(join('docs/acceptance', 'route-baseline-B.txt'), cap0.B)

// Leave cleanly WITHOUT confirming anything: Esc cancels the modal in both.
for (const sid of [a.id, b.id]) {
  await ev(`window.claudeDesk.writePty(${j(sid)}, '\\u001b').then(()=>true)`)
}
await sleep(1200)
for (const sid of [a.id, b.id]) {
  await ev(`window.claudeDesk.stopSession(${j(sid)}).then(()=>true)`)
  await ev(`window.claudeDesk.removeSession(${j(sid)}).then(()=>true)`)
}
ws.close()
try {
  child.kill()
} catch {
  /* ignore */
}
await sleep(500)
console.log('done')
process.exit(aMoved && bQuiet ? 0 : 1)
