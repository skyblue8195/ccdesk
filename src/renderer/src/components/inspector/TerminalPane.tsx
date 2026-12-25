/**
 * 终端停靠 (Docked Terminal) pane — PLAN_03 §2.2.4.
 *
 * Lets the native ConPTY terminal live on the right or along the bottom, so the
 * 联调 workflow "read the conversation on the left, watch the real terminal on the
 * right" works without leaving 对话模式.
 *
 * The mechanism matters, so the UI states it plainly: the terminal is NOT re-created.
 * Docking only changes WHERE the same mounted terminal node is placed on screen — the
 * ConPTY process, its pid and its geometry are untouched (the panel shows the live pid
 * so the claim is checkable rather than asserted).
 */

import type { SessionMeta, TerminalDock } from '@shared/types'
import type { ViewMode } from '../../state/store'
import { fmtUptime, useHarnessStatus } from '../../state/workspace'
import { IconDockBottom, IconDockRight, IconDockStage, IconTerminalMode } from '../icons'

interface Props {
  session: SessionMeta | null
  live: boolean
  dock: TerminalDock
  onDock: (d: TerminalDock) => void
  viewMode: ViewMode
  onViewMode: (m: ViewMode) => void
  tick: number
}

const OPTIONS: Array<{
  d: TerminalDock
  label: string
  note: string
  Icon: typeof IconDockStage
}> = [
  {
    d: 'stage',
    label: '跟随中央舞台',
    note: '终端留在舞台内：对话模式隐藏它，分屏/终端模式显示它（PLAN_01/02 的行为）。',
    Icon: IconDockStage
  },
  {
    d: 'right',
    label: '停靠到右侧',
    note: '终端占用右侧检查器那一列，对话保持在左 —— 左看对话、右看实时终端。',
    Icon: IconDockRight
  },
  {
    d: 'bottom',
    label: '停靠到底部',
    note: '终端占据工作区底部一条，对话在上方，适合边看输出边改代码。',
    Icon: IconDockBottom
  }
]

export default function TerminalPane({
  session,
  live,
  dock,
  onDock,
  viewMode,
  onViewMode,
  tick
}: Props): React.JSX.Element {
  const { harness } = useHarnessStatus(session?.id || null, tick)

  if (!session) {
    return (
      <div className="insp-pane">
        <div className="empty-note">
          未选择会话。
          <p>原生终端属于具体的会话；先打开一个会话，再把它停靠到右侧或底部。</p>
        </div>
      </div>
    )
  }

  return (
    <div className="insp-pane">
      <div className="insp-bar">
        <span className="insp-bar-title">终端停靠</span>
        <div className="spacer" />
        <span className={'status-badge ' + (live ? 'ok' : 'idle')} style={{ fontSize: 10 }}>
          {live ? '进程运行中' : '未运行'}
        </span>
      </div>

      <div className="dock-scroll">
        <div className="dock-note">
          停靠只改变终端在屏幕上的位置：同一个常驻 ConPTY 进程、同一个 xterm 实例，
          <strong>不会重启、不会重连</strong>。因此「左看对话、右看终端」时上下文完全连续。
        </div>

        {OPTIONS.map(({ d, label, note, Icon }) => (
          <button
            key={d}
            className={'dock-opt' + (dock === d ? ' on' : '')}
            data-dock={d}
            aria-pressed={dock === d}
            onClick={() => onDock(d)}
          >
            <span className="dock-icon">
              <Icon width={16} height={16} />
            </span>
            <span className="dock-text">
              <span className="dock-label">{label}</span>
              <span className="dock-sub">{note}</span>
            </span>
          </button>
        ))}

        <div className="section-label">当前终端</div>
        {!harness ? (
          <div className="empty-note">读取中…</div>
        ) : (
          <div className="stat-grid">
            <div className="stat">
              <div className="stat-k">PTY PID</div>
              <div className="stat-v mono">{harness.pid ?? '—'}</div>
            </div>
            <div className="stat">
              <div className="stat-k">几何</div>
              <div className="stat-v mono">
                {harness.cols}×{harness.rows}
              </div>
            </div>
            <div className="stat">
              <div className="stat-k">已运行</div>
              <div className="stat-v">{fmtUptime(harness.uptimeMinutes)}</div>
            </div>
            <div className="stat">
              <div className="stat-k">输出订阅</div>
              <div className="stat-v">{harness.attached ? '已挂载' : '未挂载'}</div>
            </div>
          </div>
        )}

        <div className="section-label">显示模式</div>
        <div className="seg">
          {(['chat', 'split', 'terminal'] as const).map((m) => (
            <button
              key={m}
              className={'seg-btn' + (viewMode === m ? ' active' : '')}
              onClick={() => onViewMode(m)}
            >
              {m === 'chat' ? '对话' : m === 'split' ? '分屏' : '终端'}
            </button>
          ))}
        </div>
        <div className="field-help" style={{ marginTop: 6 }}>
          停靠到右侧/底部时，即使处于「对话」模式终端也保持可见 —— 这正是联调时要的效果。
          需要全屏原生 TUI（如 <code>/model</code>）时切到「终端」模式即可。
        </div>

        {dock !== 'stage' && !live && (
          <div className="dock-note warn">
            该会话当前没有运行中的进程。切换到「终端」模式或按 Enter 会以原生
            <code> --resume </code>继续同一个会话。
          </div>
        )}

        <div className="row-gap task-actions">
          <button className="btn ghost" onClick={() => onViewMode('terminal')}>
            <IconTerminalMode width={12} height={12} /> 打开全屏终端
          </button>
        </div>
      </div>
    </div>
  )
}
