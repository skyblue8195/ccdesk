/**
 * Custom title bar for the frameless window (PLAN_01 §2.3).
 *
 * Why this exists: the OS frame is removed (`frame: false` in main/index.ts) so the
 * app can draw a DSH-style chrome strip. Everything the native frame used to provide
 * is still here and still real: move the window (drag region), minimize, maximize /
 * restore (glyph follows the true window state), close, and double-click-to-maximize.
 *
 * Honesty rules:
 *  - The maximize glyph reflects the actual `isMaximized()` state pushed by main; it
 *    is never guessed from a click.
 *  - The git-branch capsule is an explicit PLACEHOLDER until PLAN_03 reads the real
 *    branch; it renders "未接入" rather than a invented name.
 */

import { useCallback, useEffect, useState } from 'react'
import { api } from '../../api'
import type { ViewMode } from '../../state/store'
import {
  IconChatMode,
  IconPanelRight,
  IconPlus,
  IconSidebar,
  IconSplit,
  IconTerminalMode,
  IconWinClose,
  IconWinMax,
  IconWinMin,
  IconWinRestore
} from '../icons'

interface Props {
  /** Active session's project directory name (basename) or null when idle. */
  projectName: string | null
  projectPath: string | null
  /** Real branch once PLAN_03 wires it; null means "not wired yet" (honest). */
  branchLabel: string | null
  viewMode: ViewMode
  onViewMode: (m: ViewMode) => void
  sidebarCollapsed: boolean
  onToggleSidebar: () => void
  inspectorOpen: boolean
  onToggleInspector: () => void
  onNewSession: () => void
  onOpenCwd: (cwd: string) => void
}

const MODES: Array<{ m: ViewMode; label: string; title: string; Icon: typeof IconChatMode }> = [
  {
    m: 'chat',
    label: '对话',
    title: '对话模式：结构化展示本机会话记录（输入仍请在终端进行；Ctrl+` 在终端/对话间切换）',
    Icon: IconChatMode
  },
  {
    m: 'split',
    label: '分屏',
    title: '分屏：对话与原生终端并排（终端保持同一常驻进程；Ctrl+` 在终端/对话间切换）',
    Icon: IconSplit
  },
  {
    m: 'terminal',
    label: '终端',
    title: '终端模式：原生 Claude Code 交互界面（唯一输入入口；Ctrl+` 回到对话）',
    Icon: IconTerminalMode
  }
]

export default function TitleBar({
  projectName,
  projectPath,
  branchLabel,
  viewMode,
  onViewMode,
  sidebarCollapsed,
  onToggleSidebar,
  inspectorOpen,
  onToggleInspector,
  onNewSession,
  onOpenCwd
}: Props): React.JSX.Element {
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    let alive = true
    void (async () => {
      const r = await api.windowState()
      if (alive && r.ok) setMaximized(r.data.maximized)
    })()
    const off = api.onWindowState((p) => setMaximized(!!p.maximized))
    return () => {
      alive = false
      off()
    }
  }, [])

  const minimize = useCallback((): void => void api.windowMinimize(), [])
  const toggleMax = useCallback((): void => {
    // Optimistic-free: main replies with the state it actually applied.
    void api.windowToggleMaximize().then((r) => {
      if (r.ok) setMaximized(r.data.maximized)
    })
  }, [])
  const close = useCallback((): void => void api.windowClose(), [])

  // Double-clicking empty chrome maximizes, like a native Windows title bar.
  // Clicks that originate on a control are ignored (they are `no-drag` anyway).
  const onChromeDoubleClick = useCallback(
    (e: React.MouseEvent): void => {
      const el = e.target as HTMLElement
      if (el.closest('button, input, .win-controls, .view-toggle')) return
      toggleMax()
    },
    [toggleMax]
  )

  return (
    <div className="titlebar" onDoubleClick={onChromeDoubleClick}>
      <div className="titlebar-brand">
        <div className="titlebar-mark">CD</div>
        <div className="titlebar-title">ClaudeDesk</div>
      </div>

      {projectName && (
        <button
          className="titlebar-pill"
          title={projectPath ? `${projectPath}\n点击在资源管理器中打开` : projectName}
          onClick={() => projectPath && onOpenCwd(projectPath)}
        >
          <span className="pill-project">{projectName}</span>
          <span className="pill-branch">
            {/* branch glyph */}
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <circle cx="7" cy="5" r="2.4" />
              <circle cx="7" cy="19" r="2.4" />
              <circle cx="17" cy="12" r="2.4" />
              <path d="M7 7.4v9.2M17 12H9.5a2.5 2.5 0 0 1-2.5-2.5V9.4" />
            </svg>
            {branchLabel || '未接入'}
          </span>
        </button>
      )}

      <button className="btn subtle" title="新建对话 (Ctrl+N)" onClick={onNewSession}>
        <IconPlus width={13} height={13} /> 新建对话
      </button>

      <div className="titlebar-spacer" />

      <div className="view-toggle" role="tablist" aria-label="显示模式">
        {MODES.map(({ m, label, title, Icon }) => (
          <button
            key={m}
            role="tab"
            aria-selected={viewMode === m}
            className={viewMode === m ? 'on' : ''}
            title={title}
            onClick={() => onViewMode(m)}
          >
            <Icon width={12} height={12} />
            <span>{label}</span>
          </button>
        ))}
      </div>

      <button
        className={'icon-btn' + (sidebarCollapsed ? '' : ' on')}
        title={sidebarCollapsed ? '展开侧栏 (Ctrl+B)' : '收起侧栏 (Ctrl+B)'}
        aria-pressed={!sidebarCollapsed}
        onClick={onToggleSidebar}
      >
        <IconSidebar />
      </button>

      <button
        className={'icon-btn' + (inspectorOpen ? ' on' : '')}
        title={inspectorOpen ? '收起右侧检查器 (Ctrl+J)' : '展开右侧检查器 (Ctrl+J)'}
        aria-pressed={inspectorOpen}
        onClick={onToggleInspector}
      >
        <IconPanelRight />
      </button>

      <div className="win-controls">
        <button className="win-btn" title="最小化" aria-label="最小化" onClick={minimize}>
          <IconWinMin width={12} height={12} />
        </button>
        <button
          className="win-btn"
          title={maximized ? '向下还原' : '最大化'}
          aria-label={maximized ? '向下还原' : '最大化'}
          onClick={toggleMax}
        >
          {maximized ? <IconWinRestore width={12} height={12} /> : <IconWinMax width={12} height={12} />}
        </button>
        <button className="win-btn close" title="关闭" aria-label="关闭" onClick={close}>
          <IconWinClose width={12} height={12} />
        </button>
      </div>
    </div>
  )
}
