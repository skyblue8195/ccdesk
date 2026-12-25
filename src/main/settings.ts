import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  INSPECTOR_WIDTH_MAX,
  INSPECTOR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  type AppSettings,
  type InspectorTab,
  type TerminalDock,
  type ViewModeSetting
} from '../shared/types'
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
  const viewMode = (v: unknown): ViewModeSetting =>
    v === 'chat' || v === 'split' || v === 'terminal' ? v : DEFAULT_SETTINGS.defaultViewMode
  const inspectorTab = (v: unknown): InspectorTab =>
    v === 'files' || v === 'diff' || v === 'tasks' || v === 'terminal'
      ? v
      : DEFAULT_SETTINGS.inspectorTab
  const terminalDock = (v: unknown): TerminalDock =>
    v === 'right' || v === 'bottom' ? v : 'stage'
  return {
    ...s,
    version: 5,
    theme: s.theme === 'dark' || s.theme === 'system' ? s.theme : 'light',
    sidebarWidth: clamp(s.sidebarWidth, SIDEBAR_WIDTH_MIN, SIDEBAR_WIDTH_MAX, 260),
    sidebarCollapsed: !!s.sidebarCollapsed,
    terminalFontSize: clamp(s.terminalFontSize, 10, 28, 14),
    terminalFontFamily:
      typeof s.terminalFontFamily === 'string' && s.terminalFontFamily.trim().length > 0
        ? s.terminalFontFamily
        : DEFAULT_SETTINGS.terminalFontFamily,
    inspectorOpen: !!s.inspectorOpen,
    inspectorWidth: clamp(
      s.inspectorWidth,
      INSPECTOR_WIDTH_MIN,
      INSPECTOR_WIDTH_MAX,
      DEFAULT_SETTINGS.inspectorWidth
    ),
    inspectorTab: inspectorTab(s.inspectorTab),
    defaultViewMode: viewMode(s.defaultViewMode),
    showThinking: !!s.showThinking,
    terminalDock: terminalDock(s.terminalDock),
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
