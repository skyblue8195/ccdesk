/**
 * 对话模式 — a read-only conversation view of a native session.
 *
 * Why this is safe and honest:
 *  - It renders the turns the CLI itself recorded on disk. It does not invent
 *    messages, and it does not try to mirror a live stream.
 *  - The PTY stays the single interaction surface: this view never writes to it,
 *    so a draft in the terminal can never be disturbed by looking at history.
 *  - If the transcript is not readable yet (a brand-new session), we say so and
 *    point the user back to the terminal instead of showing an empty chat.
 *
 * Tool output is deliberately NOT rendered — only tool names — so no file contents,
 * command output or credentials can leak through this view.
 */

import type { TranscriptMessage } from '@shared/types'
import { prettyDate } from '../lib/format'

interface Props {
  messages: TranscriptMessage[]
  loading: boolean
  available: boolean
  cwd: string
  onRefresh: () => void
  onOpenTerminal: () => void
}

export default function ConversationView({
  messages,
  loading,
  available,
  cwd,
  onRefresh,
  onOpenTerminal
}: Props): React.JSX.Element {
  return (
    <div className="convo">
      <div className="convo-head">
        <div className="convo-title">
          <span className="convo-badge">对话模式</span>
          <span className="convo-sub" title={cwd}>
            只读展示本机会话记录 · 输入仍请在终端模式进行
          </span>
        </div>
        <div className="convo-actions">
          <button className="btn subtle" onClick={onRefresh} disabled={loading}>
            {loading ? '读取中…' : '刷新'}
          </button>
          <button className="btn ghost" onClick={onOpenTerminal}>
            回到终端
          </button>
        </div>
      </div>

      <div className="convo-body">
        {loading && messages.length === 0 && (
          <div className="convo-empty">正在读取本机会话记录…</div>
        )}

        {!loading && !available && (
          <div className="convo-empty">
            <strong>暂无可展示的记录</strong>
            <p>
              该会话还没有落盘的对话记录（新会话在产生第一轮交互后才会写入）。请在终端模式下继续对话，
              稍后回到这里即可查看。
            </p>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.index} className={'convo-turn ' + m.role}>
            <div className="convo-role">
              <span className={'convo-avatar ' + m.role}>{m.role === 'user' ? '我' : 'CC'}</span>
              <span className="convo-meta">
                {m.role === 'user' ? '我' : 'Claude Code'}
                {m.at ? ' · ' + prettyDate(m.at) : ''}
                {m.model ? ' · ' + m.model : ''}
              </span>
            </div>
            {m.text && <div className="convo-text">{m.text}</div>}
            {m.tools && m.tools.length > 0 && (
              <div className="convo-tools">
                {m.tools.map((t) => (
                  <span key={t} className="convo-tool">
                    {t}
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
