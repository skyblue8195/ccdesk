/**
 * Typed handle to the narrow bridge exposed by the preload script.
 *
 * The renderer never imports Electron and never sees `ipcRenderer`; it only sees
 * `window.claudeDesk`, whose surface is validated on the main side.
 */

import type {
  AppSettings,
  CliInfo,
  HistoryEntry,
  IpcResult,
  ProviderInfo,
  SessionMeta,
  SessionStatus,
  TranscriptMessage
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
}

export interface TranscriptResult {
  messages: TranscriptMessage[]
  source: string | null
  available: boolean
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
}

export interface ClaudeDeskBridge {
  appInfo: () => Promise<IpcResult<AppInfo>>
  detectCli: () => Promise<IpcResult<CliInfo>>
  restartCli: () => Promise<IpcResult<{ exe: string | null; baseArgs: string[] }>>

  getSettings: () => Promise<IpcResult<AppSettings>>
  patchSettings: (patch: Partial<AppSettings>) => Promise<IpcResult<AppSettings>>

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
