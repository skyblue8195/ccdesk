/**
 * Message bubble + folded reasoning block (PLAN_02 §2.2).
 *
 *  - user turns are end-aligned cards with a copy action and a fold for long pastes,
 *  - assistant turns render safe Markdown (see `Markdown.tsx`; no HTML injection),
 *  - reasoning blocks are folded by default and state their real size and duration,
 *  - transcript notices (what the CLI itself recorded, e.g. an API error) are shown
 *    as system notes rather than dressed up as assistant prose.
 */

import { useState } from 'react'
import type { ChatEvent } from '@shared/types'
import { prettyDate } from '../../lib/format'
import Markdown from './Markdown'

/** Collapse a very long user paste (the real text stays available on demand). */
const USER_FOLD_ABOVE = 600

function CopyButton({ text, label = '复制' }: { text: string; label?: string }): React.JSX.Element {
  return (
    <button
      className="md-btn"
      onClick={() => {
        void navigator.clipboard.writeText(text)
      }}
      title="复制到剪贴板"
    >
      {label}
    </button>
  )
}

export function UserMessage({ ev }: { ev: ChatEvent }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const text = ev.text || ''
  if (ev.command && !text) {
    return (
      <div className="convo-turn user cmd">
        <div className="convo-role">
          <span className="convo-avatar user">我</span>
          <span className="convo-meta">斜杠命令 · 直通原生 CLI</span>
        </div>
        <div className="user-cmd mono">/{ev.command}</div>
      </div>
    )
  }
  const folded = text.length > USER_FOLD_ABOVE && !open
  return (
    <div className="convo-turn user">
      <div className="convo-role">
        <span className="convo-avatar user">我</span>
        <span className="convo-meta">
          {ev.at ? prettyDate(ev.at) : '刚刚'}
          {ev.truncated ? ' · 已截断展示' : ''}
        </span>
        <div className="spacer" />
        {text.length > USER_FOLD_ABOVE && (
          <button className="md-btn" onClick={() => setOpen((v) => !v)}>
            {open ? '折叠' : `展开全文（${text.length} 字）`}
          </button>
        )}
        <CopyButton text={text} />
      </div>
      {ev.command && <div className="user-cmd mono">/{ev.command}</div>}
      {folded ? (
        <div className="user-text folded">{text.slice(0, USER_FOLD_ABOVE)}…</div>
      ) : (
        <div className="user-text">{text}</div>
      )}
    </div>
  )
}

export function AssistantMessage({ ev }: { ev: ChatEvent }): React.JSX.Element {
  return (
    <div className="convo-turn assistant">
      <div className="convo-role">
        <span className="convo-avatar assistant">CC</span>
        <span className="convo-meta">
          Claude Code
          {ev.at ? ' · ' + prettyDate(ev.at) : ''}
          {ev.model ? ' · ' + ev.model : ''}
        </span>
        <div className="spacer" />
        <CopyButton text={ev.text || ''} />
      </div>
      {ev.truncated && <div className="bubble-note">该段正文超过展示上限，已截断。</div>}
      <Markdown text={ev.text || ''} />
    </div>
  )
}

export function ThinkingBlock({
  ev,
  defaultOpen
}: {
  ev: ChatEvent
  defaultOpen: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen)
  const chars = ev.chars ?? (ev.text || '').length
  const secs = ev.durationMs ? (ev.durationMs / 1000).toFixed(1) + ' 秒' : null
  return (
    <div className={'thinking' + (open ? ' open' : '')}>
      <button className="thinking-head" onClick={() => setOpen((v) => !v)}>
        <span className="thinking-glyph">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
            <path d="M12 3a6 6 0 0 0-3.5 10.9V17h7v-3.1A6 6 0 0 0 12 3Z" />
            <path d="M9.5 20h5" />
          </svg>
        </span>
        <span className="thinking-title">思考过程</span>
        <span className="thinking-meta">
          {chars} 字
          {secs ? ' · ' + secs : ''}
          {ev.truncated ? ' · 已截断' : ''}
        </span>
        <span className={'thinking-caret' + (open ? ' open' : '')}>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>
      {open && (
        <div className="thinking-body">
          <Markdown text={ev.text || ''} compact />
        </div>
      )}
    </div>
  )
}

export function NoticeRow({ ev }: { ev: ChatEvent }): React.JSX.Element {
  return (
    <div className="chat-notice">
      <span className="chat-notice-tag">{ev.command || '记录'}</span>
      <span className="chat-notice-text">{ev.text}</span>
    </div>
  )
}
