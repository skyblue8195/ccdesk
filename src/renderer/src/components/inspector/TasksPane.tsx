/**
 * 任务与状态 (Tasks & Harness) pane — PLAN_03 §2.2.3.
 *
 * Four blocks, each labelled with where its data actually comes from, because mixing
 * them would be the easy lie here:
 *
 *   1. 原生任务清单   — the CLI's OWN todo list, read back out of the transcript
 *                       (`TodoWrite` arguments). Nothing is invented; when no such row
 *                       exists in this session's record, it says exactly that.
 *   2. 进行中的工具调用 — tool calls the transcript still shows as running, including
 *                       sub-agent (`Task`) calls. This is the only honest window onto
 *                       "background" work: the CLI's record is the source of truth.
 *   3. 运行状态       — the REAL PTY: OS pid, spawn time, uptime, geometry, whether a
 *                       renderer is attached, and whether the transcript watcher is
 *                       bound. All from the main process, none estimated.
 *   4. ClaudeDesk 任务 — session-level task marks this app owns. Labelled as such so it
 *                       can never be mistaken for a native background task.
 */

import { useCallback, useMemo } from 'react'
import type { ChatEvent, ChatTodo, SessionMeta } from '@shared/types'
import { api } from '../../api'
import { basename, prettyDate, relativeTime } from '../../lib/format'
import { fmtUptime, useHarnessStatus } from '../../state/workspace'
import { IconExternal, IconFolder, IconRefresh, IconTask } from '../icons'

interface Props {
  session: SessionMeta
  live: boolean
  busy: boolean
  /** Live chat events for this session (the same stream the timeline renders). */
  events: ChatEvent[]
  /** Sessions carrying a ClaudeDesk task mark, for the last block. */
  taskRows: SessionMeta[]
  /** Bumped on every workspace/transcript change, to refresh the harness facts. */
  tick: number
  onSelectSession: (id: string) => void
  onEditTask: (s: SessionMeta) => void
  onToast: (kind: 'info' | 'ok' | 'err', text: string) => void
}

const TODO_LABEL: Record<ChatTodo['status'], string> = {
  pending: '待办',
  in_progress: '进行中',
  completed: '已完成',
  unknown: '状态未知'
}

/** Tool names that mean "a nested agent conversation", not a plain tool. */
const SUBAGENT_TOOLS = new Set(['Task', 'Agent', 'dispatch_agent'])

export default function TasksPane({
  session,
  live,
  busy,
  events,
  taskRows,
  tick,
  onSelectSession,
  onEditTask,
  onToast
}: Props): React.JSX.Element {
  const { harness, error: harnessError, reload } = useHarnessStatus(session.id, tick)

  /** The newest native todo list in the transcript wins. */
  const todos = useMemo<{ list: ChatTodo[]; at?: string; from: string } | null>(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]
      if (e.todos && e.todos.length > 0) {
        return { list: e.todos, at: e.at, from: e.toolName || 'TodoWrite' }
      }
    }
    return null
  }, [events])

  const running = useMemo(
    () => events.filter((e) => e.kind === 'tool' && e.status === 'running'),
    [events]
  )
  const subagents = useMemo(
    () => running.filter((e) => SUBAGENT_TOOLS.has(e.toolName || '')),
    [running]
  )

  const counts = useMemo(() => {
    const c = { done: 0, doing: 0, todo: 0 }
    for (const t of todos?.list || []) {
      if (t.status === 'completed') c.done++
      else if (t.status === 'in_progress') c.doing++
      else c.todo++
    }
    return c
  }, [todos])

  const openLogs = useCallback((): void => {
    void api.revealLogs()
  }, [])

  return (
    <div className="insp-pane">
      <div className="insp-bar">
        <span className="insp-bar-title">任务与运行状态</span>
        <div className="spacer" />
        <button
          className="icon-btn tiny"
          title="刷新进程与监听状态"
          aria-label="刷新运行状态"
          onClick={reload}
        >
          <IconRefresh width={12} height={12} />
        </button>
      </div>

      <div className="task-scroll">
        {/* ---------------------------------------------- 1. native todo list */}
        <div className="section-label">原生任务清单（来自本机会话记录）</div>
        {todos ? (
          <div className="todo-block">
            <div className="todo-head">
              <span className="tag">{todos.from}</span>
              <span className="todo-counts">
                进行中 {counts.doing} · 待办 {counts.todo} · 已完成 {counts.done}
              </span>
            </div>
            {todos.list.map((t, i) => (
              <div className={'todo-row ' + t.status} key={i}>
                <span className="todo-box">
                  {t.status === 'completed' ? '✓' : t.status === 'in_progress' ? '▸' : ''}
                </span>
                <span className="todo-text">{t.content}</span>
                <span className="todo-status">{TODO_LABEL[t.status]}</span>
              </div>
            ))}
            {todos.at && <div className="todo-when">记录时间：{prettyDate(todos.at)}</div>}
          </div>
        ) : (
          <div className="empty-note">
            本会话的记录里还没有读到任务清单。
            <p>
              当原生 CLI 使用它的任务工具（TodoWrite）时，这里会实时列出它的待办与进度。
              ClaudeDesk 不推测、也不代替它创建任务。
            </p>
          </div>
        )}

        {/* ------------------------------------------- 2. running tool calls */}
        <div className="section-label">
          进行中的工具调用 {running.length > 0 ? `（${running.length}）` : ''}
        </div>
        {running.length === 0 ? (
          <div className="empty-note">当前没有记录为「执行中」的工具调用。</div>
        ) : (
          <div className="run-list">
            {subagents.length > 0 && (
              <div className="run-note">
                其中 {subagents.length} 个是子代理（Task）调用 —— 嵌套会话的实时进度只存在于原生记录中，
                这里如实反映它的调用状态。
              </div>
            )}
            {running.map((e) => (
              <div className="run-row" key={e.id}>
                <span className="tool-dot running" />
                <span className={'run-name' + (SUBAGENT_TOOLS.has(e.toolName || '') ? ' sub' : '')}>
                  {e.toolName || 'Tool'}
                  {SUBAGENT_TOOLS.has(e.toolName || '') && <span className="tag">子代理</span>}
                </span>
                <span className="run-summary mono ellip" title={e.summary || ''}>
                  {e.summary || '（无参数摘要）'}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* ------------------------------------------------- 3. harness facts */}
        <div className="section-label">运行状态（本进程实测）</div>
        {harnessError ? (
          <div className="gd-note err">{harnessError}</div>
        ) : !harness ? (
          <div className="empty-note">读取中…</div>
        ) : (
          <div className="stat-grid">
            <div className="stat">
              <div className="stat-k">原生进程</div>
              <div className="stat-v">{harness.live ? '运行中' : harness.exitCode === null ? '未启动' : '已退出'}</div>
            </div>
            <div className="stat">
              <div className="stat-k">PTY PID</div>
              <div className="stat-v mono">{harness.pid ?? '—'}</div>
            </div>
            <div className="stat">
              <div className="stat-k">已运行</div>
              <div className="stat-v">{fmtUptime(harness.uptimeMinutes)}</div>
            </div>
            <div className="stat">
              <div className="stat-k">终端几何</div>
              <div className="stat-v mono">
                {harness.cols}×{harness.rows}
              </div>
            </div>
            <div className="stat">
              <div className="stat-k">输出订阅</div>
              <div className="stat-v">{harness.attached ? '已挂载' : '未挂载'}</div>
            </div>
            <div className="stat">
              <div className="stat-k">记录监听</div>
              <div className="stat-v">{harness.watcherBound ? '已绑定 JSONL' : '未绑定'}</div>
            </div>
            <div className="stat" style={{ gridColumn: '1 / -1' }}>
              <div className="stat-k">启动时间</div>
              <div className="stat-v muted">
                {harness.startedAt ? prettyDate(harness.startedAt) : '—'}
                {harness.exitCode !== null && `　退出码 ${harness.exitCode}`}
              </div>
            </div>
            <div className="stat" style={{ gridColumn: '1 / -1' }}>
              <div className="stat-k">工作目录</div>
              <div className="stat-v muted mono ellip" title={session.cwd}>
                {session.cwd}
              </div>
            </div>
          </div>
        )}

        <div className="row-gap task-actions">
          <button className="btn ghost" onClick={openLogs} title="打开 ClaudeDesk 的日志目录">
            <IconExternal width={12} height={12} /> 打开日志目录
          </button>
          <button
            className="btn ghost"
            onClick={() => void api.openPath(session.cwd)}
            title="在资源管理器中打开该会话的工作目录"
          >
            <IconFolder width={12} height={12} /> 打开工作目录
          </button>
          <button
            className={'btn ghost' + (busy ? ' on' : '')}
            disabled={!live}
            title={live ? '把当前会话登记为一个 ClaudeDesk 任务' : '该会话当前没有运行中的进程'}
            onClick={() => onEditTask(session)}
          >
            <IconTask width={12} height={12} /> 编辑任务标记
          </button>
        </div>

        {/* ------------------------------------------- 4. ClaudeDesk's own tasks */}
        <div className="section-label">ClaudeDesk 会话级任务（本应用自有的标记）</div>
        {taskRows.length === 0 ? (
          <div className="empty-note">
            还没有任务标记。
            <p>这些标记由 ClaudeDesk 维护，跨项目跟踪用；它不是原生 CLI 的后台任务。</p>
          </div>
        ) : (
          <div>
            {taskRows.map((s) => (
              <button
                key={s.id}
                // Deliberately NOT `.session-item`: that class means "a row in the
                // project sidebar" and the acceptance suites count it against the
                // session registry. The inspector uses `.task-row`.
                className={'task-row' + (s.id === session.id ? ' active' : '')}
                onClick={() => onSelectSession(s.id)}
                title={s.cwd}
              >
                <span className={'task-dot' + (s.taskDone ? ' done' : '')} />
                <div className="session-body">
                  <div className="session-title">
                    <span className="session-title-text">{s.taskTitle || s.title}</span>
                  </div>
                  <div className="session-meta">
                    {basename(s.cwd)} · {relativeTime(s.lastActiveAt)} · 来源：ClaudeDesk
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
