/**
 * Native-interaction banner (PLAN_02 §2.2 `ApprovalBanner`).
 *
 * When the CLI is drawing a permission question or a selector on the alternate
 * screen, the chat surface is the wrong place to answer it — but the user should not
 * have to guess why nothing is happening. This bar says so, and offers two honest
 * routes: look at the real terminal, or send a single key.
 *
 * Rules:
 *  - it is a HINT derived from the last lines of terminal output, and says as much,
 *  - it never blocks anything: the CLI keeps running exactly as before,
 *  - it never answers by itself; every key is an explicit click,
 *  - the folder-trust question (a real security decision) is not offered as a
 *    one-click "y": that one only points at the terminal, or asks the user to confirm
 *    in words before a key is sent.
 */

import { useState } from 'react'
import type { InteractionHint } from '@shared/types'

interface Props {
  hint: InteractionHint | null
  /** Open the native terminal for this session (never restarts the process). */
  onOpenTerminal: () => void
  /** Send one raw key to the live PTY (`y`, `n`, Enter, Esc). */
  onSendKey: (key: string) => void
  /** Whether the session has a live PTY to send to. */
  live: boolean
}

/**
 * These titles deliberately say "检测到…可能…": the classification is a read of the
 * last lines of terminal output, not knowledge of the CLI's internal state, and the
 * banner should not assert more than it can see.
 */
const TITLES: Record<string, string> = {
  approval: '检测到原生 CLI 可能在等待你的批准',
  menu: '检测到原生 CLI 可能打开了交互式选择界面',
  trust: '检测到原生 CLI 可能在询问是否信任该目录'
}

export default function ApprovalBanner({
  hint,
  onOpenTerminal,
  onSendKey,
  live
}: Props): React.JSX.Element | null {
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [trustConfirm, setTrustConfirm] = useState(false)

  if (!hint || hint.kind === 'none') return null
  // Dismissal is keyed on the prompt's own text, so a NEW prompt re-appears even if
  // the user dismissed the previous one.
  if (dismissed === hint.excerpt) return null

  const isTrust = hint.kind === 'trust'

  return (
    <div className={'approval-banner kind-' + hint.kind}>
      <span className="approval-pulse" />
      <div className="approval-text">
        <div className="approval-title">{TITLES[hint.kind] || '原生 CLI 需要交互'}</div>
        <div className="approval-sub">
          {isTrust
            ? '这是原生 CLI 的目录信任确认。请确认该目录可信后再继续——把终端切到前台最稳妥。'
            : hint.options.length > 0
              ? '检测到的选项：' + hint.options.join(' / ')
              : '未解析到具体选项，建议直接在终端里查看。'}
        </div>
      </div>

      <div className="approval-actions">
        <button className="btn primary" onClick={onOpenTerminal} disabled={!live}>
          切到原生终端
        </button>

        {!isTrust && (
          <>
            <button
              className="btn ghost"
              disabled={!live}
              title="向该会话的常驻 PTY 发送一个回车（等同你按下 Enter）"
              onClick={() => onSendKey('\r')}
            >
              发送 Enter
            </button>
            <button
              className="btn ghost"
              disabled={!live}
              title="向该会话的常驻 PTY 发送 y（等同你键入 y）"
              onClick={() => onSendKey('y')}
            >
              发送 y
            </button>
            <button
              className="btn ghost"
              disabled={!live}
              title="向该会话的常驻 PTY 发送 n"
              onClick={() => onSendKey('n')}
            >
              发送 n
            </button>
          </>
        )}

        {isTrust && (
          <button
            className={'btn ' + (trustConfirm ? 'primary' : 'ghost')}
            disabled={!live}
            onClick={() => {
              if (!trustConfirm) {
                // Two-step on purpose: trust is a security decision, not a UI toggle.
                setTrustConfirm(true)
                return
              }
              onSendKey('y')
            }}
          >
            {trustConfirm ? '确认发送 y' : '我要信任此目录…'}
          </button>
        )}

        <button
          className="btn ghost"
          disabled={!live}
          title="发送 Esc（相当于取消这次选择）"
          onClick={() => onSendKey('\u001b')}
        >
          Esc
        </button>

        <button
          className="icon-btn tiny"
          title="暂时隐藏该提示（CLI 行为不受影响）"
          onClick={() => {
            setDismissed(hint.excerpt)
            setTrustConfirm(false)
          }}
        >
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
    </div>
  )
}
