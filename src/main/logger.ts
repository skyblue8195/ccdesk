import { app } from 'electron'
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs'
import { join } from 'node:path'

/**
 * Deliberately minimal logger.
 *
 * Policy (from the task brief): logs must NOT contain user input bodies, full terminal
 * text, environment variables, tokens, credentials, or complete history. We therefore
 * only ever log short structural events. Callers must pass already-safe strings.
 */

let stream: WriteStream | null = null
let logDir = ''

const SENSITIVE_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_\-]{8,}/g,
  /(AUTH_TOKEN|API_KEY|api[_-]?key|token|password|secret)\s*[:=]\s*\S+/gi,
  /Bearer\s+[A-Za-z0-9._\-]+/gi
]

export function redact(s: string): string {
  let out = s
  for (const re of SENSITIVE_PATTERNS) out = out.replace(re, '[redacted]')
  return out
}

export function initLogger(): string {
  try {
    logDir = join(app.getPath('userData'), 'logs')
    mkdirSync(logDir, { recursive: true })
    stream = createWriteStream(join(logDir, 'app.log'), { flags: 'a' })
  } catch {
    stream = null
  }
  return logDir
}

export function getLogDir(): string {
  return logDir
}

function write(level: string, msg: string, extra?: Record<string, unknown>): void {
  const safeMsg = redact(msg)
  const line = `${new Date().toISOString()} [${level}] ${safeMsg}${
    extra ? ' ' + redact(JSON.stringify(extra)) : ''
  }`
  try {
    stream?.write(line + '\n')
  } catch {
    /* ignore */
  }
}

export const log = {
  info: (m: string, e?: Record<string, unknown>) => write('info', m, e),
  warn: (m: string, e?: Record<string, unknown>) => write('warn', m, e),
  error: (m: string, e?: Record<string, unknown>) => write('error', m, e),
  /** Log an event without any payload — used around PTY traffic. */
  event: (m: string) => write('info', m)
}
