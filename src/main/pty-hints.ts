/**
 * PTY interaction hints (PLAN_02 §2.2 `ApprovalBanner`).
 *
 * The CLI's interactive prompts (permission approvals, `/model` selectors, the
 * folder-trust question) are drawn as a TUI on the alternate screen. ClaudeDesk never
 * intercepts or answers them — the terminal stays the authority. This module only
 * reads the last few lines of sanitized output so the chat surface can *offer* to
 * switch the user to the terminal, or to send a single key they asked for.
 *
 * Honesty rules:
 *  - the hint is a guess about what the screen looks like, and is labelled as such,
 *  - it is computed from a small tail window (last lines), so stray words deep in
 *    tool output cannot trigger it,
 *  - nothing here writes to a PTY; the banner's buttons are explicit user actions.
 */

import type { InteractionHint, InteractionKind } from '../shared/types'

/** How many trailing lines of output we consider. */
const TAIL_LINES = 14
/** How many trailing characters we consider for the phrase-level patterns. */
const TAIL_CHARS = 2400
/**
 * The end of the stream, where "a prompt is on screen right now" is decided.
 *
 * Kept short on purpose: a prompt occupies the bottom of the screen, so a phrase found
 * this close to the end is on screen, while the same phrase anywhere in the last 2400
 * characters could just as well be the user's own message being echoed, or tool output.
 */
const RECENT_CHARS = 600

const ANSI_OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g
const ANSI_CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g
const ANSI_OTHER = /\u001b[@-Z\\-_]/g

/**
 * Turn a raw TUI byte stream into something line/phrase matching can work on.
 *
 * The CLI does NOT write plain text with spaces: on this build a screen line comes out
 * as e.g. `ESC[3;2HTrust ESC[1C this ESC[1C repository?` — spaces are cursor-forward
 * sequences, and rows are set by absolute cursor moves rather than newlines. Stripping
 * escapes naively therefore produces `Trustthisrepository?` and every phrase pattern
 * misses (measured against a real folder-trust screen).
 *
 * So this keeps the *structure*: relative forward moves become spaces, row moves become
 * line breaks, and everything else (colours, OSC titles, private modes) is dropped.
 */
export function stripAnsi(s: string): string {
  return (
    s
      .replace(ANSI_OSC, '')
      // Cursor forward `ESC[nC` / `ESC[C`: restore the spaces it stood for.
      .replace(/\u001b\[(\d*)C/g, (_m, n: string) => ' '.repeat(Math.min(200, Math.max(1, Number(n) || 1))))
      // Absolute cursor moves `ESC[r;cH` / `ESC[H`: a new screen row → a new line.
      .replace(/\u001b\[\d*(?:;\d*)?H/g, '\n')
      // Relative vertical moves and line erases.
      .replace(/\u001b\[\d*[AB]/g, '\n')
      .replace(/\u001b\[\d*K/g, '')
      // Everything else (SGR colours, private modes, …).
      .replace(ANSI_CSI, '')
      .replace(ANSI_OTHER, '')
      .replace(/\u001b[()][0-9A-Za-z]/g, '')
      .replace(/\r/g, '')
  )
}

/** Plain text of the last `n` lines of a rolling output buffer. */
export function tailPlain(buf: string, n = TAIL_LINES): string[] {
  const lines = stripAnsi(buf).split('\n')
  // Drop trailing blank lines, then take the last n.
  let end = lines.length
  while (end > 0 && lines[end - 1].trim() === '') end--
  const start = Math.max(0, end - n)
  return lines.slice(start, end)
}

/**
 * Option labels of a TUI menu, e.g. `1. Yes`, `2. No, and tell Claude…`.
 *
 * NOTE: the CLI draws its menus with cursor positioning, so the options are NOT
 * reliably newline-separated in the raw stream. This scans the trailing window instead
 * of anchoring on line starts — the labels are only ever used for display.
 */
function readOptions(window: string): string[] {
  const out: string[] = []
  const re = /(?:^|[\s│|])([1-9])\.\s+([^\n]{1,80}?)(?=\s{2,}|[\n│|]|$)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(window)) !== null) {
    const label = m[2].trim()
    if (!label) continue
    const entry = `${m[1]}. ${label}`
    if (!out.includes(entry)) out.push(entry)
    if (out.length >= 4) break
  }
  return out
}

export interface DetectInput {
  /** Rolling tail of PTY output (raw is fine; it is stripped here). */
  tail: string
  /** True while output is actively flowing. */
  busy: boolean
}

/**
 * Classify what the CLI appears to be waiting for.
 *
 * Two layers, because a TUI is not a line-oriented stream:
 *  - **phrase patterns** run over the trailing characters (cursor moves mean the
 *    question is often not newline-delimited),
 *  - **menu patterns** additionally require the marker to sit at the very end of the
 *    stream and the PTY to be quiet, so a selector mentioned in old output cannot
 *    raise a banner.
 *
 * They are deliberately narrow: a false banner is worse than a missed one, since the
 * terminal remains the real surface either way.
 */
export function detectInteraction({ tail, busy }: DetectInput): InteractionHint['kind'] {
  const stripped = stripAnsi(tail)
  if (stripped.trim().length === 0) return 'none'
  const window = stripped.slice(-TAIL_CHARS)
  const recent = stripped.slice(-RECENT_CHARS)
  const lines = tailPlain(tail)
  const joined = lines.join('\n')
  const options = readOptions(window)

  // Folder trust: a security question, so it is checked FIRST (the banner treats it
  // differently: no one-click "y"). Matched on the RECENT window only — the option
  // label "I trust this repository" is specific enough that a mere question about
  // trust in older output (e.g. the user's own message being echoed) cannot raise it.
  if (
    /do you trust (?:the files in )?this (?:folder|repository|directory)|i trust this (?:folder|repository|directory)/i.test(
      recent
    )
  ) {
    return 'trust'
  }

  const askish =
    /do you want to (?:proceed|allow|make this|run this)|allow this (?:tool|command|edit)|would you like to/i
  if (askish.test(joined) && options.length >= 2) return 'approval'
  if (askish.test(recent) && /(?:\D|^)1\.\s*yes\b/i.test(recent)) return 'approval'
  if (askish.test(recent) && options.length >= 2) return 'approval'

  const menuish = /esc to cancel|enter to confirm|↑\/↓ to select|enter to select|use arrow keys/i
  if (menuish.test(recent) && options.length >= 2) return 'menu'
  // A selector line on screen while the PTY is quiet: something is waiting for a key.
  if (menuish.test(recent) && !busy) return 'menu'

  return 'none'
}

/** Build the full hint payload for one session. */
export function interactionHint(
  sessionId: string,
  rawTail: string,
  busy: boolean
): InteractionHint {
  const kind: InteractionKind = detectInteraction({ tail: rawTail, busy })
  const stripped = stripAnsi(rawTail)
  const window = stripped.slice(-TAIL_CHARS)
  const options = kind === 'none' ? [] : readOptions(window)
  // The excerpt is for the banner's own text; it is short and contains no escapes.
  const lines = tailPlain(rawTail)
  const excerpt = (lines.length > 0 ? lines.slice(-3).join('\n') : window.slice(-200)).slice(-320)
  return { sessionId, kind, busy, excerpt, options }
}
