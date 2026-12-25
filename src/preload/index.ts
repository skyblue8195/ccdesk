import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import { IPC, MAX_INPUT_CHUNK } from '../shared/ipc'
import type {
  AppSettings,
  CliInfo,
  ExtensionsOverview,
  FileMatch,
  FilePreview,
  GitDiff,
  GitStatus,
  HarnessStatus,
  HistoryEntry,
  InteractionHint,
  IpcResult,
  ProviderInfo,
  ProviderProbeResult,
  SessionMeta,
  SessionStatus,
  TranscriptDelta,
  TranscriptSnapshot,
  WorkspaceListing
} from '../shared/types'

/**
 * The ONLY surface exposed to the renderer.
 *
 * Design rules enforced here:
 *  - No Node APIs, no shell, no `require` reachable from the page.
 *  - Every invite handler validates argument shape/type/length before forwarding.
 *  - Push events are delivered through a small subscribe API; the renderer never
 *    touches `ipcRenderer` directly.
 */

function asString(v: unknown, max = 4096): string {
  if (typeof v !== 'string') return ''
  return v.length > max ? v.slice(0, max) : v
}

function asInt(v: unknown, fallback: number): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? Math.trunc(n) : fallback
}

const api = {
  // ---------------------------------------------------------------- app / cli
  appInfo: (): Promise<IpcResult<Record<string, unknown>>> => ipcRenderer.invoke(IPC.appInfo),
  detectCli: (): Promise<IpcResult<CliInfo>> => ipcRenderer.invoke(IPC.cliDetect),
  restartCli: (): Promise<IpcResult<{ exe: string | null; baseArgs: string[] }>> =>
    ipcRenderer.invoke(IPC.cliRestart),

  // ---------------------------------------------------------------- settings
  getSettings: (): Promise<IpcResult<AppSettings>> => ipcRenderer.invoke(IPC.settingsGet),
  patchSettings: (
    patch: Partial<AppSettings>
  ): Promise<IpcResult<AppSettings>> => ipcRenderer.invoke(IPC.settingsPatch, patch),

  // ------------------------------------------------------- window (title bar)
  windowMinimize: (): Promise<IpcResult<boolean>> => ipcRenderer.invoke(IPC.windowMinimize),
  windowToggleMaximize: (): Promise<IpcResult<{ maximized: boolean }>> =>
    ipcRenderer.invoke(IPC.windowMaximize),
  windowClose: (): Promise<IpcResult<boolean>> => ipcRenderer.invoke(IPC.windowClose),
  windowState: (): Promise<IpcResult<{ maximized: boolean; fullScreen: boolean }>> =>
    ipcRenderer.invoke(IPC.windowState),

  // ---------------------------------------------------------------- sessions
  listSessions: (): Promise<IpcResult<SessionMeta[]>> => ipcRenderer.invoke(IPC.sessionsList),
  createSession: (req: { cwd: string; title?: string }): Promise<IpcResult<SessionMeta>> => {
    const cwd = asString(req?.cwd, 1024)
    if (!cwd) return Promise.resolve({ ok: false, error: '缺少工作目录' })
    return ipcRenderer.invoke(IPC.sessionCreate, { cwd, title: asString(req?.title, 120) })
  },
  ensureSession: (id: string, cols: number, rows: number): Promise<IpcResult<unknown>> =>
    ipcRenderer.invoke(IPC.sessionEnsure, {
      id: asString(id, 128),
      cols: Math.max(20, Math.min(500, asInt(cols, 100))),
      rows: Math.max(5, Math.min(300, asInt(rows, 30)))
    }),
  attachSession: (
    id: string
  ): Promise<IpcResult<{ backlog: string; trimmed: boolean; status: SessionStatus }>> =>
    ipcRenderer.invoke(IPC.sessionAttach, { id: asString(id, 128) }),
  detachSession: (id: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.sessionDetach, { id: asString(id, 128) }),
  updateSessionMeta: (req: {
    id: string
    title?: string
    pinned?: boolean
    archived?: boolean
    taskTitle?: string
    taskDone?: boolean
  }): Promise<IpcResult<SessionMeta>> =>
    ipcRenderer.invoke(IPC.sessionUpdateMeta, {
      id: asString(req?.id, 128),
      ...(typeof req?.title === 'string' ? { title: asString(req.title, 120) } : {}),
      ...(typeof req?.pinned === 'boolean' ? { pinned: req.pinned } : {}),
      ...(typeof req?.archived === 'boolean' ? { archived: req.archived } : {}),
      ...(typeof req?.taskTitle === 'string' ? { taskTitle: asString(req.taskTitle, 120) } : {}),
      ...(typeof req?.taskDone === 'boolean' ? { taskDone: req.taskDone } : {})
    }),
  stopSession: (id: string): Promise<IpcResult<{ stopped: boolean }>> =>
    ipcRenderer.invoke(IPC.sessionStop, { id: asString(id, 128) }),
  removeSession: (id: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.sessionRemove, { id: asString(id, 128) }),
  restoreSession: (req: {
    claudeSessionId: string
    cwd: string
    title?: string
  }): Promise<IpcResult<SessionMeta>> =>
    ipcRenderer.invoke(IPC.sessionRestore, {
      claudeSessionId: asString(req?.claudeSessionId, 64),
      cwd: asString(req?.cwd, 1024),
      title: asString(req?.title, 120)
    }),

  // ---------------------------------------------------------------- history
  listHistory: (): Promise<IpcResult<HistoryEntry[]>> => ipcRenderer.invoke(IPC.historyList),

  // ---------------------------------------------------------------- model
  getModel: (id: string): Promise<IpcResult<unknown>> =>
    ipcRenderer.invoke(IPC.modelGet, { id: asString(id, 128) }),
  openModelSelector: (id: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.modelOpenSelector, { id: asString(id, 128), confirm: true }),

  // ---------------------------------------------------------------- providers (运营商)
  listProviders: (): Promise<IpcResult<ProviderInfo[]>> => ipcRenderer.invoke(IPC.providersList),
  bindProvider: (req: {
    id: string
    providerId: string
    model?: string
  }): Promise<IpcResult<unknown>> =>
    ipcRenderer.invoke(IPC.sessionBindProvider, {
      id: asString(req?.id, 128),
      providerId: asString(req?.providerId, 64),
      model: asString(req?.model, 120)
    }),

  // ---------------------------------------------------------------- transcript
  getTranscript: (id: string): Promise<IpcResult<unknown>> =>
    ipcRenderer.invoke(IPC.transcriptGet, { id: asString(id, 128) }),

  /**
   * PLAN_02: subscribe to the live JSONL transcript of one session.
   *
   * Returns the current snapshot (events + real token usage) and starts an
   * incremental watcher on the main side. Read-only against `~/.claude`.
   */
  subscribeTranscript: (id: string): Promise<IpcResult<TranscriptSnapshot>> =>
    ipcRenderer.invoke(IPC.transcriptSubscribe, { id: asString(id, 128) }),
  unsubscribeTranscript: (id: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.transcriptUnsubscribe, { id: asString(id, 128) }),

  /** `@` completion: fuzzy search of the session's own working directory. */
  searchFiles: (
    id: string,
    query: string,
    refresh = false
  ): Promise<IpcResult<{ matches: FileMatch[]; cwd: string; complete: boolean; indexed: number }>> =>
    ipcRenderer.invoke(IPC.filesSearch, {
      id: asString(id, 128),
      query: asString(query, 200),
      refresh: refresh === true
    }),

  // ------------------------------------------------- PLAN_03: workspace service
  // The renderer names a SESSION and a path RELATIVE to that session's cwd; the main
  // side resolves the directory itself and re-validates containment. Nothing here can
  // be pointed at an arbitrary absolute path.
  listDir: (id: string, rel = ''): Promise<IpcResult<WorkspaceListing>> =>
    ipcRenderer.invoke(IPC.workspaceListDir, {
      id: asString(id, 128),
      rel: asString(rel, 1024)
    }),
  previewFile: (id: string, rel: string): Promise<IpcResult<FilePreview>> =>
    ipcRenderer.invoke(IPC.workspacePreview, {
      id: asString(id, 128),
      rel: asString(rel, 1024)
    }),
  gitStatus: (id: string, refresh = false): Promise<IpcResult<GitStatus>> =>
    ipcRenderer.invoke(IPC.workspaceGitStatus, {
      id: asString(id, 128),
      refresh: refresh === true
    }),
  gitDiff: (id: string, rel: string, staged = false): Promise<IpcResult<GitDiff>> =>
    ipcRenderer.invoke(IPC.workspaceGitDiff, {
      id: asString(id, 128),
      rel: asString(rel, 1024),
      staged: staged === true
    }),
  /**
   * Subscribe (or not) to change pings for one session's working directory.
   */
  watchWorkspace: (id: string, on: boolean): Promise<IpcResult<unknown>> =>
    ipcRenderer.invoke(IPC.workspaceWatch, { id: asString(id, 128), on: on === true }),
  /** Reveal a workspace file in the OS file manager (path resolved in main). */
  revealInFolder: (id: string, rel: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.workspaceReveal, {
      id: asString(id, 128),
      rel: asString(rel, 1024)
    }),
  /** Hand a workspace file to the OS default application (path resolved in main). */
  openInDefaultApp: (id: string, rel: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.workspaceOpen, {
      id: asString(id, 128),
      rel: asString(rel, 1024)
    }),
  harnessStatus: (id: string): Promise<IpcResult<HarnessStatus>> =>
    ipcRenderer.invoke(IPC.harnessStatus, { id: asString(id, 128) }),

  /** Read-only Skills & MCP overview. Enables/disables nothing. */
  extensions: (id?: string): Promise<IpcResult<ExtensionsOverview>> =>
    ipcRenderer.invoke(IPC.extensionsOverview, { id: asString(id || '', 128) }),
  /** Live connectivity test for one operator (no credential ever comes back). */
  probeProvider: (providerId: string): Promise<IpcResult<ProviderProbeResult>> =>
    ipcRenderer.invoke(IPC.providersProbe, { providerId: asString(providerId, 64) }),

  /**
   * Absolute path of a dropped/selected file (Electron `webUtils`).
   *
   * Adapted from Electron's documented pattern: sandboxed renderers cannot read
   * `File.path`, so the path is resolved in the preload, where the real File object
   * is still reachable. Returns '' when the drop carried no real file.
   */
  pathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file) || ''
    } catch {
      return ''
    }
  },

  // ---------------------------------------------------------------- terminal io
  writePty: (id: string, data: string): Promise<IpcResult<boolean>> => {
    const sid = asString(id, 128)
    if (typeof data !== 'string' || data.length === 0) {
      return Promise.resolve({ ok: false, error: '空输入' })
    }
    if (data.length > MAX_INPUT_CHUNK) {
      return Promise.resolve({ ok: false, error: '输入过长' })
    }
    return ipcRenderer.invoke(IPC.ptyWrite, { id: sid, data })
  },
  resizePty: (id: string, cols: number, rows: number): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.ptyResize, {
      id: asString(id, 128),
      cols: Math.max(20, Math.min(500, asInt(cols, 100))),
      rows: Math.max(5, Math.min(300, asInt(rows, 30)))
    }),

  // ---------------------------------------------------------------- dialogs / shell
  pickDirectory: (): Promise<IpcResult<string | null>> => ipcRenderer.invoke(IPC.dirPick),
  pickExecutable: (): Promise<IpcResult<string | null>> =>
    ipcRenderer.invoke(IPC.dirPickFile, { kind: 'executable' }),
  openPath: (p: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.shellOpenPath, { path: asString(p, 1024) }),
  openExternal: (url: string): Promise<IpcResult<boolean>> =>
    ipcRenderer.invoke(IPC.shellOpenExternal, { url: asString(url, 2048) }),
  revealLogs: (): Promise<IpcResult<boolean>> => ipcRenderer.invoke(IPC.logsReveal),
  diag: (): Promise<IpcResult<Record<string, unknown>>> => ipcRenderer.invoke(IPC.diagGet),

  // ---------------------------------------------------------------- events
  onPtyData: (cb: (p: { id: string; data: string }) => void): (() => void) =>
    subscribe(IPC.evtPtyData, cb),
  onPtyExit: (cb: (p: { id: string; exitCode: number }) => void): (() => void) =>
    subscribe(IPC.evtPtyExit, cb),
  onSessionStatus: (cb: (s: SessionMeta) => void): (() => void) =>
    subscribe(IPC.evtSessionStatus, cb),
  onModelChanged: (cb: (p: { id: string; view: unknown }) => void): (() => void) =>
    subscribe(IPC.evtModelChanged, cb),
  onCliChanged: (cb: (info: CliInfo) => void): (() => void) => subscribe(IPC.evtCliChanged, cb),
  onWindowState: (cb: (p: { maximized: boolean; fullScreen: boolean }) => void): (() => void) =>
    subscribe(IPC.evtWindowState, cb),
  /** PLAN_02: incremental chat events (new events + in-place patches). */
  onTranscript: (cb: (d: TranscriptDelta) => void): (() => void) => subscribe(IPC.evtTranscript, cb),
  /** PLAN_02: the CLI looks like it is waiting for input on the PTY. */
  onInteraction: (cb: (h: InteractionHint) => void): (() => void) =>
    subscribe(IPC.evtInteraction, cb),
  /** PLAN_03: something changed inside a watched working directory (a ping only). */
  onWorkspaceChanged: (cb: (p: { id: string }) => void): (() => void) =>
    subscribe(IPC.evtWorkspaceChanged, cb)
}

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T): void => {
    try {
      cb(payload)
    } catch {
      /* never let a renderer callback break the bridge */
    }
  }
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

export type ClaudeDeskApi = typeof api

contextBridge.exposeInMainWorld('claudeDesk', api)
