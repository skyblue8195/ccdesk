// Plain-Node PTY smoke test (no Electron). Validates that node-pty can load
// and spawn a real ConPTY process, and that it echoes the expected marker.
// This mirrors the App's spawn path: name 'xterm-256color', useConpty: true.
import pty from 'node-pty'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

console.log('node      :', process.version, process.platform, process.arch)
try {
  const pkgPath = require.resolve('node-pty/package.json')
  console.log('node-pty  :', JSON.parse(readFileSync(pkgPath, 'utf8')).version)
} catch (e) {
  console.error('node-pty not resolvable:', e.message)
  process.exit(2)
}

const shell = process.env.ComSpec || 'cmd.exe'
const marker = 'PTY_SMOKE_OK'
let out = ''
let settled = false

const child = pty.spawn(shell, ['/c', `echo ${marker}`], {
  name: 'xterm-256color',
  cols: 80,
  rows: 24,
  useConpty: true,
  cwd: process.cwd(),
  env: { ...process.env },
})

child.onData((d) => { out += d })

child.onExit(({ exitCode }) => {
  if (settled) return
  settled = true
  const has = out.includes(marker)
  console.log('exit code :', exitCode)
  console.log('has marker:', has)
  console.log('\nRESULT:', has && exitCode === 0 ? 'PTY_OK' : 'PTY_FAIL')
  process.exit(has && exitCode === 0 ? 0 : 3)
})

setTimeout(() => {
  if (settled) return
  settled = true
  try { child.kill() } catch {}
  console.log('TIMEOUT waiting for PTY output')
  console.log('\nRESULT: PTY_TIMEOUT')
  process.exit(4)
}, 15000)
