/**
 * Holds every terminal that must stay alive at once.
 *
 * Rule: a session's terminal stays mounted while its PTY is live, while it is the
 * active tab, or while it is starting. Others are unmounted to keep the DOM small.
 * Unmounting only detaches output collection — the CLI process itself is untouched.
 */

import { useMemo } from 'react'
import type { SessionMeta } from '@shared/types'
import SessionTerminal, { type TerminalHandle } from './SessionTerminal'

interface Props {
  sessions: SessionMeta[]
  liveIds: string[]
  startingIds: string[]
  activeId: string | null
  /**
   * Whether the terminal is the surface currently on screen. False in 对话模式:
   * terminals stay MOUNTED (a live PTY is never detached) but they must not take
   * keyboard focus while the read-only transcript is showing.
   */
  surfaceVisible?: boolean
  fontFamily: string
  fontSize: number
  theme: 'light' | 'dark'
  /** Per-session remount counter. Bumping it re-ensures (spawn/resume) the PTY. */
  nonces: Record<string, number>
  onReady: (id: string, h: TerminalHandle) => void
  onExit: (id: string, code: number) => void
  onStatus: () => void
  onError: (id: string, text: string) => void
  onFocusRequest: (id: string) => void
}

export default function TerminalStage({
  sessions,
  liveIds,
  startingIds,
  activeId,
  surfaceVisible = true,
  fontFamily,
  fontSize,
  theme,
  nonces,
  onReady,
  onExit,
  onStatus,
  onError,
  onFocusRequest
}: Props): React.JSX.Element {
  const mounted = useMemo(() => {
    const set = new Set<string>()
    for (const id of liveIds) set.add(id)
    for (const id of startingIds) set.add(id)
    if (activeId) set.add(activeId)
    return set
  }, [liveIds, startingIds, activeId])

  const shown = sessions.filter((s) => mounted.has(s.id))

  return (
    <>
      {shown.map((s) => (
        <SessionTerminal
          key={s.id + '#' + (nonces[s.id] || 0)}
          session={s}
          active={s.id === activeId}
          visible={s.id === activeId && surfaceVisible}
          fontFamily={fontFamily}
          fontSize={fontSize}
          theme={theme}
          onReady={onReady}
          onExit={onExit}
          onStatus={onStatus}
          onError={onError}
          onFocusRequest={onFocusRequest}
        />
      ))}
    </>
  )
}
