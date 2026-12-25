/**
 * Live JSONL transcript watcher (PLAN_02 §2.1).
 *
 * One watcher per session. It tails the CLI's own transcript file and streams
 * structured timeline events to the renderer. Design rules:
 *
 *  - **Incremental, byte-offset reads only.** The initial snapshot reads at most the
 *    last `CHAT_SNAPSHOT_BYTES` of the file (seek, not full read), and every later
 *    tick reads exactly `[offset, size)`. A 50 MB transcript costs the same as a
 *    small one after the first snapshot.
 *  - **fs.watch + a debounced drain.** `fs.watch` fires on writes; the drain is
 *    debounced by 150 ms so a burst of appended rows becomes a single IPC message.
 *    A slow safety poll (1.5 s, one `stat` per tick) covers the cases Windows
 *    `fs.watch` misses — it never re-reads unchanged bytes.
 *  - **Read-only, always.** The file is opened `'r'`; the watcher never truncates,
 *    rewrites or creates anything inside `~/.claude`.
 *  - **Honest binding.** If the session's own file cannot be found we watch the
 *    project directory, and only adopt a different `.jsonl` when that file proves it
 *    belongs to this session (its rows carry our session id). We never bind to
 *    "whatever was modified last" and present it as this session's history.
 */

import { closeSync, existsSync, openSync, readdirSync, readSync, statSync, watch, type FSWatcher } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CHAT_SNAPSHOT_BYTES } from '../shared/ipc'
import type { TranscriptDelta, TranscriptSnapshot } from '../shared/types'
import { log } from './logger'
import { projectSlug, transcriptPath } from './transcript'
import {
  createParseState,
  emptyUsage,
  parseRow,
  resetParseState,
  snapshotEvents,
  splitCompleteLines,
  type ParseState
} from './transcript-parse'

/** Debounce for a write burst. */
const DRAIN_DEBOUNCE_MS = 150
/** Safety poll: one `stat()` per tick, reads only when the size moved. */
const SAFETY_POLL_MS = 1500
/** How long we keep looking for a brand-new session's file before giving up quietly. */
const BIND_WINDOW_MS = 10 * 60 * 1000

export interface WatcherCallbacks {
  /** Called with every incremental batch (and once per bind change). */
  onDelta: (d: TranscriptDelta) => void
  /**
   * Called when the watcher adopts a different file for this session.
   *
   * The adopted file always PROVES it belongs to this session (its rows carry our
   * session id), so this is a hint for the app to record "this session has native
   * history", never a reason to rewrite the session's own identity.
   */
  onAdopt?: (file: string) => void
}

export class TranscriptWatcher {
  private readonly sessionId: string
  private readonly cwd: string
  private readonly claudeSessionId: string
  private readonly cb: WatcherCallbacks

  private file: string | null = null
  private offset = 0
  /** Bytes of a trailing partial line that has no newline yet. */
  private partial = Buffer.alloc(0)
  private st: ParseState = createParseState()
  private bound = false
  private note = '正在等待该会话写入本机会话记录…'
  private dirWatcher: FSWatcher | null = null
  private fileWatcher: FSWatcher | null = null
  private debounce: NodeJS.Timeout | null = null
  private poll: NodeJS.Timeout | null = null
  private stopped = false
  private draining = false
  private dirtyWhileDraining = false
  private startedAt = Date.now()

  constructor(opts: {
    sessionId: string
    cwd: string
    claudeSessionId: string
    cb: WatcherCallbacks
  }) {
    this.sessionId = opts.sessionId
    this.cwd = opts.cwd
    this.claudeSessionId = opts.claudeSessionId
    this.cb = opts.cb
  }

  // ------------------------------------------------------------- life cycle

  /** Take the first snapshot and begin tailing. */
  async start(): Promise<TranscriptSnapshot> {
    this.resolveFile()
    await this.readInitial()
    this.armWatch()
    return this.snapshot()
  }

  stop(): void {
    this.stopped = true
    if (this.debounce) clearTimeout(this.debounce)
    if (this.poll) clearInterval(this.poll)
    this.debounce = null
    this.poll = null
    try {
      this.dirWatcher?.close()
    } catch {
      /* already gone */
    }
    try {
      this.fileWatcher?.close()
    } catch {
      /* already gone */
    }
    this.dirWatcher = null
    this.fileWatcher = null
  }

  snapshot(): TranscriptSnapshot {
    return {
      sessionId: this.sessionId,
      bound: this.bound,
      note: this.note,
      events: snapshotEvents(this.st),
      usage: this.st.usage,
      trimmed: this.st.trimmed
    }
  }

  /** The file currently being tailed (for diagnostics only — never rendered raw). */
  currentFile(): string | null {
    return this.file
  }

  // ---------------------------------------------------------------- binding

  private projectDir(): string {
    return join(homedir(), '.claude', 'projects', projectSlug(this.cwd))
  }

  private resolveFile(): void {
    const expected = transcriptPath(this.cwd, this.claudeSessionId)
    if (expected) {
      this.bind(expected, false)
      return
    }
    const adopted = this.findOwnFileInProjectDir()
    if (adopted) {
      this.bind(adopted.file, true)
      // NOTE: the session id we launch with stays authoritative — a file name is not
      // an identity. Adopting here only means "this session's rows live in there".
      this.cb.onAdopt?.(adopted.file)
      return
    }
    this.bound = false
    this.note = '尚未找到该会话的记录文件：Claude Code 会在产生第一轮交互后写入。'
  }

  /**
   * Look for a `.jsonl` in this project directory that belongs to THIS session.
   *
   * "Belongs to this session" is proven, not guessed: the first parseable row must
   * carry our session id (`sessionId`) or our uuid in the file name. This is what
   * keeps us from tailing an unrelated conversation that merely happens to be the
   * newest file in the folder.
   */
  private findOwnFileInProjectDir(): { id: string; file: string } | null {
    const dir = this.projectDir()
    if (!existsSync(dir)) return null
    let candidates: Array<{ id: string; file: string; mtime: number; size: number }> = []
    try {
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue
        const p = join(dir, f)
        const s = statSync(p)
        candidates.push({ id: f.replace(/\.jsonl$/, ''), file: p, mtime: s.mtimeMs, size: s.size })
      }
    } catch {
      return null
    }
    if (candidates.length === 0) return null
    // Newest first, but only files touched since this session started (or still tiny).
    candidates = candidates.sort((a, b) => b.mtime - a.mtime)
    for (const c of candidates) {
      if (c.id === this.claudeSessionId) return { id: c.id, file: c.file }
      if (c.mtime < this.startedAt - BIND_WINDOW_MS) continue
      if (this.rowBelongsToSession(c.file)) return { id: c.id, file: c.file }
    }
    return null
  }

  /** Read the head of a candidate file and check whose session it records. */
  private rowBelongsToSession(file: string): boolean {
    // Synchronous by design: this runs at most a couple of times, on a 64 KB read.
    let fd = -1
    try {
      fd = openSync(file, 'r')
      const buf = Buffer.alloc(64 * 1024)
      const read = readSync(fd, buf, 0, buf.length, 0)
      const head = buf.subarray(0, read).toString('utf8')
      for (const line of head.split('\n')) {
        if (!line.trim()) continue
        try {
          const o = JSON.parse(line) as { sessionId?: unknown; session_id?: unknown }
          const sid = typeof o.sessionId === 'string' ? o.sessionId : ''
          const alt = typeof o.session_id === 'string' ? o.session_id : ''
          if (!sid && !alt) continue
          return sid === this.claudeSessionId || alt === this.claudeSessionId
        } catch {
          /* partial line — keep scanning */
        }
      }
    } catch {
      /* unreadable candidate: treat as not ours */
    } finally {
      if (fd >= 0) closeSync(fd)
    }
    return false
  }

  private bind(file: string, adopted: boolean): void {
    if (this.file !== file) this.closeFileWatch()
    this.file = file
    this.bound = true
    this.note = adopted
      ? '已绑定该会话对应的本机记录文件（按会话 ID 校验后采用）。'
      : '已绑定本机会话记录文件，实时增量读取。'
  }

  private closeFileWatch(): void {
    try {
      this.fileWatcher?.close()
    } catch {
      /* already gone */
    }
    this.fileWatcher = null
  }

  // ------------------------------------------------------------------ reads

  private async readInitial(): Promise<void> {
    const file = this.file
    if (!file) return
    try {
      const fd = await open(file, 'r')
      try {
        const stat = await fd.stat()
        const size = stat.size
        const start = Math.max(0, size - CHAT_SNAPSHOT_BYTES)
        const length = size - start
        this.partial = Buffer.alloc(0)
        if (length > 0) {
          const buf = Buffer.alloc(length)
          // Honour `bytesRead`: a short read must not be treated as a full chunk.
          const { bytesRead } = await fd.read(buf, 0, length, start)
          let data = buf.subarray(0, bytesRead)
          // When we started mid-file, the first line is almost certainly partial.
          if (start > 0) {
            const nl = data.indexOf(0x0a)
            data = nl >= 0 ? data.subarray(nl + 1) : Buffer.alloc(0)
          }
          this.consumeCompleteLines(data)
          this.offset = start + bytesRead
        } else {
          this.offset = size
        }
      } finally {
        await fd.close()
      }
    } catch (e) {
      this.note = '读取本机记录文件失败：' + (e as Error).message.slice(0, 120)
      log.warn('transcript read failed', { reason: (e as Error).message.slice(0, 120) })
    }
  }

  /**
   * Emit every COMPLETE line in `data` and keep the trailing partial line for later.
   *
   * The framing itself lives in `splitCompleteLines` (pure, byte-level, unit-testable);
   * see its comment for why re-encoding the tail would lose a row.
   */
  private consumeCompleteLines(data: Buffer): void {
    const { complete, partial } = splitCompleteLines(data)
    this.partial = partial
    if (complete) this.consume(complete)
  }

  /** Read everything appended since `offset`. */
  private async drain(): Promise<void> {
    if (this.stopped) return
    if (this.draining) {
      this.dirtyWhileDraining = true
      return
    }
    this.draining = true
    try {
      do {
        this.dirtyWhileDraining = false
        if (!this.file) {
          // Still looking for the file: retry the (cheap) directory scan.
          this.resolveFile()
          if (this.file) {
            await this.readInitial()
            this.armFileWatch()
            // Everything just read is new to the renderer, so it goes out as a reset
            // batch. Emitting an EMPTY reset here would leave the timeline blank
            // forever: those rows are already in our parse state, so they would never
            // be sent again.
            this.emitReset()
          }
          continue
        }
        let size: number
        try {
          size = statSync(this.file).size
        } catch {
          // File vanished (rare): fall back to looking again.
          this.file = null
          this.bound = false
          this.note = '该会话的记录文件暂时不可读，正在重试…'
          continue
        }
        if (size < this.offset) {
          // Truncated or replaced: start over from the beginning of the new file.
          resetParseState(this.st)
          this.offset = 0
          this.partial = Buffer.alloc(0)
          this.emitReset()
          continue
        }
        if (size === this.offset) {
          // Nothing new. A writer that finished a row without a trailing newline
          // would otherwise leave it invisible until another row arrives, so try to
          // parse the held tail once the file stops growing.
          this.flushPartialIfComplete()
          continue
        }
        await this.readFrom(this.offset, size)
      } while (this.dirtyWhileDraining && !this.stopped)
    } finally {
      this.draining = false
    }
  }

  /**
   * Emit the held partial line if it is, in fact, already a complete JSON row.
   *
   * Fails silently for a genuinely truncated row (JSON.parse throws), which is what
   * keeps a half-written row from being shown.
   */
  private flushPartialIfComplete(): void {
    if (this.partial.length === 0) return
    const text = this.partial.toString('utf8')
    if (!text.trim()) {
      this.partial = Buffer.alloc(0)
      return
    }
    try {
      JSON.parse(text)
    } catch {
      return
    }
    this.partial = Buffer.alloc(0)
    this.consume(text)
  }

  /** Send the whole current event list as a reset batch (re-bind / truncation). */
  private emitReset(): void {
    this.cb.onDelta({
      sessionId: this.sessionId,
      events: snapshotEvents(this.st),
      patches: [],
      usage: this.st.usage,
      bound: this.bound,
      note: this.note,
      trimmed: this.st.trimmed,
      reset: true
    })
  }

  private async readFrom(from: number, to: number): Promise<void> {
    const file = this.file
    if (!file) return
    let fd: Awaited<ReturnType<typeof open>> | null = null
    try {
      fd = await open(file, 'r')
      const length = to - from
      const buf = Buffer.alloc(length)
      // `bytesRead` is authoritative: if the file shrank (a rewrite/compaction between
      // the stat and this read) the buffer's tail is zero-filled, and advancing the
      // offset to `to` would both parse NUL garbage and make the next tick see
      // `size < offset` and wrongly conclude the file was replaced.
      const { bytesRead } = await fd.read(buf, 0, length, from)
      if (bytesRead <= 0) return
      this.offset = from + bytesRead
      this.consumeCompleteLines(
        this.partial.length > 0 ? Buffer.concat([this.partial, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead)
      )
    } catch (e) {
      log.warn('transcript tail read failed', { reason: (e as Error).message.slice(0, 120) })
    } finally {
      if (fd) await fd.close()
    }
  }

  /** Parse a batch of complete lines and stream whatever changed. */
  private consume(text: string): void {
    const added = []
    const patched = []
    let usageChanged = false
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let row: unknown
      try {
        row = JSON.parse(line)
      } catch {
        continue // A malformed row is skipped rather than shown as garbage.
      }
      const res = parseRow(row, this.st)
      if (res.added.length > 0) added.push(...res.added)
      if (res.patched.length > 0) patched.push(...res.patched)
      if (res.usageChanged) usageChanged = true
    }
    if (added.length === 0 && patched.length === 0 && !usageChanged) return
    this.emit({ events: added, patches: patched })
  }

  private emit(partial: Partial<TranscriptDelta> & { reset?: boolean }): void {
    if (this.stopped) return
    this.cb.onDelta({
      sessionId: this.sessionId,
      events: partial.events ?? [],
      patches: partial.patches ?? [],
      usage: this.st.usage ?? emptyUsage(),
      bound: this.bound,
      note: this.note,
      trimmed: this.st.trimmed,
      ...(partial.reset ? { reset: true } : {})
    })
  }

  // ------------------------------------------------------------------ watch

  private armWatch(): void {
    this.armDirWatch()
    this.armFileWatch()
    // Safety net: one stat() per tick; the actual read only happens on real growth.
    this.poll = setInterval(() => {
      if (!this.stopped) void this.drain()
    }, SAFETY_POLL_MS)
    if (this.poll.unref) this.poll.unref()
  }

  private armDirWatch(): void {
    const dir = this.projectDir()
    if (!existsSync(dir)) return
    try {
      // Watching the directory (not only the file) is what lets us notice the file
      // being created for a brand-new session.
      this.dirWatcher = watch(dir, { persistent: false }, () => this.schedule())
    } catch {
      /* fs.watch can fail on some network shares; the safety poll still works. */
    }
  }

  private armFileWatch(): void {
    if (!this.file || this.fileWatcher) return
    try {
      this.fileWatcher = watch(this.file, { persistent: false }, () => this.schedule())
    } catch {
      /* see above */
    }
  }

  private schedule(): void {
    if (this.stopped) return
    if (this.debounce) return
    this.debounce = setTimeout(() => {
      this.debounce = null
      void this.drain()
    }, DRAIN_DEBOUNCE_MS)
    if (this.debounce.unref) this.debounce.unref()
  }
}
