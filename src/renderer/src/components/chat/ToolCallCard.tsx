/**
 * Tool-call card (PLAN_02 §2.2 `ToolCallCard`).
 *
 * Per-tool presentation, the way a desktop harness reads best:
 *  - `Read / Glob / Grep`  one compact line by default (path + pattern),
 *  - `Bash / PowerShell`   the command on the header, output behind the fold,
 *  - `Edit / Write`        a red/green diff summary taken from the CLI's own
 *                          `structuredPatch`, with the hunks behind the fold,
 *  - everything else       name + argument summary, payload behind the fold.
 *
 * The card shows what the CLI recorded — arguments and results are the user's own
 * local data. Nothing is summarised away silently: a cut payload says so.
 */

import { useState } from 'react'
import type { ChatDiff, ChatEvent } from '@shared/types'

/** Tool families, so the card's glyph communicates the kind of work at a glance. */
function glyph(name: string): React.JSX.Element {
  const n = name.toLowerCase()
  const common = { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none' } as const
  if (n === 'bash' || n === 'powershell' || n === 'shell') {
    return (
      <svg {...common} stroke="currentColor" strokeWidth="2">
        <rect x="3" y="5" width="18" height="14" rx="2.5" />
        <path d="m7 10 2.5 2L7 14M12 14h5" />
      </svg>
    )
  }
  if (n === 'read' || n === 'notebookread') {
    return (
      <svg {...common} stroke="currentColor" strokeWidth="2">
        <path d="M5 4h9l5 5v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" />
        <path d="M14 4v5h5" />
      </svg>
    )
  }
  if (n === 'edit' || n === 'write' || n === 'multiedit' || n === 'notebookedit') {
    return (
      <svg {...common} stroke="currentColor" strokeWidth="2">
        <path d="M4 20h4L19 9a2.5 2.5 0 0 0-3.5-3.5L4 16.5Z" />
        <path d="M15 6.5 17.5 9" />
      </svg>
    )
  }
  if (n === 'grep' || n === 'glob' || n === 'search' || n === 'list') {
    return (
      <svg {...common} stroke="currentColor" strokeWidth="2">
        <circle cx="11" cy="11" r="6.5" />
        <path d="m20 20-4.2-4.2" />
      </svg>
    )
  }
  if (n === 'webfetch' || n === 'websearch') {
    return (
      <svg {...common} stroke="currentColor" strokeWidth="2">
        <circle cx="12" cy="12" r="8.5" />
        <path d="M3.5 12h17M12 3.5c2.5 2.6 2.5 14.4 0 17M12 3.5c-2.5 2.6-2.5 14.4 0 17" />
      </svg>
    )
  }
  if (n === 'task' || n === 'agent' || n === 'taskstop' || n === 'listagents') {
    return (
      <svg {...common} stroke="currentColor" strokeWidth="2">
        <rect x="4" y="7" width="16" height="12" rx="2.5" />
        <path d="M12 7V4M8.5 12h.01M15.5 12h.01" />
      </svg>
    )
  }
  return (
    <svg {...common} stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="8" />
      <path d="M12 15.5V11M12 8h.01" />
    </svg>
  )
}

function statusDot(status: ChatEvent['status']): React.JSX.Element {
  if (status === 'running') return <span className="tool-dot running" aria-label="执行中" />
  if (status === 'error') return <span className="tool-dot error" aria-label="失败" />
  return <span className="tool-dot done" aria-label="完成" />
}

function DiffView({ diff }: { diff: ChatDiff }): React.JSX.Element {
  return (
    <div className="diff">
      <div className="diff-head">
        <span className="mono diff-path" title={diff.path}>
          {diff.path}
        </span>
        <span className="diff-stat add">+{diff.added}</span>
        <span className="diff-stat del">−{diff.removed}</span>
        {diff.truncated && <span className="diff-note">已截断</span>}
      </div>
      <div className="diff-body">
        {diff.hunks.map((h, i) => (
          <div key={i} className="diff-hunk">
            <div className="diff-hunk-head">{h.header}</div>
            {h.lines.map((l, j) => (
              <div key={j} className={'diff-line ' + l.kind}>
                <span className="diff-sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ' '}</span>
                <span className="diff-text">{l.text || ' '}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Bounded tool output: a preview, then everything we hold on demand. */
function ResultBlock({ text, truncated }: { text: string; truncated?: boolean }): React.JSX.Element {
  const lines = text.split('\n')
  const collapsible = lines.length > 14
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const shown = open || !collapsible ? text : lines.slice(0, 14).join('\n')

  const copy = (): void => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1200)
      },
      () => undefined
    )
  }

  if (!text) return <div className="tool-empty">（该工具没有输出）</div>

  return (
    <div className="tool-result">
      <div className="tool-result-head">
        <span className="tool-result-label">输出</span>
        <span className="tool-result-lines">{lines.length} 行</span>
        {truncated && <span className="diff-note">记录超长，已保留前 {text.length} 字符</span>}
        <div className="spacer" />
        {collapsible && (
          <button className="md-btn" onClick={() => setOpen((v) => !v)}>
            {open ? '收起' : '展开全部'}
          </button>
        )}
        <button className="md-btn" onClick={copy}>
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="tool-pre">
        <code>{shown}</code>
      </pre>
    </div>
  )
}

export default function ToolCallCard({
  ev,
  defaultOpen = false
}: {
  ev: ChatEvent
  defaultOpen?: boolean
}): React.JSX.Element {
  // Edits open by default when they carry a diff: the change IS the content.
  const [open, setOpen] = useState(defaultOpen || !!ev.diff)
  const name = ev.toolName || 'Tool'

  return (
    <div className={'tool-card' + (ev.status === 'error' ? ' failed' : '')}>
      <button
        className="tool-head"
        onClick={() => setOpen((v) => !v)}
        title={open ? '收起该工具调用' : '展开该工具调用'}
      >
        <span className={'tool-glyph' + (ev.status === 'error' ? ' err' : '')}>{glyph(name)}</span>
        <span className="tool-name">{name}</span>
        <span className="tool-summary mono" title={ev.summary || ''}>
          {ev.summary || '（无可展示的参数摘要）'}
        </span>
        {ev.diff && (
          <span className="tool-diff-stat">
            <span className="add">+{ev.diff.added}</span>
            <span className="del">−{ev.diff.removed}</span>
          </span>
        )}
        {statusDot(ev.status)}
        <span className={'tool-caret' + (open ? ' open' : '')}>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>

      {open && (
        <div className="tool-body">
          {ev.detail && ev.detail.trim() && ev.detail.trim() !== (ev.summary || '').trim() && (
            <pre className="tool-pre tool-detail">
              <code>{ev.detail}</code>
            </pre>
          )}
          {ev.diff && <DiffView diff={ev.diff} />}
          {ev.status === 'running' ? (
            <div className="tool-running">
              <span className="spin" />
              正在执行…
            </div>
          ) : (
            <ResultBlock text={ev.result || ''} truncated={ev.resultTruncated} />
          )}
        </div>
      )}
    </div>
  )
}
