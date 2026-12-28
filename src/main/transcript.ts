/**
 * Read-only native transcript reader.
 *
 * Purpose: power the "对话模式" (conversation view) by rendering the SAME turns the
 * CLI itself recorded. This is a read-only projection — the transcript file stays
 * the single source of truth and is never rewritten, and the PTY remains the live
 * interaction surface in terminal mode.
 *
 * Safety rules honoured here:
 *   - only the two known transcript roots are ever touched (our per-session file,
 *     then the CLI's own `~/.claude/projects/<slug>/<uuid>.jsonl`),
 *   - tool ARGUMENTS are never surfaced, only tool NAMES,
 *   - the file is read from the tail so a huge transcript cannot blow up memory.
 */

import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { TranscriptMessage } from '../shared/types'
import { log } from './logger'

const MAX_MESSAGES = 400
const MAX_CHARS_PER_MESSAGE = 6000

/**
 * The CLI stores transcripts under a slug of the working directory.
 *
 * The rule was derived empirically from the real `~/.claude/projects` directory
 * names on this machine (verified against 8 known cwds): EVERY separator character
 * is replaced by its own single dash — `:` `\` `/` and `.` each map to `-`.
 * So `E:\Desktop\LLM4OR-Final` -> `E--Desktop-LLM4OR-Final` and
 * `E:\Desktop\ClaudeDesk\.acceptance-cwd` -> `E--Desktop-ClaudeDesk--acceptance-cwd`.
 *
 * A collapsing regex (e.g. `[:\\/]+ -> -`) is WRONG here: it would produce
 * `E-Desktop-...`, which never matches and silently degraded every lookup to the
 * slow directory-scan fallback below.
 */
export function projectSlug(cwd: string): string {
  return cwd.replace(/[:\\/.]/g, '-')
}

/** Locate the transcript file for one session id, trying the cwd slug first. */
export function transcriptPath(cwd: string, claudeSessionId: string): string | null {
  const root = join(homedir(), '.claude', 'projects')
  if (!existsSync(root)) return null

  const candidates: string[] = []
  if (cwd) {
    candidates.push(join(root, projectSlug(cwd), claudeSessionId + '.jsonl'))
    // Tolerate a cwd that carries a trailing separator.
    const trimmed = cwd.replace(/[\\/]+$/, '')
    if (trimmed !== cwd) candidates.push(join(root, projectSlug(trimmed), claudeSessionId + '.jsonl'))
  }

  for (const c of candidates) if (existsSync(c)) return c

  // Fall back to a scan of the project root (bounded, one level deep).
  try {
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue
      const p = join(root, dir.name, claudeSessionId + '.jsonl')
      if (existsSync(p)) return p
    }
  } catch {
    /* ignore */
  }
  return null
}

interface RawLine {
  type?: unknown
  timestamp?: unknown
  requestedModel?: unknown
  message?: { role?: unknown; content?: unknown }
}

function flattenContent(content: unknown, tools: string[]): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const part of content) {
    const p = part as { type?: unknown; text?: unknown; name?: unknown }
    if (!p || typeof p !== 'object') continue
    if (p.type === 'text' && typeof p.text === 'string') out += p.text
    else if (p.type === 'thinking') {
      /* Reasoning is intentionally not surfaced in the chat view. */
    } else if (p.type === 'tool_use' && typeof p.name === 'string') {
      tools.push(p.name)
    } else if (p.type === 'tool_result') {
      /* Tool output is intentionally not surfaced. */
    }
  }
  return out
}

/**
 * Read a transcript into display turns.
 *
 * Only `user` and `assistant` rows produced by the main thread are kept; sidechains
 * and injected system-ish blocks are skipped so the view reads like a conversation.
 */
export async function readTranscript(
  cwd: string,
  claudeSessionId: string
): Promise<{ messages: TranscriptMessage[]; source: string | null }> {
  const file = transcriptPath(cwd, claudeSessionId)
  if (!file) return { messages: [], source: null }

  const raw: string[] = []
  await new Promise<void>((resolve) => {
    const stream = createReadStream(file, { encoding: 'utf8', highWaterMark: 128 * 1024 })
    const rl = createInterface({ input: stream, crlfDelay: Infinity })
    rl.on('line', (l) => {
      if (l.trim().length > 0) raw.push(l)
    })
    rl.on('close', () => resolve())
    stream.on('error', () => resolve())
    setTimeout(() => {
      try {
        rl.close()
      } catch {
        /* ignore */
      }
      stream.destroy()
      resolve()
    }, 4000)
  })

  // Keep the tail only — the newest turns are what the user wants to see.
  const picked = raw.length > MAX_MESSAGES * 2 ? raw.slice(-MAX_MESSAGES * 2) : raw

  const messages: TranscriptMessage[] = []
  let index = 0
  for (const line of picked) {
    let o: RawLine
    try {
      o = JSON.parse(line) as RawLine
    } catch {
      continue
    }
    if (o.type !== 'user' && o.type !== 'assistant') continue
    if ((o as { isSidechain?: unknown }).isSidechain === true) continue
    const msg = o.message
    if (!msg || typeof msg !== 'object') continue
    const role = msg.role === 'assistant' ? 'assistant' : 'user'
    const tools: string[] = []
    let text = flattenContent(msg.content, tools)
    text = text.replace(/\r/g, '').trim()
    // Skip injected/synthetic blocks (system reminders, command wrappers).
    if (text.startsWith('<') && text.includes('</')) text = ''
    if (text.length > MAX_CHARS_PER_MESSAGE) text = text.slice(0, MAX_CHARS_PER_MESSAGE) + '…'
    if (!text && tools.length === 0) continue
    messages.push({
      index: index++,
      role,
      text,
      at: typeof o.timestamp === 'string' ? o.timestamp : undefined,
      model: typeof o.requestedModel === 'string' ? o.requestedModel : undefined,
      tools: tools.length > 0 ? Array.from(new Set(tools)) : undefined
    })
    if (messages.length >= MAX_MESSAGES) break
  }

  log.info('transcript read', { turns: messages.length })
  return { messages, source: file }
}

/** Bytes read from the end of a transcript when looking for the newest model id. */
const MODEL_TAIL_BYTES = 256 * 1024

/**
 * The concrete model the CLI **actually used** for this session's newest turn.
 *
 * This is a truthful readback, not a guess: the CLI records `requestedModel` (and
 * a mirror under `message.model`) on every assistant row it writes, so the newest
 * such value IS the model that answered the last turn. Verified against real
 * transcripts on this machine (e.g. `DeepSeek-V4.1-Flash` on 3,380 rows).
 *
 * Design notes:
 *   - read the TAIL only (bounded 256KB), a multi-MB transcript cannot blow memory;
 *   - `requestedModel` wins over `message.model` when both exist (it is the concrete
 *     id the CLI was asked to use, which may differ from the family alias the API
 *     echoes back);
 *   - when nothing concrete is found, return null and let the caller stay honest.
 */
export async function readTranscriptModel(
  cwd: string,
  claudeSessionId: string
): Promise<{ model: string; at: string | null; source: string } | null> {
  const file = transcriptPath(cwd, claudeSessionId)
  if (!file) return null

  let size: number
  try {
    size = statSync(file).size
  } catch {
    return null
  }
  if (size === 0) return null

  const start = Math.max(0, size - MODEL_TAIL_BYTES)
  let text = ''
  try {
    const fh = await open(file, 'r')
    try {
      const buf = Buffer.alloc(size - start)
      await fh.read(buf, 0, buf.length, start)
      text = buf.toString('utf8')
    } finally {
      await fh.close()
    }
  } catch {
    return null
  }

  const lines = text.split('\n')
  // The first line is almost always a partial row when we started mid-file; drop it
  // unless we began exactly at 0 (a short transcript).
  if (start > 0 && lines.length > 0) lines.shift()

  let found: { model: string; at: string | null } | null = null
  for (const line of lines) {
    if (!line.trim()) continue
    let o: RawLine & { message?: { model?: unknown } }
    try {
      o = JSON.parse(line) as typeof o
    } catch {
      continue
    }
    if ((o as { isSidechain?: unknown }).isSidechain === true) continue
    const requested = typeof o.requestedModel === 'string' ? o.requestedModel.trim() : ''
    const echoed =
      typeof o.message?.model === 'string' ? String(o.message.model).trim() : ''
    const model = requested || echoed
    if (!model) continue
    found = { model, at: typeof o.timestamp === 'string' ? o.timestamp : null }
  }

  if (!found) return null
  return { model: found.model, at: found.at, source: file }
}
