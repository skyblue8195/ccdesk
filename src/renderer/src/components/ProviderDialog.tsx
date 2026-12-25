/**
 * 运营商（Provider）选择器。
 *
 * Purpose (user request): "给 claude code 加上切换模型的时候，可以看到运营商",
 * and "把当前 dsh 的全部模型配置移给 claude code … 防止某一个 key 承担过多的任务".
 *
 * Honesty rules baked into this UI:
 *  - Every operator and model shown comes from the user's own dsh configuration.
 *    Nothing is invented.
 *  - An operator whose endpoint does not speak the Anthropic Messages protocol is
 *    shown as 不可绑定 with the reason, rather than offered and then failing.
 *  - No key is ever displayed. We only say whether a credential exists locally.
 *  - Changing an operator on a RUNNING session is refused with the reason: the
 *    endpoint is fixed for the lifetime of a CLI process.
 */

import type { ProviderInfo } from '@shared/types'
import { Dialog } from './Dialogs'

export interface ProviderDialogProps {
  providers: ProviderInfo[]
  currentProviderId: string | null
  currentModel: string | null
  /** title of the session being configured, for context in the header. */
  sessionTitle: string
  live: boolean
  busy: boolean
  onPick: (providerId: string, model: string) => void
  onUnbind: () => void
  onClose: () => void
}

export default function ProviderDialog({
  providers,
  currentProviderId,
  currentModel,
  sessionTitle,
  live,
  busy,
  onPick,
  onUnbind,
  onClose
}: ProviderDialogProps): React.JSX.Element {
  const bindable = providers.filter((p) => p.bindable)
  const others = providers.filter((p) => !p.bindable)

  return (
    <Dialog
      title="切换运营商 / 模型"
      desc={`会话：${sessionTitle}${live ? '（正在运行）' : ''} · 来源于你本机 dsh 的运营商配置`}
      wide
      onClose={onClose}
    >
      {live && (
        <div className="callout warn">
          该会话正在运行。Claude Code 的接口地址在进程启动时就已固定，因此
          <strong>不会为了切换运营商而重启进程</strong>。请先停止该会话，再在此选择运营商，然后「继续该会话」即可生效。
        </div>
      )}

      <div className="section-label">可绑定的运营商</div>
      {bindable.length === 0 && (
        <div className="empty-note">本机没有可用于原生 Claude Code 的运营商端点。</div>
      )}

      {bindable.map((p) => {
        const isCurrent = p.id === currentProviderId
        return (
          <div key={p.id} className={'prov-row' + (isCurrent ? ' current' : '')}>
            <div className="prov-head">
              <div className="prov-name">
                {p.name}
                {isCurrent && <span className="tag ok">当前使用</span>}
              </div>
              <div className="prov-meta">
                <span className="mono">{p.anthropicBaseUrl}</span>
                <span className="dot-sep">·</span>
                <span>密钥 {p.credentialRef}</span>
                <span className={'tag ' + (p.credentialPresent ? 'ok' : 'err')}>
                  {p.credentialPresent ? '本机已配置' : '缺少密钥'}
                </span>
              </div>
            </div>
            <div className="prov-note">{p.note}</div>
            <div className="prov-models">
              {p.models.map((m) => {
                const active = isCurrent && m.id === currentModel
                const denied = m.available === false
                return (
                  <button
                    key={m.id}
                    className={'model-chip' + (active ? ' active' : '') + (denied ? ' readonly' : '')}
                    disabled={busy || !p.credentialPresent || (live && isCurrent) || denied}
                    title={
                      m.name +
                      '（' +
                      m.id +
                      '）' +
                      (denied
                        ? ' · ' + (m.unavailableReason || '当前不可用')
                        : live && isCurrent
                          ? ' · 运行中不可切换，请先停止会话'
                          : '')
                    }
                    onClick={() => onPick(p.id, m.id)}
                  >
                    {m.name}
                    {denied && <span className="tag warn"> 不可用</span>}
                  </button>
                )
              })}
            </div>
          </div>
        )
      })}

      {others.length > 0 && (
        <>
          <div className="section-label">其它 dsh 运营商（原生 CLI 不可绑定）</div>
          {others.map((p) => (
            <div key={p.id} className="prov-row disabled">
              <div className="prov-head">
                <div className="prov-name">{p.name}</div>
                <div className="prov-meta">
                  <span className="mono">{p.dshBaseUrl}</span>
                  <span className={'tag ' + (p.credentialPresent ? 'ok' : 'err')}>
                    {p.credentialPresent ? '本机已配置' : '缺少密钥'}
                  </span>
                  <span className="tag warn">不可绑定</span>
                </div>
              </div>
              <div className="prov-note">{p.note}</div>
              <div className="prov-models">
                {p.models.map((m) => (
                  <span key={m.id} className="model-chip readonly" title={m.name}>
                    {m.name}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </>
      )}

      <div className="dialog-foot">
        {currentProviderId && (
          <button className="btn subtle" onClick={onUnbind} disabled={busy || live}>
            取消绑定（跟随本机默认）
          </button>
        )}
        <div className="spacer" />
        <button className="btn ghost" onClick={onClose}>
          关闭
        </button>
      </div>
    </Dialog>
  )
}
