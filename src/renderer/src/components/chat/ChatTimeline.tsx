/**
 * Chat timeline (PLAN_02 §2.2 `ChatTimeline`).
 *
 * Reading behaviour that makes a long session usable:
 *  - consecutive assistant-side events (text / reasoning / tool cards) are grouped
 *    into one "turn flow", so a reply with five tool calls reads as one message,
 *  - auto-scroll follows the newest event, but stops the moment the user scrolls up
 *    (a "回到底部" pill appears instead of yanking the view around),
 *  - an empty session shows the DSH-style welcome card with the project name,
 *    prompt starters and an honest pointer to native history.
 *
 * Performance: the timeline is NOT virtualised, but both sides cap the list
 * (main: `CHAT_EVENTS_MAX`, renderer: the same cap applied in `state/chat.ts`), and the
 * memoised rows receive stable event objects, so an appended batch reconciles only the
 * rows that actually changed instead of the whole history.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChatEvent } from '@shared/types'
import { UserMessage, AssistantMessage, ThinkingBlock, NoticeRow } from './MessageBubble'
import ToolCallCard from './ToolCallCard'

export interface TimelineExtras {
  /** Active session id: switching sessions resets the scroll position. */
  sessionId: string
  /** Project name shown on the welcome card. */
  projectName: string
  cwd: string
  /** Starter prompts; selecting one fills the Composer. */
  onPickPrompt: (text: string) => void
  /** Jump to native history (`--resume` of a real prior session). */
  onOpenHistory: () => void
  /** Shown when no transcript file is bound yet. */
  note: string
  bound: boolean
  loading: boolean
  error: string | null
  trimmed: boolean
  /** Default folded state for reasoning blocks. */
  showThinking: boolean
  /** True while the CLI is producing output (drives the working indicator). */
  busy: boolean
}

type Item =
  | { k: 'user'; ev: ChatEvent }
  | { k: 'notice'; ev: ChatEvent }
  | { k: 'flow'; key: string; items: ChatEvent[] }

/** Group assistant-side events into turn flows. */
function group(events: ChatEvent[]): Item[] {
  const out: Item[] = []
  for (const ev of events) {
    if (ev.kind === 'user_message') {
      out.push({ k: 'user', ev })
      continue
    }
    if (ev.kind === 'notice') {
      out.push({ k: 'notice', ev })
      continue
    }
    const last = out[out.length - 1]
    if (last && last.k === 'flow') {
      last.items.push(ev)
      continue
    }
    out.push({ k: 'flow', key: 'flow:' + ev.id, items: [ev] })
  }
  return out
}

const STARTERS = [
  '解释这个仓库的目录结构与主要模块',
  '在这个项目里跑一遍测试并给出结果',
  '找出代码里最需要重构的地方',
  '为当前改动写一份提交说明'
]

function Welcome({
  projectName,
  cwd,
  onPickPrompt,
  onOpenHistory
}: {
  projectName: string
  cwd: string
  onPickPrompt: (t: string) => void
  onOpenHistory: () => void
}): React.JSX.Element {
  return (
    // `.convo-empty` is the empty-state marker PLAN_01's acceptance suite looks for.
    <div className="convo-empty welcome">
      <div className="welcome-mark">CD</div>
      <strong>在 {projectName} 中开始原生 Claude Code 会话</strong>
      <p className="welcome-sub mono" title={cwd}>
        {cwd}
      </p>
      <p>
        这里的每一轮对话都来自真实的原生 Claude Code 进程：斜杠命令、权限审批、Skills、MCP
        与模型配置全部沿用你本机的设置。下方输入框里的内容会原样送进该会话，与直接在终端里
        敲击完全一致。
      </p>
      <div className="welcome-starters">
        {STARTERS.map((s) => (
          <button key={s} className="welcome-card" onClick={() => onPickPrompt(s)}>
            {s}
          </button>
        ))}
      </div>
      <div className="welcome-foot">
        <button className="btn ghost" onClick={onOpenHistory}>
          从历史会话恢复（原生 --resume）
        </button>
      </div>
    </div>
  )
}

/**
 * One event row.
 *
 * Memoised on the EVENT object, which matters: `applyDelta` returns the very same event
 * objects for everything a delta did not touch (only patched events are replaced), so a
 * React.memo keyed on `ev` genuinely bails out. Keying it on a wrapper object rebuilt by
 * `group()` on every delta would defeat the memo entirely and re-reconcile every row —
 * markdown trees, tool cards and all — on each CLI output batch.
 */
const Row = memo(function Row({
  ev,
  showThinking
}: {
  ev: ChatEvent
  showThinking: boolean
}): React.JSX.Element {
  if (ev.kind === 'assistant_text') return <AssistantMessage ev={ev} />
  if (ev.kind === 'thinking') return <ThinkingBlock ev={ev} defaultOpen={showThinking} />
  if (ev.kind === 'tool') return <ToolCallCard ev={ev} />
  return <NoticeRow ev={ev} />
})

/** The memoised row for a user turn (its own component so the memo is effective too). */
const UserRow = memo(function UserRow({ ev }: { ev: ChatEvent }): React.JSX.Element {
  return <UserMessage ev={ev} />
})

export default function ChatTimeline({
  events,
  extras
}: {
  events: ChatEvent[]
  extras: TimelineExtras
}): React.JSX.Element {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  /** Only auto-follow while the user has not scrolled away from the newest turn. */
  const followRef = useRef(true)

  const items = useMemo(() => group(events), [events])
  const lastSeq = events.length > 0 ? events[events.length - 1].seq : 0

  const onScroll = useCallback((): void => {
    const el = bodyRef.current
    if (!el) return
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    const bottom = gap < 40
    followRef.current = bottom
    setAtBottom(bottom)
  }, [])

  const toBottom = useCallback((): void => {
    const el = bodyRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    followRef.current = true
    setAtBottom(true)
  }, [])

  // Layout effect: the scroll must happen in the same frame the row was added.
  useLayoutEffect(() => {
    if (!followRef.current) return
    const el = bodyRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [lastSeq, items.length])

  // Switching session: always start at the newest turn.
  useEffect(() => {
    followRef.current = true
    setAtBottom(true)
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [extras.sessionId])

  const empty = items.length === 0

  return (
    <div className="chat-timeline">
      <div className="convo-body" ref={bodyRef} onScroll={onScroll}>
        {empty && extras.loading && <div className="convo-empty">正在读取本机会话记录…</div>}

        {empty && !extras.loading && extras.error && (
          <div className="convo-empty">
            <strong>无法读取本机会话记录</strong>
            <p>{extras.error}</p>
          </div>
        )}

        {empty && !extras.loading && !extras.error && (
          <Welcome
            projectName={extras.projectName}
            cwd={extras.cwd}
            onPickPrompt={extras.onPickPrompt}
            onOpenHistory={extras.onOpenHistory}
          />
        )}

        {!empty && !extras.bound && (
          <div className="timeline-note">
            <span className="dot warn" />
            {extras.note || '尚未找到该会话的记录文件：Claude Code 产生第一轮交互后才会写入。'}
          </div>
        )}

        {extras.trimmed && (
          <div className="timeline-note">
            <span className="dot" />
            仅展示最近的记录（更早的内容未载入内存）。
          </div>
        )}

        {items.map((item) =>
          item.k === 'flow' ? (
            <div key={item.key} className="turn-flow">
              {item.items.map((ev) => (
                <Row key={ev.id} ev={ev} showThinking={extras.showThinking} />
              ))}
            </div>
          ) : item.k === 'user' ? (
            <UserRow key={item.ev.id} ev={item.ev} />
          ) : (
            <div key={item.ev.id}>
              <NoticeRow ev={item.ev} />
            </div>
          )
        )}

        {extras.busy && (
          <div className="chat-typing">
            <span className="spin" />
            <span>Claude Code 正在处理…（输出实时来自原生终端）</span>
          </div>
        )}
      </div>

      {!atBottom && (
        <button className="chat-jump" onClick={toBottom} title="回到最新内容">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M12 5v14M6 13l6 6 6-6" />
          </svg>
          回到底部
        </button>
      )}
    </div>
  )
}
