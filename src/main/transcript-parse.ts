/**
 * Transcript row parser (PLAN_02 §2.1) — pure, no I/O.
 *
 * Turns the CLI's own JSONL rows into the timeline events the renderer draws. It is
 * a strict projection of what is on disk:
 *
 *   - nothing is invented. A field the row does not carry stays absent, and a tool
 *     with no result yet simply has `status: 'running'`,
 *   - usage is counted once per API message id (every content block of one response
 *     repeats the same `usage` object, so summing per row would multiply it),
 *   - every text body is capped (see `shared/ipc.ts`), with `truncated` set so the UI
 *     can say "已截断" instead of pretending it has the whole thing,
 *   - sub-agent (sidechain) rows are skipped: they belong to a nested conversation.
 *
 * The measured row shapes this parser relies on (verified against real transcripts on
 * this machine, ~15k rows) are noted inline so a future CLI change is easy to spot.
 */

import {
  CHAT_DETAIL_MAX,
  CHAT_DIFF_HUNKS_MAX,
  CHAT_DIFF_LINES_MAX,
  CHAT_EVENTS_MAX,
  CHAT_RESULT_MAX,
  CHAT_TEXT_MAX,
  CHAT_THINKING_MAX,
  CHAT_TODO_MAX,
  CHAT_TODO_TEXT_MAX
} from '../shared/ipc'
import type {
  ChatDiff,
  ChatDiffHunk,
  ChatDiffLine,
  ChatEvent,
  ChatTodo,
  TokenUsage
} from '../shared/types'

export function emptyUsage(): TokenUsage {
  return {
    last: null,
    totals: { input: 0, output: 0, cacheRead: 0, cacheCreate: 0, turns: 0 }
  }
}

/** Mutable parse state for one session's transcript. */
export interface ParseState {
  seq: number
  /** Counter for rows that carry no uuid — keeps their generated ids unique. */
  fallback: number
  events: ChatEvent[]
  /** id -> index in `events`. Rebuilt whenever the front of the list is trimmed. */
  byId: Map<string, number>
  usage: TokenUsage
  /** API message ids whose usage has already been counted. */
  countedMessages: Set<string>
  /** True once the in-memory cap dropped older events. */
  trimmed: boolean
}

export function createParseState(): ParseState {
  return {
    seq: 1,
    fallback: 1,
    events: [],
    byId: new Map(),
    usage: emptyUsage(),
    countedMessages: new Set(),
    trimmed: false
  }
}

/** Drop everything we hold — used when the transcript file is replaced/truncated. */
export function resetParseState(st: ParseState): void {
  st.events = []
  st.byId = new Map()
  st.countedMessages = new Set()
  st.trimmed = false
  // Usage is reset together with the dedup set: the file we are about to re-read in
  // full is a NEW file, and re-counting rows whose ids we just forgot would inflate
  // the running totals. (Clearing one without the other was a real double-count bug.)
  st.usage = emptyUsage()
  // `seq` deliberately keeps counting: ids stay unique across a reset.
}

// ---------------------------------------------------------------- utilities

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function clip(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: text.slice(0, max), truncated: true }
}

function oneLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim()
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat
}

/** Forward-slash a Windows path for display and for safe insertion as text. */
export function toSlashes(p: string): string {
  return p.replace(/\\/g, '/')
}

// ------------------------------------------------------------ diff building

interface RawHunk {
  oldStart?: unknown
  oldLines?: unknown
  newStart?: unknown
  newLines?: unknown
  lines?: unknown
}

/**
 * Build a diff from the CLI's own `structuredPatch` (the authoritative form: it is
 * exactly what the CLI applied to the file).
 */
export function diffFromStructuredPatch(
  patch: unknown,
  path: string
): ChatDiff | null {
  if (!Array.isArray(patch) || patch.length === 0) return null
  const hunks: ChatDiffHunk[] = []
  let added = 0
  let removed = 0
  let truncated = false

  // Counts are taken over the WHOLE patch (the `+N/−M` header must not understate an
  // edit just because only the first few hunks fit on screen); only the rendering is
  // capped, and that is what `truncated` reports.
  for (const raw of patch as RawHunk[]) {
    const h = asRecord(raw)
    if (!h) continue
    const rawLines = Array.isArray(h.lines) ? h.lines : []
    const lines: ChatDiffLine[] = []
    for (const l of rawLines) {
      const s = typeof l === 'string' ? l : ''
      // A leading `\` marks "no newline at end of file" — kept as context noise-free.
      const kind: ChatDiffLine['kind'] = s.startsWith('+') ? 'add' : s.startsWith('-') ? 'del' : 'ctx'
      if (kind === 'add') added++
      else if (kind === 'del') removed++
      lines.push({ kind, text: kind === 'ctx' ? s.replace(/^\\/, '') : s.slice(1) })
    }
    if (hunks.length >= CHAT_DIFF_HUNKS_MAX) {
      truncated = true
      continue
    }
    if (lines.length > CHAT_DIFF_LINES_MAX) {
      lines.length = CHAT_DIFF_LINES_MAX
      truncated = true
    }
    hunks.push({
      header:
        `@@ -${num(h.oldStart)},${num(h.oldLines)}` +
        ` +${num(h.newStart)},${num(h.newLines)} @@`,
      lines
    })
  }
  if (hunks.length === 0) return null
  return { path: toSlashes(path), added, removed, hunks, truncated }
}

/** A Write creates the whole file, so every line is an addition. */
export function diffForWrite(path: string, content: string): ChatDiff | null {
  if (!content) return null
  const all = content.replace(/\r\n/g, '\n').split('\n')
  // `split` yields a trailing empty element for a file that ends with a newline; that
  // is not an added line, so it must not be counted as one.
  if (all.length > 0 && all[all.length - 1] === '') all.pop()
  const lines = all.slice(0, CHAT_DIFF_LINES_MAX).map((text) => ({ kind: 'add' as const, text }))
  return {
    path: toSlashes(path),
    added: all.length,
    removed: 0,
    hunks: [{ header: `@@ -0,0 +1,${all.length} @@`, lines }],
    truncated: all.length > CHAT_DIFF_LINES_MAX
  }
}

const DIFF_MAX_LINES = 600
const DIFF_MAX_CELLS = 250_000

/**
 * Line diff used only when the CLI recorded no structured patch (e.g. an Edit row
 * whose result has not landed yet). Classic LCS; guarded so a huge file can never
 * stall the main process — over the guard we degrade to "all removed / all added"
 * and flag the result as truncated.
 */
export function lineDiff(
  oldText: string,
  newText: string,
  path: string
): ChatDiff | null {
  if (!oldText && !newText) return null
  const a = oldText.replace(/\r\n/g, '\n').split('\n')
  const b = newText.replace(/\r\n/g, '\n').split('\n')
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES || a.length * b.length > DIFF_MAX_CELLS) {
    const lines: ChatDiffLine[] = [
      ...a.map((text) => ({ kind: 'del' as const, text })),
      ...b.map((text) => ({ kind: 'add' as const, text }))
    ].slice(0, CHAT_DIFF_LINES_MAX)
    return {
      path: toSlashes(path),
      added: b.length,
      removed: a.length,
      hunks: [{ header: `@@ -1,${a.length} +1,${b.length} @@`, lines }],
      truncated: true
    }
  }

  // LCS length table (rolling rows are enough for the length; we need the walk-back
  // too, so keep the full table — guarded above).
  const table: Uint32Array[] = []
  for (let i = 0; i <= a.length; i++) table.push(new Uint32Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] =
        a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }

  type Op = { kind: ChatDiffLine['kind']; text: string }
  const ops: Op[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: 'ctx', text: a[i] })
      i++
      j++
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      ops.push({ kind: 'del', text: a[i] })
      i++
    } else {
      ops.push({ kind: 'add', text: b[j] })
      j++
    }
  }
  while (i < a.length) ops.push({ kind: 'del', text: a[i++] })
  while (j < b.length) ops.push({ kind: 'add', text: b[j++] })

  let added = 0
  let removed = 0
  for (const op of ops) {
    if (op.kind === 'add') added++
    else if (op.kind === 'del') removed++
  }

  // Line numbers, so each hunk header states the real file positions.
  const oldAt: number[] = new Array(ops.length + 1)
  const newAt: number[] = new Array(ops.length + 1)
  oldAt[0] = 0
  newAt[0] = 0
  for (let k = 0; k < ops.length; k++) {
    oldAt[k + 1] = oldAt[k] + (ops[k].kind === 'add' ? 0 : 1)
    newAt[k + 1] = newAt[k] + (ops[k].kind === 'del' ? 0 : 1)
  }

  // Group into hunks with 3 lines of context.
  const CONTEXT = 3
  const hunks: ChatDiffHunk[] = []
  let idx = 0
  let truncated = false
  while (idx < ops.length) {
    // Find the next change.
    while (idx < ops.length && ops[idx].kind === 'ctx') idx++
    if (idx >= ops.length) break
    const start = Math.max(0, idx - CONTEXT)
    let end = idx
    let lastChange = idx
    // Extend while changes are close enough to stay in one hunk.
    while (end < ops.length) {
      if (ops[end].kind !== 'ctx') {
        lastChange = end
        end++
        continue
      }
      let gap = 0
      let k = end
      while (k < ops.length && ops[k].kind === 'ctx') {
        gap++
        k++
      }
      if (k >= ops.length || gap > CONTEXT * 2) {
        end = Math.min(ops.length, lastChange + 1 + CONTEXT)
        break
      }
      end = k
    }
    const slice = ops.slice(start, end)
    if (hunks.length >= CHAT_DIFF_HUNKS_MAX) {
      truncated = true
      break
    }
    const lines = slice.slice(0, CHAT_DIFF_LINES_MAX)
    if (lines.length < slice.length) truncated = true
    hunks.push({
      header:
        `@@ -${oldAt[start] + 1},${oldAt[end] - oldAt[start]}` +
        ` +${newAt[start] + 1},${newAt[end] - newAt[start]} @@`,
      lines
    })
    idx = end
  }

  if (hunks.length === 0) return null
  return { path: toSlashes(path), added, removed, hunks, truncated }
}

// --------------------------------------------------------- tool arg summary

const TOOL_ARG_KEYS = [
  'command',
  'file_path',
  'path',
  'pattern',
  'url',
  'query',
  'description',
  'skill',
  'task_id',
  'prompt',
  'subagent_type',
  'model'
]

/** One-line, human-readable argument summary for a tool call. */
export function summarizeToolInput(name: string, input: unknown): string {
  const o = asRecord(input)
  if (!o) return ''
  const command = str(o.command)
  if (command) return oneLine(command, 190)
  const file = str(o.file_path) || str(o.path)
  if (file) {
    const pattern = str(o.pattern)
    const extra = pattern ? ` · ${oneLine(pattern, 60)}` : ''
    return oneLine(toSlashes(file), 150) + extra
  }
  const pattern = str(o.pattern)
  if (pattern) return oneLine(pattern, 150)
  const url = str(o.url)
  if (url) return oneLine(url, 150)
  const query = str(o.query)
  if (query) return oneLine(query, 150)
  const desc = str(o.description)
  if (desc) return oneLine(desc, 150)
  // Anything else: first known scalar field, else a compact key list (never a dump).
  for (const k of TOOL_ARG_KEYS) {
    const v = o[k]
    if (typeof v === 'string' && v) return oneLine(v, 150)
  }
  const keys = Object.keys(o)
  return keys.length > 0 ? `${name}(${keys.slice(0, 4).join(', ')})` : ''
}

/** Bounded, readable argument detail for the expanded card. */
export function toolDetail(name: string, input: unknown): string {
  const o = asRecord(input)
  if (!o) return ''
  const command = str(o.command)
  if (command) return clip(command, CHAT_DETAIL_MAX).text
  const written = str(o.content)
  if (name === 'Write' && written) return clip(written, CHAT_DETAIL_MAX).text
  if (name === 'Edit') return '' // the diff carries everything worth showing
  if (name === 'Read' || name === 'Glob' || name === 'Grep') {
    const parts: string[] = []
    for (const k of ['file_path', 'path', 'pattern', 'glob', 'output_mode', 'offset', 'limit']) {
      const v = o[k]
      if (typeof v === 'string' && v) parts.push(`${k}: ${v}`)
      else if (typeof v === 'number') parts.push(`${k}: ${v}`)
    }
    if (typeof o['-n'] === 'boolean' || typeof o['-i'] === 'boolean') {
      const flags = ['-n', '-i', '-A', '-B', '-C', 'head_limit', 'max_results']
        .filter((f) => o[f] !== undefined)
        .map((f) => `${f}=${String(o[f])}`)
      if (flags.length > 0) parts.push(flags.join(' '))
    }
    return clip(parts.join('\n'), CHAT_DETAIL_MAX).text
  }
  try {
    return clip(JSON.stringify(o, null, 2), CHAT_DETAIL_MAX).text
  } catch {
    return ''
  }
}

/**
 * The CLI's own todo list, when a tool call carries one (PLAN_03 §2.2.3).
 *
 * Read from the recorded arguments of a `TodoWrite`-style call. The field names are
 * matched defensively (`content`/`subject`/`title`, `status`) because the shape is the
 * CLI's to change; an unrecognised status becomes `unknown` rather than being guessed
 * into `pending`, and a row with no readable text is dropped instead of being shown as
 * an empty task.
 */
export function extractTodos(input: unknown): ChatTodo[] | undefined {
  const o = asRecord(input)
  if (!o) return undefined
  const raw = o['todos']
  if (!Array.isArray(raw)) return undefined
  const out: ChatTodo[] = []
  for (const item of raw) {
    if (out.length >= CHAT_TODO_MAX) break
    const it = asRecord(item)
    if (!it) continue
    const content = clip(
      str(it['content']) || str(it['subject']) || str(it['title']),
      CHAT_TODO_TEXT_MAX
    ).text
    if (!content.trim()) continue
    const statusRaw = str(it['status'])
    const status: ChatTodo['status'] =
      statusRaw === 'pending' || statusRaw === 'in_progress' || statusRaw === 'completed'
        ? statusRaw
        : 'unknown'
    const activeForm = clip(str(it['activeForm']), CHAT_TODO_TEXT_MAX).text
    out.push({
      content: content.trim(),
      status,
      ...(activeForm.trim() ? { activeForm: activeForm.trim() } : {})
    })
  }
  return out.length > 0 ? out : undefined
}

/** Bounded tool output text, with the truncation flag. */export function toolResultText(o: Record<string, unknown>, content: unknown): {
  text: string
  truncated: boolean
} {
  // Bash/PowerShell results: structured stdout/stderr (measured shape).
  const stdout = str(o.stdout)
  const stderr = str(o.stderr)
  if (stdout || stderr) {
    const joined = stderr ? (stdout ? stdout + '\n' + stderr : stderr) : stdout
    return clip(joined.replace(/\r\n/g, '\n'), CHAT_RESULT_MAX)
  }
  // Read/Grep/Glob style results that only carry a filename list.
  if (Array.isArray(o.filenames)) {
    const list = o.filenames.filter((x) => typeof x === 'string') as string[]
    const head = list.slice(0, 60).map(toSlashes).join('\n')
    const text = list.length > 60 ? `${head}\n…（共 ${list.length} 个文件）` : head
    return clip(text, CHAT_RESULT_MAX)
  }
  // The message-level content parts.
  if (typeof content === 'string') return clip(content, CHAT_RESULT_MAX)
  if (Array.isArray(content)) {
    const text = content
      .map((p) => {
        const pr = asRecord(p)
        return pr && typeof pr.text === 'string' ? pr.text : ''
      })
      .filter(Boolean)
      .join('\n')
    if (text) return clip(text, CHAT_RESULT_MAX)
  }
  // A bare string result row (measured: `toolUseResult` is sometimes a plain string).
  if (typeof o === 'string') return clip(o, CHAT_RESULT_MAX)
  return { text: '', truncated: false }
}

// --------------------------------------------------------------- row parsing

/** Injected wrapper text the CLI stores for slash commands it ran itself. */
const COMMAND_RE = /<command-name>\s*([^<]+?)\s*<\/command-name>/
const INJECTED_TAGS = [
  'system-reminder',
  'local-command-stdout',
  'local-command-caveat',
  'command-message',
  'command-args',
  'user-prompt-submit-hook'
]

/** Remove CLI-injected XML blocks from a user turn; report whether anything is left. */
export function cleanUserText(raw: string): { text: string; command: string | undefined } {
  let text = raw
  const cmd = COMMAND_RE.exec(text)
  for (const tag of INJECTED_TAGS) {
    text = text.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'g'), '')
  }
  text = text.replace(/\r/g, '').trim()
  // A block that was nothing but injected wrapper markup is not a user message.
  if (/^<[a-z-]+>[\s\S]*<\/[a-z-]+>$/.test(text)) text = ''
  // The wrapper carries `/cost`; the UI renders the leading slash itself.
  const command = cmd ? cmd[1].replace(/^\/+/, '') : undefined
  return { text, command }
}

function blockText(content: unknown, kinds: string[]): string {
  if (typeof content === 'string') return kinds.includes('text') ? content : ''
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const part of content) {
    const p = asRecord(part)
    if (!p) continue
    if (kinds.includes(String(p.type)) && typeof p.text === 'string') out += p.text
  }
  return out
}

export interface RowResult {
  /** Newly appended events. */
  added: ChatEvent[]
  /** Events that already existed and were updated in place. */
  patched: ChatEvent[]
  /** True when this row carried usage (so the caller can stream fresh numbers). */
  usageChanged: boolean
}

/**
 * Parse one JSONL row into timeline events.
 *
 * `added`/`patched` are also mirrored into `st` — the return value exists so the
 * caller can forward exactly what changed over IPC.
 */
export function parseRow(o: unknown, st: ParseState): RowResult {
  const row = asRecord(o)
  const result: RowResult = { added: [], patched: [], usageChanged: false }
  if (!row) return result

  const type = str(row.type)
  // Sub-agent conversations live in the same file but are a different conversation.
  if (row.isSidechain === true) return result

  if (type === 'assistant') return parseAssistantRow(row, st, result)
  if (type === 'user') return parseUserRow(row, st, result)
  if (type === 'system') return parseSystemRow(row, st, result)
  return result
}

function parseAssistantRow(
  row: Record<string, unknown>,
  st: ParseState,
  result: RowResult
): RowResult {
  const msg = asRecord(row.message)
  if (!msg) return result
  const content = msg.content
  const rowUuid = str(row.uuid) || str(msg.id) || `noid${st.fallback++}`
  const at = typeof row.timestamp === 'string' ? row.timestamp : undefined
  const model = str(row.requestedModel) || str(msg.model) || undefined
  const turnId = str(msg.id) || undefined
  const usageRow = asRecord(msg.usage)
  // Very old rows store the body as a plain string instead of content blocks.
  const blocks: unknown[] = Array.isArray(content)
    ? content
    : typeof content === 'string' && content.trim()
      ? [{ type: 'text', text: content }]
      : []

  // Usage: counted once per API message id (every block row repeats the same object).
  if (usageRow && turnId && !st.countedMessages.has(turnId)) {
    st.countedMessages.add(turnId)
    const counts = {
      input: num(usageRow.input_tokens),
      output: num(usageRow.output_tokens),
      cacheRead: num(usageRow.cache_read_input_tokens),
      cacheCreate: num(usageRow.cache_creation_input_tokens)
    }
    st.usage.last = { ...counts, model: model ?? null, at }
    st.usage.totals = {
      input: st.usage.totals.input + counts.input,
      output: st.usage.totals.output + counts.output,
      cacheRead: st.usage.totals.cacheRead + counts.cacheRead,
      cacheCreate: st.usage.totals.cacheCreate + counts.cacheCreate,
      turns: st.usage.totals.turns + 1
    }
    result.usageChanged = true
  }

  for (let i = 0; i < blocks.length; i++) {
    const block = asRecord(blocks[i])
    if (!block) continue
    const kind = str(block.type)

    if (kind === 'text') {
      const raw = str(block.text).replace(/\r/g, '')
      if (!raw.trim()) continue
      const clipped = clip(raw, CHAT_TEXT_MAX)
      const id = `a:${rowUuid}:${i}`
      if (st.byId.has(id)) continue
      const ev: ChatEvent = {
        id,
        seq: st.seq++,
        kind: 'assistant_text',
        at,
        text: clipped.text,
        ...(clipped.truncated ? { truncated: true } : {}),
        ...(turnId ? { turnId } : {}),
        ...(model ? { model } : {})
      }
      pushEvent(st, ev, result)
      continue
    }

    if (kind === 'thinking') {
      const raw = str(block.thinking || block.text).replace(/\r/g, '')
      if (!raw.trim()) continue
      const clipped = clip(raw, CHAT_THINKING_MAX)
      const id = `th:${rowUuid}:${i}`
      if (st.byId.has(id)) continue
      const ev: ChatEvent = {
        id,
        seq: st.seq++,
        kind: 'thinking',
        at,
        text: clipped.text,
        chars: raw.length,
        ...(clipped.truncated ? { truncated: true } : {}),
        ...(typeof row.thinkingDurationMs === 'number'
          ? { durationMs: Math.round(row.thinkingDurationMs) }
          : {}),
        ...(turnId ? { turnId } : {}),
        ...(model ? { model } : {})
      }
      pushEvent(st, ev, result)
      continue
    }

    if (kind === 'tool_use') {
      const toolUseId = str(block.id)
      if (!toolUseId) continue
      const id = `t:${toolUseId}`
      if (st.byId.has(id)) continue
      const name = str(block.name) || 'Tool'
      const input = block.input
      const inputRec = asRecord(input)
      const todos = extractTodos(input)
      const ev: ChatEvent = {
        id,
        seq: st.seq++,
        kind: 'tool',
        at,
        toolName: name,
        toolUseId,
        summary: summarizeToolInput(name, input),
        detail: toolDetail(name, input),
        status: 'running',
        ...(todos ? { todos } : {}),
        ...(turnId ? { turnId } : {}),
        ...(model ? { model } : {})
      }
      // Show the edit's own diff immediately, from the arguments the CLI recorded.
      if (inputRec) {
        const path = str(inputRec.file_path)
        if (name === 'Edit' && path) {
          const d = lineDiff(str(inputRec.old_string), str(inputRec.new_string), path)
          if (d) ev.diff = d
        } else if (name === 'Write' && path) {
          const d = diffForWrite(path, str(inputRec.content))
          if (d) ev.diff = d
        }
      }
      pushEvent(st, ev, result)
      continue
    }

    if (kind === 'redacted_thinking') {
      const id = `rt:${rowUuid}:${i}`
      if (st.byId.has(id)) continue
      pushEvent(
        st,
        {
          id,
          seq: st.seq++,
          kind: 'notice',
          at,
          text: '（该轮推理被模型标记为加密内容，未包含可读文本）'
        },
        result
      )
    }
  }
  return result
}

function parseUserRow(
  row: Record<string, unknown>,
  st: ParseState,
  result: RowResult
): RowResult {
  const msg = asRecord(row.message)
  if (!msg) return result
  const content = msg.content
  const at = typeof row.timestamp === 'string' ? row.timestamp : undefined
  const rowId = str(row.uuid) || `noid${st.fallback++}`

  // 1) Tool results come back as user-role rows carrying `tool_result` parts. They
  //    patch the tool event that produced them (measured: `toolUseResult` holds the
  //    structured output, `message.content[].is_error` marks a failure).
  if (Array.isArray(content)) {
    const tur = asRecord(row.toolUseResult)
    const turRaw = row.toolUseResult
    for (let i = 0; i < content.length; i++) {
      const part = asRecord(content[i])
      if (!part || str(part.type) !== 'tool_result') continue
      const toolUseId = str(part.tool_use_id)
      if (!toolUseId) continue
      const id = `t:${toolUseId}`
      const isError = part.is_error === true
      const extracted = tur
        ? toolResultText(tur, part.content)
        : typeof turRaw === 'string'
          ? clip(turRaw, CHAT_RESULT_MAX)
          : toolResultText({}, part.content)
      const patch: Partial<ChatEvent> = {
        status: isError ? 'error' : 'done',
        result: extracted.text,
        ...(extracted.truncated ? { resultTruncated: true } : {})
      }
      // The CLI's structured patch is authoritative for the diff.
      if (tur) {
        const path = str(tur.filePath)
        const structured = diffFromStructuredPatch(tur.structuredPatch, path)
        if (structured) patch.diff = structured
      }
      const updated = patchEvent(st, id, patch)
      if (updated) result.patched.push(updated)
    }
  }

  // 2) A real user prompt.
  const rawText =
    typeof content === 'string' ? content : blockText(content, ['text'])
  if (!rawText) return result
  if (row.isMeta === true) return result
  // Rows the CLI marked as non-human (task notifications, system prompts) are not
  // things the user typed; showing them as user messages would be a lie.
  if (typeof row.turnOrigin === 'string' && row.turnOrigin !== 'human') return result
  if (typeof row.promptSource === 'string' && row.promptSource === 'system') return result

  const { text, command } = cleanUserText(rawText)
  if (!text && !command) return result
  const clipped = clip(text, CHAT_TEXT_MAX)
  const id = `u:${rowId}`
  if (st.byId.has(id)) return result
  pushEvent(
    st,
    {
      id,
      seq: st.seq++,
      kind: 'user_message',
      at,
      text: clipped.text,
      ...(clipped.truncated ? { truncated: true } : {}),
      ...(command ? { command } : {})
    },
    result
  )
  return result
}

function parseSystemRow(
  row: Record<string, unknown>,
  st: ParseState,
  result: RowResult
): RowResult {
  // Only rows that actually carry something readable are surfaced; a bare bookkeeping
  // row must not become a fake status message in the timeline.
  const subtype = str(row.subtype)
  const text = str(row.content) || blockText(asRecord(row.message)?.content, ['text'])
  if (!text) return result
  const id = `s:${str(row.uuid) || `noid${st.fallback++}`}`
  if (st.byId.has(id)) return result
  pushEvent(
    st,
    {
      id,
      seq: st.seq++,
      kind: 'notice',
      at: typeof row.timestamp === 'string' ? row.timestamp : undefined,
      text: oneLine(text, 600),
      ...(subtype ? { command: subtype } : {})
    },
    result
  )
  return result
}

// ------------------------------------------------------------ event storage

function pushEvent(st: ParseState, ev: ChatEvent, result: RowResult): void {
  st.byId.set(ev.id, st.events.length)
  st.events.push(ev)
  result.added.push(ev)
  trimIfNeeded(st)
}

/** Replace fields on an existing event; returns the updated event, or null. */
export function patchEvent(
  st: ParseState,
  id: string,
  patch: Partial<ChatEvent>
): ChatEvent | null {
  const idx = st.byId.get(id)
  if (idx === undefined) return null
  const current = st.events[idx]
  if (!current) return null
  const updated: ChatEvent = { ...current, ...patch }
  st.events[idx] = updated
  return updated
}

/**
 * Enforce the in-memory cap. Trimming is done in batches and the id index is rebuilt
 * once per batch, so a long session stays O(1) amortised per appended event.
 */
function trimIfNeeded(st: ParseState): void {
  const slack = 120
  if (st.events.length <= CHAT_EVENTS_MAX + slack) return
  const drop = st.events.length - CHAT_EVENTS_MAX
  st.events = st.events.slice(drop)
  st.byId = new Map()
  for (let i = 0; i < st.events.length; i++) st.byId.set(st.events[i].id, i)
  st.trimmed = true
}

/** Snapshot copy of the events (defensive: the caller must not mutate our state). */
export function snapshotEvents(st: ParseState): ChatEvent[] {
  return st.events.map((e) => ({ ...e }))
}

// ------------------------------------------------------- incremental framing

/**
 * Split a chunk of transcript bytes into complete lines plus a held-back tail.
 *
 * This works on BYTES on purpose. Decoding the whole chunk and re-encoding the tail
 * would corrupt a row whose multi-byte character straddles the read boundary: the
 * decoder emits U+FFFD for the incomplete sequence, the original bytes are gone, and
 * because the reader's offset has already moved past them nothing would ever re-read
 * them — that row would be lost for good. (Rows here are Chinese-heavy, so this is a
 * real case, not a theoretical one.)
 */
export function splitCompleteLines(data: Buffer): { complete: string; partial: Buffer } {
  if (data.length === 0) return { complete: '', partial: Buffer.alloc(0) }
  const lastNl = data.lastIndexOf(0x0a)
  if (lastNl < 0) return { complete: '', partial: data }
  return {
    complete: data.subarray(0, lastNl).toString('utf8'),
    partial: data.subarray(lastNl + 1)
  }
}
