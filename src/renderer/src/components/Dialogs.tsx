/**
 * App dialogs: new session, native history, settings, about/diagnostics, model
 * info, and the session-level task editor.
 *
 * Every dialog is a dumb controlled view; App owns state and side effects.
 */

import { useEffect, useMemo, useState } from 'react'
import type { AppSettings, CliInfo, HistoryEntry, SessionMeta } from '@shared/types'
import type { AppInfo, DiagInfo, ModelView } from '../api'
import { basename, relativeTime, shortPath } from '../lib/format'
import { DEFAULT_SETTINGS } from '@shared/types'
import { IconClose, IconExternal } from './icons'

export interface DialogProps {
  dialog: string
  onClose: () => void
}

// =========================================================== new session

export interface NewSessionProps extends DialogProps {
  lastCwd: string | null
  projects: string[]
  onPickDirectory: () => Promise<string | null>
  onCreate: (cwd: string, title?: string) => Promise<void>
}

export function NewSessionDialog({
  lastCwd,
  projects,
  onPickDirectory,
  onCreate,
  onClose
}: NewSessionProps): React.JSX.Element {
  const [cwd, setCwd] = useState(lastCwd || projects[0] || '')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)

  const pick = async (): Promise<void> => {
    const p = await onPickDirectory()
    if (p) setCwd(p)
  }

  const submit = async (): Promise<void> => {
    if (!cwd.trim()) return
    setBusy(true)
    await onCreate(cwd.trim(), title.trim() || undefined)
    setBusy(false)
  }

  return (
    <Dialog title="新建对话" desc="在当前窗口内为该目录启动一个原生 Claude Code 交互会话。" onClose={onClose}>
      <div className="field">
        <label className="field-label">工作目录</label>
        <div className="path-row">
          <input
            className="input"
            value={cwd}
            placeholder="例如 E:\\我的 项目\\demo（支持中文、空格与括号）"
            onChange={(e) => setCwd(e.target.value)}
          />
          <button className="btn ghost" onClick={pick}>
            选择…
          </button>
        </div>
        <div className="field-help">
          CLI 会在该目录下运行，并使用你本机已有的登录、配置、MCP 与权限审批。
        </div>
      </div>

      {projects.length > 0 && (
        <div className="field">
          <label className="field-label">最近使用的目录</label>
          <div className="pick-list">
            {projects.slice(0, 12).map((p) => (
              <button
                key={p}
                className={'pick-row' + (p === cwd ? ' selected' : '')}
                onClick={() => setCwd(p)}
              >
                <div className="pick-main">
                  <div className="pick-title">{basename(p)}</div>
                  <div className="pick-sub" title={p}>
                    {p}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="field">
        <label className="field-label">会话标题（可选）</label>
        <input
          className="input"
          value={title}
          placeholder="留空则使用目录名"
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit()
          }}
        />
      </div>

      <div className="dialog-foot" style={{ padding: '12px 0 0', borderTop: 'none' }}>
        <div className="spacer" />
        <button className="btn subtle" onClick={onClose}>
          取消
        </button>
        <button className="btn primary" disabled={busy || !cwd.trim()} onClick={() => void submit()}>
          创建并打开
        </button>
      </div>
    </Dialog>
  )
}

// =========================================================== history

export interface HistoryProps extends DialogProps {
  entries: HistoryEntry[]
  loading: boolean
  knownIds: string[]
  onRefresh: () => void
  onRestore: (e: HistoryEntry) => Promise<void>
}

export function HistoryDialog({
  entries,
  loading,
  knownIds,
  onRefresh,
  onRestore,
  onClose
}: HistoryProps): React.JSX.Element {
  const [q, setQ] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  useEffect(() => {
    onRefresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return entries
    return entries.filter(
      (e) => e.title.toLowerCase().includes(s) || e.cwd.toLowerCase().includes(s)
    )
  }, [entries, q])

  const restore = async (e: HistoryEntry): Promise<void> => {
    setBusyId(e.claudeSessionId)
    await onRestore(e)
    setBusyId(null)
  }

  return (
    <Dialog
      title="历史会话"
      desc="只读解析本机 ~/.claude/projects 下的会话元数据（目录与首条提问），不复制对话正文。恢复将使用原生 --resume 指定会话。"
      onClose={onClose}
      wide
    >
      <div className="hist-toolbar">
        <input
          className="input"
          placeholder="过滤标题或目录…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="btn ghost" onClick={onRefresh} disabled={loading}>
          {loading ? '扫描中…' : '刷新'}
        </button>
      </div>

      {knownIds.length > 0 && (
        <div className="note" style={{ marginBottom: 10 }}>
          已加入本应用列表的会话会被标记为「已加入」。恢复仅在本应用的显示层生效，
          不会修改原生历史文件。
        </div>
      )}

      {filtered.length === 0 && !loading && (
        <div className="note">未找到可恢复的历史会话。</div>
      )}

      <div className="pick-list" style={{ maxHeight: 320 }}>
        {filtered.map((e) => {
          const known = knownIds.includes(e.claudeSessionId)
          return (
            <div key={e.claudeSessionId} className="pick-row">
              <div className="pick-main">
                <div className="pick-title">{e.title}</div>
                <div className="pick-sub" title={e.cwd}>
                  {shortPath(e.cwd, 70)}
                </div>
              </div>
              <div className="pick-when">
                <div>{relativeTime(e.lastActiveAt)}</div>
                <div style={{ opacity: 0.7 }}>{e.turnCount} 轮</div>
              </div>
              <button
                className="btn ghost"
                style={{ padding: '5px 10px' }}
                disabled={busyId !== null}
                onClick={() => void restore(e)}
              >
                {known ? '已加入' : busyId === e.claudeSessionId ? '恢复中…' : '恢复'}
              </button>
            </div>
          )
        })}
      </div>
    </Dialog>
  )
}

// =========================================================== settings

export interface SettingsProps extends DialogProps {
  settings: AppSettings
  cli: CliInfo | null
  onPatch: (patch: Partial<AppSettings>) => Promise<void>
  onRedetect: () => Promise<void>
  onPickExecutable: () => Promise<string | null>
  onRevealLogs: () => void
}

export function SettingsDialog({
  settings,
  cli,
  onPatch,
  onRedetect,
  onPickExecutable,
  onRevealLogs,
  onClose
}: SettingsProps): React.JSX.Element {
  const [tab, setTab] = useState<'appearance' | 'terminal' | 'cli'>('appearance')
  const [busy, setBusy] = useState(false)

  const setTheme = (theme: 'light' | 'dark' | 'system'): void => void onPatch({ theme })

  return (
    <Dialog title="设置" desc="仅影响 ClaudeDesk 自身的显示；不改动本机 CLI、登录或全局配置。" onClose={onClose} wide>
      <div className="settings-tabs" style={{ padding: 0, marginBottom: 14 }}>
        <button className={'stab' + (tab === 'appearance' ? ' active' : '')} onClick={() => setTab('appearance')}>
          外观
        </button>
        <button className={'stab' + (tab === 'terminal' ? ' active' : '')} onClick={() => setTab('terminal')}>
          终端
        </button>
        <button className={'stab' + (tab === 'cli' ? ' active' : '')} onClick={() => setTab('cli')}>
          CLI 与诊断
        </button>
      </div>

      {tab === 'appearance' && (
        <>
          <div className="field">
            <label className="field-label">主题</label>
            <div className="seg">
              {(['light', 'dark', 'system'] as const).map((t) => (
                <button
                  key={t}
                  className={'seg-btn' + (settings.theme === t ? ' active' : '')}
                  onClick={() => setTheme(t)}
                >
                  {t === 'light' ? '浅色' : t === 'dark' ? '深色' : '跟随系统'}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <label className="field-label">侧栏宽度</label>
            <div className="slider-row">
              <input
                type="range"
                min={200}
                max={460}
                value={settings.sidebarWidth}
                onChange={(e) => void onPatch({ sidebarWidth: Number(e.target.value) })}
              />
              <span className="slider-val">{settings.sidebarWidth}px</span>
            </div>
          </div>
        </>
      )}

      {tab === 'terminal' && (
        <>
          <div className="field">
            <label className="field-label">字号</label>
            <div className="slider-row">
              <input
                type="range"
                min={10}
                max={26}
                value={settings.terminalFontSize}
                onChange={(e) => void onPatch({ terminalFontSize: Number(e.target.value) })}
              />
              <span className="slider-val">{settings.terminalFontSize}px</span>
            </div>
            <div className="field-help">也可在终端内用 Ctrl + 加号 / 减号 / 0 临时缩放。</div>
          </div>
          <div className="field">
            <label className="field-label">等宽字体（支持中英文对齐）</label>
            <input
              className="input"
              value={settings.terminalFontFamily}
              onChange={(e) => void onPatch({ terminalFontFamily: e.target.value })}
            />
            <div className="field-help">建议使用 Cascadia Mono / Consolas / Sarasa Mono SC 等。</div>
          </div>
          <button
            className="btn ghost"
            onClick={() =>
              void onPatch({
                terminalFontSize: DEFAULT_SETTINGS.terminalFontSize,
                terminalFontFamily: DEFAULT_SETTINGS.terminalFontFamily
              })
            }
          >
            恢复默认
          </button>
        </>
      )}

      {tab === 'cli' && (
        <>
          <div className="stat-grid">
            <div className="stat">
              <div className="stat-k">状态</div>
              <div className="stat-v">{cli?.found ? '已找到' : '未找到'}</div>
            </div>
            <div className="stat">
              <div className="stat-k">版本</div>
              <div className="stat-v">{cli?.version || '—'}</div>
            </div>
            <div className="stat" style={{ gridColumn: '1 / -1' }}>
              <div className="stat-k">启动程序</div>
              <div className="stat-v" title={cli?.executable || ''}>
                {cli?.executable || '—'}
              </div>
            </div>
            <div className="stat" style={{ gridColumn: '1 / -1' }}>
              <div className="stat-k">来源</div>
              <div className="stat-v muted">
                {cli?.source === 'settings'
                  ? '设置中指定'
                  : cli?.source === 'npm-global-native'
                    ? 'npm 全局目录中的原生 claude.exe'
                    : cli?.source === 'path-scan'
                      ? 'PATH 扫描'
                      : cli?.source === 'npm-global-node-entry'
                        ? 'node.exe 运行 npm 入口'
                        : '未找到'}
              </div>
            </div>
          </div>
          <div className="row-gap" style={{ marginBottom: 14 }}>
            <button
              className="btn ghost"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                await onRedetect()
                setBusy(false)
              }}
            >
              {busy ? '检测中…' : '重新检测 CLI'}
            </button>
            <button
              className="btn ghost"
              onClick={async () => {
                const p = await onPickExecutable()
                if (p) await onRedetect()
              }}
            >
              手动选择 claude.exe
            </button>
            <button className="btn subtle" onClick={onRevealLogs}>
              打开日志目录
            </button>
          </div>
          <div className="note">
            日志默认不记录你的输入正文、终端全文、环境变量或凭据。ClaudeDesk 不保存任何密钥，
            也不修改 ~/.claude 下的任何文件。
          </div>
        </>
      )}
    </Dialog>
  )
}

// =========================================================== about / diag

export interface AboutProps extends DialogProps {
  app: AppInfo | null
  diag: DiagInfo | null
}

export function AboutDialog({ app, diag, onClose }: AboutProps): React.JSX.Element {
  return (
    <Dialog title="关于 ClaudeDesk" desc="本地桌面外壳 · 驱动你本机已安装的 Claude Code CLI。" onClose={onClose}>
      <div className="stat-grid">
        <div className="stat">
          <div className="stat-k">应用版本</div>
          <div className="stat-v">{app?.version || '—'}</div>
        </div>
        <div className="stat">
          <div className="stat-k">平台</div>
          <div className="stat-v">{app?.platform || '—'}</div>
        </div>
        <div className="stat">
          <div className="stat-k">Electron</div>
          <div className="stat-v">{app?.electron || '—'}</div>
        </div>
        <div className="stat">
          <div className="stat-k">Node</div>
          <div className="stat-v">{app?.node || '—'}</div>
        </div>
        <div className="stat">
          <div className="stat-k">会话数 / 运行中</div>
          <div className="stat-v">
            {diag ? `${diag.sessionCount} / ${diag.liveCount}` : '—'}
          </div>
        </div>
        <div className="stat">
          <div className="stat-k">数据目录</div>
          <div className="stat-v" title={app?.userData || ''}>
            {app?.userData || '—'}
          </div>
        </div>
      </div>
      <div className="note">
        所有会话均为本机真实 Claude Code 交互会话（ConPTY 常驻 PTY），不是模拟输出，
        也不使用 <code>claude -p</code> 或任何模型 API。斜杠命令、Skills、MCP 与权限审批
        全部由原生 CLI 提供。
      </div>
    </Dialog>
  )
}

// =========================================================== model info

export interface ModelInfoProps extends DialogProps {
  view: ModelView | null
}

export function ModelInfoDialog({ view, onClose }: ModelInfoProps): React.JSX.Element {
  return (
    <Dialog title="当前模型" onClose={onClose}>
      <div className="kv">
        <span className="kv-k">模型标识</span>
        <span className="kv-v">{view?.modelName || '（未读取到具体标识）'}</span>
      </div>
      <div className="kv">
        <span className="kv-k">来源</span>
        <span className="kv-v">{view?.sourceNote || '—'}</span>
      </div>
      {!view?.verified && (
        <div className="note warn" style={{ marginTop: 12 }}>
          ClaudeDesk 尚未实现当前模型与原生 /model 选择器的自动同步。请在原生输入区使用
          <code> /model </code> 查看或切换，这里不会伪造模型名。
        </div>
      )}
      <div className="note" style={{ marginTop: 12 }}>
        切换模型请使用原生 <code>/model</code> 选择器：它会保留当前会话与上下文。ClaudeDesk
        不会通过重启会话假装切换，也不会修改你的全局配置。
      </div>
    </Dialog>
  )
}

// =========================================================== task

export interface TaskProps extends DialogProps {
  session: SessionMeta
  onSave: (taskTitle: string | null, done: boolean) => Promise<void>
}

export function TaskDialog({ session, onSave, onClose }: TaskProps): React.JSX.Element {
  const [title, setTitle] = useState(session.taskTitle || session.title)
  const [done, setDone] = useState(!!session.taskDone)
  const [busy, setBusy] = useState(false)

  return (
    <Dialog
      title="会话级任务"
      desc="这是 ClaudeDesk 自己维护的任务，方便跨项目跟踪；它不是 CLI 的原生后台任务。"
      onClose={onClose}
    >
      <div className="kv">
        <span className="kv-k">项目</span>
        <span className="kv-v">{basename(session.cwd)}</span>
      </div>
      <div className="kv" style={{ marginBottom: 12 }}>
        <span className="kv-k">会话</span>
        <span className="kv-v">{session.title}</span>
      </div>
      <div className="field">
        <label className="field-label">任务标题</label>
        <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="switch-row">
        <div className="switch-text">
          <div className="switch-title">标记为已完成</div>
          <div className="switch-sub">仅影响 ClaudeDesk 任务列表，不向 CLI 发送任何内容。</div>
        </div>
        <input type="checkbox" checked={done} onChange={(e) => setDone(e.target.checked)} />
      </div>
      <div className="dialog-foot" style={{ padding: '12px 0 0', borderTop: 'none' }}>
        <button
          className="btn subtle"
          onClick={async () => {
            setBusy(true)
            await onSave(null, false)
            setBusy(false)
          }}
          disabled={busy}
        >
          移除任务标记
        </button>
        <div className="spacer" />
        <button className="btn subtle" onClick={onClose}>
          取消
        </button>
        <button
          className="btn primary"
          disabled={busy || !title.trim()}
          onClick={async () => {
            setBusy(true)
            await onSave(title.trim(), done)
            setBusy(false)
          }}
        >
          保存
        </button>
      </div>
    </Dialog>
  )
}

// =========================================================== shared shell

export function Dialog({
  title,
  desc,
  wide,
  onClose,
  children
}: {
  title: string
  desc?: string
  wide?: boolean
  onClose: () => void
  children: React.ReactNode
}): React.JSX.Element {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={'dialog' + (wide ? ' wide' : '')} role="dialog" aria-modal="true">
        <div className="dialog-head">
          <div className="dialog-head-text">
            <div className="dialog-title">{title}</div>
            {desc && <div className="dialog-desc">{desc}</div>}
          </div>
          <button className="icon-btn" title="关闭" onClick={onClose}>
            <IconClose />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
      </div>
    </div>
  )
}

/** Small helper re-exported for dialogs that need an inline external-link row. */
export function ExternalRow({ label, onClick }: { label: string; onClick: () => void }): React.JSX.Element {
  return (
    <button className="btn subtle" onClick={onClick} style={{ gap: 6 }}>
      <IconExternal width={12} height={12} />
      {label}
    </button>
  )
}
