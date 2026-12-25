/**
 * 外观与终端 (PLAN_03 §2.3) — every ClaudeDesk-owned display setting in one page.
 *
 * All of it is OUR configuration file (`claudedesk-settings.json` in the app's own
 * userData directory). Nothing on this page touches `~/.claude`, the terminal's font
 * metrics beyond the xterm instance, or any CLI behaviour.
 */

import type { AppSettings, TerminalDock } from '@shared/types'
import {
  DEFAULT_SETTINGS,
  INSPECTOR_WIDTH_MAX,
  INSPECTOR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN
} from '@shared/types'
import { IconDockBottom, IconDockRight, IconDockStage } from '../icons'

interface Props {
  settings: AppSettings
  onPatch: (patch: Partial<AppSettings>) => Promise<void>
}

const DOCK_OPTIONS: Array<{ d: TerminalDock; label: string; Icon: typeof IconDockStage }> = [
  { d: 'stage', label: '跟随中央舞台', Icon: IconDockStage },
  { d: 'right', label: '停靠到右侧', Icon: IconDockRight },
  { d: 'bottom', label: '停靠到底部', Icon: IconDockBottom }
]

/** Window-level shortcuts, mirroring the handler in App.tsx exactly. */
const SHORTCUTS: Array<{ keys: string; what: string; note?: string }> = [
  { keys: 'Ctrl+1', what: '会话：展开项目/会话侧栏并聚焦会话列表' },
  { keys: 'Ctrl+2', what: '工作区文件：收起侧栏并切到检查器的「文件」页' },
  { keys: 'Ctrl+3', what: '任务与历史：切到侧栏的任务页' },
  { keys: 'Ctrl+4', what: '运营商与配置：打开本设置中心（模型与运营商页）' },
  { keys: 'Ctrl+N', what: '新建对话（选择项目目录）' },
  { keys: 'Ctrl+H', what: '历史会话（只读本机会话索引，用原生 --resume 恢复）' },
  { keys: 'Ctrl+,', what: '打开本设置中心' },
  { keys: 'Ctrl+B', what: '折叠/展开左侧项目侧栏', note: '终端聚焦时让给 CLI（原生 Ctrl+B 有含义）' },
  { keys: 'Ctrl+J', what: '折叠/展开右侧检查器', note: '终端聚焦时让给 CLI（原生 Ctrl+J 是换行）' },
  { keys: 'Ctrl+`', what: '在「对话」与「原生终端」之间切换', note: '终端始终挂载，进程不重启' },
  { keys: 'Ctrl + / - / 0', what: '终端字号增减与复位（在原生终端内）', note: '由原生终端自己处理' }
]

export default function AppearancePage({ settings, onPatch }: Props): React.JSX.Element {
  const setTheme = (theme: AppSettings['theme']): void => void onPatch({ theme })

  return (
    <div className="set-page">
      <div className="set-page-head">
        <div>
          <h3>外观与终端</h3>
          <p className="set-page-sub">
            这些设置只影响 ClaudeDesk 自身的显示，保存在应用自己的 userData 目录，
            <strong>不改动</strong>本机 CLI 的全局配置或登录状态。
          </p>
        </div>
      </div>

      <div className="section-label">主题</div>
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

      <div className="section-label">面板尺寸</div>
      <div className="field">
        <label className="field-label">左侧项目侧栏</label>
        <div className="slider-row">
          <input
            type="range"
            min={SIDEBAR_WIDTH_MIN}
            max={SIDEBAR_WIDTH_MAX}
            value={settings.sidebarWidth}
            onChange={(e) => void onPatch({ sidebarWidth: Number(e.target.value) })}
          />
          <span className="slider-val">{settings.sidebarWidth}px</span>
        </div>
        <div className="field-help">
          也可直接拖动侧栏右边缘调整（{SIDEBAR_WIDTH_MIN}–{SIDEBAR_WIDTH_MAX}px）。
        </div>
      </div>
      <div className="field">
        <label className="field-label">右侧检查器</label>
        <div className="slider-row">
          <input
            type="range"
            min={INSPECTOR_WIDTH_MIN}
            max={INSPECTOR_WIDTH_MAX}
            value={settings.inspectorWidth}
            onChange={(e) => void onPatch({ inspectorWidth: Number(e.target.value) })}
          />
          <span className="slider-val">{settings.inspectorWidth}px</span>
        </div>
        <div className="field-help">
          也可拖动检查器左边缘调整（{INSPECTOR_WIDTH_MIN}–{INSPECTOR_WIDTH_MAX}px）。
        </div>
      </div>

      <div className="section-label">默认视图模式</div>
      <div className="seg">
        {(['chat', 'split', 'terminal'] as const).map((m) => (
          <button
            key={m}
            className={'seg-btn' + (settings.defaultViewMode === m ? ' active' : '')}
            onClick={() => void onPatch({ defaultViewMode: m })}
          >
            {m === 'chat' ? '对话' : m === 'split' ? '分屏' : '终端'}
          </button>
        ))}
      </div>
      <div className="field-help">
        启动时使用的界面。任何模式下原生终端都保持常驻挂载，切换不会重启会话进程。
      </div>

      <div className="section-label">原生终端停靠</div>
      <div className="row-gap">
        {DOCK_OPTIONS.map(({ d, label, Icon }) => (
          <button
            key={d}
            className={'btn ghost' + (settings.terminalDock === d ? ' on' : '')}
            aria-pressed={settings.terminalDock === d}
            onClick={() => void onPatch({ terminalDock: d })}
          >
            <Icon width={13} height={13} /> {label}
          </button>
        ))}
      </div>
      <div className="field-help">
        停靠只改变终端的位置，不重启进程：右侧/底部停靠时，即使处于「对话」模式终端也保持可见。
      </div>

      <div className="section-label">终端字体</div>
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
        恢复默认字体
      </button>

      <div className="switch-row">
        <div className="switch-text">
          <div className="switch-title">默认展开思考过程</div>
          <div className="switch-sub">
            打开后，助手记录里的 reasoning 块默认展开（只是显示；记录本身不会被修改）。
          </div>
        </div>
        <input
          type="checkbox"
          checked={settings.showThinking}
          onChange={(e) => void onPatch({ showThinking: e.target.checked })}
        />
      </div>

      <div className="section-label">快捷键总览</div>
      <div className="kbd-table">
        {SHORTCUTS.map((s) => (
          <div className="kbd-row" key={s.keys}>
            <span className="kbd">{s.keys}</span>
            <span className="kbd-what">
              {s.what}
              {s.note && <span className="kbd-note">（{s.note}）</span>}
            </span>
          </div>
        ))}
      </div>
      <div className="note" style={{ marginTop: 10 }}>
        终端获得焦点时，ClaudeDesk 不会抢占 Ctrl+J / Ctrl+B 等原生 CLI 有含义的组合键；
        所有 <span className="mono">/</span> 斜杠命令、权限审批与中文输入都直接由原生 CLI 处理，ClaudeDesk 不实现也不拦截。
      </div>
    </div>
  )
}
