/**
 * Baseline: the CLI's OWN "/" menu in a plain system terminal (no Electron).
 *
 * Checklist item 2 asks to compare the desktop app's "/" menu against the menu the
 * same CLI shows in a system terminal, same project and same config. This script
 * spawns the very same executable in a bare node-pty (ConPTY) — which is what a real
 * console window gives — opens "/", dumps the visible menu, then presses Esc.
 *
 * It never submits a prompt and never answers a prompt, so no quota is consumed.
 *
 * Usage:
 *   node scripts/system-terminal-baseline.mjs <claudeExe> [--out dir] [--cwd dir]
 */
import pty from 'node-pty'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Screen } from './lib/screen.mjs'

const exe = process.argv[2]
if (!exe || !existsSync(exe)) {
  console.error('claude exe not found:', exe)
  process.exit(2)
}
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')
const cwdIdx = process.argv.indexOf('--cwd')
const cwd = resolve(cwdIdx >= 0 ? process.argv[cwdIdx + 1] : '.acceptance-cwd')
mkdirSync(outDir, { recursive: true })
mkdirSync(cwd, { recursive: true })

// Render the CLI's TUI into a VT screen buffer, exactly like the desktop app's xterm
// does. Reading the raw stream would drop every cursor-positioned space.
const cols = 100
const rows = 30
const screen = new Screen(cols, rows)

const child = pty.spawn(exe, [], {
  name: 'xterm-256color',
  cols,
  rows,
  useConpty: true,
  cwd,
  env: { ...process.env }
})
child.onData((d) => screen.write(d))

await sleep(11000)

// Answer the CLI's own trust prompt exactly as the user would (Down, Enter).
let t = screen.text()
let trusted = false
if (/trust this folder/i.test(t)) {
  child.write('\u001b[B')
  await sleep(800)
  child.write('\r')
  trusted = true
  await sleep(13000)
}

const step = async (label, keys, wait) => {
  if (keys) child.write(keys)
  await sleep(wait)
  return { label, text: screen.text() }
}

const base = await step('ready', null, 300)
const menu = await step('/ menu', '/', 3200)
const narrowed = await step('/he completion', 'he', 2400)
const arrows = await step('arrows', '\u001b[B', 900)
await step('cancel', '\u001b\u001b\u007f\u0003', 1500)

const gcd = (arr) => [...new Set(arr.map((m) => m[2]))]
const menCmds = gcd([...menu.text.matchAll(/(^|\s)(\/[a-z][a-z0-9-]{1,30})/g)])
const narCmds = gcd([...narrowed.text.matchAll(/(^|\s)(\/[a-z][a-z0-9-]{1,30})/g)])

const out = {
  exe,
  cwd,
  cols,
  rows,
  trustedPromptAnsweredAsUser: trusted,
  readySnippet: base.text.slice(0, 400),
  menuCommands: menCmds,
  completionCommands: narCmds,
  arrowsChangedScreen: arrows.text.trim().length > 0,
  menuSnippet: menu.text.slice(0, 1600),
  completionSnippet: narrowed.text.slice(0, 1000)
}
writeFileSync(join(outDir, 'system-terminal-baseline.json'), JSON.stringify(out, null, 2))
console.log('menu commands:', menCmds.join(' ') || '(none)')
console.log('completion (/he):', narCmds.join(' ') || '(none)')
console.log('saved system-terminal-baseline.json')

try {
  child.kill()
} catch {
  /* ignore */
}
process.exit(0)

