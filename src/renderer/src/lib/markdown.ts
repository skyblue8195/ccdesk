/**
 * Markdown → safe AST (PLAN_02 §2.2).
 *
 * Why a hand-written parser instead of `marked` + `dompurify`:
 *
 *  - the plan allows either, but this file's output is a **React element tree**, never
 *    an HTML string. There is no `dangerouslySetInnerHTML` anywhere in the app, so
 *    there is no sanitizer to get wrong and no injection surface at all — model text,
 *    file contents and tool output are all rendered as text by construction.
 *  - it keeps the renderer dependency-free (no new packages to audit or ship), which
 *    matters for an app that runs with `sandbox: true` next to a real credential store.
 *
 * Supported: fenced/inline code, ATX headings, ordered/unordered lists with tasks,
 * block quotes, horizontal rules, GFM tables, links, autolinks, bold/italic/strike.
 * Anything it does not understand stays literal text (never markup).
 */

export interface MdText {
  t: 'text'
  v: string
}
export interface MdCode {
  t: 'code'
  v: string
}
export interface MdStrong {
  t: 'strong'
  v: MdInline[]
}
export interface MdEm {
  t: 'em'
  v: MdInline[]
}
export interface MdDel {
  t: 'del'
  v: MdInline[]
}
export interface MdLink {
  t: 'link'
  href: string
  v: MdInline[]
}

export type MdInline = MdText | MdCode | MdStrong | MdEm | MdDel | MdLink

export interface MdListItem {
  v: MdInline[]
  /** Task-list state, when the item started with `[ ]` / `[x]`. */
  checked?: boolean
}

/** A table cell is a list of inline nodes, so a row is `MdInline[][]`. */
export type MdCell = MdInline[]

export type MdBlock =
  | { t: 'p'; v: MdInline[] }
  | { t: 'h'; level: number; v: MdInline[] }
  | { t: 'code'; lang: string; v: string; closed: boolean }
  | { t: 'list'; ordered: boolean; start: number; items: MdListItem[] }
  | { t: 'quote'; v: MdInline[] }
  | { t: 'hr' }
  | { t: 'table'; align: Array<'l' | 'c' | 'r' | null>; head: MdCell[]; rows: MdCell[][] }

const FENCE_RE = /^\s{0,3}(```|~~~)\s*([^`~]*)$/
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*$/
const HR_RE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/
const QUOTE_RE = /^\s{0,3}>\s?(.*)$/
const ULIST_RE = /^(\s*)([-*+])[ \t]+(.*)$/
const OLIST_RE = /^(\s*)(\d{1,9})[.)][ \t]+(.*)$/
const TABLE_SEP_RE = /^\s{0,3}\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/

/** Split a table row into cells, honouring escaped pipes. */
function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|'
      i++
      continue
    }
    if (c === '|') {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += c
  }
  cells.push(cur.trim())
  return cells
}

function alignments(sep: string): Array<'l' | 'c' | 'r' | null> {
  return splitRow(sep).map((c) => {
    const left = c.startsWith(':')
    const right = c.endsWith(':')
    if (left && right) return 'c'
    if (right) return 'r'
    if (left) return 'l'
    return null
  })
}

/** Parse block structure. Never throws; malformed input degrades to paragraphs. */
export function parseMarkdown(src: string): MdBlock[] {
  const text = src.replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  const blocks: MdBlock[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // ---- fenced code -------------------------------------------------
    const fence = FENCE_RE.exec(line)
    if (fence) {
      const marker = fence[1]
      const info = fence[2].trim()
      const lang = (info.split(/\s+/)[0] || '').toLowerCase()
      const body: string[] = []
      i++
      let closed = false
      while (i < lines.length) {
        if (lines[i].trimEnd().startsWith(marker)) {
          closed = true
          i++
          break
        }
        body.push(lines[i])
        i++
      }
      blocks.push({ t: 'code', lang, v: body.join('\n'), closed })
      continue
    }

    // ---- blank -------------------------------------------------------
    if (line.trim() === '') {
      i++
      continue
    }

    // ---- heading -----------------------------------------------------
    const heading = HEADING_RE.exec(line)
    if (heading) {
      blocks.push({ t: 'h', level: heading[1].length, v: parseInline(heading[2]) })
      i++
      continue
    }

    // ---- horizontal rule ---------------------------------------------
    if (HR_RE.test(line)) {
      blocks.push({ t: 'hr' })
      i++
      continue
    }

    // ---- table -------------------------------------------------------
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const align = alignments(lines[i + 1])
      const head = splitRow(line).map((c) => parseInline(c))
      const rows: MdCell[][] = []
      i += 2
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitRow(lines[i]).map((c) => parseInline(c)))
        i++
      }
      blocks.push({ t: 'table', align, head, rows })
      continue
    }

    // ---- block quote -------------------------------------------------
    const quote = QUOTE_RE.exec(line)
    if (quote) {
      const body: string[] = [quote[1]]
      i++
      while (i < lines.length) {
        const q = QUOTE_RE.exec(lines[i])
        if (!q) break
        body.push(q[1])
        i++
      }
      blocks.push({ t: 'quote', v: parseInline(body.join('\n')) })
      continue
    }

    // ---- lists -------------------------------------------------------
    const ul = ULIST_RE.exec(line)
    const ol = OLIST_RE.exec(line)
    if (ul || ol) {
      const ordered = !!ol
      const start = ol ? Number(ol[2]) : 1
      const items: MdListItem[] = []
      while (i < lines.length) {
        const m = ordered ? OLIST_RE.exec(lines[i]) : ULIST_RE.exec(lines[i])
        if (m) {
          let body = m[3]
          let checked: boolean | undefined
          const task = /^\[([ xX])\]\s+(.*)$/.exec(body)
          if (task) {
            checked = task[1].toLowerCase() === 'x'
            body = task[2]
          }
          i++
          // Continuation lines: indented, not a new list item, not blank-then-text.
          while (i < lines.length) {
            const cont = lines[i]
            if (cont.trim() === '') break
            if (ULIST_RE.test(cont) || OLIST_RE.test(cont)) break
            if (HEADING_RE.test(cont) || FENCE_RE.test(cont)) break
            if (!/^\s{2,}/.test(cont)) break
            body += '\n' + cont.trim()
            i++
          }
          items.push({ v: parseInline(body), ...(checked === undefined ? {} : { checked }) })
          continue
        }
        // A blank line inside a list is fine as long as an item follows.
        if (lines[i].trim() === '' && i + 1 < lines.length) {
          const nextU = ULIST_RE.test(lines[i + 1])
          const nextO = OLIST_RE.test(lines[i + 1])
          if (ordered ? nextO : nextU) {
            i++
            continue
          }
        }
        break
      }
      if (items.length > 0) {
        blocks.push({ t: 'list', ordered, start, items })
        continue
      }
    }

    // ---- paragraph ---------------------------------------------------
    const para: string[] = [line]
    i++
    while (i < lines.length && lines[i].trim() !== '') {
      const l = lines[i]
      if (
        FENCE_RE.test(l) ||
        HEADING_RE.test(l) ||
        HR_RE.test(l) ||
        QUOTE_RE.test(l) ||
        ULIST_RE.test(l) ||
        OLIST_RE.test(l) ||
        (l.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
      ) {
        break
      }
      para.push(l)
      i++
    }
    blocks.push({ t: 'p', v: parseInline(para.join('\n')) })
  }

  return blocks
}

/** Split `text` into inline nodes. Unknown syntax is preserved verbatim. */
export function parseInline(text: string): MdInline[] {
  const out: MdInline[] = []
  let buf = ''
  let i = 0

  const flush = (): void => {
    if (buf) {
      out.push({ t: 'text', v: buf })
      buf = ''
    }
  }

  while (i < text.length) {
    const c = text[i]

    // ---- inline code (backtick runs) ---------------------------------
    if (c === '`') {
      let run = 1
      while (text[i + run] === '`') run++
      const close = text.indexOf('`'.repeat(run), i + run)
      if (close > 0) {
        flush()
        out.push({ t: 'code', v: text.slice(i + run, close).replace(/\n/g, ' ') })
        i = close + run
        continue
      }
      buf += '`'.repeat(run)
      i += run
      continue
    }

    // ---- links [text](href) ------------------------------------------
    if (c === '[') {
      const close = matchBracket(text, i)
      if (close > 0 && text[close + 1] === '(') {
        const paren = matchParen(text, close + 1)
        if (paren > 0) {
          const label = text.slice(i + 1, close)
          const href = text.slice(close + 2, paren).trim()
          const safe = safeHref(href)
          flush()
          if (safe) out.push({ t: 'link', href: safe, v: parseInline(label) })
          else out.push(...parseInline(label)) // unsafe scheme: keep the label as text
          i = paren + 1
          continue
        }
      }
      buf += c
      i++
      continue
    }

    // ---- autolink <https://…> ----------------------------------------
    if (c === '<') {
      const close = text.indexOf('>', i + 1)
      if (close > 0 && close - i < 2048) {
        const inner = text.slice(i + 1, close)
        const safe = safeHref(inner)
        if (safe) {
          flush()
          out.push({ t: 'link', href: safe, v: [{ t: 'text', v: inner }] })
          i = close + 1
          continue
        }
      }
      // Not a URL: falls through as literal text (React escapes it for us).
      buf += c
      i++
      continue
    }

    // ---- emphasis ----------------------------------------------------
    const pair = text.slice(i, i + 2)
    if (pair === '**' || pair === '__') {
      const close = text.indexOf(pair, i + 2)
      if (close > i + 2) {
        flush()
        out.push({ t: 'strong', v: parseInline(text.slice(i + 2, close)) })
        i = close + 2
        continue
      }
    }
    if (pair === '~~') {
      const close = text.indexOf('~~', i + 2)
      if (close > i + 2) {
        flush()
        out.push({ t: 'del', v: parseInline(text.slice(i + 2, close)) })
        i = close + 2
        continue
      }
    }
    if (c === '*' || c === '_') {
      // A single marker only opens emphasis when it is not surrounded by spaces.
      const next = text[i + 1]
      if (next && next !== ' ' && next !== c) {
        const close = text.indexOf(c, i + 1)
        if (close > i + 1 && text[close - 1] !== ' ') {
          flush()
          out.push({ t: 'em', v: parseInline(text.slice(i + 1, close)) })
          i = close + 1
          continue
        }
      }
    }

    buf += c
    i++
  }

  flush()
  return out
}

function matchBracket(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '[') depth++
    else if (text[i] === ']') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function matchParen(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/**
 * Only http(s) links become links. Everything else (`javascript:`, `data:`,
 * `file:` …) is returned as null and rendered as plain text.
 */
function safeHref(raw: string): string | null {
  const href = raw.trim()
  if (!/^https?:\/\/[^\s]+$/i.test(href)) return null
  if (href.length > 2048) return null
  return href
}
