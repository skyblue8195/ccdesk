// Standalone CLI probe: print the resolved Claude Code CLI + version.
// Run after `npm run build` so out/main/index.js (and its chunks) exist.
// Uses a child process to avoid pulling Electron-only imports into plain Node.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const APPDATA = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')

function firstExisting(paths) {
  for (const p of paths) if (p && existsSync(p)) return p
  return null
}

const candidates = [
  process.env.CLAUDE_CODE_EXECUTABLE,
  join(APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
  join(APPDATA, 'npm', 'claude.exe'),
  join(APPDATA, 'npm', 'claude.cmd'),
  join(homedir(), '.local', 'bin', 'claude.exe'),
  join(homedir(), '.claude', 'local', 'claude.exe'),
]

const found = firstExisting(candidates)

function probeVersion(exe) {
  return new Promise((resolveP) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; resolveP(v) } }
    const child = spawn(exe, ['--version'], {
      shell: /\.(cmd|bat)$/i.test(exe),
      windowsHide: true,
      env: process.env,
    })
    let out = ''
    child.stdout.on('data', (d) => (out += d.toString()))
    child.stderr.on('data', (d) => (out += d.toString()))
    child.on('error', () => finish(null))
    child.on('close', () => finish(out.trim() || null))
    setTimeout(() => { try { child.kill() } catch {} ; finish(out.trim() || null) }, 15000)
  })
}

console.log('platform   :', process.platform, process.arch)
console.log('node       :', process.version)
console.log('APPDATA    :', APPDATA)
console.log('candidates :')
for (const c of candidates) {
  if (!c) continue
  console.log('  ', existsSync(c) ? '[ ok ]' : '[miss]', c)
}
console.log('resolved   :', found || '(none)')

if (!found) {
  console.error('\nRESULT: NOT_FOUND — no Claude Code CLI executable located.')
  process.exit(2)
}

const version = await probeVersion(found)
console.log('version    :', version || '(no output)')
console.log('\nRESULT:', version ? 'OK' : 'FOUND_BUT_NO_VERSION')

// Best-effort: report the model recorded in the user's Claude config, if any.
const cfg = join(homedir(), '.claude.json')
try {
  if (existsSync(cfg)) {
    const raw = JSON.parse(readFileSync(cfg, 'utf8'))
    const m = raw?.model || raw?.globalConfig?.model || null
    console.log('config model:', m || '(unset)')
  }
} catch { /* ignore */ }

process.exit(version ? 0 : 3)
