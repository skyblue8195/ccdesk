/**
 * The chat surface: timeline + interaction banner + Composer (PLAN_02).
 *
 * This is the 对话模式 stage. The native terminal for the same session stays MOUNTED
 * the whole time (hidden by visibility, never unmounted), so nothing here can detach
 * a live PTY — switching to 分屏/终端 only changes what is on screen.
 *
 * Class-name contract kept from PLAN_01 (the acceptance suites address these):
 * `.convo`, `.convo-head`, `.convo-badge`, `.convo-sub`, `.convo-actions`,
 * `.convo-body`, `.convo-turn`, `.convo-empty`.
 */

import { useCallback, useMemo } from 'react'
import type { ChatEvent, InteractionHint, TokenUsage } from '@shared/types'
import type { ModelView } from '../../api'
import type { ViewMode } from '../../state/store'
import ApprovalBanner from './ApprovalBanner'
import ChatTimeline from './ChatTimeline'
import Composer from './Composer'

interface Props {
  sessionId: string
  cwd: string
  projectName: string
  /** True when this session has a live PTY. */
  live: boolean
  /** True while the CLI is producing output. */
  busy: boolean
  viewMode: ViewMode
  onViewMode: (m: ViewMode) => void

  events: ChatEvent[]
  pending: ChatEvent[]
  usage: TokenUsage
  bound: boolean
  note: string
  loading: boolean
  error: string | null
  trimmed: boolean
  onRefresh: () => void

  hint: InteractionHint | null
  onSendKey: (key: string) => void

  onSend: (payload: string) => Promise<boolean>
  onStop: () => void
  onSent: (text: string) => void
  /** True when the native terminal input line holds an unsubmitted draft. */
  hasTerminalDraft: () => boolean
  /** Focus the native terminal because sending was refused (draft present). */
  onTerminalDraft: () => void
  /** Make the native terminal visible (used before full-screen TUI commands). */
  onRequireTerminal: (reason: string) => void
  onOpenHistory: () => void
  onToast: (kind: 'info' | 'ok' | 'err', text: string) => void

  showThinking: boolean
  onToggleThinking: () => void

  /**
   * Text to place in the Composer, plus a nonce that triggers it.
   *
   * Owned by App (PLAN_03) so the inspector's 「插入 @路径」/「让 CC 审查当前变更」 actions
   * and the welcome cards all write into the same input surface.
   */
  inject: { text: string; nonce: number } | null
  /** Ask the host to inject text (used by the welcome starter cards). */
  onInjectRequest: (text: string) => void

  modelView: ModelView | null
  modelLoading: boolean
  onOpenModel: () => void
  onOpenProvider: () => void
}

export default function ChatSurface({
  sessionId,
  cwd,
  projectName,
  live,
  busy,
  viewMode,
  onViewMode,
  events,
  pending,
  usage,
  bound,
  note,
  loading,
  error,
  trimmed,
  onRefresh,
  hint,
  onSendKey,
  onSend,
  onStop,
  onSent,
  hasTerminalDraft,
  onTerminalDraft,
  onRequireTerminal,
  onOpenHistory,
  onToast,
  showThinking,
  onToggleThinking,
  inject,
  onInjectRequest,
  modelView,
  modelLoading,
  onOpenModel,
  onOpenProvider
}: Props): React.JSX.Element {
  const requireTerminal = useCallback(
    (reason: string): void => {
      // Split keeps the conversation usable while showing the native screen.
      if (viewMode === 'chat') onViewMode('split')
      if (reason) onToast('info', reason)
    },
    [viewMode, onViewMode, onToast]
  )

  /** Pending echoes are appended after the real events (they belong at the end). */
  const all = useMemo(
    () => (pending.length > 0 ? events.concat(pending) : events),
    [events, pending]
  )

  const toolbarNote = useMemo(() => {
    if (error) return '读取记录出错'
    if (!bound) return '尚未写入本机记录（产生第一轮交互后自动出现）'
    return `${all.length} 条时间线条目 · 实时增量读取本机 JSONL 记录`
  }, [error, bound, all.length])

  return (
    <div className="convo">
      <div className="convo-head">
        <div className="convo-title">
          <span className="convo-badge">对话模式</span>
          <span className="convo-sub" title={cwd}>
            {toolbarNote}
          </span>
        </div>
        <div className="convo-actions">
          <button
            className={'btn subtle' + (showThinking ? ' on' : '')}
            title="默认折叠思考过程；点击可在本机默认展开（不改变记录本身）"
            onClick={onToggleThinking}
          >
            {showThinking ? '隐藏思考' : '显示思考'}
          </button>
          <button className="btn subtle" onClick={onRefresh} disabled={loading}>
            {loading ? '读取中…' : '刷新记录'}
          </button>
        </div>
      </div>

      <ChatTimeline
        events={all}
        extras={{
          sessionId,
          projectName,
          cwd,
          onPickPrompt: onInjectRequest,
          onOpenHistory,
          note,
          bound,
          loading,
          error,
          trimmed,
          showThinking,
          busy
        }}
      />

      {/* Keyed on the session: the banner's two-step trust confirmation and its
          dismissal must not survive a session switch. */}
      <ApprovalBanner
        key={sessionId}
        hint={hint}
        live={live}
        onOpenTerminal={() => onViewMode('terminal')}
        onSendKey={onSendKey}
      />

      <Composer
        sessionId={sessionId}
        cwd={cwd}
        live={live}
        busy={busy}
        onSend={onSend}
        onStop={onStop}
        onRequireTerminal={requireTerminal}
        onSent={onSent}
        hasTerminalDraft={hasTerminalDraft}
        onTerminalDraft={onTerminalDraft}
        modelView={modelView}
        modelLoading={modelLoading}
        onOpenModel={onOpenModel}
        onOpenProvider={onOpenProvider}
        usage={usage}
        viewMode={viewMode}
        onViewMode={onViewMode}
        inject={inject}
      />
    </div>
  )
}
