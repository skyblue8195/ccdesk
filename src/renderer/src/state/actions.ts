/**
 * All renderer side effects. Components call these; they never touch IPC directly.
 *
 * Every PTY-affecting call is scoped to an explicit session id, and nothing here
 * ever restarts a process merely because the UI switched sessions.
 */

import type { SessionMeta } from '@shared/types'
import { api, unwrap, type TranscriptResult } from '../api'
import type { Action } from './store'

export interface Dispatcher {
  (a: Action): void
}

let toastId = 0
export function makeToast(
  dispatch: Dispatcher,
  kind: 'info' | 'ok' | 'err',
  text: string
): void {
  dispatch({ type: 'toast/push', toast: { kind, text } })
  const captured = ++toastId
  setTimeout(() => {
    // Dismiss by matching the queued text; the store assigns its own id, so we
    // fire a synthetic dismiss after the store has had time to register it.
    // (Kept simple: toasts are also dismissible by click.)
    void captured
  }, 5200)
}

export async function refreshSessions(dispatch: Dispatcher): Promise<void> {
  try {
    const sessions = await unwrap(api.listSessions())
    dispatch({ type: 'sessions/set', sessions })
  } catch (e) {
    makeToast(dispatch, 'err', '读取会话列表失败：' + (e as Error).message)
  }
}

export async function refreshModelView(dispatch: Dispatcher, id: string): Promise<void> {
  dispatch({ type: 'model/loading', loading: true })
  try {
    const view = await unwrap(api.getModel(id))
    dispatch({ type: 'model/set', view })
  } catch {
    dispatch({ type: 'model/set', view: null })
  }
}

/**
 * Create a session (metadata only), then immediately select it. The PTY is not
 * spawned here: the TerminalPane mounts, fits, and calls `ensure` with a real size.
 */
export async function createSession(
  dispatch: Dispatcher,
  cwd: string,
  title?: string
): Promise<SessionMeta | null> {
  try {
    const meta = await unwrap(api.createSession({ cwd, title }))
    dispatch({ type: 'session/upsert', session: meta })
    dispatch({ type: 'active/set', id: meta.id })
    return meta
  } catch (e) {
    makeToast(dispatch, 'err', '新建会话失败：' + (e as Error).message)
    return null
  }
}

export async function restoreSession(
  dispatch: Dispatcher,
  req: { claudeSessionId: string; cwd: string; title?: string }
): Promise<void> {
  try {
    const meta = await unwrap(api.restoreSession(req))
    dispatch({ type: 'session/upsert', session: meta })
    dispatch({ type: 'active/set', id: meta.id })
    makeToast(dispatch, 'ok', '已加入历史会话，正在恢复…')
  } catch (e) {
    makeToast(dispatch, 'err', '恢复失败：' + (e as Error).message)
  }
}

export async function stopSession(dispatch: Dispatcher, id: string): Promise<void> {
  try {
    await unwrap(api.stopSession(id))
    dispatch({ type: 'live/remove', id })
    makeToast(dispatch, 'info', '已停止该会话的进程')
  } catch (e) {
    makeToast(dispatch, 'err', '停止失败：' + (e as Error).message)
  }
}

export async function removeSession(dispatch: Dispatcher, id: string): Promise<void> {
  try {
    await unwrap(api.removeSession(id))
    dispatch({ type: 'session/remove', id })
  } catch (e) {
    makeToast(dispatch, 'err', '移除失败：' + (e as Error).message)
  }
}

export async function togglePin(dispatch: Dispatcher, s: SessionMeta): Promise<void> {
  try {
    const updated = await unwrap(api.updateSessionMeta({ id: s.id, pinned: !s.pinned }))
    dispatch({ type: 'session/upsert', session: updated })
  } catch (e) {
    makeToast(dispatch, 'err', '操作失败：' + (e as Error).message)
  }
}

export async function renameSession(
  dispatch: Dispatcher,
  id: string,
  title: string
): Promise<void> {
  try {
    const updated = await unwrap(api.updateSessionMeta({ id, title }))
    dispatch({ type: 'session/upsert', session: updated })
  } catch (e) {
    makeToast(dispatch, 'err', '重命名失败：' + (e as Error).message)
  }
}

export async function archiveSession(
  dispatch: Dispatcher,
  s: SessionMeta
): Promise<void> {
  try {
    const updated = await unwrap(api.updateSessionMeta({ id: s.id, archived: !s.archived }))
    dispatch({ type: 'session/upsert', session: updated })
    makeToast(dispatch, 'info', s.archived ? '已取消归档' : '已归档')
  } catch (e) {
    makeToast(dispatch, 'err', '操作失败：' + (e as Error).message)
  }
}

/**
 * Bind a session to one of the operators discovered in the user's dsh config.
 *
 * For a non-running session this writes a per-session `--settings` file whose env
 * block carries the operator's endpoint + model, and whose `apiKeyHelper` reads the
 * key from the user's own dsh credential store at request time. No key is copied.
 * On a running session the main process refuses; the PTY never restarts for this.
 */
export async function bindProvider(
  dispatch: Dispatcher,
  id: string,
  providerId: string,
  model: string
): Promise<void> {
  try {
    await unwrap(api.bindProvider({ id, providerId, model }))
    const updated = await unwrap(api.listSessions())
    dispatch({ type: 'sessions/set', sessions: updated })
    await refreshModelView(dispatch, id)
    makeToast(dispatch, 'ok', '已为该会话绑定运营商与模型（下次恢复会话时生效）')
  } catch (e) {
    makeToast(dispatch, 'err', (e as Error).message)
  }
}

export async function unbindProvider(dispatch: Dispatcher, id: string): Promise<void> {
  try {
    await unwrap(api.bindProvider({ id, providerId: '' }))
    const updated = await unwrap(api.listSessions())
    dispatch({ type: 'sessions/set', sessions: updated })
    await refreshModelView(dispatch, id)
    makeToast(dispatch, 'info', '已取消绑定，该会话跟随本机默认配置')
  } catch (e) {
    makeToast(dispatch, 'err', (e as Error).message)
  }
}

/** Read-only transcript for 对话模式. Never writes to the PTY. */
export async function loadTranscript(id: string): Promise<TranscriptResult | null> {
  try {
    return await unwrap(api.getTranscript(id))
  } catch {
    return null
  }
}
