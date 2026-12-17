/**
 * Bottom-right model control.
 *
 * Contract (strict, from the brief):
 *  - Show the REAL concrete model identifier whenever we can read one.
 *  - Never show a bare family alias as if it were the model.
 *  - When we cannot read a concrete id, show "模型 · 打开选择器" and state plainly
 *    that automatic sync is not implemented. Never invent a value.
 *  - Switching is delegated to the native /model selector; we never restart the
 *    session to fake a switch.
 *
 * Extension (user request): "给 claude code 加上切换模型的时候，可以看到运营商".
 * The dock now also shows WHICH operator (运营商) is paying for this session —
 * the one bound from the user's dsh config, or the one matching the machine's
 * global endpoint — so a single key can be kept from carrying every session.
 */

import type { ModelView } from '../api'
import { displayModelName } from '../lib/format'

interface Props {
  view: ModelView | null
  loading: boolean
  connLabel: string
  connClass: 'ok' | 'warn' | 'err' | 'idle'
  cwd: string
  shortPath: string
  /** Opens the native /model selector inside the PTY. */
  onOpen: () => void
  /** Opens the operator picker (dsh operators). */
  onProvider: () => void
  onInfo: () => void
}

export default function ModelDock({
  view,
  loading,
  connLabel,
  connClass,
  cwd,
  shortPath,
  onOpen,
  onProvider,
  onInfo
}: Props): React.JSX.Element {
  const hasReal = !!view?.modelName
  const label = hasReal ? displayModelName(view!.modelName!) : '模型 · 打开选择器'
  const provider = view?.providerName || null

  const providerTitle = view?.providerBound
    ? `本会话已绑定运营商：${provider}\n端点：${view?.providerBaseUrl || '—'}\n点击可更换运营商或模型`
    : provider
      ? `运营商：${provider}（跟随本机全局端点）\n点击可从 dsh 运营商中选择一个绑定到本会话`
      : '未能识别运营商。点击可从本机 dsh 配置中选择一个运营商绑定到本会话。'

  return (
    <div className="model-dock">
      <span className="chip" title={cwd}>
        <span className={'dot ' + connClass} />
        <span
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: 11,
            maxWidth: 220,
            overflow: 'hidden',
            textOverflow: 'ellipsis'
          }}
        >
          {shortPath}
        </span>
        <span style={{ color: 'var(--text-tertiary)' }}>·</span>
        <span>{connLabel}</span>
      </span>

      <button className={'provider-btn' + (view?.providerBound ? ' bound' : '')} title={providerTitle} onClick={onProvider}>
        <span className="provider-k">运营商</span>
        <span className="provider-v">{provider || '未识别'}</span>
        {view?.providerBound && <span className="tag ok">已绑定</span>}
      </button>

      <button
        className={'model-btn' + (hasReal ? '' : ' fallback')}
        title={view?.sourceNote || '打开原生 /model 选择器'}
        onClick={onOpen}
        disabled={loading}
      >
        {loading && <span className="spin" />}
        <span className="model-label">{label}</span>
        {!hasReal && <span className="model-unverified">未自动同步</span>}
        <span className="caret">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>

      <button className="icon-btn" title="模型与运营商说明" onClick={onInfo}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 11v5M12 8h.01" />
        </svg>
      </button>
    </div>
  )
}
