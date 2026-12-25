/**
 * PLAN_03 data layer for the inspector.
 *
 * Two hooks, both deliberately thin: all validation and all I/O live in the main
 * process, and this file only decides WHEN to ask again.
 *
 *   - `useGitStatus` follows one session's working directory. It re-reads on demand and
 *     whenever the main-process watcher pings (the ping carries no content — it just
 *     means "something on disk moved"), which is what makes the Diff panel refresh by
 *     itself after the CLI edits a file.
 *   - `useHarnessStatus` reads the live process facts (real pid, real start time) and
 *     ticks while a process is alive, so "已运行 N 分钟" stays true instead of frozen.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { GitStatus, HarnessStatus } from '@shared/types'
import { api } from '../api'

export interface GitStatusState {
  status: GitStatus | null
  loading: boolean
  error: string | null
  /** Re-read now; `force` also bypasses the main-side micro-cache. */
  reload: (force?: boolean) => void
}

/**
 * Live git status for a session's working directory.
 *
 * `watch` turns on the main-side directory watcher. It is a single subscription on the
 * main side (not a set), so two components asking for the same session cost one
 * watcher; a different session simply replaces it.
 */
export function useGitStatus(sessionId: string | null, watch = true): GitStatusState {
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  /** Set when the reload was requested by the watcher rather than by a user action. */
  const forceRef = useRef(false)

  const reload = useCallback((force = false): void => {
    forceRef.current = force
    setNonce((n) => n + 1)
  }, [])

  // Fetch when the session changes or a reload was requested. A reply for a session we
  // have already navigated away from is dropped rather than shown under the new one.
  useEffect(() => {
    if (!sessionId) {
      setStatus(null)
      setError(null)
      setLoading(false)
      return
    }
    let alive = true
    setLoading(true)
    const force = forceRef.current
    forceRef.current = false
    void (async () => {
      const r = await api.gitStatus(sessionId, force)
      if (!alive) return
      if (r.ok) {
        setStatus(r.data)
        setError(null)
      } else {
        setError(r.error)
      }
      setLoading(false)
    })()
    return () => {
      alive = false
    }
  }, [sessionId, nonce])

  // Watcher subscription + ping handling.
  useEffect(() => {
    if (!sessionId || !watch) return
    let alive = true
    void api.watchWorkspace(sessionId, true)
    const off = api.onWorkspaceChanged((p) => {
      // The ping is per session id; ignore pings for a directory we are not showing.
      if (!alive || p.id !== sessionId) return
      // A ping means the disk really changed, so bypass the main-side micro-cache.
      reload(true)
    })
    return () => {
      alive = false
      off()
      void api.watchWorkspace(sessionId, false)
    }
  }, [sessionId, watch, reload])

  return { status, loading, error, reload }
}

export interface HarnessState {
  harness: HarnessStatus | null
  error: string | null
  reload: () => void
}

/**
 * Live harness facts for one session.
 *
 * While a process is alive this re-reads every 15s purely so the uptime counter and the
 * exit code stay truthful; nothing here polls the transcript or the PTY.
 */
export function useHarnessStatus(sessionId: string | null, tick: number): HarnessState {
  const [harness, setHarness] = useState<HarnessStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  const reload = useCallback((): void => setNonce((n) => n + 1), [])

  useEffect(() => {
    if (!sessionId) {
      setHarness(null)
      setError(null)
      return
    }
    let alive = true
    void (async () => {
      const r = await api.harnessStatus(sessionId)
      if (!alive) return
      if (r.ok) {
        setHarness(r.data)
        setError(null)
      } else {
        setError(r.error)
      }
    })()
    return () => {
      alive = false
    }
  }, [sessionId, nonce, tick])

  useEffect(() => {
    if (!harness?.live) return
    const t = setInterval(reload, 15_000)
    return () => clearInterval(t)
  }, [harness?.live, reload])

  return { harness, error, reload }
}

/** Compact byte size for the file tree. */
export function fmtBytes(n: number | undefined): string {
  if (n === undefined) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** Whole minutes as a short human string. */
export function fmtUptime(minutes: number | null): string {
  if (minutes === null) return '—'
  if (minutes < 1) return '不到 1 分钟'
  if (minutes < 60) return `${minutes} 分钟`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分钟`
}
