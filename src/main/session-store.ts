import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SessionMeta } from '../shared/types'
import { log } from './logger'

/**
 * ClaudeDesk session registry — our own metadata only (ids, cwd, titles, flags).
 * This file lives in our userData and never overwrites native Claude files.
 */

interface StoreShape {
  version: number
  sessions: SessionMeta[]
}

function storePath(): string {
  return join(app.getPath('userData'), 'claudedesk-sessions.json')
}

export function loadSessions(): SessionMeta[] {
  try {
    const file = storePath()
    if (!existsSync(file)) return []
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as StoreShape
    if (!parsed || !Array.isArray(parsed.sessions)) return []
    return parsed.sessions
      .filter((s) => s && typeof s.id === 'string' && typeof s.claudeSessionId === 'string')
      .map((s) => ({
        ...s,
        // On cold start nothing is live; normalise status so the UI is truthful.
        status: 'exited' as const,
        exitCode: s.exitCode ?? 0,
        cols: s.cols || 80,
        rows: s.rows || 24
      }))
  } catch (e) {
    log.warn('session store load failed', { reason: (e as Error).message.slice(0, 120) })
    return []
  }
}

export function saveSessions(sessions: SessionMeta[]): void {
  try {
    const file = storePath()
    mkdirSync(dirname(file), { recursive: true })
    const body: StoreShape = { version: 2, sessions }
    writeFileSync(file, JSON.stringify(body, null, 2), 'utf8')
  } catch (e) {
    log.error('session store save failed', { reason: (e as Error).message.slice(0, 120) })
  }
}
