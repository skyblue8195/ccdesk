/**
 * Composer payload construction (PLAN_02 §2.3) — pure functions, no DOM, no React.
 *
 * Kept separate from the Composer component so the exact bytes can be unit-verified
 * offline (`scripts/chat-accept.mjs` bundles this module and asserts on the payload):
 * what the Composer writes must be byte-identical to typing the same text into the
 * native terminal and pressing Enter.
 */

/** Above this length a single-line message is sent as a paste block too. */
export const PASTE_ALWAYS_ABOVE = 400

/**
 * The exact payload for one submitted message.
 *
 *  - plain short message → the text itself followed by CR (`\r`), exactly as Enter
 *    produces in the terminal,
 *  - multi-line (or very long) → ONE bracketed paste (`ESC[200~ … ESC[201~`) followed
 *    by CR, which is what a real paste into the CLI produces. The CLI therefore sees a
 *    single block instead of executing each line as it arrives.
 */
export function buildPromptPayload(text: string): string {
  const body = text.replace(/\r\n/g, '\n')
  const needsPaste = body.includes('\n') || body.length > PASTE_ALWAYS_ABOVE
  return needsPaste ? `\u001b[200~${body}\u001b[201~\r` : body + '\r'
}

/**
 * Quote a path for insertion into the prompt when it contains characters that would
 * otherwise break the CLI's own path parsing. Slashes are normalised to `/`, which
 * Windows accepts everywhere and which does not fight the terminal's escaping.
 */
export function quoteInsertPath(p: string): string {
  const slashed = p.replace(/\\/g, '/')
  return /[\s"'`()&|<>$;]/.test(slashed) ? `"${slashed.replace(/"/g, '\\"')}"` : slashed
}

/** `file://` URI-list entries → native paths. Used only as a drop fallback. */
export function uriListToPaths(raw: string): string[] {
  const out: string[] = []
  for (const line of raw.split('\n')) {
    const l = line.trim()
    if (!l.toLowerCase().startsWith('file://')) continue
    let p = l.replace(/^file:\/\/\//i, '')
    try {
      p = decodeURIComponent(p)
    } catch {
      /* keep the raw form */
    }
    if (/^[a-zA-Z]:/.test(p)) p = p.replace(/\//g, '\\')
    out.push(p)
  }
  return out
}

/** The `/`-token being typed, or null when the message is not a lone slash command. */
export function slashToken(value: string): string | null {
  const m = /^\/([^\s/]*)$/.exec(value)
  return m ? m[1] : null
}

/** The `@`-token ending at the caret, or null when the caret is not in one. */
export function atToken(before: string): string | null {
  const m = /(^|[\s(（\[,'"“])@([^\s@]*)$/.exec(before)
  return m ? m[2] : null
}
