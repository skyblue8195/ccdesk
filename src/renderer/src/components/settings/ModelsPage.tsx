/**
 * 模型与运营商 (PLAN_03 §2.3).
 *
 * Read-only inventory of the operators the user already maintains in dsh, plus the one
 * action that actually changes anything: binding one operator to the CURRENT session
 * (which routes through the existing per-session settings file — never a credential
 * written by us).
 *
 * Honesty rules carried over from ProviderDialog, and extended:
 *   - an operator whose endpoint was not measured to speak the Anthropic Messages
 *     protocol is shown as 不可绑定 with the measured reason, not offered and then failed;
 *   - a model the operator's own endpoint refused (`MODEL_DENIED`) stays visible and
 *     says why it cannot be picked;
 *   - no credential value is displayed anywhere — only whether one exists locally;
 *   - the connectivity test reports the operator's own answer (HTTP status + whether the
 *     reply was Anthropic-shaped) and nothing about the key.
 */

import { useState } from 'react'
import type { ProviderInfo, ProviderProbeResult, SessionMeta } from '@shared/types'
import type { ModelView } from '../../api'
import { displayModelName } from '../../lib/format'
import { IconPlugSmall, IconRefresh, IconWarn } from '../icons'

interface Props {
  providers: ProviderInfo[]
  session: SessionMeta | null
  modelView: ModelView | null
  live: boolean
  busy: boolean
  onOpenProviderDialog: () => void
  onUnbind: () => void
  onReload: () => Promise<void>
  onProbe: (providerId: string) => Promise<ProviderProbeResult | null>
}

export default function ModelsPage({
  providers,
  session,
  modelView,
  live,
  busy,
  onOpenProviderDialog,
  onUnbind,
  onReload,
  onProbe
}: Props): React.JSX.Element {
  const [probing, setProbing] = useState<string | null>(null)
  const [results, setResults] = useState<Record<string, ProviderProbeResult>>({})
  const [reloading, setReloading] = useState(false)

  const bindable = providers.filter((p) => p.bindable)
  const others = providers.filter((p) => !p.bindable)

  const runProbe = async (p: ProviderInfo): Promise<void> => {
    setProbing(p.id)
    const r = await onProbe(p.id)
    setProbing(null)
    if (r) setResults((prev) => ({ ...prev, [p.id]: r }))
  }

  return (
    <div className="set-page">
      <div className="set-page-head">
        <div>
          <h3>模型与运营商</h3>
          <p className="set-page-sub">
            运营商来自你本机 dsh 的配置（<span className="mono">~/.dsh/profiles/desktop/cordis.patch.yml</span>
            ）。ClaudeDesk 只读取它，不修改；绑定时写入的是指向本机凭据库的 helper 引用，
            <strong>不落盘任何密钥</strong>。
          </p>
        </div>
        <button
          className="btn ghost"
          disabled={reloading}
          onClick={async () => {
            setReloading(true)
            await onReload()
            setReloading(false)
          }}
        >
          <IconRefresh width={12} height={12} /> {reloading ? '重读中…' : '重读 dsh 配置'}
        </button>
      </div>

      <div className="callout">
        <strong>当前会话</strong>
        {session ? (
          <>
            <div className="row-gap" style={{ marginTop: 6 }}>
              <span className="chip">
                <span className={'dot ' + (live ? 'ok' : 'idle')} />
                {session.title}
              </span>
              <span className="chip">
                模型 · {modelView?.modelName ? displayModelName(modelView.modelName) : '未读取到'}
              </span>
              <span className="chip">
                运营商 · {modelView?.providerName || '跟随 CLI 全局配置'}
              </span>
            </div>
            <div className="row-gap" style={{ marginTop: 8 }}>
              <button className="btn ghost" disabled={busy} onClick={onOpenProviderDialog}>
                <IconPlugSmall width={12} height={12} /> 为当前会话绑定运营商…
              </button>
              {modelView?.providerBound && (
                <button className="btn subtle" disabled={busy} onClick={onUnbind}>
                  解除绑定（回到 CLI 全局配置）
                </button>
              )}
            </div>
            {live && modelView?.providerBound === false && (
              <div className="set-hint">
                该会话正在运行：原生 CLI 的接口地址在进程启动时就已固定，因此
                <strong>不会为了切换运营商而重启进程</strong>。
              </div>
            )}
          </>
        ) : (
          <div className="set-hint">未选择会话。运营商是<strong>按会话绑定</strong>的；请先打开一个会话。</div>
        )}
      </div>

      {providers.length === 0 && (
        <div className="empty-note">
          未在本机读取到 dsh 运营商配置。
          <p>
            已查找 <span className="mono">~/.dsh/profiles/desktop/cordis.patch.yml</span>。
            没有该文件时这里为空是正常的，不影响你使用 CLI 自己的全局配置。
          </p>
        </div>
      )}

      {bindable.length > 0 && (
        <>
          <div className="section-label">可绑定（端点实测支持 Anthropic Messages 协议）</div>
          {bindable.map((p) => (
            <ProviderCard
              key={p.id}
              provider={p}
              probing={probing === p.id}
              result={results[p.id]}
              onProbe={() => void runProbe(p)}
            />
          ))}
        </>
      )}

      {others.length > 0 && (
        <>
          <div className="section-label">仅展示（原生 CLI 无法使用该端点）</div>
          {others.map((p) => (
            <ProviderCard key={p.id} provider={p} probing={false} onProbe={null} />
          ))}
        </>
      )}

      <div className="note" style={{ marginTop: 14 }}>
        连通性测试会用你自己的密钥向该运营商自己的端点发一次最小的
        <span className="mono"> POST /v1/messages </span>
        请求（与 <span className="mono">scripts/probe-anthropic-endpoints.mjs</span> 同源逻辑）。
        密钥只在主进程内存中用于这一次请求，不会出现在界面、日志或任何返回数据里。
      </div>
    </div>
  )
}

function ProviderCard({
  provider,
  probing,
  result,
  onProbe
}: {
  provider: ProviderInfo
  probing: boolean
  result?: ProviderProbeResult
  onProbe: (() => void) | null
}): React.JSX.Element {
  return (
    <div className={'prov-row' + (provider.bindable ? '' : ' disabled')} style={{ marginBottom: 8 }}>
      <div className="prov-head">
        <span className="prov-name">{provider.name}</span>
        <span className={'tag ' + (provider.bindable ? 'ok' : 'warn')}>
          {provider.bindable ? '可绑定' : '不可绑定'}
        </span>
        <span className={'tag ' + (provider.credentialPresent ? '' : 'warn')}>
          {provider.credentialPresent ? '本机有凭据' : '本机无凭据'}
        </span>
        <div className="spacer" />
        {onProbe && (
          <button className="btn subtle" disabled={probing} onClick={onProbe}>
            {probing ? '测试中…' : '测试连通性'}
          </button>
        )}
      </div>
      <div className="prov-meta">
        <span>
          端点 · <span className="mono">{provider.anthropicBaseUrl || provider.dshBaseUrl}</span>
        </span>
        {provider.anthropicBaseUrl && provider.dshBaseUrl !== provider.anthropicBaseUrl && (
          <span>
            dsh 使用 · <span className="mono">{provider.dshBaseUrl}</span>
          </span>
        )}
        <span>
          凭据引用 · <span className="mono">{provider.credentialRef || '—'}</span>
          <span className="muted">（只显示变量名，从不显示取值）</span>
        </span>
      </div>
      <div className="prov-note">{provider.note}</div>

      {provider.models.length > 0 && (
        <div className="prov-models">
          {provider.models.map((m) => (
            <span
              key={m.id}
              className={'model-chip readonly' + (m.available === false ? ' off' : '')}
              title={m.unavailableReason || m.name}
            >
              {displayModelName(m.id)}
              {m.available === false && ' ✕'}
            </span>
          ))}
        </div>
      )}
      {provider.models.some((m) => m.available === false) && (
        <div className="set-hint warn">
          <IconWarn width={12} height={12} /> 标记 ✕ 的模型在该端点上被拒绝（原因见悬停提示）：仍会展示，
          但不参与绑定。
        </div>
      )}

      {result && (
        <div className={'probe-result ' + (result.ok ? 'ok' : 'err')}>
          <strong>{result.ok ? '连通正常' : '未通过'}</strong>
          <span>{result.detail}</span>
          <span className="muted mono">{result.testedAt.replace('T', ' ').slice(0, 19)}</span>
        </div>
      )}
    </div>
  )
}
