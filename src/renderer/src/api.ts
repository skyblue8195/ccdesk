/**
 * Typed handle to the narrow bridge exposed by the preload script.
 *
 * The renderer never imports Electron and never sees `ipcRenderer`; it only sees
 * `window.claudeDesk`, whose surface is validated on the main side.
 */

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
  TranscriptMessage,
  TranscriptSnapshot,
  WorkspaceListing
} from '@shared/types'

export interface ModelView {
  modelName: string | null
  verified: boolean
  sourceNote: string
  canOpenSelector: boolean
  selectorBlockedReason?: string
  /** Operator (运营商) currently paying for this session, when known. */
  providerName: string | null
  providerId: string | null
  providerBound: boolean
  providerBaseUrl: string | null
  /** Model the session's newest turn ACTUALLY used, read from the CLI transcript. */
  liveModel: string | null
  liveModelAt: string | null
  liveModelSource: string | null
  /** True when the live value disagrees with the configured one. */
  liveModelDiffers: boolean
}

export interface TranscriptResult {
  messages: TranscriptMessage[]
  source: string | null
  available: boolean
}

export interface FileSearchResult {
  matches: FileMatch[]
  cwd: string
  /** False when the workspace index hit its entry cap. */
  complete: boolean
  indexed: number
}

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  userData: string
  logDir: string
}

export interface DiagInfo {
  settings: { theme: string; claudePath: string | null; projects: number }
  cli: { exe: string | null; baseArgsCount: number }
  sessionCount: number
  liveCount: number
  live?: Array<{ id: string; pid: number | null; cols?: number; rows?: number }>
  watchers?: Array<{ id: string; bound: boolean }>
  workspaceWatch?: { id: string; cwd: string; mode: 'watch' | 'poll' } | null
}

export interface ClaudeDeskBridge {
  appInfo: () => Promise<IpcResult<AppInfo>>
  detectCli: () => Promise<IpcResult<CliInfo>>
  restartCli: () => Promise<IpcResult<{ exe: string | null; baseArgs: string[] }>>

  getSettings: () => Promise<IpcResult<AppSettings>>
  patchSettings: (patch: Partial<AppSettings>) => Promise<IpcResult<AppSettings>>

  // ---- custom (frameless) title bar window controls ----
  windowMinimize: () => Promise<IpcResult<boolean>>
  windowToggleMaximize: () => Promise<IpcResult<{ maximized: boolean }>>
  windowClose: () => Promise<IpcResult<boolean>>
  windowState: () => Promise<IpcResult<{ maximized: boolean; fullScreen: boolean }>>
  onWindowState: (cb: (p: { maximized: boolean; fullScreen: boolean }) => void) => () => void

  listSessions: () => Promise<IpcResult<SessionMeta[]>>
  createSession: (req: { cwd: string; title?: string }) => Promise<IpcResult<SessionMeta>>
  ensureSession: (id: string, cols: number, rows: number) => Promise<IpcResult<unknown>>
  attachSession: (
    id: string
  ) => Promise<IpcResult<{ backlog: string; trimmed: boolean; status: SessionStatus }>>
  detachSession: (id: string) => Promise<IpcResult<boolean>>
  updateSessionMeta: (req: {
    id: string
    title?: string
    pinned?: boolean
    archived?: boolean
    taskTitle?: string
    taskDone?: boolean
  }) => Promise<IpcResult<SessionMeta>>
  stopSession: (id: string) => Promise<IpcResult<{ stopped: boolean }>>
  removeSession: (id: string) => Promise<IpcResult<boolean>>
  restoreSession: (req: {
    claudeSessionId: string
    cwd: string
    title?: string
  }) => Promise<IpcResult<SessionMeta>>

  listHistory: () => Promise<IpcResult<HistoryEntry[]>>

  getModel: (id: string) => Promise<IpcResult<ModelView>>
  openModelSelector: (id: string) => Promise<IpcResult<boolean>>

  listProviders: () => Promise<IpcResult<ProviderInfo[]>>
  bindProvider: (req: {
    id: string
    providerId: string
    model?: string
  }) => Promise<IpcResult<unknown>>
  getTranscript: (id: string) => Promise<IpcResult<TranscriptResult>>

  // ---- PLAN_03: workspace service + extensions centre ----
  listDir: (id: string, rel?: string) => Promise<IpcResult<WorkspaceListing>>
  previewFile: (id: string, rel: string) => Promise<IpcResult<FilePreview>>
  gitStatus: (id: string, refresh?: boolean) => Promise<IpcResult<GitStatus>>
  gitDiff: (id: string, rel: string, staged?: boolean) => Promise<IpcResult<GitDiff>>
  watchWorkspace: (id: string, on: boolean) => Promise<IpcResult<unknown>>
  revealInFolder: (id: string, rel: string) => Promise<IpcResult<boolean>>
  openInDefaultApp: (id: string, rel: string) => Promise<IpcResult<boolean>>
  harnessStatus: (id: string) => Promise<IpcResult<HarnessStatus>>
  extensions: (id?: string) => Promise<IpcResult<ExtensionsOverview>>
  probeProvider: (providerId: string) => Promise<IpcResult<ProviderProbeResult>>

  // ---- PLAN_02: live transcript stream + composer helpers ----
  subscribeTranscript: (id: string) => Promise<IpcResult<TranscriptSnapshot>>
  unsubscribeTranscript: (id: string) => Promise<IpcResult<boolean>>
  searchFiles: (
    id: string,
    query: string,
    refresh?: boolean
  ) => Promise<IpcResult<FileSearchResult>>
  /** Absolute path of a dropped file (sandboxed renderers cannot read `File.path`). */
  pathForFile: (file: File) => string

  pickDirectory: () => Promise<IpcResult<string | null>>
  pickExecutable: () => Promise<IpcResult<string | null>>
  openPath: (p: string) => Promise<IpcResult<boolean>>
  openExternal: (url: string) => Promise<IpcResult<boolean>>
  revealLogs: () => Promise<IpcResult<boolean>>
  diag: () => Promise<IpcResult<DiagInfo>>

  writePty: (id: string, data: string) => Promise<IpcResult<boolean>>
  resizePty: (id: string, cols: number, rows: number) => Promise<IpcResult<boolean>>

  onPtyData: (cb: (p: { id: string; data: string }) => void) => () => void
  onPtyExit: (cb: (p: { id: string; exitCode: number }) => void) => () => void
  onSessionStatus: (cb: (s: SessionMeta) => void) => () => void
  onModelChanged: (cb: (p: { id: string; view: ModelView }) => void) => () => void
  onCliChanged: (cb: (info: CliInfo) => void) => () => void
  /** PLAN_02: incremental chat events for the live timeline. */
  onTranscript: (cb: (d: TranscriptDelta) => void) => () => void
  /** PLAN_02: the CLI appears to be waiting for input on the PTY. */
  onInteraction: (cb: (h: InteractionHint) => void) => () => void
  /** PLAN_03: a watched working directory changed (a ping; re-read state yourself). */
  onWorkspaceChanged: (cb: (p: { id: string }) => void) => () => void
}

declare global {
  interface Window {
    claudeDesk: ClaudeDeskBridge
  }
}

export const api: ClaudeDeskBridge = window.claudeDesk

/** Unwrap an IpcResult, surfacing the error string as a thrown Error. */
export async function unwrap<T>(p: Promise<IpcResult<T>>): Promise<T> {
  const r = await p
  if (r.ok) return r.data
  throw new Error(r.error || '操作失败')
}
