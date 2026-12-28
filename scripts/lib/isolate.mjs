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

process.on('exit', () => {
  for (const d of made) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 2 })
    } catch {
      /* locked; OS will clean temp eventually */
    }
  }
})
