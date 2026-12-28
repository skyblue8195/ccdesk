/**
 * Shared helper: launch acceptance suites on a THROWAWAY profile.
 *
 * `app.requestSingleInstanceLock()` is keyed on the userData directory, so passing
 * `--user-data-dir=<temp>` both (a) lets a suite run while the user's own ClaudeDesk
 * instance is open, and (b) starts from an empty profile (empty tab strip / default
 * settings) — which is required for assertions like "empty-state note after closing
 * every tab" that cannot be judged without destroying the user's own sessions.
 *
 * The temp profiles are removed on process exit. The user's real profile
 * (`%APPDATA%\claudedesk`) and the user-level CLI config (`~/.claude`) are never
 * touched — this only redirects the *app* profile directory.
 *
 * Usage in a suite:
 *   import { isoArgs } from './lib/isolate.mjs'
 *   spawn(exePath, [...base, '--remote-debugging-port=...', '--remote-allow-origins=*', ...isoArgs()])
 *
 * Opt in with `--isolate` on the command line; otherwise isoArgs() returns [].
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const made = []
let shared = null

export function isoEnabled(argv = process.argv) {
  return argv.includes('--isolate')
}

/**
 * Returns the args to append to an exe launch.
 *
 * The SAME directory is reused for every call within one suite run, so suites that
 * relaunch the app (relaunch / lifecycle / the taskview second-instance check) still
 * exercise the real single-instance lock and real settings persistence — but against
 * a throwaway profile instead of the user's own one.
 */
export function isoArgs(argv = process.argv) {
  if (!isoEnabled(argv)) return []
  if (!shared) {
    shared = mkdtempSync(join(tmpdir(), 'claudedesk-iso-'))
    made.push(shared)
  }
  return [`--user-data-dir=${shared}`]
}

/**
 * The throwaway profile path currently in use, or null when `--isolate` is off.
 *
 * Suites that assert "no ClaudeDesk process is left" need this to recognise their
 * OWN instance: counting `ClaudeDesk.exe` by image name globally would also count
 * the user's separate running instance (a different userData dir), producing a
 * false failure. Scope the process count to processes whose command line carries
 * this marker.
 */
export function isoUserDataDir(argv = process.argv) {
  const hit = isoArgs(argv).find((a) => a.startsWith('--user-data-dir='))
  return hit ? hit.slice('--user-data-dir='.length) : null
}

/**
 * Reap ONLY the processes belonging to this suite's throwaway profile.
 *
 * Why this is needed for the portable / NSIS artefacts: `ClaudeDesk-Portable-*.exe`
 * is an outermost wrapper that unpacks and re-execs the real app, so the handle we
 * spawned is NOT the process tree we care about — `child.kill()` therefore leaves
 * the inner Electron processes running. The `--user-data-dir=<temp>` marker lets us
 * stop exactly our own instance and provably never the user's separate one (that one
 * carries the real Roaming profile in its command line).
 *
 * Safe by construction: when `--isolate` is off this is a no-op, so non-isolated
 * runs keep their previous behaviour.
 */
export function reapIsolated(marker = isoUserDataDir()) {
  if (!marker) return 0
  const ps =
    `$hit = Get-CimInstance Win32_Process -Filter "Name='ClaudeDesk.exe'" | ` +
    `Where-Object { $_.CommandLine -like '*${marker}*' }; ` +
    `if ($hit) { $hit | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } }; ` +
    `($hit | Measure-Object).Count`
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000
    })
    return Number(out.trim()) || 0
  } catch {
    return 0
  }
}

process.on('exit', () => {
  // Reap first: the portable/setup artefacts leave inner Electron processes alive
  // behind their wrapper, and those lock the temp profile directory.
  try {
    reapIsolated()
  } catch {
    /* best effort */
  }
  for (const d of made) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 2 })
    } catch {
      /* locked; OS will clean temp eventually */
    }
  }
})
