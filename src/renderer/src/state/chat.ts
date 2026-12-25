/**
 * Live chat timeline state (PLAN_02 §2.1 consumer side).
 *
 * One entry per session id, filled from the main process's transcript watcher:
 *  - `transcript:subscribe` returns the initial snapshot (a bounded tail of the JSONL
 *    plus real token usage),
 *  - `evt:transcript` streams the incremental batches afterwards: new events in order,
 *    plus `patches` that replace an existing event by id (a tool call whose result
 *    just landed),
 *  - `reset: true` means the file was replaced and the timeline must start over.
 *
 * The store never invents an event: if the CLI has not written it yet, it is not here.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import { api } from '../api'
import { CHAT_EVENTS_MAX } from '@shared/ipc'
import type { ChatEvent, TokenUsage, TranscriptDelta, TranscriptSnapshot } from '@shared/types'

/** How far past the cap a list may grow before the front is dropped (batch, not 1-by-1). */
const CHAT_EVENTS_SLACK = 120

export function emptyUsage(): TokenUsage {
  return { last: null, totals: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, turns: 0 } }
}

export interface ChatState {
  events: ChatEvent[]
  usage: TokenUsage
  /** True once a real transcript file is bound for this session. */
  bound: boolean
  /** Main-process explanation of the binding state (shown when nothing is bound). */
  note: string
  /** True when older events were dropped by the in-memory cap. */
  trimmed: boolean
  loading: boolean
  /** Set when subscribing failed (shown instead of an empty timeline). */
  error: string | null
}

export function emptyChatState(): ChatState {
  return {
    events: [],
    usage: emptyUsage(),
    bound: false,
    note: '',
    trimmed: false,
    loading: false,
    error: null
  }
}

type ChatMap = Record<string, ChatState>

type ChatAction =
  | { type: 'load'; id: string }
  | { type: 'snapshot'; id: string; snap: TranscriptSnapshot }
  | { type: 'delta'; id: string; delta: TranscriptDelta }
  | { type: 'error'; id: string; error: string }
  | { type: 'clear'; id: string }

function applyDelta(state: ChatState, delta: TranscriptDelta): ChatState {
  let events: ChatEvent[]
  if (delta.reset) {
    events = delta.events.slice()
  } else if (delta.events.length === 0) {
    events = state.events
  } else {
    events = state.events.concat(delta.events)
  }
  if (delta.patches.length > 0) {
    // Patches are few; a Map keeps this O(n) with a tiny constant.
    const patchMap = new Map<string, ChatEvent>()
    for (const p of delta.patches) patchMap.set(p.id, p)
    events = events.map((e) => patchMap.get(e.id) ?? e)
  }
  // Cap the renderer exactly like the main process does. Without this the timeline
  // would keep every event it was ever sent (each carrying up to 8k of text plus tool
  // output), so a long session would grow the window's memory without bound — and the
  // "older content was dropped" note below would be describing something untrue.
  let trimmed = delta.trimmed ?? state.trimmed
  const cap = CHAT_EVENTS_MAX + CHAT_EVENTS_SLACK
  if (events.length > cap) {
    events = events.slice(events.length - CHAT_EVENTS_MAX)
    trimmed = true
  }
  return {
    ...state,
    events,
    usage: delta.usage ?? state.usage,
    bound: delta.bound,
    note: delta.note ?? state.note,
    trimmed,
    loading: false,
    error: null
  }
}

function reducer(state: ChatMap, action: ChatAction): ChatMap {
  switch (action.type) {
    case 'load':
      return {
        ...state,
        [action.id]: { ...(state[action.id] ?? emptyChatState()), loading: true, error: null }
      }
    case 'snapshot':
      return {
        ...state,
        [action.id]: {
          events: action.snap.events,
          usage: action.snap.usage,
          bound: action.snap.bound,
          note: action.snap.note,
          trimmed: action.snap.trimmed,
          loading: false,
          error: null
        }
      }
    case 'delta': {
      const cur = state[action.id] ?? emptyChatState()
      return { ...state, [action.id]: applyDelta(cur, action.delta) }
    }
    case 'error':
      return {
        ...state,
        [action.id]: {
          ...(state[action.id] ?? emptyChatState()),
          loading: false,
          error: action.error
        }
      }
    case 'clear': {
      const next = { ...state }
      delete next[action.id]
      return next
    }
    default:
      return state
  }
}

export interface ChatStream {
  /** State for the currently active session (empty state when there is none). */
  chat: ChatState
  /** Force a fresh read (used by the timeline's refresh action). */
  refresh: () => void
  /** Forget a session's cached timeline (called when the session is removed). */
  drop: (id: string) => void
}

/**
 * Subscribe to the active session's transcript.
 *
 * Only the ACTIVE session is subscribed from here; the main side keeps at most a
 * handful of watchers alive (LRU) so opening many sessions cannot leak handles. The
 * per-session cache here is bounded too: it is wiped when a session is removed (see
 * `drop`), so a day of opening and closing sessions cannot accumulate timelines.
 */
export function useChatStream(activeId: string | null): ChatStream {
  const [map, dispatch] = useReducer(reducer, {} as ChatMap)

  useEffect(() => {
    const off = api.onTranscript((delta) => dispatch({ type: 'delta', id: delta.sessionId, delta }))
    return off
  }, [])

  const subIdRef = useRef<string | null>(null)

  const subscribe = useCallback((id: string): void => {
    subIdRef.current = id
    dispatch({ type: 'load', id })
    void (async () => {
      const r = await api.subscribeTranscript(id)
      // A late reply for a session the user already left must not clear its state.
      if (subIdRef.current !== id) return
      if (r.ok) dispatch({ type: 'snapshot', id, snap: r.data })
      else dispatch({ type: 'error', id, error: r.error })
    })()
  }, [])

  useEffect(() => {
    if (!activeId) {
      subIdRef.current = null
      return
    }
    subscribe(activeId)
  }, [activeId, subscribe])

  const refresh = useCallback((): void => {
    const id = subIdRef.current
    if (id) subscribe(id)
  }, [subscribe])

  const drop = useCallback((id: string): void => {
    if (subIdRef.current === id) subIdRef.current = null
    void api.unsubscribeTranscript(id)
    dispatch({ type: 'clear', id })
  }, [])

  const chat = useMemo(
    () => (activeId ? map[activeId] ?? emptyChatState() : emptyChatState()),
    [map, activeId]
  )

  return { chat, refresh, drop }
}

/**
 * Optimistic user echo.
 *
 * The real user turn appears only once the CLI has written it to the JSONL (a few
 * hundred ms later). Showing the bubble immediately — and dropping the echo as soon
 * as the matching real row lands — is what makes the timeline feel live without ever
 * pretending an event exists that the transcript does not have.
 */
export interface PendingEcho {
  id: string
  text: string
  at: string
  /**
   * For a message that IS a slash command, the command name. The transcript stores a
   * command as an injected wrapper row (`<command-name>/cost</command-name>`) which the
   * parser surfaces as `text: ''` + `command: 'cost'`, so matching on text alone would
   * never clear the echo and the command would appear twice in the timeline.
   */
  cmd?: string
}

export function usePendingEchoes(events: ChatEvent[]): {
  pending: ChatEvent[]
  add: (text: string) => void
  clear: () => void
} {
  const pendingRef = useRef<PendingEcho[]>([])
  const [, force] = useReducer((n: number) => n + 1, 0)

  // Drop echoes whose real counterpart has arrived in the transcript.
  useEffect(() => {
    if (pendingRef.current.length === 0) return
    const real = events.filter((e) => e.kind === 'user_message')
    const kept = pendingRef.current.filter((p) => {
      if (p.cmd) return !real.some((e) => e.command === p.cmd)
      return !real.some((e) => (e.text || '').trim() === p.text.trim())
    })
    if (kept.length !== pendingRef.current.length) {
      pendingRef.current = kept
      force()
    }
  }, [events])

  // Safety: an echo must never linger forever if the transcript row never appears.
  useEffect(() => {
    const t = setInterval(() => {
      if (pendingRef.current.length === 0) return
      const now = Date.now()
      const kept = pendingRef.current.filter((p) => now - new Date(p.at).getTime() < 60_000)
      if (kept.length !== pendingRef.current.length) {
        pendingRef.current = kept
        force()
      }
    }, 5000)
    return () => clearInterval(t)
  }, [])

  const add = useCallback((text: string): void => {
    const cmd = /^\/([^\s/]+)\s*$/.exec(text.trim())
    pendingRef.current = pendingRef.current.concat({
      id: 'local:' + Date.now() + ':' + Math.random().toString(36).slice(2, 7),
      text,
      at: new Date().toISOString(),
      ...(cmd ? { cmd: cmd[1] } : {})
    })
    force()
  }, [])

  const clear = useCallback((): void => {
    pendingRef.current = []
    force()
  }, [])

  const pending = useMemo<ChatEvent[]>(
    () =>
      pendingRef.current.map((p, i) => ({
        id: p.id,
        // A high seq keeps the echo at the end of the list regardless of real seqs.
        seq: Number.MAX_SAFE_INTEGER - 1000 + i,
        kind: 'user_message' as const,
        at: p.at,
        text: p.text
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pendingRef.current.length]
  )

  return { pending, add, clear }
}
