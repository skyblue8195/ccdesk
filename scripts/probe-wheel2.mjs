/**
 * Probe: two diagnostics in one run.
 *   Q1  Is `window.claudeDesk` writable? (contextBridge objects are usually frozen,
 *       which would explain why wrapping writePty observed zero calls.)
 *   Q2  Does keyboard input reach writePty at all? (sanity check on the tap)
 *   Q3  Does a REAL wheel over the terminal reach writePty, and as what bytes?
 *
 * Method: instead of wrapping the (possibly frozen) bridge, tap the renderer's
 * Runtime via a getter installed on the *terminal container*, and separately
 * record bridge calls by polling an instrumented counter installed with
 * Object.defineProperty on window (which contextBridge cannot freeze).
 *
 * Usage: node scripts/probe-wheel2.mjs <exePath> [--port n]
 */
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { resolve, join } from 'node:path'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'

const exePath = resolve(process.argv[2] || 'release/win-unpacked/ClaudeDesk.exe')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9801

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
const cwdForSession = resolve('.acceptance-cwd')
mkdirSync(cwdForSession, { recursive: true })

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(exePath, [`--remote-debugging-port=${port}`, '--remote-allow-origins=*'], {
  env,
  stdio: ['ignore', 'pipe', 'pipe']
})

async function waitPage() {
  const deadline = Date.now() + 40000
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const p = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (p) return p
    } catch {
      /* retry */
    }
    await sleep(300)
  }
  return null
}

function connect(wsUrl) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl)
    let id = 1
    const pend = new Map()
    ws.addEventListener('open', () =>
      res({
        send(m, p = {}) {
          const i = id++
          return new Promise((a, b) => {
            pend.set(i, { a, b })
            ws.send(JSON.stringify({ id: i, method: m, params: p }))
          })
        }
      })
    )
    ws.addEventListener('error', () => rej(new Error('ws error')))
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data))
      if (m.id && pend.has(m.id)) {
        const { a, b } = pend.get(m.id)
        pend.delete(m.id)
        m.error ? b(new Error(m.error.message)) : a(m.result)
      }
    })
  })
}

const pageTarget = await waitPage()
if (!pageTarget) {
  console.error('no page target')
  process.exit(3)
}
const c = await connect(pageTarget.webSocketDebuggerUrl)
await c.send('Runtime.enable')
await sleep(3000)

async function ev(expr) {
  const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 60000 })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
  return r.result.value
}

// ---- Q1: is the bridge object writable / frozen?
const q1 = await ev(`(()=>{
  const d = Object.getOwnPropertyDescriptor(window,'claudeDesk');
  let writable=null, frozen=null, replaced=false;
  try{ window.claudeDesk.writePty = function(){return Promise.resolve(true)}; writable = (window.claudeDesk.writePty.name===''); }catch(e){ writable='throw:'+e.message }
  try{ frozen = Object.isFrozen(window.claudeDesk) }catch(e){ frozen='err' }
  try{ window.__marker=1; replaced = (window.__marker===1) }catch(e){ replaced='err' }
  return {
    hasOwn: !!d, enumerable: d && d.enumerable, configurable: d && d.configurable, hasSetter: !!(d && d.set),
    writePtyAssignTookEffect: writable, isFrozen: frozen, windowWritable: replaced,
    ctor: window.claudeDesk && window.claudeDesk.constructor && window.claudeDesk.constructor.name
  };
})()`)
console.log('Q1 bridge writability:', JSON.stringify(q1))

// ---- re-tap using a defineProperty on a fresh window slot (never frozen)
await ev(`(()=>{
  window.__w = { calls:0, keys:0, wheel:0, bytes:'' };
  const bridge = window.claudeDesk;
  const proto = Object.getPrototypeOf(bridge);
  const desc = Object.getOwnPropertyDescriptor(proto, 'writePty');
  window.__desc = { hasDesc: !!desc, writable: desc && desc.writable, configurable: desc && desc.configurable };
  if (desc && desc.configurable) {
    Object.defineProperty(proto, 'writePty', {
      configurable: true,
      value: function(id, data){
        window.__w.calls++;
        if (/\\u001b\\[<(6[45]);\\d+;\\d+[Mm]/.test(String(data))) window.__w.wheel++;
        if (/[\\x00-\\x1f\\x7f]/.test(String(data))) window.__w.keys++;
        if (window.__w.bytes.length < 8000) window.__w.bytes += String(data);
        return Promise.resolve(true);
      }
    });
    window.__w.tapped = true;
  }
  return window.__w.tapped||false;
})()`)
console.log('tap installed:', await ev(`(()=>({tapped:!!window.__w.tapped, desc:window.__desc}))()`))

// ---- bring up a session and mount the terminal
const sid = await ev(
  `window.claudeDesk.createSession({cwd:${JSON.stringify(cwdForSession)},title:'wheel2'}).then(r=>r.ok?r.data.id:null)`
)
await ev(`window.claudeDesk.ensureSession(${JSON.stringify(sid)},120,30).then(r=>true)`)
await ev(`window.claudeDesk.attachSession(${JSON.stringify(sid)}).then(r=>true)`)
await sleep(4000)
await ev(`(()=>{
  const t=[...document.querySelectorAll('.session-item,.tab-scroll .tab')].find(e=>/wheel2/.test(e.textContent||''));
  if(t)t.click(); return !!t;
})()`)
await sleep(6000)

// ---- Q2: keyboard through CDP should reach writePty
await c.send('Input.dispatchKeyEvent', { type: 'keyDown', text: 'q', unmodifiedText: 'q', key: 'q', code: 'KeyQ', windowsVirtualKeyCode: 81, nativeVirtualKeyCode: 81 })
await c.send('Input.dispatchKeyEvent', { type: 'char', text: 'q', unmodifiedText: 'q', key: 'q', code: 'KeyQ', windowsVirtualKeyCode: 81, nativeVirtualKeyCode: 81 })
await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'q', code: 'KeyQ', windowsVirtualKeyCode: 81, nativeVirtualKeyCode: 81 })
await sleep(900)
const afterKey = await ev(`(()=>({calls:window.__w.calls, keys:window.__w.keys, wheel:window.__w.wheel, tail:window.__w.bytes.slice(-80).replace(/\\u001b/g,'<ESC>')}))()`)
console.log('Q2 after keypress:', JSON.stringify(afterKey))
// erase it
await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 })
await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 })
await sleep(600)

// ---- Q3: REAL wheel over the terminal
const rect = await ev(`(()=>{
  const v=document.querySelector('.xterm-viewport')||document.querySelector('.xterm');
  if(!v) return null; const r=v.getBoundingClientRect();
  return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2)};
})()`)
const beforeWheel = await ev(`window.__w.wheel`)
if (rect) {
  for (let i = 0; i < 4; i++) {
    await c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: rect.x, y: rect.y, deltaX: 0, deltaY: -120, pointerType: 'mouse' })
    await sleep(150)
  }
}
await sleep(1500)
const afterWheel = await ev(`(()=>({wheel:window.__w.wheel, calls:window.__w.calls, tail:window.__w.bytes.slice(-120).replace(/\\u001b/g,'<ESC>')}))()`)

const out = { q1, afterKey, rect, beforeWheel, afterWheel }
console.log('RESULT ' + JSON.stringify(out, null, 2))
writeFileSync(join('docs', 'acceptance', 'wheel-probe2.json'), JSON.stringify({ at: new Date().toISOString(), ...out }, null, 2))

await ev(`window.claudeDesk.stopSession(${JSON.stringify(sid)}).then(r=>true)`).catch(() => {})
await sleep(1200)
await ev(`window.claudeDesk.removeSession(${JSON.stringify(sid)}).then(r=>true)`).catch(() => {})
await sleep(800)

try {
  c.close?.()
} catch {
  /* ignore */
}
child.kill()
await sleep(1200)
process.exit(0)
