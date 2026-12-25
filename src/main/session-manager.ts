import { app, BrowserWindow } from 'electron'
import { spawn, type IPty } from 'node-pty'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { IPC, MAX_PTY_BACKLOG } from '../shared/ipc'
import type { InteractionHint, SessionMeta, SessionStatus } from '../shared/types'
import { buildCliEnv, resolveCli } from './cli-resolver'
import { log } from './logger'
import { interactionHint } from './pty-hints'

/** Rolling sanitized output kept for the interaction hint (PLAN_02). */
const HINT_TAIL_CHARS = 6000
/** How long after the last byte of output the PTY stops counting as "busy". */
const BUSY_IDLE_MS = 1200
/** Minimum gap between two hint classifications (the idle timer covers the tail). */
const HINT_THROTTLE_MS = 200

interface LiveSession {
  meta: SessionMeta
  pty: IPty | null
  /** When the CURRENT pty was spawned (null while no process is alive). */
  startedAt: string | null
  /** Rolling raw output used to repaint a freshly-mounted terminal. */
  backlog: string
  backlogTrimmed: boolean
  /** Whether some renderer terminal is currently mounted for this session. */
  attached: boolean
  /** Debounce handle for data-coalescing. */
  flushTimer: NodeJS.Timeout | null
  pending: string
  /** Set while a programmatic (allow-listed) key injection is in flight. */
  injecting: boolean
  /** True once a PTY has been spawned for this session at least once. */
  everStarted: boolean
  /**
   * Per-session settings file (ClaudeDesk-owned) that binds an operator (运营商).
   * Passed as `--settings <file>`; its env block is authoritative over the global
   * config (measured). Null means "use the CLI's own configured endpoint".
   */
  settingsPath: string | null
  // ---- PLAN_02: interaction hints (read-only, never intercepts the CLI) ----
  /** Rolling tail of PTY output, used to notice an on-screen prompt. */
  hintTail: string
  /** Last hint we pushed, so we only emit on real change. */
  lastHint: InteractionHint | null
  /** Timestamp of the last output byte (drives `busy`). */
  lastOutputAt: number
  /** Timestamp of the last hint classification (throttle). */
  lastHintAt: number
  /** Timer that flips `busy` back to false when output stops. */
  idleTimer: NodeJS.Timeout | null
}

type MetaListener = (s: SessionMeta) => void

export class SessionManager {
  private sessions = new Map<string, LiveSession>()
  private cliExe: string | null = null
  private cliBaseArgs: string[] = []
  private win: BrowserWindow | null = null
  private metaListeners: MetaListener[] = []
  private shuttingDown = false

  setWindow(win: BrowserWindow | null): void {
    this.win = win
  }

  onMetaChange(fn: MetaListener): void {
    this.metaListeners.push(fn)
  }

  private emitMeta(s: SessionMeta): void {
    for (const fn of this.metaListeners) fn(s)
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send(IPC.evtSessionStatus, s)
    }
  }

  async initCli(preferredPath: string | null): Promise<void> {
    const info = await resolveCli(preferredPath)
    this.cliExe = info.executable
    this.cliBaseArgs = info.baseArgs
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send(IPC.evtCliChanged, info)
    }
  }

  getCliInfoCached(): { exe: string | null; baseArgs: string[] } {
    return { exe: this.cliExe, baseArgs: this.cliBaseArgs }
  }

  // ---------------------------------------------------------------- listing

  list(): SessionMeta[] {
    return [...this.sessions.values()].map((s) => ({ ...s.meta }))
  }

  get(id: string): SessionMeta | null {
    const s = this.sessions.get(id)
    return s ? { ...s.meta } : null
  }

  /** Register a session object that is not (yet) backed by a live PTY. */
  register(meta: SessionMeta): SessionMeta {
    if (!this.sessions.has(meta.id)) {
      this.sessions.set(meta.id, {
        meta,
        pty: null,
        startedAt: null,
        backlog: '',
        backlogTrimmed: false,
        attached: false,
        flushTimer: null,
        pending: '',
        injecting: false,
        everStarted: false,
        settingsPath: null,
        hintTail: '',
        lastHint: null,
        lastOutputAt: 0,
        lastHintAt: 0,
        idleTimer: null
      })
      this.emitMeta({ ...meta })
    }
    return { ...meta }
  }

  /** Bind this session's next launch to a specific provider settings file. */
  setSettingsPath(id: string, path: string | null): void {
    const s = this.sessions.get(id)
    if (s) s.settingsPath = path
  }

  getSettingsPath(id: string): string | null {
    return this.sessions.get(id)?.settingsPath ?? null
  }

  updateMeta(
    id: string,
    patch: Partial<
      Pick<
        SessionMeta,
        | 'title'
        | 'pinned'
        | 'archived'
        | 'cwd'
        | 'taskTitle'
        | 'taskDone'
        | 'providerId'
        | 'boundModel'
        | 'hasHistory'
      >
    >
  ): SessionMeta | null {
    const s = this.sessions.get(id)
    if (!s) return null
    if (patch.title !== undefined) s.meta.title = patch.title.slice(0, 200)
    if (patch.pinned !== undefined) s.meta.pinned = patch.pinned
    if (patch.archived !== undefined) s.meta.archived = patch.archived
    if (patch.taskTitle !== undefined) s.meta.taskTitle = patch.taskTitle.slice(0, 200) || undefined
    if (patch.taskDone !== undefined) s.meta.taskDone = patch.taskDone
    if (patch.providerId !== undefined) s.meta.providerId = patch.providerId || undefined
    if (patch.boundModel !== undefined) s.meta.boundModel = patch.boundModel || undefined
    if (patch.hasHistory !== undefined) s.meta.hasHistory = patch.hasHistory
    if (patch.cwd !== undefined && existsSync(patch.cwd)) s.meta.cwd = patch.cwd
    s.meta.lastActiveAt = new Date().toISOString()
    this.emitMeta({ ...s.meta })
    return { ...s.meta }
  }

  // ------------------------------------------------------------ lifecycle

  /**
   * Start (or resume) a live interactive CLI session in its own PTY.
   * `resumeId` present -> `--resume <uuid>`, otherwise a brand-new `--session-id <uuid>`.
   */
  start(
    id: string,
    opts: { cwd: string; claudeSessionId: string; resume?: boolean; cols: number; rows: number }
  ): { ok: boolean; error?: string } {
    const s = this.sessions.get(id)
    if (!s) return { ok: false, error: 'session not registered' }
    if (s.pty) return { ok: true } // already live

    if (!this.cliExe) return { ok: false, error: '未找到本机 Claude Code CLI' }
    if (!existsSync(opts.cwd)) {
      s.meta.status = 'error'
      s.meta.errorNote = '工作目录不存在：' + opts.cwd
      this.emitMeta({ ...s.meta })
      return { ok: false, error: s.meta.errorNote }
    }

    const args: string[] = [...this.cliBaseArgs]
    // A bound operator takes precedence: its settings file supplies the endpoint,
    // the model and the credential source for THIS session only.
    if (s.settingsPath && existsSync(s.settingsPath)) {
      args.push('--settings', s.settingsPath)
    }
    if (opts.resume) args.push('--resume', opts.claudeSessionId)
    else args.push('--session-id', opts.claudeSessionId)

    let pty: IPty
    try {
      pty = spawn(this.cliExe, args, {
        name: 'xterm-256color',
        cwd: opts.cwd,
        cols: Math.max(20, opts.cols),
        rows: Math.max(5, opts.rows),
        env: buildCliEnv() as { [k: string]: string },
        // Windows ConPTY. useConpty is the default on Windows; kept explicit for clarity.
        useConpty: true
      } as Parameters<typeof spawn>[2])
    } catch (e) {
      const msg = (e as Error).message
      s.meta.status = 'error'
      s.meta.errorNote = '启动 CLI 失败：' + msg.slice(0, 200)
      log.error('pty spawn failed', { reason: msg.slice(0, 200) })
      this.emitMeta({ ...s.meta })
      return { ok: false, error: s.meta.errorNote }
    }

    s.pty = pty
    s.everStarted = true
    s.startedAt = new Date().toISOString()
    s.meta.status = 'starting'
    s.meta.cols = opts.cols
    s.meta.rows = opts.rows
    s.meta.exitCode = null
    s.meta.errorNote = undefined
    s.meta.lastActiveAt = new Date().toISOString()
    // A fresh process starts with a blank screen: drop any hint from the last run so
    // a stale "approval waiting" banner cannot outlive the prompt it described.
    s.hintTail = ''
    s.lastHint = null
    s.lastOutputAt = 0
    s.lastHintAt = 0
    this.emitMeta({ ...s.meta })
    log.event(`session start (resume=${opts.resume})`)

    pty.onData((data: string) => {
      s.pending += data
      if (s.pending.length > 512 * 1024) {
        // Keep only what a screen could plausibly need for a repaint.
        s.pending = s.pending.slice(-512 * 1024)
      }
      // ---- PLAN_02: keep a sanitized tail so the chat surface can notice a prompt.
      // This only reads what the CLI already printed; it never writes to the PTY.
      s.hintTail = (s.hintTail + data).slice(-HINT_TAIL_CHARS)
      s.lastOutputAt = Date.now()
      this.armIdleTimer(s)
      if (s.flushTimer) return
      s.flushTimer = setTimeout(() => {
        s.flushTimer = null
        const chunk = s.pending
        s.pending = ''
        if (chunk.length === 0) return
        // Backlog is strictly "output no renderer has received yet". While a
        // terminal is attached the data is delivered live, so keeping a second
        // copy would replay it (duplicating the screen) on the next attach.
        if (s.attached) this.sendData(s.meta.id, chunk)
        else this.appendBacklog(s, chunk)
        if (s.meta.status === 'starting') {
          s.meta.status = 'running'
          // The CLI has produced real output, so a native transcript now exists for
          // this session id. Record it so a future launch resumes (--resume) instead
          // of re-issuing --session-id, which would collide with the existing file.
          s.meta.hasHistory = true
          this.emitMeta({ ...s.meta })
        }
        this.pushHint(s)
      }, 12)
    })

    pty.onExit(({ exitCode }) => {
      if (s.flushTimer) {
        clearTimeout(s.flushTimer)
        s.flushTimer = null
      }
      if (s.idleTimer) {
        clearTimeout(s.idleTimer)
        s.idleTimer = null
      }
      if (s.pending) {
        // Same rule as the live path: delivered once, to exactly one consumer.
        if (s.attached) this.sendData(s.meta.id, s.pending)
        else this.appendBacklog(s, s.pending)
        s.pending = ''
      }
      s.pty = null
      s.startedAt = null
      s.meta.exitCode = exitCode
      s.meta.status = 'exited'
      s.meta.lastActiveAt = new Date().toISOString()
      log.event(`session exit code=${exitCode}`)
      this.emitMeta({ ...s.meta })
      // Nothing can be waiting for input once the process is gone.
      s.lastOutputAt = 0
      this.pushHint(s)
      this.sendExit(s.meta.id, exitCode)
    })

    return { ok: true }
  }

  private appendBacklog(s: LiveSession, chunk: string): void {
    s.backlog += chunk
    if (s.backlog.length > MAX_PTY_BACKLOG) {
      s.backlog = s.backlog.slice(-MAX_PTY_BACKLOG)
      s.backlogTrimmed = true
    }
  }

  // ---------------------------------------------- PLAN_02 interaction hints

  /**
   * Flip `busy` back to false once output has been quiet for `BUSY_IDLE_MS`.
   * Without this the "working…" indicator would stick after the CLI goes idle.
   */
  private armIdleTimer(s: LiveSession): void {
    if (s.idleTimer) clearTimeout(s.idleTimer)
    s.idleTimer = setTimeout(() => {
      s.idleTimer = null
      this.pushHint(s)
    }, BUSY_IDLE_MS)
    if (s.idleTimer.unref) s.idleTimer.unref()
  }

  private isBusy(s: LiveSession): boolean {
    return Date.now() - s.lastOutputAt < BUSY_IDLE_MS
  }

  /** Recompute the hint and push it when it actually changed. */
  private pushHint(s: LiveSession): void {
    // Throttle: sanitizing + matching the tail on every 12 ms flush would be wasted
    // work. The idle timer always fires once output stops, so the final state of a
    // burst is still classified.
    const now = Date.now()
    if (now - s.lastHintAt < HINT_THROTTLE_MS) return
    s.lastHintAt = now
    const next = interactionHint(s.meta.id, s.hintTail, this.isBusy(s) && !!s.pty)
    const prev = s.lastHint
    const same =
      prev &&
      prev.kind === next.kind &&
      prev.busy === next.busy &&
      prev.excerpt === next.excerpt &&
      prev.options.join('|') === next.options.join('|')
    if (same) return
    s.lastHint = next
    if (this.win && !this.win.isDestroyed()) {
      this.win.webContents.send(IPC.evtInteraction, next)
    }
  }

  /** Current hint for a session (the renderer's initial value on switching). */
  hint(id: string): InteractionHint | null {
    const s = this.sessions.get(id)
    if (!s) return null
    return interactionHint(s.meta.id, s.hintTail, this.isBusy(s) && !!s.pty)
  }

  /** True while this session's CLI is actively producing output. */
  busy(id: string): boolean {
    const s = this.sessions.get(id)
    return s ? this.isBusy(s) && !!s.pty : false
  }

  private sendData(id: string, data: string): void {
    if (!this.win || this.win.isDestroyed()) return
    if (!this.sessions.get(id)?.attached) return
    this.win.webContents.send(IPC.evtPtyData, { id, data })
  }

  private sendExit(id: string, exitCode: number): void {
    if (!this.win || this.win.isDestroyed()) return
    this.win.webContents.send(IPC.evtPtyExit, { id, exitCode })
  }

  /**
   * Renderer mounted a terminal for this session: reap the backlog, then go live.
   * Returning the backlog here (instead of replaying blindly) avoids double output.
   */
  attach(id: string): { backlog: string; trimmed: boolean; status: SessionStatus } | null {
    const s = this.sessions.get(id)
    if (!s) return null
    s.attached = true
    const res = { backlog: s.backlog, trimmed: s.backlogTrimmed, status: s.meta.status }
    s.backlog = ''
    s.backlogTrimmed = false
    return res
  }

  detach(id: string): void {
    const s = this.sessions.get(id)
    if (s) s.attached = false
  }

  /** Write raw terminal input to the live PTY. Input is passed through untouched. */
  write(id: string, data: string): { ok: boolean; error?: string } {
    const s = this.sessions.get(id)
    if (!s) return { ok: false, error: 'session not found' }
    if (!s.pty) return { ok: false, error: '会话未运行（可先恢复该会话）' }
    s.pty.write(data)
    s.meta.lastActiveAt = new Date().toISOString()
    return { ok: true }
  }

  resize(id: string, cols: number, rows: number): void {
    const s = this.sessions.get(id)
    if (!s) return
    const c = Math.max(20, Math.min(500, Math.floor(cols)))
    const r = Math.max(5, Math.min(300, Math.floor(rows)))
    s.meta.cols = c
    s.meta.rows = r
    if (s.pty) {
      try {
        s.pty.resize(c, r)
      } catch {
        /* window may be mid-teardown */
      }
    }
  }

  /** Stop a live PTY (user-initiated). Only kills the child we created. */
  stop(id: string): boolean {
    const s = this.sessions.get(id)
    if (!s || !s.pty) return false
    try {
      s.pty.kill()
    } catch {
      /* ignore */
    }
    s.pty = null
    s.startedAt = null
    s.meta.status = 'exited'
    s.meta.lastActiveAt = new Date().toISOString()
    if (s.idleTimer) {
      clearTimeout(s.idleTimer)
      s.idleTimer = null
    }
    s.lastOutputAt = 0
    this.pushHint(s)
    this.emitMeta({ ...s.meta })
    return true
  }

  /** Forget a session entirely (does not touch native files). */
  remove(id: string): void {
    const s = this.sessions.get(id)
    if (!s) return
    if (s.pty) this.stop(id)
    this.sessions.delete(id)
  }

  /** Mark the PTY as having a pending programmatic key injection (for UI honesty). */
  setInjecting(id: string, v: boolean): void {
    const s = this.sessions.get(id)
    if (s) s.injecting = v
  }

  isInjecting(id: string): boolean {
    return this.sessions.get(id)?.injecting ?? false
  }

  isLive(id: string): boolean {
    return !!this.sessions.get(id)?.pty
  }

  /**
   * The OS process id of the live PTY, or null when not running.
   * Exposed so diagnostics (and acceptance runs) can prove that rebinding the UI or
   * closing an unrelated tab never restarts a session's process.
   */
  pid(id: string): number | null {
    return this.sessions.get(id)?.pty?.pid ?? null
  }

  /** Whether a PTY has ever been spawned for this session (used to pick resume vs new). */
  hasStarted(id: string): boolean {
    return !!this.sessions.get(id)?.everStarted
  }

  /**
   * When the CURRENT pty of this session was spawned (ISO), or null when none is live.
   *
   * PLAN_03's harness panel reports uptime from this, so it must never outlive the
   * process it describes — hence the reset on exit and on a user-initiated stop.
   */
  startedAt(id: string): string | null {
    return this.sessions.get(id)?.pty ? (this.sessions.get(id)?.startedAt ?? null) : null
  }

  /**
   * Whether a renderer terminal currently receives this session's output.
   *
   * Read-only bookkeeping for the harness panel: a detached session is still a LIVE
   * process (that is the whole point of the resume model), so this is reported next to
   * the pid rather than instead of it.
   */
  isAttached(id: string): boolean {
    return !!this.sessions.get(id)?.attached
  }

  /** Spawn a one-shot diagnostic; never used for product flows. */
  async quickVersion(): Promise<string | null> {
    if (!this.cliExe) return null
    const info = await resolveCli(this.cliExe)
    return info.version
  }

  /** Tear down every PTY we own. Called only on real app quit. */
  disposeAll(): void {
    this.shuttingDown = true
    for (const [id, s] of this.sessions) {
      if (s.flushTimer) clearTimeout(s.flushTimer)
      if (s.idleTimer) clearTimeout(s.idleTimer)
      if (s.pty) {
        try {
          s.pty.kill()
        } catch {
          /* ignore */
        }
        s.pty = null
      }
      void id
    }
    log.event('all PTYs disposed')
  }

  isShuttingDown(): boolean {
    return this.shuttingDown
  }
}

export function newSessionId(): string {
  return randomUUID()
}

/** ClaudeDesk session store path (inside our own userData; native files untouched). */
export function sessionsStorePath(): string {
  return join(app.getPath('userData'), 'claudedesk-sessions.json')
}
