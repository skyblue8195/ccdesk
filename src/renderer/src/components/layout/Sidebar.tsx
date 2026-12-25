/**
 * Left sidebar: project/session tree + session-level tasks (PLAN_01 §2.3).
 *
 * This is the v1 `Rail` promoted into the new shell. Everything the old rail could
 * do is still here — new chat, search, history recovery, pin, archive, stop, open
 * directory, per-session task — plus a right-click context menu, an archived
 * disclosure and a live-process badge. The historical `.rail*` / `.session-item`
 * class names are kept on purpose: the capture scripts and the acceptance suites
 * address them, and none of that behaviour was meant to change.
 *
 * Width is user-draggable (200–420px) and persisted; collapsing is a pure view
 * change that never touches a PTY.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { SessionMeta, TaskRow } from '@shared/types'
import { ACTIVITY_BAR_WIDTH, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN, STAGE_MIN_WIDTH } from '@shared/types'
import { basename, relativeTime } from '../../lib/format'
import { bucketByProject, statusLabel, type ProjectBucket } from '../../state/store'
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
} from '../icons'

export type SidebarTab = 'chats' | 'tasks'

interface Props {
  sessions: SessionMeta[]
  activeId: string | null
  liveIds: string[]
  startingIds: string[]
  collapsedProjects: string[]
  tab: SidebarTab
  search: string
  cliVersion: string | null
  cliFound: boolean
  width: number
  /** Width of the right inspector, so the drag can keep the stage usable. */
  inspectorWidth: number
  onToggleCollapse: () => void
  onResize: (w: number) => void
  onTab: (t: SidebarTab) => void
  onSearch: (q: string) => void
  onSelect: (id: string) => void
  onResume: (s: SessionMeta) => void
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

const isLiveStatus = (s: SessionMeta): boolean => s.status === 'running' || s.status === 'starting'

export default function Sidebar(props: Props): React.JSX.Element {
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
    inspectorWidth,
    onToggleCollapse,
    onResize,
    onTab,
    onSearch,
    onSelect,
    onResume,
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
  const dragWRef = useRef<number | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  /** Live width while dragging; committed to settings only on mouse-up. */
  const [dragW, setDragW] = useState<number | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [menu, setMenu] = useState<{ x: number; y: number; s: SessionMeta } | null>(null)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)

  // ---- width drag ---------------------------------------------------------
  useEffect(() => {
    const move = (e: MouseEvent): void => {
      if (!draggingRef.current) return
      // The rail sits to the right of the 48px activity bar, so the pointer's x is
      // offset by that width when translating to a sidebar width. The upper bound
      // also keeps a usable central stage: the two side panels may not squeeze the
      // stage below STAGE_MIN_WIDTH.
      const upper = Math.max(
        SIDEBAR_WIDTH_MIN,
        Math.min(
          SIDEBAR_WIDTH_MAX,
          window.innerWidth - ACTIVITY_BAR_WIDTH - STAGE_MIN_WIDTH - inspectorWidth
        )
      )
      const w = Math.max(SIDEBAR_WIDTH_MIN, Math.min(upper, e.clientX - ACTIVITY_BAR_WIDTH))
      // The authoritative value is updated synchronously (so a mouse-up in the same
      // frame as the last move still commits the right width); only the re-render is
      // throttled to one per frame.
      dragWRef.current = w
      if (rafRef.current) return
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0
        if (dragWRef.current !== null) setDragW(dragWRef.current)
      })
    }
    const up = (): void => {
      if (!draggingRef.current) return
      draggingRef.current = false
      setDragging(false)
      // One write per drag, not one per animation frame.
      const w = dragWRef.current
      dragWRef.current = null
      setDragW(null)
      if (w !== null) onResize(w)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
    }
  }, [onResize, inspectorWidth])

  const startDrag = (): void => {
    draggingRef.current = true
    setDragging(true)
    dragWRef.current = width
    setDragW(width) // start from the current width; nothing is written until mouse-up
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  // ---- context menu lifecycle --------------------------------------------
  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenu(null)
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  // ---- context menu placement ---------------------------------------------
  // Measured after mount, then clamped to the viewport (and flipped upwards when
  // there is no room below), so the last rows are always reachable.
  useLayoutEffect(() => {
    if (!menu) {
      if (menuPos) setMenuPos(null)
      return
    }
    const el = menuRef.current
    if (!el) return
    const pad = 8
    const w = el.offsetWidth
    const h = el.offsetHeight
    let left = menu.x
    let top = menu.y
    if (left + w > window.innerWidth - pad) left = Math.max(pad, window.innerWidth - pad - w)
    if (top + h > window.innerHeight - pad) {
      // prefer sitting above the click point when the menu cannot fit below
      top = Math.max(pad, Math.min(menu.y - h, window.innerHeight - pad - h))
    }
    setMenuPos((prev) =>
      prev && prev.left === left && prev.top === top ? prev : { left, top }
    )
  }, [menu, menuPos])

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

  // Always listed (not only while searching): otherwise archiving a session would
  // hide it with no way back except guessing a search term.
  const archived = useMemo(() => visible.filter((s) => s.archived), [visible])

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

  const liveCount = useMemo(
    () => sessions.filter((s) => liveIds.includes(s.id) || isLiveStatus(s)).length,
    [sessions, liveIds]
  )

  // ---- collapsed sidebar --------------------------------------------------
  // The activity rail is always present now, so collapsing only hides this panel
  // (and its resizer) — no separate "collapsed strip" is needed.
  if (width <= 0) return <></>

  return (
    <div className="sidebar rail" style={{ width: dragW ?? width }}>
      <div className={'rail-resizer' + (dragging ? ' dragging' : '')} onMouseDown={startDrag} />

      {/* ---- head ---- */}
      <div className="sidebar-head">
        <button className="icon-btn" title="收起侧栏 (Ctrl+B)" onClick={onToggleCollapse}>
          <IconSidebar />
        </button>
        {liveCount > 0 && (
          <span className="badge-hint" title={`${liveCount} 个会话正在运行真实 PTY 进程`}>
            {liveCount} 个进程运行中
          </span>
        )}
        <div style={{ flex: 1 }} />
        <button className="icon-btn" title="新建对话 (Ctrl+N)" onClick={onNewSession}>
          <IconPlus />
        </button>
      </div>

      {/* ---- actions ---- */}
      <div className="sidebar-actions">
        <button className="btn primary" style={{ justifyContent: 'center' }} onClick={onNewSession}>
          <IconPlus width={14} height={14} /> 新建对话
        </button>
        <div className="sidebar-search">
          <span className="search-icon">
            <IconSearch width={13} height={13} />
          </span>
          <input
            className="input"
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
            <>
              {buckets.map((b) => {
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
                            onResume={onResume}
                            onPin={onPin}
                            onArchive={onArchive}
                            onRename={onRename}
                            onRemove={onRemove}
                            onStop={onStop}
                            onOpenTask={onOpenTask}
                            onContextMenu={(e, item) => {
                              e.preventDefault()
                              setMenu({ x: e.clientX, y: e.clientY, s: item })
                            }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}

              {archived.length > 0 && (
                <button className="archived-row" onClick={() => setShowArchived((v) => !v)}>
                  <span className={'project-caret' + (showArchived ? '' : ' collapsed')}>
                    <IconCaret width={11} height={11} />
                  </span>
                  已归档（{archived.length}）
                </button>
              )}
              {showArchived && (
                <div className="session-list">
                  {archived.map((s) => (
                    <SessionRow
                      key={s.id}
                      s={s}
                      active={s.id === activeId}
                      live={liveIds.includes(s.id)}
                      starting={startingIds.includes(s.id)}
                      onSelect={onSelect}
                      onResume={onResume}
                      onPin={onPin}
                      onArchive={onArchive}
                      onRename={onRename}
                      onRemove={onRemove}
                      onStop={onStop}
                      onOpenTask={onOpenTask}
                      onContextMenu={(e, item) => {
                        e.preventDefault()
                        setMenu({ x: e.clientX, y: e.clientY, s: item })
                      }}
                    />
                  ))}
                </div>
              )}
            </>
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
                    <span
                      className="session-title-text"
                      style={t.done ? { opacity: 0.6, textDecoration: 'line-through' } : undefined}
                    >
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
        <span className="badge-hint" title={cliFound ? '本机 Claude Code CLI' : '未检测到 CLI'}>
          {cliFound ? cliVersion || 'CLI' : '无 CLI'}
        </span>
      </div>

      {/* ---- right-click menu ---- */}
      {menu && (
        <div
          className="ctx-menu"
          ref={menuRef}
          style={{
            left: menuPos ? menuPos.left : menu.x,
            top: menuPos ? menuPos.top : menu.y,
            visibility: menuPos ? 'visible' : 'hidden'
          }}
          // `onMouseDown` stops the window-level closer from unmounting the menu
          // before the click lands (React's stopPropagation also stops the native
          // event, which is what keeps the menu alive for the click below).
          // `onClick` then closes it: child handlers run first, so the action still
          // fires, and the menu never survives to float over a dialog it just opened.
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => setMenu(null)}
          role="menu"
          aria-label="会话操作"
        >
          <div className="ctx-label">{menu.s.title}</div>
          <button className="ctx-item" role="menuitem" onClick={() => onSelect(menu.s.id)}>
            <IconChat width={13} height={13} /> 打开该会话
          </button>
          {!isLiveStatus(menu.s) && (
            <button className="ctx-item" role="menuitem" onClick={() => onResume(menu.s)}>
              <IconPlay width={13} height={13} /> 恢复该会话
            </button>
          )}
          <button className="ctx-item" role="menuitem" onClick={() => onOpenTask(menu.s)}>
            <IconTask width={13} height={13} /> 任务标记
          </button>
          <button className="ctx-item" role="menuitem" onClick={() => onRename(menu.s)}>
            <IconChat width={13} height={13} /> 重命名
          </button>
          <button className="ctx-item" role="menuitem" onClick={() => onPin(menu.s)}>
            <IconPin width={13} height={13} /> {menu.s.pinned ? '取消置顶' : '置顶'}
          </button>
          <button className="ctx-item" role="menuitem" onClick={() => onOpenCwd(menu.s.cwd)}>
            <IconExternal width={13} height={13} /> 在资源管理器打开
          </button>
          <div className="ctx-sep" />
          {isLiveStatus(menu.s) ? (
            <button className="ctx-item danger" role="menuitem" onClick={() => onStop(menu.s)}>
              <IconStop width={13} height={13} /> 停止该会话进程
            </button>
          ) : (
            <button className="ctx-item" role="menuitem" onClick={() => onArchive(menu.s)}>
              <IconArchive width={13} height={13} /> {menu.s.archived ? '取消归档' : '归档'}
            </button>
          )}
          <button className="ctx-item danger" role="menuitem" onClick={() => onRemove(menu.s)}>
            <IconClose width={13} height={13} /> 从列表移除（不影响原生历史）
          </button>
        </div>
      )}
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
  onResume: (s: SessionMeta) => void
  onPin: (s: SessionMeta) => void
  onArchive: (s: SessionMeta) => void
  onRename: (s: SessionMeta) => void
  onRemove: (s: SessionMeta) => void
  onStop: (s: SessionMeta) => void
  onOpenTask: (s: SessionMeta) => void
  onContextMenu: (e: React.MouseEvent, s: SessionMeta) => void
}

function SessionRow({
  s,
  active,
  live,
  starting,
  onSelect,
  onResume,
  onPin,
  onArchive,
  onRename,
  onRemove,
  onStop,
  onOpenTask,
  onContextMenu
}: RowProps): React.JSX.Element {
  const [hover, setHover] = useState(false)
  const hot = live || starting
  return (
    <div
      className={'session-item' + (active ? ' active' : '')}
      role="button"
      tabIndex={0}
      // Stable addressing hook for the acceptance suites (PLAN_02 added it: titles
      // are user-editable, so they are not a reliable selector).
      data-session-id={s.id}
      style={{ position: 'relative' }}
      onClick={() => onSelect(s.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(s.id)
        }
      }}
      onContextMenu={(e) => onContextMenu(e, s)}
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
          {s.archived && <span className="badge-hint">已归档</span>}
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
          {hot ? (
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
      {!hover && !active && !hot && (
        <button
          className="icon-btn tiny"
          style={{ flex: '0 0 auto' }}
          title="恢复该会话（原生 --resume）"
          onClick={(e) => {
            e.stopPropagation()
            onResume(s)
          }}
        >
          <IconPlay width={12} height={12} />
        </button>
      )}
    </div>
  )
}
