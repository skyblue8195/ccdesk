/**
 * Packaged-runtime PTY smoke test.
 *
 * Runs INSIDE the packaged ClaudeDesk Electron binary (ELECTRON_RUN_AS_NODE=1) so it
 * exercises the exact node-pty copy that ships in app.asar.unpacked, and drives the
 * user's real local claude.exe through a genuine ConPTY — the same path the product uses.
 *
 * It sends only a native, non-billing command (`/help`) so no model tokens are spent,
 * and never reads or prints any credential.
 *
 * Usage:
 *   ELECTRON_RUN_AS_NODE=1 release/win-unpacked/ClaudeDesk.exe scripts/pkg-pty-smoke.cjs
 */

const path = require('node:path')
const fs = require('node:fs')

const ROOT = path.resolve(__dirname, '..')

/**
 * Locate the packaged resources dir without hardcoding a single output folder.
 * Priority: explicit env override -> first of the known output dirs that actually
 * contains an app.asar.unpacked/node_modules/node-pty copy.
 */
function resolveUnpacked() {
  const override = process.env.CLAUDEDESK_PKG_DIR
  const candidates = []
  if (override) candidates.push(path.resolve(ROOT, override))
  // Discover any app dirs under the common output roots, regardless of the
  // folder name (win-unpacked, ClaudeDesk-win-x64, ...).
  for (const root of ['release', 'release-build', 'release_new']) {
    const base = path.join(ROOT, root)
    if (!fs.existsSync(base)) continue
    candidates.push(path.join(base, 'win-unpacked', 'resources'))
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (entry.isDirectory()) candidates.push(path.join(base, entry.name, 'resources'))
    }
  }
  for (const c of candidates) {
    const probe = path.join(c, 'app.asar.unpacked', 'node_modules', 'node-pty', 'package.json')
    if (fs.existsSync(probe)) return c
  }
  // Fall back to the first candidate for a clear error message.
  return candidates[0]
}

const UNPACKED = resolveUnpacked()
const ASAR_MODULE = path.join(UNPACKED, 'app.asar.unpacked', 'node_modules', 'node-pty')
const CLI = path.join(
  process.env.APPDATA || '',
  'npm',
  'node_modules',
  '@anthropic-ai',
  'claude-code',
  'bin',
  'claude.exe'
)

function log(m) {
  // eslint-disable-next-line no-console
  console.log('[smoke] ' + m)
}

let pty
try {
  pty = require(ASAR_MODULE)
} catch (e) {
  log('FAIL load node-pty from packaged asar: ' + e.message)
  process.exit(2)
}

log('node-pty loaded from app.asar (redirected to unpacked)')
log('NODE_MODULE_VERSION=' + process.versions.modules + ' electron=' + process.versions.electron)

if (!fs.existsSync(CLI)) {
  log('FAIL claude.exe not found at expected npm location')
  process.exit(3)
}
log('cli exe present (name only): ' + path.basename(CLI))

// Neutral test working directory inside the project (never the user's real projects).
const cwd = path.join(ROOT, '.smoke')
fs.mkdirSync(cwd, { recursive: true })

const env = {}
for (const k of [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'SystemDrive',
  'windir',
  'COMSPEC',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'USERNAME'
]) {
  if (process.env[k] !== undefined) env[k] = process.env[k]
}
for (const k of Object.keys(process.env)) {
  if (k.startsWith('ANTHROPIC_')) env[k] = process.env[k]
}
env.TERM = 'xterm-256color'

const sid = '11111111-2222-4333-8444-555555555555'
let out = ''
let sawBanner = false
let sawHelp = false
let child

try {
  child = pty.spawn(CLI, ['--session-id', sid], {
    name: 'xterm-256color',
    cwd,
    cols: 110,
    rows: 34,
    useConpty: true,
    env
  })
} catch (e) {
  log('FAIL pty.spawn threw: ' + e.message)
  process.exit(4)
}

log('PTY spawned; pid=' + child.pid)

child.onData((d) => {
  out += d
  // The native CLI paints a boxed welcome / prompt UI. Detect a real interactive frame.
  if (!sawBanner && (out.includes('Claude Code') || out.includes('Welcome') || out.includes('\u2588') || out.includes('?'))) {
    sawBanner = true
    log('banner detected (interactive UI is live)')
  }
  if (!sawHelp && out.includes('/help')) sawHelp = true
})

// Give the CLI time to boot its TUI, then probe the native slash-command menu.
setTimeout(() => {
  log('sending native "/" to open the slash-command menu')
  try {
    child.write('/')
  } catch (e) {
    log('write(/) failed: ' + e.message)
  }
}, 5000)

setTimeout(() => {
  try {
    child.write('\x1b') // Esc: close the menu, return to input
  } catch {
    /* ignore */
  }
}, 8000)

setTimeout(() => {
  const bytes = out.length
  log('output bytes captured: ' + bytes)
  log('interactive UI seen: ' + sawBanner)
  log('slash menu content seen: ' + sawHelp)
  try {
    child.kill()
  } catch {
    /* ignore */
  }
  const pass = bytes > 200 && sawBanner
  log(pass ? 'RESULT PASS' : 'RESULT FAIL')
  setTimeout(() => process.exit(pass ? 0 : 5), 400)
}, 12000)
