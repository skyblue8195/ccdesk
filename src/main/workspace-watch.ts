/**
 * Workspace change watcher (PLAN_03 §2.2.1) — makes the Diff panel refresh itself.
 *
 * Watches ONE working directory (the one the user is actually inspecting) and emits a
 * debounced ping when something inside it changes. The ping carries no diff: the
 * renderer re-reads git state through the normal, validated invokes, so a change on
 * disk can never inject content into the UI.
 *
 * Cost control, because a recursive watcher on a real repository is not free:
 *   - only one cwd is watched at a time (the active inspector's),
 *   - events inside VCS/build/dependency directories are dropped, except `.git/index`
 *     (which is exactly what moves when the user stages something),
 *   - a burst is coalesced into a single ping per debounce window,
 *   - when `fs.watch` recursive is unavailable (some platforms/filesystems), it falls
 *     back to a signature poll rather than silently doing nothing.
 */

import { existsSync, readdirSync, statSync, watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { WORKSPACE_WATCH_DEBOUNCE_MS } from '../shared/ipc'
import { log } from './logger'

/** Paths inside these are ignored: they change for reasons that are not the user's edits. */
const IGNORED_PREFIXES = [
  'node_modules/',
  'dist/',
  'out/',
  'build/',
  'release/',
  '__pycache__/',
  'coverage/',
  '.cache/',
  '.turbo/',
  '.next/',
  '.nuxt/'
]

type Ping = (watcherId: string) => void

let watcher: FSWatcher | null = null
let pollTimer: NodeJS.Timeout | null = null
let debounceTimer: NodeJS.Timeout | null = null
let current: { id: string; cwd: string; cb: Ping } | null = null
let lastSignature = ''

function isNoisy(rel: string): boolean {
  const slashed = rel.replace(/\\/g, '/')
  // `.git` churns constantly during git's own operations; the index is the one file
  // that actually signals a user-visible change (staging).
  if (slashed.startsWith('.git/')) return slashed !== '.git/index'
  return IGNORED_PREFIXES.some((p) => slashed.startsWith(p))
}

function ping(): void {
  if (!current) return
  if (debounceTimer) return
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    const entry = current
    if (!entry) return
    try {
      entry.cb(entry.id)
    } catch {
      /* a dead renderer must never break the watcher */
    }
  }, WORKSPACE_WATCH_DEBOUNCE_MS)
  debounceTimer.unref?.()
}

/** Cheap fingerprint of the tree's top two levels, for the polling fallback. */
function signature(cwd: string): string {
  const parts: string[] = []
  try {
    parts.push(String(statSync(cwd).mtimeMs))
    const top = readdirSync(cwd, { withFileTypes: true }).map((d) => d.name + (d.isDirectory() ? '/' : ''))
    top.sort()
    parts.push(top.slice(0, 400).join(','))
    for (const name of top.slice(0, 400)) {
      if (!name.endsWith('/')) continue
      const child = join(cwd, name.slice(0, -1))
      if (isNoisy(name)) continue
      try {
        parts.push(name + ':' + statSync(child).mtimeMs)
      } catch {
        /* ignore */
      }
    }
    const gitIndex = join(cwd, '.git', 'index')
    if (existsSync(gitIndex)) parts.push('gi:' + statSync(gitIndex).mtimeMs)
  } catch {
    return ''
  }
  return parts.join('|')
}

function stopAll(): void {
  if (watcher) {
    try {
      watcher.close()
    } catch {
      /* ignore */
    }
    watcher = null
  }
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  lastSignature = ''
}

/**
 * Watch `cwd` for change pings.
 *
 * `id` is echoed back on every ping so a late ping from a directory the renderer has
 * already navigated away from can be discarded by the caller.
 */
export function startWatching(id: string, cwd: string, cb: Ping): { mode: 'watch' | 'poll' | 'off' } {
  stopAll()
  if (!cwd || !existsSync(cwd)) return { mode: 'off' }
  current = { id, cwd, cb }

  try {
    watcher = watch(cwd, { recursive: true, persistent: false }, (_event, filename) => {
      if (typeof filename === 'string' && filename.length > 0 && isNoisy(filename)) return
      ping()
    })
    watcher.on('error', () => {
      // A watcher can die on some filesystems; degrade to polling instead of going silent.
      log.warn('workspace watch failed, falling back to polling')
      stopAll()
      startPolling(id, cwd, cb)
    })
    return { mode: 'watch' }
  } catch {
    startPolling(id, cwd, cb)
    return { mode: 'poll' }
  }
}

function startPolling(id: string, cwd: string, cb: Ping): void {
  current = { id, cwd, cb }
  lastSignature = signature(cwd)
  // 2.5s: the acceptance bar is "the change shows up quickly"; a poll is only ever a
  // fallback, and re-reading git state is cheap next to anything else on screen.
  pollTimer = setInterval(() => {
    const next = signature(cwd)
    if (next && next !== lastSignature) {
      lastSignature = next
      ping()
    }
  }, 2500)
  pollTimer.unref?.()
}

export function stopWatching(): void {
  current = null
  stopAll()
}

export function watchState(): { id: string; cwd: string; mode: 'watch' | 'poll' } | null {
  if (!current) return null
  return { id: current.id, cwd: current.cwd, mode: watcher ? 'watch' : 'poll' }
}
