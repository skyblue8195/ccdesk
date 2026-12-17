import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DEFAULT_SETTINGS, type AppSettings } from '../shared/types'
import { log } from './logger'

/**
 * ClaudeDesk-owned settings. Stored in our own userData directory.
 * We never read or write ~/.claude/settings.json here.
 */

function settingsPath(): string {
  return join(app.getPath('userData'), 'claudedesk-settings.json')
}

let cache: AppSettings | null = null

export function loadSettings(): AppSettings {
  if (cache) return { ...cache }
  const file = settingsPath()
  let loaded: AppSettings = { ...DEFAULT_SETTINGS }
  try {
    if (existsSync(file)) {
      const raw = readFileSync(file, 'utf8')
      const parsed = JSON.parse(raw) as Partial<AppSettings>
      loaded = normalize({ ...DEFAULT_SETTINGS, ...parsed })
    }
  } catch (e) {
    log.warn('settings load failed, using defaults', { reason: (e as Error).message.slice(0, 120) })
  }
  cache = loaded
  return { ...loaded }
}

function normalize(s: AppSettings): AppSettings {
  const clamp = (n: unknown, lo: number, hi: number, d: number): number => {
    const v = typeof n === 'number' && Number.isFinite(n) ? n : d
    return Math.max(lo, Math.min(hi, Math.round(v)))
  }
  return {
    ...s,
    version: 2,
    theme: s.theme === 'dark' || s.theme === 'system' ? s.theme : 'light',
    sidebarWidth: clamp(s.sidebarWidth, 180, 520, 260),
    sidebarCollapsed: !!s.sidebarCollapsed,
    terminalFontSize: clamp(s.terminalFontSize, 10, 28, 14),
    terminalFontFamily:
      typeof s.terminalFontFamily === 'string' && s.terminalFontFamily.trim().length > 0
        ? s.terminalFontFamily
        : DEFAULT_SETTINGS.terminalFontFamily,
    projects: Array.isArray(s.projects)
      ? s.projects.filter((p) => typeof p === 'string').slice(0, 50)
      : []
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const current = loadSettings()
  const merged = normalize({ ...current, ...patch })
  cache = merged
  try {
    const file = settingsPath()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(merged, null, 2), 'utf8')
  } catch (e) {
    log.error('settings save failed', { reason: (e as Error).message.slice(0, 120) })
  }
  return { ...merged }
}
