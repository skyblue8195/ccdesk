/**
 * Model + operator (运营商) control, docked into the workspace header.
 *
 * Contract (strict, from the brief):
 *  - Show the REAL concrete model identifier whenever we can read one.
 *  - Never show a bare family alias as if it were the model.
 *  - When we cannot read a concrete id, show "模型 · 打开选择器" and state plainly
 *    that automatic sync is not implemented. Never invent a value.
 *  - Switching is delegated to the native /model selector; we never restart the
 *    session to fake a switch.
 *
 * The dock also shows WHICH operator is paying for this session — the one bound
 * from the user's dsh config, or the one matching the machine's global endpoint —
 * so a single key can be kept from carrying every session.
 *
 * PLAN_01 moved this control from a floating bottom-right bubble into the workspace
 * header: the header already carries the session identity and connection state,
 * and PLAN_02 needs the bottom of the stage free for its Composer. Class names are
 * unchanged (`.model-dock`, `.provider-btn`, `.model-btn`, `.model-label`) because
 * the acceptance suites address them.
 *
 * The label now prefers the model the session's newest turn ACTUALLY used, read
 * live from the CLI's own transcript (`liveModel`). When that value is present the
 * dock says "已同步" and, if it differs from the configured model, flags the
 * difference — the honest signal that a native /model switch took effect.
 */

import type { ModelView } from '../api'
import { displayModelName } from '../lib/format'

interface Props {
  view: ModelView | null
  loading: boolean
  /** Opens the native /model selector inside the PTY. */
  onOpen: () => void
  /** Opens the operator picker (dsh operators). */
  onProvider: () => void
  onInfo: () => void
}

export default function ModelDock({
  view,
  loading,
  onOpen,
  onProvider,
  onInfo
}: Props): React.JSX.Element {
  const hasReal = !!view?.modelName
  const label = hasReal ? displayModelName(view!.modelName!) : '模型 · 打开选择器'
  const provider = view?.providerName || null
  // A live value read from the CLI's own transcript is the strongest evidence we
  // hold; it means the control is genuinely in sync, not merely configured.
  const synced = !!view?.liveModel
  const drifted = !!view?.liveModelDiffers

  const providerTitle = view?.providerBound
    ? `本会话已绑定运营商：${provider}\n端点：${view?.providerBaseUrl || '—'}\n点击可更换运营商或模型`
    : provider
      ? `运营商：${provider}（跟随本机全局端点）\n点击可从 dsh 运营商中选择一个绑定到本会话`
      : '未能识别运营商。点击可从本机 dsh 运营商中选择一个绑定到本会话。'

  const modelTitle =
    view?.sourceNote ||
    '打开原生 /model 选择器'

  return (
    <div className="model-dock">
      <button
        className={'provider-btn' + (view?.providerBound ? ' bound' : '')}
        title={providerTitle}
        onClick={onProvider}
      >
        <span className="provider-k">运营商</span>
        <span className="provider-v">{provider || '未识别'}</span>
        {view?.providerBound && <span className="tag ok">已绑定</span>}
      </button>

      <button
        className={'model-btn' + (hasReal ? '' : ' fallback')}
        title={modelTitle}
        onClick={onOpen}
        disabled={loading}
      >
        {loading && <span className="spin" />}
        <span className="model-label">{label}</span>
        {synced ? (
          <span className={'model-synced' + (drifted ? ' drift' : '')}>
            {drifted ? '与配置不同·已同步' : '已同步'}
          </span>
        ) : (
          !hasReal && <span className="model-unverified">未自动同步</span>
        )}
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
