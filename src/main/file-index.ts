/**
 * Workspace file index for the Composer's `@` completion (PLAN_02 §2.3).
 *
 * Read-only and bounded by construction:
 *   - the walk is depth- and count-limited (`FILE_INDEX_MAX` entries), so a huge
 *     repository can never turn a keystroke into an unbounded scan,
 *   - build/VCS/dependency directories are skipped by name (they are never useful
 *     as an `@` target and they are what makes a naive walk explode),
 *   - the result is cached per cwd for a short TTL, so typing `@src/...` costs one
 *     scan in total, not one per character,
 *   - the index only ever holds paths relative to the session's own cwd.
 *
 * Matching is a subsequence (fuzzy) match with deterministic ranking, so `@cmp` can
 * find `src/renderer/src/components/chat/Composer.tsx`.
 */

import { readdirSync, type Dirent } from 'node:fs'
import { join, relative } from 'node:path'
import { FILE_INDEX_MAX, FILE_MATCH_MAX } from '../shared/ipc'
import type { FileMatch } from '../shared/types'

/** Directories that are never worth indexing as an `@` target. */
const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'out',
  'build',
  'release',
  'release2',
  'release-fix',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  '.parcel-cache',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  '.mypy_cache',
  '.pytest_cache',
  '.gradle',
  'target',
  'bin',
  'obj',
  '.idea',
  '.vscode',
  '.acceptance-cwd',
  '.acceptance-cwd-ime',
  '.smoke'
])

const MAX_DEPTH = 7
const CACHE_TTL_MS = 15_000

interface IndexedFile {
  /** Path relative to the cwd, forward-slashed. */
  rel: string
  name: string
  dir: string
  isDir: boolean
  /** Lower-cased rel, precomputed for matching. */
  lower: string
}

interface CacheEntry {
  entries: IndexedFile[]
  builtAt: number
  complete: boolean
}

const cache = new Map<string, CacheEntry>()

function normRel(p: string): string {
  return p.replace(/\\/g, '/')
}

/** Walk a directory breadth-first, bounded by FILE_INDEX_MAX entries. */
function buildIndex(cwd: string): CacheEntry {
  const entries: IndexedFile[] = []
  let complete = true
  const queue: Array<{ dir: string; depth: number }> = [{ dir: cwd, depth: 0 }]

  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!
    if (depth > MAX_DEPTH) continue
    let list: Dirent[]
    try {
      list = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const d of list) {
      if (entries.length >= FILE_INDEX_MAX) {
        complete = false
        break
      }
      const name = d.name
      const isDir = d.isDirectory()
      // Skip by name first: this is what keeps the walk cheap.
      if (isDir && SKIP_DIRS.has(name)) continue
      if (!isDir && SKIP_DIRS.has(name)) continue
      // Hidden files are indexed (`.env.example`, `.editorconfig` are real targets)
      // except VCS metadata, which is skipped above.
      const abs = join(dir, name)
      const rel = normRel(relative(cwd, abs))
      if (!rel || rel.startsWith('..')) continue
      entries.push({
        rel,
        name,
        dir: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '',
        isDir,
        lower: rel.toLowerCase()
      })
      if (isDir) queue.push({ dir: abs, depth: depth + 1 })
    }
    if (!complete) break
  }

  return { entries, builtAt: Date.now(), complete }
}

function indexFor(cwd: string, refresh: boolean): CacheEntry {
  const hit = cache.get(cwd)
  if (!refresh && hit && Date.now() - hit.builtAt < CACHE_TTL_MS) return hit
  const built = buildIndex(cwd)
  cache.set(cwd, built)
  // Keep the cache tiny: it only ever holds a couple of open projects.
  if (cache.size > 8) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].builtAt - b[1].builtAt)[0]
    if (oldest) cache.delete(oldest[0])
  }
  return built
}

/** Invalidate a cwd (used when the renderer asks for a fresh index). */
export function invalidateFileIndex(cwd: string): void {
  cache.delete(cwd)
}

/**
 * Subsequence match with a score. Lower is better; `null` means "no match".
 * Exact basename > basename prefix > basename substring > path substring >
 * subsequence spread across the path.
 */
function score(entry: IndexedFile, q: string): number | null {
  if (!q) return entry.isDir ? 40 : 20
  const name = entry.name.toLowerCase()
  if (name === q) return 0
  if (name.startsWith(q)) return 1
  const nameIdx = name.indexOf(q)
  if (nameIdx >= 0) return 2
  const pathIdx = entry.lower.indexOf(q)
  if (pathIdx >= 0) return 3 + pathIdx / Math.max(1, entry.lower.length)
  // Subsequence across the whole relative path (e.g. `cmp` -> `.../chat/Composer.tsx`)
  let i = 0
  let gaps = 0
  for (const ch of entry.lower) {
    if (ch === q[i]) {
      i++
      if (i === q.length) break
    } else if (i > 0) gaps++
  }
  if (i !== q.length) return null
  return 10 + gaps / Math.max(1, entry.lower.length)
}

/**
 * Fuzzy-match the workspace index.
 *
 * `query` is what the user typed after `@` (may itself contain `/` for a path walk).
 */
export function searchFiles(
  cwd: string,
  query: string,
  opts: { refresh?: boolean } = {}
): { matches: FileMatch[]; complete: boolean; indexed: number } {
  const entry = indexFor(cwd, opts.refresh === true)
  const q = normRel(query).trim().toLowerCase()
  // A trailing `/` means "open this directory", not "match this literal string".
  const dirOnly = q.endsWith('/')
  const needle = dirOnly ? q.replace(/\/+$/, '') : q

  const scored: Array<{ s: number; e: IndexedFile }> = []
  for (const e of entry.entries) {
    if (dirOnly) {
      if (needle && !e.lower.startsWith(needle + '/')) continue
      // Direct children first: `@src/` should feel like reading that folder.
      const depth = e.rel.split('/').length
      const base = needle ? needle.split('/').length + 1 : 1
      scored.push({ s: (depth - base) * 3 + (e.isDir ? 1 : 0), e })
      continue
    }
    const s = score(e, needle)
    if (s === null) continue
    scored.push({ s: s + (e.isDir ? 2 : 0), e })
  }

  scored.sort((a, b) => (a.s === b.s ? a.e.rel.length - b.e.rel.length : a.s - b.s))
  const matches: FileMatch[] = scored.slice(0, FILE_MATCH_MAX).map(({ e }) => ({
    rel: e.rel,
    name: e.name,
    dir: e.dir,
    isDir: e.isDir
  }))
  return { matches, complete: entry.complete, indexed: entry.entries.length }
}
