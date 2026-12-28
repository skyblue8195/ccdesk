import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { IPC, MAX_INPUT_CHUNK } from '../shared/ipc'
import {
  INSPECTOR_WIDTH_MAX,
  INSPECTOR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  type HarnessStatus,
  type IpcResult,
  type SessionMeta,
  type TranscriptSnapshot
} from '../shared/types'
import { resolveCli, validateExecutable } from './cli-resolver'
import { scanExtensions } from './extensions-scan'
import { searchFiles } from './file-index'
import { listHistory } from './history-index'
import { getLogDir, initLogger, log } from './logger'
import { ModelController, type ModelView } from './model-controller'
import {
  bindingPath,
  getProvider,
  listProviders,
  removeBinding,
  writeBinding
} from './providers'
import { probeProvider } from './provider-probe'
import { SessionManager, newSessionId } from './session-manager'
import { loadSessions, saveSessions } from './session-store'
import { loadSettings, saveSettings } from './settings'
import { readTranscript } from './transcript'
import { TranscriptWatcher } from './transcript-watcher'
import {
  getGitDiff,
  getGitStatus,
  invalidateWorkspaceCache,
  listDir,
  readFilePreview,
  resolveInside
} from './workspace-service'
import { startWatching, stopWatching, watchState } from './workspace-watch'

const sessions = new SessionManager()
const model = new ModelController(sessions)
let mainWindow: BrowserWindow | null = null
let quitting = false
/** Sessions explicitly stopped by the user — must not be auto-resumed on reopen. */
const userStopped = new Set<string>()

/**
 * Live transcript watchers, newest-used last.
 *
 * One watcher per session, capped: each holds an `fs.watch` handle plus an in-memory
 * event list, so letting a user open 50 sessions at once would leak both. Eviction is
 * LRU over the sessions the renderer has actually subscribed to (the least recently
 * subscribed is dropped; re-subscribing simply re-reads the file).
 */
const WATCHER_MAX = 8
const watchers = new Map<string, { w: TranscriptWatcher; lastUse: number }>()

const ok = <T>(data: T): IpcResult<T> => ({ ok: true, data })
const err = (error: string, code?: string): IpcResult<never> => ({ ok: false, error, code })

function persist(): void {
  saveSessions(
    sessions.list().map((s) => ({
      ...s,
      // Persist the durable facts only; liveness is recomputed on the next launch.
      status: s.status === 'running' || s.status === 'starting' ? 'exited' : s.status
    }))
  )
}

function broadcastModel(sessionId?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const target = sessionId || currentSessionId()
  if (!target) return
  mainWindow.webContents.send(IPC.evtModelChanged, { id: target, view: model.get(target) })
}

let lastActiveId: string | null = null
function currentSessionId(): string | null {
  if (lastActiveId && sessions.get(lastActiveId)) return lastActiveId
  const list = sessions.list()
  return list.length > 0 ? list[0].id : null
}

// ------------------------------------------------- live transcript watchers

function sendToWindow(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send(channel, payload)
}

/** Drop the least recently used watcher once we are over the cap. */
function evictWatchers(): void {
  if (watchers.size <= WATCHER_MAX) return
  const entries = [...watchers.entries()].sort((a, b) => a[1].lastUse - b[1].lastUse)
  while (watchers.size > WATCHER_MAX && entries.length > 0) {
    const [id, entry] = entries.shift()!
    entry.w.stop()
    watchers.delete(id)
    log.event(`transcript watcher evicted (${id.slice(0, 8)})`)
  }
}

/**
 * Subscribe the renderer to one session's live transcript.
 *
 * Starting a watcher touches NO PTY: it only opens the CLI's own JSONL read-only.
 * A second subscribe for the same session returns the events we already hold instead
 * of re-reading the file.
 */
async function subscribeTranscript(id: string): Promise<IpcResult<TranscriptSnapshot>> {
  const meta = sessions.get(id)
  if (!meta) return err('会话不存在')
  const existing = watchers.get(id)
  if (existing) {
    existing.lastUse = Date.now()
    return ok(existing.w.snapshot())
  }
  const w = new TranscriptWatcher({
    sessionId: id,
    cwd: meta.cwd,
    claudeSessionId: meta.claudeSessionId,
    cb: {
      onDelta: (d) => {
        sendToWindow(IPC.evtTranscript, d)
        // A fresh assistant row is the moment the model can change. Re-read the
        // newest concrete id in the background and push it to the dock if it moved.
        void model.refreshLive(id).then(() => broadcastModel(id))
      },
      onAdopt: () => {
        // A file was found that proves it holds this session's rows: that is real
        // native history, so a future launch resumes instead of starting over.
        sessions.updateMeta(id, { hasHistory: true })
        persist()
      }
    }
  })
  watchers.set(id, { w, lastUse: Date.now() })
  evictWatchers()
  const snap = await w.start()
  return ok(snap)
}

function unsubscribeTranscript(id: string): void {
  const entry = watchers.get(id)
  if (!entry) return
  entry.w.stop()
  watchers.delete(id)
}

/**
 * The working directory of a session, resolved on the MAIN side.
 *
 * PLAN_03's read-only surfaces all take a SESSION ID rather than a path, so the
 * renderer never gets to name a directory: it can only ask about a directory it is
 * already driving a CLI in.
 */
function cwdOf(
  id: unknown
): { ok: true; id: string; cwd: string } | { ok: false; error: string } {
  const sid = typeof id === 'string' ? id : ''
  if (!sid) return { ok: false, error: '缺少会话标识' }
  const meta = sessions.get(sid)
  if (!meta) return { ok: false, error: '会话不存在' }
  if (!existsSync(meta.cwd) || !statSync(meta.cwd).isDirectory()) {
    return { ok: false, error: '该会话的工作目录已不可用：' + meta.cwd }
  }
  return { ok: true, id: sid, cwd: meta.cwd }
}

// --------------------------------------------------------------------- IPC

function registerIpc(): void {
  ipcMain.handle(IPC.appInfo, () =>
    ok({
      name: 'ClaudeDesk',
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      userData: app.getPath('userData'),
      logDir: getLogDir()
    })
  )

  ipcMain.handle(IPC.cliDetect, async () => {
    const s = loadSettings()
    const info = await resolveCli(s.claudePath)
    if (info.executable) {
      saveSettings({
        claudePath: info.executable,
        nodePath: info.baseArgs.length > 0 ? info.executable : s.nodePath
      })
    }
    model.refreshConfig()
    return ok(info)
  })

  ipcMain.handle(IPC.cliRestart, async () => {
    const s = loadSettings()
    await sessions.initCli(s.claudePath)
    return ok(sessions.getCliInfoCached())
  })

  ipcMain.handle(IPC.settingsGet, () => ok(loadSettings()))
  ipcMain.handle(IPC.settingsPatch, (_e, patch: unknown) => {
    if (!patch || typeof patch !== 'object') return err('invalid patch')
    const clean = sanitizeSettingsPatch(patch as Record<string, unknown>)
    return ok(saveSettings(clean))
  })

  // ---- custom title bar (frameless window) controls ----
  // Every handler is scoped to OUR window and only touches window chrome;
  // nothing here can reach the filesystem, the PTY or the renderer's page.
  ipcMain.handle(IPC.windowMinimize, () => {
    if (!mainWindow || mainWindow.isDestroyed()) return err('窗口不可用')
    mainWindow.minimize()
    return ok(true)
  })
  ipcMain.handle(IPC.windowMaximize, () => {
    if (!mainWindow || mainWindow.isDestroyed()) return err('窗口不可用')
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
    return ok({ maximized: mainWindow.isMaximized() })
  })
  ipcMain.handle(IPC.windowClose, () => {
    if (!mainWindow || mainWindow.isDestroyed()) return err('窗口不可用')
    mainWindow.close()
    return ok(true)
  })
  ipcMain.handle(IPC.windowState, () =>
    ok({
      maximized: !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized(),
      fullScreen: !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen()
    })
  )

  ipcMain.handle(IPC.sessionsList, () => ok(sessions.list()))

  ipcMain.handle(IPC.sessionCreate, async (_e, req: unknown) => {
    const r = (req || {}) as { cwd?: unknown; title?: unknown }
    const cwd = typeof r.cwd === 'string' ? r.cwd : ''
    if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
      return err('无效的工作目录')
    }
    const settings = loadSettings()
    const meta: SessionMeta = {
      id: 's-' + newSessionId(),
      claudeSessionId: newSessionId(),
      cwd,
      title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 120) : defaultTitle(cwd),
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      // NOT 'starting': nothing is running yet, and the spawn is deliberately lazy.
      // The renderer reports 'starting' through its own startingIds while the
      // terminal pane fits and calls session:ensure. Marking the meta as 'starting'
      // here would make every newly-created (even never-opened) session look "live",
      // so the renderer would mount a terminal for it and silently spawn a CLI
      // process — burning the user's quota and contradicting the task book's
      // "spawn only when the user actually opens the session" rule.
      status: 'exited',
      exitCode: null,
      pinned: false,
      archived: false,
      fromHistory: false,
      hasHistory: false,
      cols: 100,
      rows: 30
    }
    sessions.register(meta)
    const settings2 = saveSettings({
      lastCwd: cwd,
      projects: Array.from(new Set([...settings.projects, cwd])).slice(0, 50)
    })
    void settings2
    persist()
    lastActiveId = meta.id
    // Spawn lazily: the renderer will call session:ensure after mounting the terminal
    // with a real, fitted size, so the first paint is not the wrong geometry.
    return ok(meta)
  })

  ipcMain.handle(IPC.sessionEnsure, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; cols?: unknown; rows?: unknown }
    const id = String(r.id || '')
    const meta = sessions.get(id)
    if (!meta) return err('会话不存在')
    const cols = Number(r.cols) || meta.cols || 100
    const rows = Number(r.rows) || meta.rows || 30
    if (sessions.isLive(id)) {
      sessions.resize(id, cols, rows)
      return ok({ resumed: false, meta: sessions.get(id) })
    }
    userStopped.delete(id)
    const res = sessions.start(id, {
      cwd: meta.cwd,
      claudeSessionId: meta.claudeSessionId,
      // Resume when this session ever ran before (so a restart continues the same
      // native conversation instead of colliding with an existing --session-id).
      resume: meta.hasHistory || meta.fromHistory || sessions.hasStarted(id),
      cols,
      rows
    })
    if (!res.ok) return err(res.error || '启动失败')
    persist()
    return ok({ resumed: true, meta: sessions.get(id) })
  })

  ipcMain.handle(IPC.sessionAttach, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    const res = sessions.attach(id)
    if (!res) return err('会话不存在')
    lastActiveId = id
    broadcastModel(id)
    return ok(res)
  })

  ipcMain.handle(IPC.sessionDetach, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    sessions.detach(String(r.id || ''))
    return ok(true)
  })

  ipcMain.handle(IPC.sessionUpdateMeta, (_e, req: unknown) => {
    const r = (req || {}) as {
      id?: unknown
      title?: unknown
      pinned?: unknown
      archived?: unknown
      taskTitle?: unknown
      taskDone?: unknown
    }
    const id = String(r.id || '')
    const patch: Partial<
      Pick<SessionMeta, 'title' | 'pinned' | 'archived' | 'taskTitle' | 'taskDone'>
    > = {}
    if (typeof r.title === 'string') patch.title = r.title.trim().slice(0, 120)
    if (typeof r.pinned === 'boolean') patch.pinned = r.pinned
    if (typeof r.archived === 'boolean') patch.archived = r.archived
    if (typeof r.taskTitle === 'string') patch.taskTitle = r.taskTitle.trim().slice(0, 120)
    if (typeof r.taskDone === 'boolean') patch.taskDone = r.taskDone
    const updated = sessions.updateMeta(id, patch)
    if (!updated) return err('会话不存在')
    persist()
    return ok(updated)
  })

  ipcMain.handle(IPC.sessionStop, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    userStopped.add(id)
    const stopped = sessions.stop(id)
    persist()
    return ok({ stopped })
  })

  ipcMain.handle(IPC.sessionRemove, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    unsubscribeTranscript(id)
    sessions.remove(id)
    if (lastActiveId === id) lastActiveId = null
    persist()
    return ok(true)
  })

  ipcMain.handle(IPC.sessionClose, () => ok(true))

  ipcMain.handle(IPC.sessionRestore, async (_e, req: unknown) => {
    const r = (req || {}) as { claudeSessionId?: unknown; cwd?: unknown; title?: unknown }
    const sid = String(r.claudeSessionId || '')
    const cwd = String(r.cwd || '')
    if (!sid || !cwd || !existsSync(cwd)) return err('无法恢复：缺少会话 ID 或目录不可用')
    const existing = sessions.list().find((s) => s.claudeSessionId === sid)
    if (existing) return ok(existing)
    const meta: SessionMeta = {
      id: 's-' + newSessionId(),
      claudeSessionId: sid,
      cwd,
      title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 120) : defaultTitle(cwd),
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      status: 'exited',
      exitCode: null,
      pinned: false,
      archived: false,
      fromHistory: true,
      hasHistory: true,
      cols: 100,
      rows: 30
    }
    sessions.register(meta)
    persist()
    lastActiveId = meta.id
    return ok(meta)
  })

  ipcMain.handle(IPC.historyList, async () => ok(await listHistory(60)))

  ipcMain.handle(IPC.historyImport, () => ok(true))

  ipcMain.handle(IPC.modelGet, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || currentSessionId() || '')
    if (!id) {
      const cfg = model.refreshConfig()
      const view: ModelView = {
        modelName: cfg.primaryModel,
        verified: !!cfg.primaryModel,
        sourceNote: '当前无会话；显示本机配置模型',
        canOpenSelector: false,
        selectorBlockedReason: '当前无会话',
        providerName: null,
        providerId: null,
        providerBound: false,
        providerBaseUrl: null,
        liveModel: null,
        liveModelAt: null,
        liveModelSource: null,
        liveModelDiffers: false
      }
      return ok(view)
    }
    // Read the newest concrete model from the CLI's own transcript before answering,
    // so the control reflects the model the session ACTUALLY used (including after a
    // native /model switch). Bounded, cached, never fabricated.
    await model.refreshLive(id)
    return ok(model.get(id))
  })

  ipcMain.handle(IPC.providersList, (_e, req: unknown) => {
    const r = (req || {}) as { refresh?: unknown }
    // A refresh re-reads the user's own dsh inventory; nothing is ever written back.
    return ok(listProviders(r.refresh === true))
  })

  /**
   * Bind (or unbind) this session's operator.
   *
   * Binding writes a per-session settings file naming the operator and its model.
   * It NEVER writes a credential: the file only references a helper that reads the
   * user's own dsh store at request time. Changing the binding of a live session is
   * refused — the endpoint is fixed for the lifetime of a process, so the honest
   * answer is "stop it first and resume", not a silent restart.
   */
  ipcMain.handle(IPC.sessionBindProvider, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; providerId?: unknown; model?: unknown }
    const id = String(r.id || '')
    const meta = sessions.get(id)
    if (!meta) return err('会话不存在')

    const providerId = typeof r.providerId === 'string' ? r.providerId.trim() : ''
    const modelId = typeof r.model === 'string' ? r.model.trim() : ''

    if (providerId === '') {
      // Unbind -> fall back to the CLI's own global configuration.
      removeBinding(app.getPath('userData'), id)
      sessions.setSettingsPath(id, null)
      sessions.updateMeta(id, { providerId: '', boundModel: '' })
      persist()
      broadcastModel(id)
      return ok({ bound: false, live: sessions.isLive(id) })
    }

    const live = sessions.isLive(id)
    if (live) {
      return err('该会话正在运行。请先停止它，再切换运营商后恢复——不会为了切换而重启进程。')
    }

    const res = writeBinding(app.getPath('userData'), id, providerId, modelId)
    if (!res.ok) return err(res.error || '绑定失败')

    sessions.setSettingsPath(id, res.settingsPath || null)
    const updated = sessions.updateMeta(id, { providerId, boundModel: modelId })!
    persist()
    broadcastModel(id)
    log.event(`provider bound (session ${id.slice(0, 8)})`)
    return ok({ bound: true, live: false, summary: res.summary, meta: updated })
  })

  ipcMain.handle(IPC.transcriptGet, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    const meta = sessions.get(id)
    if (!meta) return err('会话不存在')
    const res = await readTranscript(meta.cwd, meta.claudeSessionId)
    return ok({
      messages: res.messages,
      // Report the locator only, never file contents.
      source: res.source ? '本机会话记录文件' : null,
      available: res.messages.length > 0
    })
  })

  /**
   * Start (or re-use) the live transcript watcher for a session (PLAN_02 §2.1).
   *
   * Read-only against `~/.claude/projects/**`: the file is opened `'r'` and tailed by
   * byte offset. Nothing here can touch the CLI process or the terminal.
   */
  ipcMain.handle(IPC.transcriptSubscribe, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    if (!id) return err('缺少会话标识')
    return subscribeTranscript(id)
  })

  ipcMain.handle(IPC.transcriptUnsubscribe, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    if (id) unsubscribeTranscript(id)
    return ok(true)
  })

  /**
   * Fuzzy file search inside the session's own working directory, for `@` completion.
   *
   * Scoped to the session cwd (never an arbitrary path), bounded in size, cached, and
   * read-only.
   */
  ipcMain.handle(IPC.filesSearch, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; query?: unknown; refresh?: unknown }
    const id = String(r.id || '')
    const meta = sessions.get(id)
    if (!meta) return err('会话不存在')
    const query = typeof r.query === 'string' ? r.query.slice(0, 200) : ''
    const res = searchFiles(meta.cwd, query, { refresh: r.refresh === true })
    return ok({
      matches: res.matches,
      cwd: meta.cwd,
      // `complete: false` means the index hit its entry cap — the UI says so rather
      // than implying the workspace has exactly these files.
      complete: res.complete,
      indexed: res.indexed
    })
  })

  /*
   * ---- PLAN_03: workspace service ------------------------------------------
   *
   * Every one of these resolves the working directory from OUR OWN session registry
   * (`cwdOf`) rather than accepting a path from the renderer. The renderer only ever
   * names a session and a path RELATIVE to that session's cwd, so the worst a
   * compromised page can do is read (never write) files it could already see through
   * the CLI it is driving.
   */
  ipcMain.handle(IPC.workspaceListDir, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; rel?: unknown }
    const target = cwdOf(r.id)
    if (!target.ok) return err(target.error)
    const rel = typeof r.rel === 'string' ? r.rel.slice(0, 1024) : ''
    return ok(await listDir(target.cwd, rel))
  })

  ipcMain.handle(IPC.workspacePreview, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; rel?: unknown }
    const target = cwdOf(r.id)
    if (!target.ok) return err(target.error)
    const rel = typeof r.rel === 'string' ? r.rel.slice(0, 1024) : ''
    return ok(readFilePreview(target.cwd, rel))
  })

  ipcMain.handle(IPC.workspaceGitStatus, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; refresh?: unknown }
    const target = cwdOf(r.id)
    if (!target.ok) return err(target.error)
    if (r.refresh === true) invalidateWorkspaceCache()
    const res = await getGitStatus(target.cwd, r.refresh === true)
    return ok(res.status)
  })

  ipcMain.handle(IPC.workspaceGitDiff, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; rel?: unknown; staged?: unknown }
    const target = cwdOf(r.id)
    if (!target.ok) return err(target.error)
    const rel = typeof r.rel === 'string' ? r.rel.slice(0, 1024) : ''
    if (!rel) return err('缺少文件路径')
    return ok(await getGitDiff(target.cwd, rel, r.staged === true))
  })

  /**
   * Subscribe to (or drop) the workspace change ping for one session.
   *
   * Only one directory is watched at a time — the one the user is actually looking at —
   * so this is a set, not a subscribe. The ping itself carries no content.
   */
  ipcMain.handle(IPC.workspaceWatch, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; on?: unknown }
    if (r.on !== true) {
      stopWatching()
      return ok({ watching: null })
    }
    const target = cwdOf(r.id)
    if (!target.ok) return err(target.error)
    const mode = startWatching(target.id, target.cwd, (id) => {
      sendToWindow(IPC.evtWorkspaceChanged, { id })
    })
    return ok({ watching: { id: target.id, cwd: target.cwd, mode: mode.mode } })
  })

  /**
   * Reveal / open a workspace file.
   *
   * Both are path-resolved on the MAIN side from (session, relative path) for the same
   * reason as everything else in this block: the renderer never supplies an absolute
   * path, so it cannot ask the shell to open something outside the workspace it is
   * already working in.
   */
  ipcMain.handle(IPC.workspaceReveal, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; rel?: unknown }
    const target = cwdOf(r.id)
    if (!target.ok) return err(target.error)
    const resolved = resolveInside(target.cwd, typeof r.rel === 'string' ? r.rel : '')
    if (!resolved.ok) return err(resolved.error)
    if (!resolved.rel) return err('请选择具体文件')
    shell.showItemInFolder(resolved.abs)
    return ok(true)
  })

  ipcMain.handle(IPC.workspaceOpen, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; rel?: unknown }
    const target = cwdOf(r.id)
    if (!target.ok) return err(target.error)
    const resolved = resolveInside(target.cwd, typeof r.rel === 'string' ? r.rel : '')
    if (!resolved.ok) return err(resolved.error)
    if (!resolved.rel) return err('请选择具体文件')
    const message = await shell.openPath(resolved.abs)
    return message ? err(message) : ok(true)
  })

  /** Live harness facts (real pid, real start time) for the inspector's 任务 page. */  ipcMain.handle(IPC.harnessStatus, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const sid = String(r.id || '')
    const meta = sessions.get(sid)
    if (!meta) return err('会话不存在')
    const startedAt = sessions.startedAt(sid)
    const entry = watchers.get(sid)
    const status: HarnessStatus = {
      sessionId: sid,
      live: sessions.isLive(sid),
      pid: sessions.pid(sid),
      startedAt,
      // Whole minutes since the CURRENT process spawned; null when nothing is running.
      uptimeMinutes: startedAt
        ? Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 60_000))
        : null,
      cols: meta.cols,
      rows: meta.rows,
      attached: sessions.isAttached(sid),
      exitCode: meta.exitCode,
      watcherBound: !!entry && entry.w.currentFile() !== null,
      logDir: getLogDir()
    }
    return ok(status)
  })

  /** Read-only Skills & MCP overview (never enables, disables or edits anything). */
  ipcMain.handle(IPC.extensionsOverview, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const sid = typeof r.id === 'string' ? r.id : ''
    const meta = sid ? sessions.get(sid) : null
    // No session is a valid state: report the machine-level scopes and say so.
    return ok(scanExtensions(meta && existsSync(meta.cwd) ? meta.cwd : null))
  })

  /**
   * Test one operator's endpoint with the user's own key — the in-app equivalent of
   * `scripts/probe-anthropic-endpoints.mjs`. The key is read, used and dropped on the
   * main side; only a scrubbed status line comes back.
   */
  ipcMain.handle(IPC.providersProbe, async (_e, req: unknown) => {
    const r = (req || {}) as { providerId?: unknown }
    const pid = typeof r.providerId === 'string' ? r.providerId.slice(0, 64) : ''
    const provider = getProvider(pid)
    if (!provider) return err('未知运营商')
    const result = await probeProvider(provider)
    // Provider id + outcome only: never the endpoint's key, never the body.
    log.event(`provider probe ${provider.id} ok=${result.ok} status=${result.httpStatus}`)
    return ok(result)
  })

  ipcMain.handle(IPC.modelOpenSelector, (_e, req: unknown) => {    const r = (req || {}) as { id?: unknown; confirm?: unknown }
    const id = String(r.id || currentSessionId() || '')
    if (r.confirm !== true) return err('需要用户确认后才能送入 /model')
    if (!id) return err('当前无会话')
    const res = model.openSelector(id)
    if (!res.ok) return err(res.error || '无法打开选择器')
    return ok(true)
  })

  ipcMain.handle(IPC.dirPick, async () => {
    if (!mainWindow) return err('窗口不可用')
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择项目目录',
      properties: ['openDirectory', 'createDirectory']
    })
    if (picked.canceled || picked.filePaths.length === 0) return ok(null)
    return ok(picked.filePaths[0])
  })

  ipcMain.handle(IPC.dirPickFile, async (_e, req: unknown) => {
    if (!mainWindow) return err('窗口不可用')
    const r = (req || {}) as { kind?: unknown }
    if (r.kind === 'executable') {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: '选择 claude 可执行文件',
        properties: ['openFile'],
        filters: [
          { name: '可执行文件', extensions: ['exe'] },
          { name: '全部文件', extensions: ['*'] }
        ]
      })
      if (picked.canceled || picked.filePaths.length === 0) return ok(null)
      const p = picked.filePaths[0]
      if (!validateExecutable(p)) return err('该文件不可作为启动程序（不接受脚本 shim）')
      saveSettings({ claudePath: p })
      return ok(p)
    }
    return err('unsupported')
  })

  ipcMain.handle(IPC.shellOpenPath, async (_e, req: unknown) => {
    const r = (req || {}) as { path?: unknown }
    const p = String(r.path || '')
    if (!p || !existsSync(p)) return err('路径不存在')
    const e = await shell.openPath(p)
    return e ? err(e) : ok(true)
  })

  ipcMain.handle(IPC.shellOpenExternal, async (_e, req: unknown) => {
    const r = (req || {}) as { url?: unknown }
    const u = String(r.url || '')
    let parsed: URL
    try {
      parsed = new URL(u)
    } catch {
      return err('无效链接')
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return err('仅允许 http/https')
    await shell.openExternal(u)
    return ok(true)
  })

  ipcMain.handle(IPC.logsReveal, async () => {
    await shell.openPath(getLogDir())
    return ok(true)
  })

  ipcMain.handle(IPC.diagGet, () => {
    const s = loadSettings()
    const cli = sessions.getCliInfoCached()
    return ok({
      settings: { theme: s.theme, claudePath: s.claudePath, projects: s.projects.length },
      cli: { exe: cli.exe, baseArgsCount: cli.baseArgs.length },
      sessionCount: sessions.list().length,
      liveCount: sessions.list().filter((x) => sessions.isLive(x.id)).length,
      // Per-session OS pids: lets acceptance prove a UI rebind/tab close never
      // restarts a running session. Ids and pids only — no input or terminal text.
      live: sessions
        .list()
        .filter((x) => sessions.isLive(x.id))
        .map((x) => ({
          id: x.id,
          pid: sessions.pid(x.id),
          // PLAN_02: proving that a view switch never re-spawns a PTY also needs the
          // session's geometry, which ConPTY would change if it were re-created.
          cols: x.cols,
          rows: x.rows
        })),
      // Live transcript watchers (count and bound state only — never file contents).
      watchers: [...watchers.entries()].map(([id, e]) => ({
        id,
        bound: e.w.currentFile() !== null
      })),
      // PLAN_03: the workspace change watcher. Cwd + mode only; it carries no content.
      workspaceWatch: watchState()
    })
  })

  ipcMain.handle(IPC.ptyWrite, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; data?: unknown }
    const id = String(r.id || '')
    const data = r.data
    if (typeof data !== 'string') return err('invalid input')
    if (data.length > MAX_INPUT_CHUNK) return err('输入过长')
    const res = sessions.write(id, data)
    return res.ok ? ok(true) : err(res.error || '写入失败')
  })

  ipcMain.handle(IPC.ptyResize, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; cols?: unknown; rows?: unknown }
    const id = String(r.id || '')
    if (!sessions.get(id)) return err('会话不存在')
    sessions.resize(id, Number(r.cols) || 100, Number(r.rows) || 30)
    return ok(true)
  })
}

function sanitizeSettingsPatch(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const clamp = (v: unknown, lo: number, hi: number): number | null =>
    typeof v === 'number' && Number.isFinite(v)
      ? Math.max(lo, Math.min(hi, Math.round(v)))
      : null
  if (raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system') out.theme = raw.theme
  const sw = clamp(raw.sidebarWidth, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX)
  if (sw !== null) out.sidebarWidth = sw
  if (typeof raw.sidebarCollapsed === 'boolean') out.sidebarCollapsed = raw.sidebarCollapsed
  if (typeof raw.terminalFontSize === 'number') out.terminalFontSize = raw.terminalFontSize
  if (typeof raw.terminalFontFamily === 'string') out.terminalFontFamily = raw.terminalFontFamily
  if (typeof raw.inspectorOpen === 'boolean') out.inspectorOpen = raw.inspectorOpen
  const iw = clamp(raw.inspectorWidth, INSPECTOR_WIDTH_MIN, INSPECTOR_WIDTH_MAX)
  if (iw !== null) out.inspectorWidth = iw
  if (
    raw.inspectorTab === 'files' ||
    raw.inspectorTab === 'diff' ||
    raw.inspectorTab === 'tasks' ||
    raw.inspectorTab === 'terminal'
  ) {
    out.inspectorTab = raw.inspectorTab
  }
  if (
    raw.defaultViewMode === 'chat' ||
    raw.defaultViewMode === 'split' ||
    raw.defaultViewMode === 'terminal'
  ) {
    out.defaultViewMode = raw.defaultViewMode
  }
  if (raw.terminalDock === 'stage' || raw.terminalDock === 'right' || raw.terminalDock === 'bottom') {
    out.terminalDock = raw.terminalDock
  }
  if (typeof raw.showThinking === 'boolean') out.showThinking = raw.showThinking
  if (typeof raw.lastCwd === 'string') out.lastCwd = raw.lastCwd
  if (Array.isArray(raw.projects))
    out.projects = (raw.projects as unknown[]).filter((x) => typeof x === 'string').slice(0, 50)
  return out
}

function defaultTitle(cwd: string): string {
  const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd
  return base + ' · 新会话'
}

// ------------------------------------------------------------------ window

function attachGuards(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Never open new windows internally; external links must be an explicit user action.
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    e.preventDefault()
    log.warn('navigation blocked')
  })
}

function pushWindowState(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send(IPC.evtWindowState, {
    maximized: mainWindow.isMaximized(),
    fullScreen: mainWindow.isFullScreen()
  })
}

function createWindow(): void {
  const settings = loadSettings()
  // Automated CDP acceptance suites pass --remote-debugging-port (or CLAUDEDESK_HEADLESS=1).
  // Keep their BrowserWindow hidden & off-taskbar so background QA never pops up or steals focus.
  const isAutomatedTest =
    process.env['CLAUDEDESK_HEADLESS'] === '1' ||
    process.argv.some((a) => a.startsWith('--remote-debugging-port'))
  // The renderer draws its own title bar, so the OS frame is removed. On Windows a
  // frameless window keeps its native resize border, snap layouts and shadow as long
  // as `thickFrame` stays on (the default), so nothing about window handling is lost.
  const effectiveDark =
    settings.theme === 'dark' || (settings.theme === 'system' && nativeTheme.shouldUseDarkColors)
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    skipTaskbar: isAutomatedTest,
    paintWhenInitiallyHidden: true,
    frame: false,
    thickFrame: true,
    // Match the resolved theme before the first paint so there is no white flash.
    backgroundColor: effectiveDark ? '#1b1b1a' : '#f7f7f5',
    autoHideMenuBar: true,
    title: 'ClaudeDesk',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  })
  sessions.setWindow(mainWindow)
  attachGuards(mainWindow)

  mainWindow.once('ready-to-show', () => {
    if (!isAutomatedTest) {
      mainWindow?.show()
    }
    pushWindowState()
  })

  // Keep the title bar's maximize/restore glyph honest: the user can also
  // maximize by dragging the window to the top edge or double-clicking it.
  mainWindow.on('maximize', pushWindowState)
  mainWindow.on('unmaximize', pushWindowState)
  mainWindow.on('enter-full-screen', pushWindowState)
  mainWindow.on('leave-full-screen', pushWindowState)

  mainWindow.on('closed', () => {
    sessions.setWindow(null)
    mainWindow = null
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// ------------------------------------------------------------- app lifecycle

/**
 * Guard against ELECTRON_RUN_AS_NODE leaking in from a host environment: in that mode
 * the app would behave like plain Node and never show a window.
 */
if (process.env.ELECTRON_RUN_AS_NODE) {
  delete process.env.ELECTRON_RUN_AS_NODE
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    initLogger()
    log.info('app start', { version: app.getVersion(), electron: process.versions.electron })
    registerIpc()
    createWindow()

    // Restore the ClaudeDesk session list (metadata only) and remember which ones the
    // user had explicitly stopped, so we do not silently relaunch them.
    const restored = loadSessions()
    for (const m of restored) {
      sessions.register(m)
      // Re-attach a persisted operator binding so a resumed session keeps routing
      // to the same provider. A stale binding (provider gone / file missing) is
      // dropped rather than silently falling back to a different key.
      if (m.providerId) {
        const file = bindingPath(app.getPath('userData'), m.id)
        if (existsSync(file) && getProvider(m.providerId)) {
          sessions.setSettingsPath(m.id, file)
        } else {
          removeBinding(app.getPath('userData'), m.id)
          sessions.updateMeta(m.id, { providerId: '', boundModel: '' })
        }
      }
      if (m.status === 'exited' && m.exitCode !== null && m.exitCode !== 0) continue
    }
    persist()

    // Resolve the CLI once at startup, then push the result to the renderer.
    const settings = loadSettings()
    await sessions.initCli(settings.claudePath)

    // Unattended acceptance harness (inert unless CLAUDEDESK_SMOKE is set).
    if (process.env.CLAUDEDESK_SMOKE && mainWindow) {
      const { runSmoke } = await import('./smoke')
      await new Promise<void>((resolveP) => {
        if (mainWindow!.isVisible()) return resolveP()
        mainWindow!.once('ready-to-show', () => resolveP())
      })
      const res = await runSmoke({
        win: mainWindow,
        sessions,
        removeSession: (sid) => {
          sessions.remove(sid)
          persist()
        }
      })
      log.info('smoke finished', { ok: res.ok })
      app.exit(res.ok ? 0 : 5)
      return
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  // Do not kill running CLI work on window close; the tray/exit choice lives in the UI.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    quitting = true
    for (const [, entry] of watchers) entry.w.stop()
    watchers.clear()
    stopWatching()
    sessions.disposeAll()
    persist()
  })

  process.on('exit', () => {
    if (!quitting) {
      for (const [, entry] of watchers) entry.w.stop()
      stopWatching()
      sessions.disposeAll()
    }
  })
}
