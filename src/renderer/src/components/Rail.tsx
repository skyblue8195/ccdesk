/**
 * Left rail: brand, new-chat, search, chat/task tabs, project groups, footer.
 *
 * Width is user-draggable and persisted; collapse is a pure view change.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { SessionMeta, TaskRow } from '@shared/types'
import { basename, relativeTime } from '../lib/format'
import { bucketByProject, statusLabel, type ProjectBucket } from '../state/store'
import {
  IconArchive,
  IconCaret,
  IconChat,
  IconClose,
  IconExternal,
  IconGear,
  IconHistory,
  IconInfo,
  IconPin,
  IconPlay,
  IconPlus,
  IconSearch,
  IconSidebar,
  IconStop,
  IconTask
} from './icons'

export type RailTab = 'chats' | 'tasks'

interface Props {
  sessions: SessionMeta[]
  activeId: string | null
  liveIds: string[]
  startingIds: string[]
  collapsedProjects: string[]
  tab: RailTab
  search: string
  cliVersion: string | null
  cliFound: boolean
  width: number
  hasActive: boolean
  onToggleCollapse: () => void
  onResize: (w: number) => void
  onTab: (t: RailTab) => void
  onSearch: (q: string) => void
  onSelect: (id: string) => void
  onNewSession: () => void
  onOpenHistory: () => void
  onOpenSettings: () => void
  onOpenAbout: () => void
  onToggleProject: (cwd: string) => void
  onPin: (s: SessionMeta) => void
  onArchive: (s: SessionMeta) => void
  onRename: (s: SessionMeta) => void
  onRemove: (s: SessionMeta) => void
  onStop: (s: SessionMeta) => void
  onOpenCwd: (cwd: string) => void
  onOpenTask: (s: SessionMeta) => void
}

function statusDotClass(s: SessionMeta, live: boolean, starting: boolean): string {
  if (starting) return 'starting'
  if (s.status === 'error') return 'error'
  if (live) return 'running'
  return ''
}

export default function Rail(props: Props): React.JSX.Element {
  const {
    sessions,
    activeId,
    liveIds,
    startingIds,
    collapsedProjects,
    tab,
    search,
    cliVersion,
    cliFound,
    width,
    hasActive,
    onToggleCollapse,
    onResize,
    onTab,
    onSearch,
    onSelect,
    onNewSession,
    onOpenHistory,
    onOpenSettings,
    onOpenAbout,
    onToggleProject,
    onPin,
    onArchive,
    onRename,
    onRemove,
    onStop,
    onOpenCwd,
    onOpenTask
  } = props

  const rafRef = useRef(0)
  const draggingRef = useRef(false)
  const [dragging, setDragging] = useState(false)

  // ---- width drag ---------------------------------------------------------
  useEffect(() => {
    const move = (e: MouseEvent): void => {
      if (!draggingRef.current) return
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(() => {
        const w = Math.max(200, Math.min(480, e.clientX))
        onResize(w)
      })
    }
    const up = (): void => {
      if (!draggingRef.current) return
      draggingRef.current = false
      setDragging(false)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  }, [onResize])

  const startDrag = (): void => {
    draggingRef.current = true
    setDragging(true)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  // ---- derived ------------------------------------------------------------
  const q = search.trim().toLowerCase()
  const visible = useMemo(() => {
    if (!q) return sessions
    return sessions.filter((s) => {
      return (
        s.title.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q) ||
        (s.taskTitle || '').toLowerCase().includes(q)
      )
    })
  }, [sessions, q])

  const buckets: ProjectBucket[] = useMemo(() => bucketByProject(visible), [visible])

  const tasks: TaskRow[] = useMemo(() => {
    const rows: TaskRow[] = []
    for (const s of visible) {
      if (!s.taskTitle && !s.taskDone) continue
      rows.push({
        sessionId: s.id,
        claudeSessionId: s.claudeSessionId,
        cwd: s.cwd,
        projectName: basename(s.cwd),
        title: s.taskTitle || s.title,
        done: !!s.taskDone,
        archived: s.archived,
        pinned: s.pinned,
        status: s.status,
        lastActiveAt: s.lastActiveAt,
        origin: 'session'
      })
    }
    rows.sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1
      return new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime()
    })
    return rows
  }, [visible])

  // ---- collapsed rail -----------------------------------------------------
  if (width <= 0) {
    return (
      <div className="rail-collapsed">
        <button className="icon-btn" title="展开侧栏" onClick={onToggleCollapse}>
          <IconSidebar />
        </button>
        <button className="icon-btn" title="新建对话" onClick={onNewSession}>
          <IconPlus />
        </button>
        <button className="icon-btn" title="历史会话" onClick={onOpenHistory}>
          <IconHistory />
        </button>
        <button className="icon-btn" title="设置" onClick={onOpenSettings}>
          <IconGear />
        </button>
      </div>
    )
  }

  return (
    <div className="rail" style={{ width }}>
      <div className={'rail-resizer' + (dragging ? ' dragging' : '')} onMouseDown={startDrag} />

      {/* ---- head ---- */}
      <div className="rail-head">
        <div className="brand">
          <div className="brand-mark">CD</div>
          <div className="brand-text">
            <div className="brand-title">ClaudeDesk</div>
            <div className="brand-sub">
              {cliFound ? `Claude Code ${cliVersion || ''}` : '未检测到 CLI'}
            </div>
          </div>
        </div>
        <button className="icon-btn" title="收起侧栏" onClick={onToggleCollapse}>
          <IconSidebar />
        </button>
      </div>

      {/* ---- actions ---- */}
      <div style={{ padding: '0 10px 6px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <button className="btn primary" style={{ justifyContent: 'center' }} onClick={onNewSession}>
          <IconPlus width={14} height={14} /> 新建对话
        </button>
        <div style={{ position: 'relative' }}>
          <span
            style={{
              position: 'absolute',
              left: 9,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--text-tertiary)',
              display: 'grid',
              placeItems: 'center',
              pointerEvents: 'none'
            }}
          >
            <IconSearch width={13} height={13} />
          </span>
          <input
            className="input"
            style={{ paddingLeft: 28, fontSize: 12 }}
            placeholder="搜索对话和任务"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
          />
        </div>
        <div className="seg" style={{ width: '100%' }}>
          <button
            className={'seg-btn' + (tab === 'chats' ? ' active' : '')}
            style={{ flex: 1 }}
            onClick={() => onTab('chats')}
          >
            对话
          </button>
          <button
            className={'seg-btn' + (tab === 'tasks' ? ' active' : '')}
            style={{ flex: 1 }}
            onClick={() => onTab('tasks')}
          >
            任务
          </button>
        </div>
      </div>

      {/* ---- scroll body ---- */}
      <div className="rail-scroll">
        {tab === 'chats' ? (
          buckets.length === 0 ? (
            <div className="empty-hint">
              {sessions.length === 0
                ? '还没有会话。点击「新建对话」选择项目目录后在原生 Claude Code 交互区开始工作。'
                : '没有匹配的会话。'}
            </div>
          ) : (
            buckets.map((b) => {
              const collapsed = collapsedProjects.includes(b.cwd)
              return (
                <div className="project-group" key={b.cwd}>
                  <button className="project-row" onClick={() => onToggleProject(b.cwd)}>
                    <span className={'project-caret' + (collapsed ? ' collapsed' : '')}>
                      <IconCaret width={12} height={12} />
                    </span>
                    <span className="project-name" title={b.cwd}>
                      {b.name}
                    </span>
                    <span className="project-count">{b.sessions.length}</span>
                    <span
                      className="icon-btn tiny"
                      role="button"
                      title="在资源管理器打开"
                      onClick={(e) => {
                        e.stopPropagation()
                        onOpenCwd(b.cwd)
                      }}
                    >
                      <IconExternal width={12} height={12} />
                    </span>
                  </button>
                  {!collapsed && (
                    <div className="session-list">
                      {b.sessions.map((s) => (
                        <SessionRow
                          key={s.id}
                          s={s}
                          active={s.id === activeId}
                          live={liveIds.includes(s.id)}
                          starting={startingIds.includes(s.id)}
                          onSelect={onSelect}
                          onPin={onPin}
                          onArchive={onArchive}
                          onRename={onRename}
                          onRemove={onRemove}
                          onStop={onStop}
                          onOpenTask={onOpenTask}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )
            })
          )
        ) : tasks.length === 0 ? (
          <div className="empty-hint">
            还没有任务。在会话上点击「任务」即可把该会话登记为一个任务，方便跨项目跟踪。
          </div>
        ) : (
          <div className="session-list">
            {tasks.map((t) => (
              <button
                key={t.sessionId}
                className={'session-item' + (t.sessionId === activeId ? ' active' : '')}
                onClick={() => onSelect(t.sessionId)}
              >
                <span
                  className={'session-dot ' + statusDotClass({ status: t.status } as SessionMeta, false, false)}
                  style={t.done ? { background: 'var(--ok)' } : undefined}
                />
                <div className="session-body">
                  <div className="session-title">
                    <span className="session-title-text" style={t.done ? { opacity: 0.6, textDecoration: 'line-through' } : undefined}>
                      {t.title}
                    </span>
                    {t.pinned && <IconPin width={11} height={11} className="badge-pin" />}
                  </div>
                  <div className="session-meta">
                    {t.projectName} · {relativeTime(t.lastActiveAt)} · 会话级任务
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ---- foot ---- */}
      <div className="rail-foot">
        <button className="icon-btn" title="历史会话（原生记录）" onClick={onOpenHistory}>
          <IconHistory />
        </button>
        <button className="icon-btn" title="打开设置" onClick={onOpenSettings}>
          <IconGear />
        </button>
        <button className="icon-btn" title="关于与诊断" onClick={onOpenAbout}>
          <IconInfo />
        </button>
        <div style={{ flex: 1 }} />
        <span
          className="badge-hint"
          title={cliFound ? '本机 Claude Code CLI' : '未检测到 CLI'}
        >
          {cliFound ? cliVersion || 'CLI' : '无 CLI'}
        </span>
      </div>
    </div>
  )
}

// --------------------------------------------------------------------------

interface RowProps {
  s: SessionMeta
  active: boolean
  live: boolean
  starting: boolean
  onSelect: (id: string) => void
  onPin: (s: SessionMeta) => void
  onArchive: (s: SessionMeta) => void
  onRename: (s: SessionMeta) => void
  onRemove: (s: SessionMeta) => void
  onStop: (s: SessionMeta) => void
  onOpenTask: (s: SessionMeta) => void
}

function SessionRow({
  s,
  active,
  live,
  starting,
  onSelect,
  onPin,
  onArchive,
  onRename,
  onRemove,
  onStop,
  onOpenTask
}: RowProps): React.JSX.Element {
  const [hover, setHover] = useState(false)
  return (
    <div
      className={'session-item' + (active ? ' active' : '')}
      role="button"
      style={{ position: 'relative' }}
      onClick={() => onSelect(s.id)}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title={s.cwd}
    >
      <span className={'session-dot ' + statusDotClass(s, live, starting)} />
      <div className="session-body">
        <div className="session-title">
          <span className="session-title-text">{s.title}</span>
          {s.pinned && <IconPin width={11} height={11} className="badge-pin" />}
          {s.taskTitle && <span className="badge-hint">任务</span>}
        </div>
        <div className="session-meta">
          {statusLabel(s.status, starting)} · {relativeTime(s.lastActiveAt)}
          {s.fromHistory ? ' · 来自历史' : ''}
        </div>
      </div>
      {(hover || active) && (
        <div
          style={{ display: 'flex', gap: 1, flex: '0 0 auto', alignItems: 'center' }}
          onClick={(e) => e.stopPropagation()}
        >
          <button className="icon-btn tiny" title="任务" onClick={() => onOpenTask(s)}>
            <IconTask width={12} height={12} />
          </button>
          <button
            className="icon-btn tiny"
            title={s.pinned ? '取消置顶' : '置顶'}
            onClick={() => onPin(s)}
          >
            <IconPin width={12} height={12} />
          </button>
          <button className="icon-btn tiny" title="重命名" onClick={() => onRename(s)}>
            <IconChat width={12} height={12} />
          </button>
          {live ? (
            <button className="icon-btn tiny" title="停止该会话进程" onClick={() => onStop(s)}>
              <IconStop width={12} height={12} />
            </button>
          ) : (
            <button className="icon-btn tiny" title="归档" onClick={() => onArchive(s)}>
              <IconArchive width={12} height={12} />
            </button>
          )}
          <button className="icon-btn tiny" title="从列表移除（不影响原生历史）" onClick={() => onRemove(s)}>
            <IconClose width={12} height={12} />
          </button>
        </div>
      )}
      {!hover && !active && s.status === 'exited' && (
        <button
          className="icon-btn tiny"
          style={{ flex: '0 0 auto' }}
          title="恢复该会话"
          onClick={(e) => {
            e.stopPropagation()
            onSelect(s.id)
          }}
        >
          <IconPlay width={12} height={12} />
        </button>
      )}
    </div>
  )
}
