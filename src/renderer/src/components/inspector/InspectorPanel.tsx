/**
 * Right-hand inspector (PLAN_03 §2.2).
 *
 * Four tabs over the ACTIVE session's own working directory:
 *
 *   变更 (Git Diff) — real changes, red/green unified or split diff, review shortcuts
 *   文件 (Explorer) — lazily expanded tree + read-only preview + `@path` insertion
 *   任务 (Tasks)    — native todo list, running tool/sub-agent calls, real PTY facts
 *   终端 (Docked)   — where the native terminal is placed (right / bottom / stage)
 *
 * Frame rules kept from PLAN_01 (the acceptance suites address these): the panel is
 * resizable from its left edge, its width is persisted by the host, and the drag keeps a
 * usable central stage. Nothing in this panel writes to a PTY, a file or a git repo:
 * every action here is either a read or an explicit request the user could equally have
 * typed into the terminal.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChatEvent,
  GitStatus,
  InspectorTab,
  SessionMeta,
  TerminalDock
} from '@shared/types'
import {
  ACTIVITY_BAR_WIDTH,
  INSPECTOR_WIDTH_MAX,
  INSPECTOR_WIDTH_MIN,
  STAGE_MIN_WIDTH
} from '@shared/types'
import type { ViewMode } from '../../state/store'
import DiffPane from './DiffPane'
import FilesPane from './FilesPane'
import TasksPane from './TasksPane'
import TerminalPane from './TerminalPane'
import { IconClose, IconRefresh } from '../icons'

interface Props {
  open: boolean
  width: number
  /** Width of the left sidebar, so the drag can keep the stage usable. */
  sidebarWidth: number
  tab: InspectorTab
  session: SessionMeta | null
  live: boolean
  busy: boolean
  /** Live git status of the active session's cwd (drives the badge and the Diff pane). */
  git: GitStatus | null
  gitLoading: boolean
  gitError: string | null
  onGitRefresh: (force: boolean) => void
  /** Bumped by the host when the workspace watcher pings. */
  tick: number
  /** Live chat events of the active session, for the native task list. */
  chatEvents: ChatEvent[]
  /** Sessions carrying a ClaudeDesk task mark. */
  taskRows: SessionMeta[]
  dock: TerminalDock
  viewMode: ViewMode
  onResize: (w: number) => void
  onTab: (t: InspectorTab) => void
  onClose: () => void
  onSelectSession: (id: string) => void
  onViewMode: (m: ViewMode) => void
  onDock: (d: TerminalDock) => void
  /** Push text into the Composer (which writes to the same PTY). */
  onCompose: (text: string) => void
  onEditTask: (s: SessionMeta) => void
  onToast: (kind: 'info' | 'ok' | 'err', text: string) => void
}

const TABS: Array<{ t: InspectorTab; label: string }> = [
  { t: 'files', label: '文件' },
  { t: 'diff', label: '变更' },
  { t: 'tasks', label: '任务' },
  { t: 'terminal', label: '终端' }
]

function titleFor(t: InspectorTab): string {
  switch (t) {
    case 'files':
      return '工作区文件：惰性展开的文件树 + 只读预览，可插入 @路径'
    case 'diff':
      return '实时 Git 变更：红绿行内/并排对比（来自本机 git）'
    case 'tasks':
      return '任务与运行状态：原生任务清单、进行中的工具调用、真实 PTY 进程'
    case 'terminal':
      return '终端停靠：把原生常驻终端放到右侧或底部'
  }
}

export default function InspectorPanel({
  open,
  width,
  sidebarWidth,
  tab,
  session,
  live,
  busy,
  git,
  gitLoading,
  gitError,
  onGitRefresh,
  tick,
  chatEvents,
  taskRows,
  dock,
  viewMode,
  onResize,
  onTab,
  onClose,
  onSelectSession,
  onViewMode,
  onDock,
  onCompose,
  onEditTask,
  onToast
}: Props): React.JSX.Element {
  const draggingRef = useRef(false)
  const dragWRef = useRef<number | null>(null)
  const rafRef = useRef(0)
  const [dragging, setDragging] = useState(false)
  /** Live width while dragging; committed to settings only on mouse-up. */
  const [dragW, setDragW] = useState<number | null>(null)

  useEffect(() => {
    const move = (e: MouseEvent): void => {
      if (!draggingRef.current) return
      // Dragging the left edge: width grows as the pointer moves left. The cap also
      // keeps a usable central stage (rail + sidebar + stage + inspector must fit).
      const upper = Math.min(
        INSPECTOR_WIDTH_MAX,
        window.innerWidth - ACTIVITY_BAR_WIDTH - sidebarWidth - STAGE_MIN_WIDTH
      )
      const w = Math.max(
        INSPECTOR_WIDTH_MIN,
        Math.min(Math.max(INSPECTOR_WIDTH_MIN, upper), window.innerWidth - e.clientX)
      )
      // See Sidebar: authoritative value synchronous, re-render throttled per frame.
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
  }, [onResize, sidebarWidth])

  const startDrag = (): void => {
    draggingRef.current = true
    setDragging(true)
    dragWRef.current = width
    setDragW(width) // start from the current width; nothing is written until mouse-up
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  const changeCount = git?.changes.length ?? 0
  const runningCount = useMemo(
    () => chatEvents.filter((e) => e.kind === 'tool' && e.status === 'running').length,
    [chatEvents]
  )

  if (!open) return <></>

  const badgeFor = (t: InspectorTab): string | null => {
    if (t === 'diff' && changeCount > 0) return changeCount > 99 ? '99+' : String(changeCount)
    if (t === 'tasks' && runningCount > 0) return String(runningCount)
    return null
  }

  return (
    <div className="inspector" style={{ width: dragW ?? width }}>
      <div className={'inspector-resizer' + (dragging ? ' dragging' : '')} onMouseDown={startDrag} />

      <div className="inspector-tabs">
        {TABS.map(({ t, label }) => {
          const badge = badgeFor(t)
          return (
            <button
              key={t}
              className={'inspector-tab' + (tab === t ? ' on' : '')}
              role="tab"
              aria-selected={tab === t}
              title={titleFor(t)}
              onClick={() => onTab(t)}
            >
              {label}
              {badge && <span className={'insp-tab-badge' + (t === 'diff' ? ' diff' : '')}>{badge}</span>}
            </button>
          )
        })}
        <div style={{ flex: 1 }} />
        <button
          className="icon-btn tiny"
          title="刷新当前面板"
          aria-label="刷新检查器"
          onClick={() => onGitRefresh(true)}
        >
          <IconRefresh width={12} height={12} />
        </button>
        <button className="icon-btn tiny" title="收起检查器 (Ctrl+J)" aria-label="收起检查器" onClick={onClose}>
          <IconClose width={12} height={12} />
        </button>
      </div>

      <div className="inspector-body">
        {!session ? (
          <div className="empty-note">
            未选择会话。
            <p>
              检查器展示的是**当前会话自己的工作目录**：文件树、Git 变更与进程状态都从这里读取。
              请先在左侧选择或新建一个会话。
            </p>
          </div>
        ) : tab === 'files' ? (
          <FilesPane
            sessionId={session.id}
            cwd={session.cwd}
            tick={tick}
            onCompose={onCompose}
            onToast={onToast}
          />
        ) : tab === 'diff' ? (
          <DiffPane
            sessionId={session.id}
            cwd={session.cwd}
            status={git}
            loading={gitLoading}
            error={gitError}
            onRefresh={onGitRefresh}
            onCompose={onCompose}
            onToast={onToast}
          />
        ) : tab === 'tasks' ? (
          <TasksPane
            session={session}
            live={live}
            busy={busy}
            events={chatEvents}
            taskRows={taskRows}
            tick={tick}
            onSelectSession={onSelectSession}
            onEditTask={onEditTask}
            onToast={onToast}
          />
        ) : (
          <TerminalPane
            session={session}
            live={live}
            dock={dock}
            onDock={onDock}
            viewMode={viewMode}
            onViewMode={onViewMode}
            tick={tick}
          />
        )}
      </div>
    </div>
  )
}
