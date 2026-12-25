/**
 * ClaudeDesk renderer store.
 *
 * A single reducer owns all app state. Side effects (IPC) live in `actions.ts`,
 * which dispatches plain results back in. This keeps components dumb and makes
 * the "many sessions, one visible terminal" model explicit:
 *
 *   - `sessions`      — every registered session (mirrors main's list)
 *   - `liveIds`       — which sessions currently own a real PTY on the main side
 *   - `activeId`      — the ONE session whose terminal is mounted right now
 *
 * Switching sessions only changes `activeId`; it never restarts a process.
 */

import type { SessionMeta, SessionStatus } from '@shared/types'
import type { ModelView } from '../api'

export interface Toast {
  id: number
  kind: 'info' | 'ok' | 'err'
  text: string
}

export interface HistoryPick {
  claudeSessionId: string
  cwd: string
  title: string
  lastActiveAt: string
  turnCount: number
}

/** Which surface the stage shows for the active session (PLAN_01 three-way). */
export type ViewMode = 'chat' | 'split' | 'terminal'

export interface State {
  ready: boolean
  sessions: SessionMeta[]
  liveIds: string[]
  activeId: string | null
  /**
   * Terminal (native PTY), Chat (read-only transcript until PLAN_02 lands the
   * streaming timeline) or Split (both, side by side). Switching this NEVER
   * touches a PTY: the terminal stays mounted in every mode.
   */
  viewMode: ViewMode
  /** Reason the active session's PTY exited (for the resume banner). */
  lastExit: { id: string; exitCode: number } | null
  errorBanner: { id: string; text: string } | null
  modelView: ModelView | null
  modelLoading: boolean
  toasts: Toast[]
  collapsedProjects: string[]
  dialog: DialogKind
  startingIds: string[]
  /** Remount counter per session id; bumping forces the terminal to re-ensure the PTY. */
  nonces: Record<string, number>
}

export type DialogKind =
  | null
  | 'new-session'
  | 'history'
  | 'settings'
  | 'about'
  | 'model-info'
  | 'task'
  | 'provider'

export const initialState: State = {
  ready: false,
  sessions: [],
  liveIds: [],
  activeId: null,
  viewMode: 'terminal',
  lastExit: null,
  errorBanner: null,
  modelView: null,
  modelLoading: false,
  toasts: [],
  collapsedProjects: [],
  dialog: null,
  startingIds: [],
  nonces: {}
}

export type Action =
  | { type: 'ready' }
  | { type: 'sessions/set'; sessions: SessionMeta[] }
  | { type: 'session/upsert'; session: SessionMeta }
  | { type: 'session/remove'; id: string }
  | { type: 'live/set'; ids: string[] }
  | { type: 'live/add'; id: string }
  | { type: 'live/remove'; id: string }
  | { type: 'active/set'; id: string | null }
  | { type: 'view/set'; mode: ViewMode }
  | { type: 'exit/set'; exit: State['lastExit'] }
  | { type: 'error/set'; error: State['errorBanner'] }
  | { type: 'model/set'; view: ModelView | null }
  | { type: 'model/loading'; loading: boolean }
  | { type: 'toast/push'; toast: Omit<Toast, 'id'> }
  | { type: 'toast/dismiss'; id: number }
  | { type: 'project/toggle'; cwd: string }
  | { type: 'dialog/set'; dialog: DialogKind }
  | { type: 'starting/add'; id: string }
  | { type: 'starting/remove'; id: string }
  | { type: 'nonce/bump'; id: string }

let toastSeq = 1

export function reducer(state: State, action: Action): State {
  switch (action.type) {
    case 'ready':
      return { ...state, ready: true }

    case 'sessions/set':
      return { ...state, sessions: action.sessions }

    case 'session/upsert': {
      const s = action.session
      const idx = state.sessions.findIndex((x) => x.id === s.id)
      const sessions =
        idx === -1
          ? [...state.sessions, s]
          : state.sessions.map((x) => (x.id === s.id ? s : x))
      return { ...state, sessions }
    }

    case 'session/remove':
      return {
        ...state,
        sessions: state.sessions.filter((x) => x.id !== action.id),
        liveIds: state.liveIds.filter((x) => x !== action.id),
        activeId: state.activeId === action.id ? null : state.activeId
      }

    case 'live/set':
      return { ...state, liveIds: action.ids }

    case 'live/add':
      return state.liveIds.includes(action.id)
        ? state
        : { ...state, liveIds: [...state.liveIds, action.id] }

    case 'live/remove':
      return { ...state, liveIds: state.liveIds.filter((x) => x !== action.id) }

    case 'active/set':
      return {
        ...state,
        activeId: action.id,
        // A fresh session clears any stale exit/error banner from the previous one.
        lastExit: state.lastExit && state.lastExit.id === action.id ? state.lastExit : null,
        errorBanner: state.errorBanner && state.errorBanner.id === action.id ? state.errorBanner : null
      }

    case 'exit/set':
      return { ...state, lastExit: action.exit }

    case 'view/set':
      return { ...state, viewMode: action.mode }

    case 'error/set':
      return { ...state, errorBanner: action.error }

    case 'model/set':
      return { ...state, modelView: action.view, modelLoading: false }

    case 'model/loading':
      return { ...state, modelLoading: action.loading }

    case 'toast/push': {
      const toast: Toast = { ...action.toast, id: toastSeq++ }
      return { ...state, toasts: [...state.toasts.slice(-3), toast] }
    }

    case 'toast/dismiss':
      return { ...state, toasts: state.toasts.filter((t) => t.id !== action.id) }

    case 'project/toggle':
      return state.collapsedProjects.includes(action.cwd)
        ? { ...state, collapsedProjects: state.collapsedProjects.filter((c) => c !== action.cwd) }
        : { ...state, collapsedProjects: [...state.collapsedProjects, action.cwd] }

    case 'dialog/set':
      return { ...state, dialog: action.dialog }

    case 'starting/add':
      return state.startingIds.includes(action.id)
        ? state
        : { ...state, startingIds: [...state.startingIds, action.id] }

    case 'starting/remove':
      return { ...state, startingIds: state.startingIds.filter((x) => x !== action.id) }

    case 'nonce/bump':
      return {
        ...state,
        nonces: { ...state.nonces, [action.id]: (state.nonces[action.id] || 0) + 1 }
      }

    default:
      return state
  }
}

/** Group sessions by their project directory, pinned first then recency. */
export interface ProjectBucket {
  cwd: string
  name: string
  sessions: SessionMeta[]
}

export function bucketByProject(
  sessions: SessionMeta[],
  includeArchived = false
): ProjectBucket[] {
  const map = new Map<string, SessionMeta[]>()
  for (const s of sessions) {
    if (!includeArchived && s.archived) continue
    const list = map.get(s.cwd) || []
    list.push(s)
    map.set(s.cwd, list)
  }
  const buckets: ProjectBucket[] = []
  for (const [cwd, list] of map) {
    list.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime()
    })
    buckets.push({
      cwd,
      name: cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd,
      sessions: list
    })
  }
  buckets.sort((a, b) => {
    const at = Math.max(...a.sessions.map((s) => new Date(s.lastActiveAt).getTime()))
    const bt = Math.max(...b.sessions.map((s) => new Date(s.lastActiveAt).getTime()))
    return bt - at
  })
  return buckets
}

export function statusLabel(status: SessionStatus, starting: boolean): string {
  if (starting) return '启动中'
  switch (status) {
    case 'running':
      return '运行中'
    case 'starting':
      return '启动中'
    case 'exited':
      return '已退出'
    case 'error':
      return '错误'
    default:
      return ''
  }
}
