/**
 * One xterm.js terminal bound to one ClaudeDesk session.
 *
 * Lifecycle contract with the main process:
 *   mount   -> attachSession(id)  : reap any backlog produced before we existed
 *   resize  -> resizePty(id, ..)  : ConPTY is resized to match the real geometry
 *   input   -> writePty(id, data) : raw bytes, untouched (so / commands work)
 *   unmount -> detachSession(id)  : we stop consuming live output
 *
 * Multiple instances stay mounted simultaneously (hidden via CSS) so that switching
 * sessions is a pure display change — a running CLI is never restarted.
 */

import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { api, type ModelView } from '../api'
import type { SessionMeta } from '@shared/types'

export interface TerminalHandle {
  focus: () => void
  paste: () => void
  copySelection: () => boolean
  clear: () => void
  /**
   * True when the user has typed (or pasted) something into the native input line
   * that has not been submitted yet. Used to refuse injecting keyboard events such
   * as `/model` while a draft is present — the CLI would otherwise receive them
   * appended to the draft and could submit it.
   */
  hasDraft: () => boolean
  /** Internal: marks the injected command as the current (submitted) input. */
  releaseDraft: () => void
}

interface Props {
  session: SessionMeta
  active: boolean
  visible: boolean
  fontFamily: string
  fontSize: number
  theme: 'light' | 'dark'
  onReady: (id: string, handle: TerminalHandle) => void
  onExit: (id: string, code: number) => void
  onStatus: () => void
  onError: (id: string, text: string) => void
  onFocusRequest: (id: string) => void
}

function termTheme(mode: 'light' | 'dark'): Record<string, string> {
  const light = {
    background: '#ffffff',
    foreground: '#1f1f1e',
    cursor: '#c96442',
    selectionBackground: 'rgba(201,100,66,0.22)',
    black: '#1f1f1e',
    red: '#c0403a',
    green: '#3f8f5a',
    yellow: '#9a7726',
    blue: '#3b6ea5',
    magenta: '#8a56a0',
    cyan: '#2f7f86',
    white: '#d8d8d2',
    brightBlack: '#6a6a64',
    brightRed: '#d9594f',
    brightGreen: '#4faa6d',
    brightYellow: '#b98f31',
    brightBlue: '#4f86c0',
    brightMagenta: '#a06cba',
    brightCyan: '#3f9aa3',
    brightWhite: '#1f1f1e'
  }
  const dark = {
    background: '#1c1c1b',
    foreground: '#e6e6e0',
    cursor: '#d97757',
    selectionBackground: 'rgba(217,119,87,0.28)',
    black: '#2a2a28',
    red: '#d57067',
    green: '#5aa877',
    yellow: '#d3b05e',
    blue: '#6fa0c9',
    magenta: '#b48ad0',
    cyan: '#5fb3b3',
    white: '#c8c8c0',
    brightBlack: '#6a6a64',
    brightRed: '#e8897f',
    brightGreen: '#77c894',
    brightYellow: '#e6c877',
    brightBlue: '#8bb8dc',
    brightMagenta: '#c9a3e0',
    brightCyan: '#7fcbcb',
    brightWhite: '#f0f0ec'
  }
  return mode === 'dark' ? dark : light
}

export default function SessionTerminal({
  session,
  active,
  visible,
  fontFamily,
  fontSize,
  theme,
  onReady,
  onExit,
  onStatus,
  onError,
  onFocusRequest
}: Props): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const attachedRef = useRef(false)
  const draftRef = useRef(false)
  const lastSize = useRef<{ c: number; r: number }>({ c: 0, r: 0 })
  const [status, setStatus] = useState<'loading' | 'ok' | 'dead'>('loading')

  // ---- create terminal once per session id -------------------------------
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false

    const term = new Terminal({
      fontFamily,
      fontSize,
      lineHeight: 1.22,
      letterSpacing: 0,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 8000,
      allowProposedApi: true,
      convertEol: false,
      macOptionIsMeta: false,
      theme: termTheme(theme),
      // Let the terminal own its own input handling; we forward raw bytes.
      windowsPty: { backend: 'conpty' },
      windowOptions: {}
    })

    const fit = new FitAddon()
    term.loadAddon(fit)
    const uni = new Unicode11Addon()
    term.loadAddon(uni)
    term.loadAddon(new WebLinksAddon())
    try {
      term.unicode.activeVersion = '11'
    } catch {
      /* addon may not be ready on very first tick */
    }

    term.open(host)
    termRef.current = term
    fitRef.current = fit

    // Initial fit after layout settles, then hand the real size to ConPTY.
    const doFit = (): { c: number; r: number } => {
      try {
        fit.fit()
      } catch {
        /* host may be zero-sized during layout */
      }
      return { c: term.cols, r: term.rows }
    }

    // ---- input: raw bytes straight to the native CLI ----------------------
    // Track whether the native input line currently holds an unsubmitted draft.
    // This is a conservative *content* signal (raw bytes the user produced), never
    // an idle-timing guess, and it errs towards "there is a draft" so the model
    // button never injects keys into a user's half-written prompt.
    const inputDisposable = term.onData((data) => {
      const submits = data.includes('\r') || data.includes('\n')
      const interrupts = data.includes('\u0003') || data.includes('\u0015')
      if (submits || interrupts) {
        draftRef.current = false
      } else if (/[^\u0000-\u001f\u007f]/.test(data)) {
        // Any printable character (including pasted text) counts as a draft.
        draftRef.current = true
      }
      void api.writePty(session.id, data)
    })

    // ---- native keys: copy / paste / font zoom ----------------------------
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true
      const mod = ev.ctrlKey || ev.metaKey
      const hasSel = term.hasSelection()

      // Ctrl+C: copy when something is selected, otherwise let it through as SIGINT.
      if (mod && !ev.shiftKey && ev.key.toLowerCase() === 'c' && hasSel) {
        const sel = term.getSelection()
        if (sel) void navigator.clipboard.writeText(sel)
        return false
      }
      // Ctrl+V / Ctrl+Shift+V: paste as a single raw chunk (bracketed paste aware).
      if (mod && ev.key.toLowerCase() === 'v') {
        void (async () => {
          try {
            const text = await navigator.clipboard.readText()
            if (text) term.paste(text)
          } catch {
            /* clipboard permission can be denied; user can use right-click */
          }
        })()
        return false
      }
      // Ctrl+= / Ctrl+- / Ctrl+0: xterm font zoom (does not touch the CLI).
      if (mod && (ev.key === '=' || ev.key === '+')) {
        term.options.fontSize = Math.min(28, (term.options.fontSize || fontSize) + 1)
        requestAnimationFrame(() => {
          const s = doFit()
          void api.resizePty(session.id, s.c, s.r)
        })
        return false
      }
      if (mod && ev.key === '-') {
        term.options.fontSize = Math.max(10, (term.options.fontSize || fontSize) - 1)
        requestAnimationFrame(() => {
          const s = doFit()
          void api.resizePty(session.id, s.c, s.r)
        })
        return false
      }
      if (mod && ev.key === '0') {
        term.options.fontSize = fontSize
        requestAnimationFrame(() => {
          const s = doFit()
          void api.resizePty(session.id, s.c, s.r)
        })
        return false
      }
      return true
    })

    // ---- attach: reap backlog, then go live ------------------------------
    void (async () => {
      const size = doFit()
      try {
        // Make the PTY live (spawn or resume) at the true geometry first.
        const ens = await api.ensureSession(session.id, size.c, size.r)
        if (disposed) return
        if (!ens.ok) {
          setStatus('dead')
          onError(session.id, ens.error)
          return
        }
        const at = await api.attachSession(session.id)
        if (disposed) return
        if (!at.ok) {
          setStatus('dead')
          onError(session.id, at.error)
          return
        }
        attachedRef.current = true
        setStatus(at.data.status === 'error' ? 'dead' : 'ok')
        if (at.data.backlog) {
          if (at.data.trimmed) {
            term.write('\x1b[2m…（更早的输出已因超长被截断）\x1b[0m\r\n')
          }
          term.write(at.data.backlog)
        }
        lastSize.current = { c: size.c, r: size.r }
        onStatus()
      } catch (e) {
        setStatus('dead')
        onError(session.id, (e as Error).message)
      }
    })()

    const offData = api.onPtyData((p) => {
      if (p.id === session.id) term.write(p.data)
    })
    const offExit = api.onPtyExit((p) => {
      if (p.id !== session.id) return
      setStatus('dead')
      onExit(session.id, p.exitCode)
    })

    // ---- resize plumbing ---------------------------------------------------
    let raf = 0
    const ro = new ResizeObserver(() => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const s = doFit()
        if (s.c === lastSize.current.c && s.r === lastSize.current.r) return
        lastSize.current = s
        void api.resizePty(session.id, s.c, s.r)
      })
    })
    ro.observe(host)

    const handle: TerminalHandle = {
      focus: () => term.focus(),
      paste: () => {
        void (async () => {
          try {
            const text = await navigator.clipboard.readText()
            if (text) term.paste(text)
          } catch {
            /* ignore */
          }
        })()
      },
      copySelection: () => {
        const sel = term.getSelection()
        if (!sel) return false
        void navigator.clipboard.writeText(sel)
        return true
      },
      clear: () => term.clear(),
      hasDraft: () => draftRef.current,
      releaseDraft: () => {
        draftRef.current = false
      }
    }
    onReady(session.id, handle)

    return () => {
      disposed = true
      if (raf) cancelAnimationFrame(raf)
      ro.disconnect()
      offData()
      offExit()
      inputDisposable.dispose()
      if (attachedRef.current) void api.detachSession(session.id)
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
    // Intentionally keyed on session.id only: the terminal belongs to the session,
    // not to theme/font preferences (those are applied by a separate effect).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id])

  // ---- react to preference changes without rebuilding the terminal --------
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.options.fontFamily = fontFamily
    term.options.fontSize = fontSize
    term.options.theme = termTheme(theme)
    const id = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit()
      } catch {
        /* ignore */
      }
      if (termRef.current) {
        void api.resizePty(session.id, termRef.current.cols, termRef.current.rows)
      }
    })
    return () => cancelAnimationFrame(id)
  }, [fontFamily, fontSize, theme, session.id])

  // ---- focus follows the active tab --------------------------------------
  useEffect(() => {
    if (active && visible) {
      const id = requestAnimationFrame(() => termRef.current?.focus())
      return () => cancelAnimationFrame(id)
    }
  }, [active, visible])

  return (
    <div
      className={'term-layer' + (visible ? '' : ' hidden')}
      onMouseDown={() => {
        if (!active) onFocusRequest(session.id)
      }}
    >
      <div className="term-host" ref={hostRef} />
      {status === 'dead' && (
        <div className="error-banner fade-in">
          <span className="dot" style={{ background: 'var(--danger)' }} />
          <span>该会话的进程已结束。输入任意内容或点击下方按钮可继续该会话（原生 --resume）。</span>
        </div>
      )}
    </div>
  )
}
