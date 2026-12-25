/**
 * 诊断与日志 (PLAN_03 §2.3).
 *
 * CLI resolution, log location, and a "copy a scrubbed diagnostic report" action.
 *
 * The report is built from values this app already holds (`app:info`, `diag:get`, the
 * display settings) and then passed through a scrubber that removes anything shaped like
 * an API key or bearer token BEFORE it reaches the clipboard. Nothing here reads the
 * user's environment, their credential store or their transcripts.
 */

import { useCallback, useState } from 'react'
import type { AppSettings, CliInfo } from '@shared/types'
import type { AppInfo, DiagInfo } from '../../api'
import { IconCopy, IconExternal, IconRefresh } from '../icons'

interface Props {
  settings: AppSettings
  cli: CliInfo | null
  app: AppInfo | null
  diag: DiagInfo | null
  onRedetect: () => Promise<void>
  onPickExecutable: () => Promise<string | null>
  onRevealLogs: () => void
  onCopy: (text: string) => Promise<boolean>
  onToast: (kind: 'info' | 'ok' | 'err', text: string) => void
}

const SOURCE_LABEL: Record<CliInfo['source'], string> = {
  settings: '设置中指定',
  'npm-global-native': 'npm 全局目录中的原生 claude.exe',
  'npm-global-node-entry': 'node.exe 运行 npm 入口',
  'path-scan': 'PATH 扫描',
  'not-found': '未找到'
}

/** Belt-and-braces scrubber: the diagnostic payload is secret-free by construction. */
function scrubSecrets(text: string): string {
  return text
    .replace(/sk-[A-Za-z0-9_-]{6,}/g, '[redacted]')
    .replace(/((?:api[_-]?key|auth[_-]?token|token|password|secret)\s*[:=]\s*)\S+/gi, '$1[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [redacted]')
}

export default function DiagnosticsPage({
  settings,
  cli,
  app,
  diag,
  onRedetect,
  onPickExecutable,
  onRevealLogs,
  onCopy,
  onToast
}: Props): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const buildReport = useCallback((): string => {
    const lines: string[] = [
      '# ClaudeDesk 诊断信息（已脱敏）',
      `生成时间: ${new Date().toISOString()}`,
      '',
      '## 应用',
      `版本: ${app?.version ?? '—'}`,
      `Electron: ${app?.electron ?? '—'} / Chrome: ${app?.chrome ?? '—'} / Node: ${app?.node ?? '—'}`,
      `平台: ${app?.platform ?? '—'}`,
      `数据目录: ${app?.userData ?? '—'}`,
      `日志目录: ${app?.logDir ?? '—'}`,
      '',
      '## CLI',
      `状态: ${cli?.found ? '已找到' : '未找到'}`,
      `启动程序: ${cli?.executable ?? '—'}`,
      `基础参数数: ${cli?.baseArgs.length ?? 0}`,
      `版本: ${cli?.version ?? '—'}`,
      `来源: ${cli ? SOURCE_LABEL[cli.source] : '—'}`,
      '',
      '## 会话与进程',
      `会话数: ${diag?.sessionCount ?? '—'} / 运行中: ${diag?.liveCount ?? '—'}`,
      `运行中的 PTY: ${(diag?.live || []).map((l) => `${l.id.slice(0, 8)} pid=${l.pid ?? '—'} ${l.cols ?? '?'}x${l.rows ?? '?'}`).join('; ') || '（无）'}`,
      `记录监听器: ${(diag?.watchers || []).map((w) => `${w.id.slice(0, 8)} bound=${w.bound}`).join('; ') || '（无）'}`,
      `工作区监听: ${diag?.workspaceWatch ? `${diag.workspaceWatch.cwd} (${diag.workspaceWatch.mode})` : '（未订阅）'}`,
      '',
      '## 显示设置',
      `主题: ${settings.theme}`,
      `默认视图: ${settings.defaultViewMode}`,
      `终端停靠: ${settings.terminalDock}`,
      `终端字体: ${settings.terminalFontFamily} @ ${settings.terminalFontSize}px`,
      `侧栏/检查器宽度: ${settings.sidebarWidth}px / ${settings.inspectorWidth}px`,
      '',
      '说明: 本报告不含任何密钥、环境变量、输入正文或终端全文；如有疑似密钥已替换为 [redacted]。'
    ]
    return scrubSecrets(lines.join('\n'))
  }, [app, cli, diag, settings])

  const copy = useCallback(async (): Promise<void> => {
    const ok = await onCopy(buildReport())
    if (!ok) {
      onToast('err', '复制失败（剪贴板不可用）')
      return
    }
    setCopied(true)
    onToast('ok', '已复制脱敏诊断信息')
    setTimeout(() => setCopied(false), 1500)
  }, [buildReport, onCopy, onToast])

  return (
    <div className="set-page">
      <div className="set-page-head">
        <div>
          <h3>诊断与日志</h3>
          <p className="set-page-sub">
            ClaudeDesk 的日志只记录结构化事件：<strong>不含</strong>你的输入正文、终端全文、环境变量或任何凭据。
          </p>
        </div>
        <button className="btn ghost" onClick={() => void copy()}>
          <IconCopy width={12} height={12} /> {copied ? '已复制' : '复制脱敏诊断信息'}
        </button>
      </div>

      <div className="section-label">本机 Claude Code CLI</div>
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
          <div className="stat-v mono ellip" title={cli?.executable || ''}>
            {cli?.executable || '—'}
          </div>
        </div>
        <div className="stat" style={{ gridColumn: '1 / -1' }}>
          <div className="stat-k">来源</div>
          <div className="stat-v muted">{cli ? SOURCE_LABEL[cli.source] : '—'}</div>
        </div>
      </div>
      <div className="row-gap" style={{ marginTop: 10, marginBottom: 14 }}>
        <button
          className="btn ghost"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            await onRedetect()
            setBusy(false)
          }}
        >
          <IconRefresh width={12} height={12} /> {busy ? '检测中…' : '重新检测 CLI'}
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
        <button className="btn ghost" onClick={onRevealLogs}>
          <IconExternal width={12} height={12} /> 打开日志目录
        </button>
      </div>

      {cli && cli.candidatesTried.length > 0 && (
        <>
          <div className="section-label">已尝试的查找位置（只读）</div>
          <div className="path-list">
            {cli.candidatesTried.slice(0, 12).map((p) => (
              <div className="path-row-item mono" key={p} title={p}>
                {p}
              </div>
            ))}
          </div>
        </>
      )}

      <div className="section-label">运行时</div>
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
          <div className="stat-k">Electron / Node</div>
          <div className="stat-v">
            {app?.electron || '—'} / {app?.node || '—'}
          </div>
        </div>
        <div className="stat">
          <div className="stat-k">会话数 / 运行中</div>
          <div className="stat-v">{diag ? `${diag.sessionCount} / ${diag.liveCount}` : '—'}</div>
        </div>
        <div className="stat" style={{ gridColumn: '1 / -1' }}>
          <div className="stat-k">数据目录</div>
          <div className="stat-v mono ellip" title={app?.userData || ''}>
            {app?.userData || '—'}
          </div>
        </div>
        <div className="stat" style={{ gridColumn: '1 / -1' }}>
          <div className="stat-k">日志目录</div>
          <div className="stat-v mono ellip" title={app?.logDir || ''}>
            {app?.logDir || '—'}
          </div>
        </div>
      </div>

      <div className="section-label">安全设置（不可从界面放宽）</div>
      <div className="note">
        <div>· <span className="mono">contextIsolation: true</span>、<span className="mono">sandbox: true</span>、<span className="mono">nodeIntegration: false</span></div>
        <div>· 渲染进程只看到 preload 暴露的窄接口；工作区读取一律只接受<strong>相对路径</strong>并在主进程做越界校验</div>
        <div>· 只结束本应用自己创建的子进程，绝不按进程名批量结束</div>
        <div>· 密钥不落盘：绑定运营商时写入的是指向你本机凭据库的 helper 引用</div>
      </div>
    </div>
  )
}
