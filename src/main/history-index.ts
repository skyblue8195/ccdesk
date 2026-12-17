import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { HistoryEntry } from '../shared/types'
import { log } from './logger'

/**
 * Read-only index over the CLI's own on-disk history metadata.
 *
 * Hard constraints from the brief:
 *  - never rewrite or copy conversation bodies,
 *  - never scan the whole disk,
 *  - tolerate unknown/incompatible fields by degrading gracefully.
 *
 * We therefore only read a bounded prefix of each transcript to recover the working
 * directory and a short title, and use the file mtime for recency. No message content
 * is ever persisted by us.
 */

const MAX_FILES = 200
const MAX_PREFIX_LINES = 240
const MAX_TITLE = 90

function projectsRoot(): string {
  return join(homedir(), '.claude', 'projects')
}

/** Read just enough of one transcript to learn its cwd + first user prompt. */
async function peekFile(
  file: string
): Promise<{ cwd: string | null; title: string | null; sessionId: string | null; turns: number }> {
  return new Promise((resolve) => {
    let cwd: string | null = null
    let title: string | null = null
    let sessionId: string | null = null
    let turns = 0
    let lines = 0
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      try {
        rl.close()
      } catch {
        /* ignore */
      }
      stream.destroy()
      resolve({ cwd, title, sessionId, turns })
    }
    const stream = createReadStream(file, { encoding: 'utf8', highWaterMark: 64 * 1024 })
    const rl = createInterface({ input: stream, crlfDelay: Infinity })
    rl.on('line', (line) => {
      lines++
      if (line.trim().length > 0) {
        try {
          const o = JSON.parse(line) as {
            cwd?: unknown
            sessionId?: unknown
            type?: unknown
            message?: { role?: unknown; content?: unknown }
          }
          if (!cwd && typeof o.cwd === 'string') cwd = o.cwd
          if (!sessionId && typeof o.sessionId === 'string') sessionId = o.sessionId
          if (o.type === 'user') {
            turns++
            if (!title && o.message && typeof o.message === 'object') {
              const c = o.message.content
              let text = ''
              if (typeof c === 'string') text = c
              else if (Array.isArray(c)) {
                for (const part of c) {
                  const p = part as { type?: unknown; text?: unknown }
                  if (p && typeof p.text === 'string') text += p.text + ' '
                }
              }
              text = text.replace(/\s+/g, ' ').trim()
              // Skip injected/system-ish leading blocks; keep it short and safe.
              if (text.length > 0 && !text.startsWith('<')) title = text.slice(0, MAX_TITLE)
            }
          }
        } catch {
          /* not JSON or a partial line — ignore */
        }
      }
      if (lines >= MAX_PREFIX_LINES) finish()
    })
    rl.on('close', finish)
    stream.on('error', finish)
    setTimeout(finish, 2500)
  })
}

export async function listHistory(limit = 60): Promise<HistoryEntry[]> {
  const root = projectsRoot()
  if (!existsSync(root)) return []
  const files: { file: string; mtime: number }[] = []
  try {
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue
      const dp = join(root, dir.name)
      let entries: string[] = []
      try {
        entries = readdirSync(dp)
      } catch {
        continue
      }
      for (const f of entries) {
        if (!f.endsWith('.jsonl')) continue
        const fp = join(dp, f)
        try {
          const st = statSync(fp)
          if (st.isFile()) files.push({ file: fp, mtime: st.mtimeMs })
        } catch {
          /* ignore */
        }
      }
      if (files.length > MAX_FILES * 3) break
    }
  } catch (e) {
    log.warn('history scan failed', { reason: (e as Error).message.slice(0, 100) })
    return []
  }

  files.sort((a, b) => b.mtime - a.mtime)
  const picked = files.slice(0, MAX_FILES)
  const out: HistoryEntry[] = []
  for (const f of picked) {
    if (out.length >= limit) break
    const peek = await peekFile(f.file)
    const id = peek.sessionId || basename(f.file, '.jsonl')
    // Skip transcripts with no usable directory: we cannot resume them safely.
    if (!peek.cwd) continue
    out.push({
      claudeSessionId: id,
      cwd: peek.cwd,
      title: peek.title || '(无标题会话)',
      lastActiveAt: new Date(f.mtime).toISOString(),
      turnCount: peek.turns
    })
  }
  log.info('history indexed', { count: out.length })
  return out
}

/** Strict UUID check for session ids coming from the renderer / history. */
export function isUuid(v: string): boolean {
  return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
    v
  )
}
