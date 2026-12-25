/**
 * 配置与扩展中心 (PLAN_03 §2.3).
 *
 * One multi-page view reached from the activity rail's 运营商与配置 entry (Ctrl+4) and
 * from Ctrl+, — not a cramped little popup. Four pages:
 *
 *   模型与运营商   what the CLI can be pointed at, and the one action that changes it
 *   Skills & MCP   a read-only picture of the capabilities on this machine
 *   外观与终端     every ClaudeDesk-owned display setting + the shortcut map
 *   诊断与日志     CLI resolution, log location, a scrubbed report to copy
 *
 * It replaces the old three-tab SettingsDialog. Its own settings surface is unchanged in
 * meaning: nothing here writes to `~/.claude`, and the provider binding path is the same
 * per-session settings file the CLI already honoured.
 */

import { useState } from 'react'
import type {
  AppSettings,
  CliInfo,
  ProviderInfo,
  ProviderProbeResult,
  SessionMeta
} from '@shared/types'
import type { AppInfo, DiagInfo, ModelView } from '../../api'
import { Dialog } from '../Dialogs'
import AppearancePage from './AppearancePage'
import DiagnosticsPage from './DiagnosticsPage'
import ModelsPage from './ModelsPage'
import SkillsMcpPage from './SkillsMcpPage'

export type SettingsPage = 'models' | 'skills' | 'appearance' | 'diagnostics'

export interface SettingsDialogProps {
  dialog: string
  settings: AppSettings
  cli: CliInfo | null
  app: AppInfo | null
  diag: DiagInfo | null
  providers: ProviderInfo[]
  /** Active session, when there is one: provider binding and project scans need it. */
  session: SessionMeta | null
  modelView: ModelView | null
  live: boolean
  providerBusy: boolean
  /** Page to open on (the rail's 运营商与配置 entry lands on 模型与运营商). */
  initialPage?: SettingsPage
  onPatch: (patch: Partial<AppSettings>) => Promise<void>
  onRedetect: () => Promise<void>
  onPickExecutable: () => Promise<string | null>
  onRevealLogs: () => void
  onOpenProviderDialog: () => void
  onUnbindProvider: () => void
  onReloadProviders: () => Promise<void>
  onProbe: (providerId: string) => Promise<ProviderProbeResult | null>
  onCopy: (text: string) => Promise<boolean>
  onToast: (kind: 'info' | 'ok' | 'err', text: string) => void
  onClose: () => void
}

const PAGES: Array<{ p: SettingsPage; label: string; hint: string }> = [
  { p: 'models', label: '模型与运营商', hint: '来自你本机 dsh 配置的运营商与模型；含连通性测试' },
  { p: 'skills', label: 'Skills & MCP', hint: '只读扫描本机与项目的 Skills / MCP 配置' },
  { p: 'appearance', label: '外观与终端', hint: '主题、字体、默认视图、终端停靠与快捷键' },
  { p: 'diagnostics', label: '诊断与日志', hint: 'CLI 检测、日志目录与脱敏诊断信息' }
]

export default function SettingsDialog({
  settings,
  cli,
  app,
  diag,
  providers,
  session,
  modelView,
  live,
  providerBusy,
  initialPage,
  onPatch,
  onRedetect,
  onPickExecutable,
  onRevealLogs,
  onOpenProviderDialog,
  onUnbindProvider,
  onReloadProviders,
  onProbe,
  onCopy,
  onToast,
  onClose
}: SettingsDialogProps): React.JSX.Element {
  const [page, setPage] = useState<SettingsPage>(initialPage || 'appearance')

  return (
    <Dialog
      title="配置与扩展"
      desc="全部只读或只影响 ClaudeDesk 自身：不改动本机 CLI、登录状态，也不写 ~/.claude。"
      settingsWide
      onClose={onClose}
    >
      <div className="set-shell">
        <nav className="set-nav" aria-label="设置页面">
          {PAGES.map(({ p, label, hint }) => (
            <button
              key={p}
              className={'set-nav-item' + (page === p ? ' on' : '')}
              aria-current={page === p ? 'page' : undefined}
              title={hint}
              onClick={() => setPage(p)}
            >
              <span className="set-nav-label">{label}</span>
              <span className="set-nav-hint">{hint}</span>
            </button>
          ))}
          <div className="set-nav-foot">
            <div className="set-nav-meta">
              <span>ClaudeDesk {app?.version || ''}</span>
              <span className="mono">Electron {app?.electron || '—'}</span>
            </div>
          </div>
        </nav>

        <div className="set-body">
          {page === 'models' && (
            <ModelsPage
              providers={providers}
              session={session}
              modelView={modelView}
              live={live}
              busy={providerBusy}
              onOpenProviderDialog={onOpenProviderDialog}
              onUnbind={onUnbindProvider}
              onReload={onReloadProviders}
              onProbe={onProbe}
            />
          )}
          {page === 'skills' && (
            <SkillsMcpPage sessionId={session?.id || null} cwd={session?.cwd || null} onToast={onToast} />
          )}
          {page === 'appearance' && <AppearancePage settings={settings} onPatch={onPatch} />}
          {page === 'diagnostics' && (
            <DiagnosticsPage
              settings={settings}
              cli={cli}
              app={app}
              diag={diag}
              onRedetect={onRedetect}
              onPickExecutable={onPickExecutable}
              onRevealLogs={onRevealLogs}
              onCopy={onCopy}
              onToast={onToast}
            />
          )}
        </div>
      </div>
    </Dialog>
  )
}
