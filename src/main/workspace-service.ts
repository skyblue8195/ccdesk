/**
 * Workspace service (PLAN_03 §2.1) — the read-only engineering surface.
 *
 * Gives the inspector a file tree, a read-only file preview and a live git view of
 * the ACTIVE session's own working directory, without ever handing the renderer a
 * path it could turn into an escape.
 *
 * Three rules, all enforced here:
 *
 *  1. **Confinement.** Every request is resolved against the session cwd and then
 *     checked twice: on the literal path, and on the REAL path of the nearest existing
 *     ancestor. The second check is what stops a symlink (or a junction — which is how
 *     Windows usually does this) from walking out of the workspace. Absolute paths,
 *     `..` segments, control characters and `:` (ADS-style) names are refused outright.
 *
 *  2. **No shell.** Git is invoked with `execFile('git', [args], { cwd })` — an argv
 *     array, never a concatenated command string — so a filename containing quotes,
 *     spaces or `;` cannot become a command. A `--` separator always precedes any
 *     user-influenced argument, so a path starting with `-` cannot be read as an option
 *     either. Every call is bounded by a timeout and a `maxBuffer`, so a wedged git
 *     cannot stall the app.
 *
 *  3. **No invention.** Branch names, ahead/behind counts, changed paths and diff lines
 *     all come from the real `git` binary. A directory outside a repo is reported as
 *     exactly that; a file we could not read is reported as unreadable, never as empty;
 *     an ignored file is reported as ignored instead of being shown as a "new file".
 *
 * Git paths are read at the REPOSITORY ROOT and converted to cwd-relative here, because
 * `git status` reports paths differently depending on where it runs from; pinning it
 * removes that ambiguity.
 */

import { execFile } from 'node:child_process'
import {
  closeSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
  type Dirent,
  type Stats
} from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  GIT_TIMEOUT_MS,
  WORKSPACE_CHANGES_MAX,
  WORKSPACE_DIFF_HUNKS_MAX,
  WORKSPACE_DIFF_LINES_MAX,
  WORKSPACE_DIFF_MAX_CHARS,
  WORKSPACE_DIR_MAX,
  WORKSPACE_PREVIEW_MAX,
  WORKSPACE_PREVIEW_READ_MAX
} from '../shared/ipc'
import type {
  FilePreview,
  GitChange,
  GitDiff,
  GitDiffHunk,
  GitDiffLine,
  GitFileState,
  GitStatus,
  WorkspaceEntry,
  WorkspaceListing
} from '../shared/types'
import { log } from './logger'

/**
 * Directories the tree keeps COLLAPSED by default.
 *
 * They are still listed (opening `dist/` on purpose is legitimate), just never walked
 * automatically — which is what keeps expanding a node cheap and the tree readable.
 */
const COLLAPSED_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'out',
  'build',
  'release',
  '__pycache__',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  '.venv',
  'venv',
  'target',
  'obj',
  '.idea',
  '.vscode'
])

const GIT_MAX_BUFFER = 8 * 1024 * 1024

// ---------------------------------------------------------------- path safety

export interface Resolved {
  ok: true
  abs: string
  /** Path relative to cwd, forward-slashed ('' for the cwd itself). */
  rel: string
}

export type ResolveOutcome = Resolved | { ok: false; error: string }

function toSlashes(p: string): string {
  return p.replace(/\\/g, '/')
}

/** Case-insensitive comparison on Windows, exact elsewhere. */
function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/**
 * The real path of the nearest existing ancestor of `p`.
 *
 * Used for the escape check: a path that does not exist yet cannot be realpath'd, but
 * its parent can — and if the parent is inside the workspace, so will the child be.
 */
function realAncestor(p: string): string {
  let cur = p
  for (let i = 0; i < 64; i++) {
    try {
      return realpathSync(cur)
    } catch {
      const up = resolve(cur, '..')
      if (up === cur) break
      cur = up
    }
  }
  return ''
}

/**
 * Resolve a renderer-supplied relative path inside the session's working directory.
 *
 * Returns an outcome rather than throwing, so each IPC handler can answer with an
 * `IpcResult` error the UI is able to show.
 */
export function resolveInside(cwd: string, rel: unknown): ResolveOutcome {
  if (typeof rel !== 'string') return { ok: false, error: '路径必须是字符串' }

  const rootReal = realAncestor(cwd)
  if (!rootReal) return { ok: false, error: '工作目录不可用' }
  const literalRoot = resolve(rootReal, '.')

  const raw = rel.trim()
  // `''` is the cwd itself — a legal request (expand the tree root).
  if (raw.length === 0) return { ok: true, abs: literalRoot, rel: '' }

  // Control characters (including NUL) have no legitimate use in a path we hand to the
  // filesystem; `:` would let a caller reach an NTFS alternate data stream.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(raw)) return { ok: false, error: '路径包含控制字符' }
  const slashed = toSlashes(raw)
  if (slashed.includes(':')) return { ok: false, error: '路径不合法' }
  if (isAbsolute(raw) || isAbsolute(slashed)) return { ok: false, error: '不接受绝对路径' }

  const segments = slashed.split('/').filter((s) => s.length > 0 && s !== '.')
  if (segments.some((s) => s === '..')) return { ok: false, error: '路径不得越出工作目录' }
  if (segments.length === 0) return { ok: true, abs: literalRoot, rel: '' }

  const abs = resolve(literalRoot, segments.join('/'))

  // Literal containment first: cheap, and it rejects the obvious cases even when the
  // realpath check below cannot run at all.
  if (!(abs === literalRoot || abs.startsWith(literalRoot + sep))) {
    return { ok: false, error: '路径不得越出工作目录' }
  }
  // Real containment: catches a symlink/junction pointing outside the workspace.
  const realTarget = realAncestor(abs)
  if (!realTarget) return { ok: false, error: '路径不可访问' }
  if (!(realTarget === literalRoot || realTarget.startsWith(literalRoot + sep))) {
    return { ok: false, error: '路径指向工作目录之外' }
  }

  const relOut = toSlashes(relative(literalRoot, realTarget))
  if (relOut.startsWith('..')) return { ok: false, error: '路径不得越出工作目录' }
  return { ok: true, abs: realTarget, rel: relOut }
}

// ------------------------------------------------------------------ run git

interface GitRun {
  /** True only when git exited 0. */
  ok: boolean
  stdout: string
  stderr: string
  status: number
  error: string
}

/**
 * Run one git command. Never a shell, always an argv array, always bounded.
 *
 * `git status`/`git diff` print advisory warnings (CRLF conversion, for instance) on
 * stderr. Those are kept out of the UI: they are about git's own behaviour and would
 * only add noise to a review pane.
 */
function runGit(cwd: string, args: string[]): Promise<GitRun> {
  return new Promise<GitRun>((resolveRun) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER,
        windowsHide: true,
        // Never let git open an editor or a pager on our behalf, and never prompt.
        env: { ...process.env, GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' }
      },
      (err, stdout, stderr) => {
        const e = err as (Error & { code?: number | string; killed?: boolean }) | null
        const timedOut = !!e && e.killed === true
        const code = e ? (typeof e.code === 'number' ? e.code : -1) : 0
        resolveRun({
          ok: !e,
          stdout: stdout || '',
          stderr: (stderr || '').trim(),
          status: code,
          error: timedOut
            ? `git 超时（${GIT_TIMEOUT_MS}ms 内未返回，已放弃本次读取）`
            : e
              ? (stderr || '').trim().slice(0, 160) || 'git 调用失败'
              : ''
        })
      }
    )
  })
}

/** Repository top level for a directory, or null when it is not inside a repo. */
async function repoRoot(cwd: string): Promise<string | null> {
  const r = await runGit(cwd, ['rev-parse', '--show-toplevel'])
  if (!r.ok) return null
  const root = r.stdout.trim()
  return root.length > 0 ? root.replace(/[\\/]+$/, '') : null
}

// --------------------------------------------------------------- git status

interface RawChange {
  path: string
  orig?: string
  x: string
  y: string
}

interface StatusParse {
  branch: string | null
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  changes: RawChange[]
  truncated: boolean
}

/**
 * Parse `git status --porcelain=v2 --branch -z`.
 *
 * The `-z` form is used deliberately: a path containing a space, a quote or a newline
 * would otherwise need git's C-style unquoting rules, which are easy to get subtly
 * wrong — and a mis-parsed path in a *review* pane is worse than no path at all. With
 * `-z`, fields are NUL-separated verbatim, and a rename/copy record is followed by its
 * original path as one extra field.
 */
function parsePorcelainV2(out: string): StatusParse {
  const res: StatusParse = {
    branch: null,
    detached: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    changes: [],
    truncated: false
  }
  const fields = out.split('\u0000')
  for (let i = 0; i < fields.length; i++) {
    const line = fields[i]
    if (!line) continue

    if (line.startsWith('# ')) {
      const body = line.slice(2)
      if (body.startsWith('branch.head ')) {
        const v = body.slice('branch.head '.length).trim()
        res.detached = v === '(detached)'
        res.branch = v || null
      } else if (body.startsWith('branch.upstream ')) {
        res.upstream = body.slice('branch.upstream '.length).trim() || null
      } else if (body.startsWith('branch.ab ')) {
        const m = /\+(\d+)\s+-(\d+)/.exec(body)
        if (m) {
          res.ahead = Number(m[1]) || 0
          res.behind = Number(m[2]) || 0
        }
      }
      continue
    }

    if (line.startsWith('? ')) {
      if (res.changes.length >= WORKSPACE_CHANGES_MAX) {
        res.truncated = true
        continue
      }
      res.changes.push({ path: line.slice(2), x: '?', y: '?' })
      continue
    }
    if (line.startsWith('! ')) continue // ignored paths are not workspace changes

    if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const kind = line[0]
      // `1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>`
      // `2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>` (+ orig path field)
      const parts = line.split(' ')
      const xy = parts[1] || '..'
      const pathStart = kind === '1' ? 8 : 9
      const path = parts.slice(pathStart).join(' ')
      let orig: string | undefined
      if (kind === '2') {
        const next = fields[i + 1]
        if (next !== undefined) {
          orig = next
          i++
        }
      }
      if (res.changes.length >= WORKSPACE_CHANGES_MAX) {
        res.truncated = true
        continue
      }
      res.changes.push({ path, orig, x: xy[0] || '.', y: xy[1] || '.' })
      continue
    }

    if (line.startsWith('u ')) {
      // Unmerged: `u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>`
      const parts = line.split(' ')
      const xy = parts[1] || 'UU'
      const path = parts.slice(10).join(' ')
      if (res.changes.length >= WORKSPACE_CHANGES_MAX) {
        res.truncated = true
        continue
      }
      res.changes.push({ path, x: xy[0] || 'U', y: xy[1] || 'U' })
    }
  }
  return res
}

/** Map one porcelain status pair to a state + short marker. */
function classify(x: string, y: string): { state: GitFileState; mark: string } {
  if (x === '?' || y === '?') return { state: 'untracked', mark: '??' }
  if (x === 'U' || y === 'U') return { state: 'conflicted', mark: 'U' }
  // The worktree side is what the reviewer is looking at, so it wins when both moved.
  const primary = y !== '.' ? y : x
  switch (primary) {
    case 'A':
      return { state: 'added', mark: 'A' }
    case 'D':
      return { state: 'deleted', mark: 'D' }
    case 'R':
      return { state: 'renamed', mark: 'R' }
    case 'C':
      return { state: 'copied', mark: 'C' }
    default:
      return { state: 'modified', mark: 'M' }
  }
}

/** Priority order used when a DIRECTORY aggregates its changed descendants. */
const MARK_PRIORITY = ['U', 'D', 'A', 'R', 'C', 'M', '??'] as const

function strongestMark(marks: Iterable<string>): string {
  let best = ''
  let bestIdx: number = MARK_PRIORITY.length
  for (const m of marks) {
    const idx = MARK_PRIORITY.indexOf(m as (typeof MARK_PRIORITY)[number])
    if (idx >= 0 && idx < bestIdx) {
      bestIdx = idx
      best = m
    }
  }
  return best
}

/**
 * Short-lived status cache.
 *
 * Expanding a tree node asks for a listing, and a listing wants git markers — without a
 * cache, opening a folder means one `git status` per node. One second is short enough
 * that a fresh edit still shows up on the next refresh, and the renderer's explicit
 * refresh bypasses it entirely.
 */
const STATUS_TTL_MS = 1000
let statusCache: { cwd: string; at: number; data: GitStatusResult } | null = null

export interface GitStatusResult {
  status: GitStatus
  /** cwd-relative file path (lower-cased, forward-slashed) -> marker. */
  marks: Map<string, string>
  /** cwd-relative DIRECTORY path (lower-cased) -> aggregated marker. */
  dirMarks: Map<string, string>
}

function emptyResult(note: string): GitStatusResult {
  return {
    status: {
      isRepo: false,
      root: null,
      branch: null,
      detached: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      changes: [],
      truncated: false,
      note
    },
    marks: new Map(),
    dirMarks: new Map()
  }
}

async function computeStatus(cwd: string): Promise<GitStatusResult> {
  const root = await repoRoot(cwd)
  if (!root) return emptyResult('当前目录不在 Git 仓库中（这不是错误：文件树与只读预览仍可用）')

  // Always run status from the repository root, then convert paths to cwd-relative.
  const res = await runGit(root, [
    'status',
    '--porcelain=v2',
    '--branch',
    '--untracked-files=all',
    '-z',
    '--',
    '.'
  ])
  if (!res.ok) return emptyResult('无法读取 Git 状态：' + (res.error || '未知原因'))

  const parsed = parsePorcelainV2(res.stdout)
  const cwdAbs = realAncestor(cwd) || resolve(cwd)

  const changes: GitChange[] = []
  const marks = new Map<string, string>()
  const dirMarks = new Map<string, string>()

  for (const c of parsed.changes) {
    // Paths come back repository-root-relative; keep only what is under the session cwd.
    const abs = resolve(root, c.path)
    const relRaw = relative(cwdAbs, abs)
    if (!relRaw || relRaw.startsWith('..') || isAbsolute(relRaw)) continue
    const rel = toSlashes(relRaw)
    const { state, mark } = classify(c.x, c.y)
    // An untracked path is in NO index entry, so it belongs in the "unstaged / new"
    // bucket. Reporting it as neither staged nor unstaged would make the panel drop it
    // entirely — a brand-new file is exactly what a reviewer most needs to see.
    const untracked = c.x === '?' || c.y === '?'
    const change: GitChange = {
      rel,
      state,
      mark,
      staged: !untracked && c.x !== '.',
      unstaged: untracked || c.y !== '.',
      ...(c.orig ? { origRel: toSlashes(c.orig) } : {})
    }
    changes.push(change)
    marks.set(rel.toLowerCase(), mark)

    // Roll the marker up so the tree can decorate parent folders too: walk the path's
    // ancestors once, here, instead of rescanning the change list per directory.
    const parts = rel.split('/')
    for (let i = 1; i < parts.length; i++) {
      const dirKey = parts.slice(0, i).join('/').toLowerCase()
      const prev = dirMarks.get(dirKey)
      dirMarks.set(dirKey, prev ? strongestMark([prev, mark]) : mark)
    }
  }

  const status: GitStatus = {
    isRepo: true,
    root,
    branch: parsed.branch,
    detached: parsed.detached,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    changes,
    truncated: parsed.truncated,
    note: parsed.truncated
      ? `变更文件超过 ${WORKSPACE_CHANGES_MAX} 个，已截断显示`
      : '来自本机 git 的真实状态'
  }
  return { status, marks, dirMarks }
}

export async function getGitStatus(cwd: string, force = false): Promise<GitStatusResult> {
  const now = Date.now()
  if (!force && statusCache && samePath(statusCache.cwd, cwd) && now - statusCache.at < STATUS_TTL_MS) {
    return statusCache.data
  }
  const fresh = await computeStatus(cwd)
  statusCache = { cwd, at: now, data: fresh }
  return fresh
}

/** Drop the short-lived cache (the renderer's explicit refresh path). */
export function invalidateWorkspaceCache(): void {
  statusCache = null
}

// -------------------------------------------------------------- list a dir

export async function listDir(cwd: string, rel: string): Promise<WorkspaceListing> {
  const target = resolveInside(cwd, rel)
  if (!target.ok) {
    return {
      cwd,
      rel: typeof rel === 'string' ? rel : '',
      entries: [],
      truncated: false,
      gitAvailable: false,
      note: target.error
    }
  }

  let dirents: Dirent[]
  try {
    dirents = readdirSync(target.abs, { withFileTypes: true })
  } catch (e) {
    return {
      cwd,
      rel: target.rel,
      entries: [],
      truncated: false,
      gitAvailable: false,
      note: '无法读取该目录：' + (e as Error).message.slice(0, 120)
    }
  }

  const git = await getGitStatus(cwd)
  let truncated = false
  const entries: WorkspaceEntry[] = []

  for (const d of dirents) {
    if (entries.length >= WORKSPACE_DIR_MAX) {
      truncated = true
      break
    }
    const name = d.name
    const childRel = target.rel ? `${target.rel}/${name}` : name
    const key = childRel.toLowerCase()

    /*
     * A symlink or a Windows junction is NOT reported as a directory by `dirents`
     * (Node surfaces reparse points as symbolic links), so classifying by
     * `isDirectory()` alone would quietly treat a linked folder as a file. On Windows,
     * junctions are also the usual way a path escapes a workspace, so both questions —
     * "is it a directory?" and "does it stay inside?" — are answered by the same
     * resolution the rest of the service uses.
     */
    const isLink = d.isSymbolicLink()
    let isDir = d.isDirectory()
    let escaped = false
    if (isLink) {
      const probe = resolveInside(cwd, childRel)
      if (!probe.ok) {
        escaped = true
      } else if (!isDir) {
        try {
          isDir = statSync(probe.abs).isDirectory()
        } catch {
          isDir = false
        }
      }
    }

    const entry: WorkspaceEntry = { name, rel: childRel, isDir }
    if (isLink) entry.symlink = true

    if (escaped) {
      // Listed (hiding it would misrepresent the disk) but flagged, marked collapsed and
      // never walked: its contents are not this workspace's, and every read of it would
      // be refused anyway.
      entry.unreadable = true
      entry.collapsedByDefault = true
      entry.isDir = false
      entry.git = null
    } else if (isDir) {
      if (COLLAPSED_DIRS.has(name)) entry.collapsedByDefault = true
      entry.git = git.dirMarks.get(key) ?? null
    } else {
      if (d.isFile()) {
        try {
          entry.size = statSync(join(target.abs, name)).size
        } catch {
          /* vanished between readdir and stat: size stays absent rather than guessed */
        }
      }
      entry.git = git.marks.get(key) ?? null
    }
    entries.push(entry)
  }

  // Directories first, then files; each group alphabetical (locale-aware).
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-Hans-CN', { sensitivity: 'base' })
  })

  return {
    cwd,
    rel: target.rel,
    entries,
    truncated,
    gitAvailable: git.status.isRepo,
    note: truncated ? `目录条目超过 ${WORKSPACE_DIR_MAX} 个，已截断` : ''
  }
}

// ------------------------------------------------------------ file preview

/** Binary sniff: a NUL byte, or mostly non-printable bytes, means "do not render". */
function looksBinary(buf: Buffer): boolean {
  let suspicious = 0
  const n = Math.min(buf.length, 8192)
  for (let i = 0; i < n; i++) {
    const c = buf[i]
    if (c === 0) return true
    // TAB, LF, CR and ESC are legitimate in the text files people keep in a repo.
    if (c < 0x20 && c !== 9 && c !== 10 && c !== 13 && c !== 27) suspicious++
  }
  return n > 0 && suspicious / n > 0.3
}

export function readFilePreview(cwd: string, rel: string): FilePreview {
  const empty = (note: string, size = 0): FilePreview => ({
    rel: typeof rel === 'string' ? rel : '',
    text: '',
    size,
    lines: 0,
    binary: false,
    truncated: false,
    note
  })

  const target = resolveInside(cwd, rel)
  if (!target.ok) return empty(target.error)
  if (!target.rel) return empty('请选择具体文件')

  let st: Stats
  try {
    st = statSync(target.abs)
  } catch (e) {
    return empty('无法访问该文件：' + (e as Error).message.slice(0, 120))
  }
  if (st.isDirectory()) return empty('这是一个目录，不是文件')
  if (!st.isFile()) return empty('这不是普通文件（符号链接或特殊文件），不予读取')

  // Read only the head we are willing to show, through a descriptor: a 2 GB file must
  // not be pulled into memory just to display its first screen.
  let buf: Buffer
  try {
    const fd = openSync(target.abs, 'r')
    try {
      const want = Math.min(st.size, WORKSPACE_PREVIEW_READ_MAX)
      const scratch = Buffer.alloc(want)
      const read = want > 0 ? readSync(fd, scratch, 0, want, 0) : 0
      buf = scratch.subarray(0, read)
    } finally {
      closeSync(fd)
    }
  } catch (e) {
    return empty('读取失败：' + (e as Error).message.slice(0, 120), st.size)
  }

  if (looksBinary(buf)) {
    return {
      rel: target.rel,
      text: '',
      size: st.size,
      lines: 0,
      binary: true,
      truncated: false,
      note: '二进制文件：不在面板中预览（避免把字节误读成源码）'
    }
  }

  const overCap = st.size > WORKSPACE_PREVIEW_MAX
  const text = buf.toString('utf8')
  const lines = text.length === 0 ? 0 : text.split('\n').length
  const cut = overCap || buf.length < st.size
  return {
    rel: target.rel,
    text,
    size: st.size,
    lines,
    binary: false,
    truncated: cut,
    note: cut
      ? `文件较大（${Math.round(st.size / 1024)}KB），仅预览前 ${Math.round(buf.length / 1024)}KB`
      : ''
  }
}

// ------------------------------------------------------------ unified diff

interface DiffParse {
  hunks: GitDiffHunk[]
  /** Counts cover the WHOLE output; only rendering is capped. */
  added: number
  removed: number
  binary: boolean
  truncated: boolean
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

function parseUnifiedDiff(out: string): DiffParse {
  const hunks: GitDiffHunk[] = []
  const res: DiffParse = { hunks, added: 0, removed: 0, binary: false, truncated: false }
  let cur: GitDiffHunk | null = null
  let oldNo = 0
  let newNo = 0

  for (const line of out.split('\n')) {
    if (line.startsWith('diff --git ')) {
      cur = null
      continue
    }
    if (/^Binary files .* differ$/.test(line) || line.startsWith('GIT binary patch')) {
      res.binary = true
      continue
    }
    // File metadata (`--- a/x`, `+++ b/x`, `index …`, mode/rename lines) is not content
    // and must not be mistaken for a removed/added line.
    if (line.startsWith('--- ') || line.startsWith('+++ ')) continue

    const m = HUNK_RE.exec(line)
    if (m) {
      if (hunks.length >= WORKSPACE_DIFF_HUNKS_MAX) {
        res.truncated = true
        cur = null
        continue
      }
      oldNo = Number(m[1])
      newNo = Number(m[3])
      cur = { header: line.trim(), lines: [] }
      hunks.push(cur)
      continue
    }
    if (!cur) continue

    if (line.startsWith('\\')) {
      // "\ No newline at end of file" describes the previous line; it is not a line.
      if (cur.lines.length < WORKSPACE_DIFF_LINES_MAX) {
        cur.lines.push({ kind: 'meta', text: line, oldNo: null, newNo: null })
      }
      continue
    }

    const sign = line[0]
    if (sign !== '+' && sign !== '-' && sign !== ' ') continue
    const kind: GitDiffLine['kind'] = sign === '+' ? 'add' : sign === '-' ? 'del' : 'ctx'
    if (kind === 'add') res.added++
    else if (kind === 'del') res.removed++
    if (cur.lines.length >= WORKSPACE_DIFF_LINES_MAX) {
      res.truncated = true
      continue
    }
    cur.lines.push({
      kind,
      text: line.slice(1),
      oldNo: kind === 'add' ? null : oldNo,
      newNo: kind === 'del' ? null : newNo
    })
    if (kind === 'add') newNo++
    else if (kind === 'del') oldNo++
    else {
      oldNo++
      newNo++
    }
  }
  return res
}

/** An untracked file has no version at HEAD, so every line of it is an addition. */
function untrackedDiff(cwd: string, rel: string): GitDiff {
  const preview = readFilePreview(cwd, rel)
  const base: GitDiff = {
    rel,
    staged: false,
    untracked: true,
    binary: preview.binary,
    added: 0,
    removed: 0,
    hunks: [],
    truncated: preview.truncated,
    note: preview.binary
      ? '未跟踪的新文件，且为二进制内容'
      : '未跟踪的新文件：HEAD 中没有对应版本，按“全部行新增”展示'
  }
  if (preview.binary) return base
  if (preview.text.length === 0) {
    base.note = '未跟踪的新文件（空文件，或内容无法读取）'
    return base
  }
  const all = preview.text.replace(/\r\n/g, '\n').split('\n')
  // A trailing newline produces an empty last element that is not an added line.
  if (all.length > 0 && all[all.length - 1] === '') all.pop()
  base.added = all.length
  base.truncated = base.truncated || all.length > WORKSPACE_DIFF_LINES_MAX
  base.hunks = [
    {
      header: `@@ -0,0 +1,${all.length} @@`,
      lines: all.slice(0, WORKSPACE_DIFF_LINES_MAX).map((text, i) => ({
        kind: 'add' as const,
        text,
        oldNo: null,
        newNo: i + 1
      }))
    }
  ]
  return base
}

export async function getGitDiff(cwd: string, rel: string, staged: boolean): Promise<GitDiff> {
  const fail = (note: string): GitDiff => ({
    rel: typeof rel === 'string' ? rel : '',
    staged,
    binary: false,
    added: 0,
    removed: 0,
    hunks: [],
    truncated: false,
    note
  })

  const target = resolveInside(cwd, rel)
  if (!target.ok) return fail(target.error)
  if (!target.rel) return fail('请选择具体文件')

  const root = await repoRoot(cwd)
  if (!root) return fail('当前目录不在 Git 仓库中')

  // Work out where this file sits relative to the repository root: git runs there.
  const cwdAbs = realAncestor(cwd) || resolve(cwd)
  const repoRel = toSlashes(relative(root, resolve(cwdAbs, target.rel)))
  if (!repoRel || repoRel.startsWith('..')) return fail('该文件不在仓库范围内')

  // Tracked, ignored or new? Each answer gets its own honest note.
  const ls = await runGit(root, ['ls-files', '--error-unmatch', '--', repoRel])
  if (!ls.ok) {
    const ignored = await runGit(root, ['check-ignore', '-q', '--', repoRel])
    if (ignored.status === 0) {
      return fail('该文件被 .gitignore 忽略：它不属于工作区变更')
    }
    return untrackedDiff(cwd, target.rel)
  }

  const args = ['diff', '--no-color', '--unified=3', '--no-ext-diff']
  if (staged) args.push('--cached')
  args.push('--', repoRel)
  const res = await runGit(root, args)
  if (!res.ok) return fail('无法读取差异：' + (res.error || '未知原因'))

  const cut = res.stdout.length > WORKSPACE_DIFF_MAX_CHARS
  const out = cut ? res.stdout.slice(0, WORKSPACE_DIFF_MAX_CHARS) : res.stdout
  const parsed = parseUnifiedDiff(out)
  const truncated = parsed.truncated || cut

  let note: string
  if (parsed.binary) note = 'Git 将该文件判定为二进制，不提供行级差异'
  else if (parsed.hunks.length === 0)
    note = staged ? '暂存区与 HEAD 之间没有差异' : '工作区与暂存区之间没有差异'
  else note = '来自本机 git 的真实差异'
  if (truncated) note += '（内容较大，已截断显示）'

  return {
    rel: target.rel,
    staged,
    binary: parsed.binary,
    added: parsed.added,
    removed: parsed.removed,
    hunks: parsed.hunks,
    truncated,
    note
  }
}

log.info('workspace service ready', { collapsedDirs: COLLAPSED_DIRS.size })
