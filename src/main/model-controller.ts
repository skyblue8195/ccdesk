import type { ConfigModelInfo } from '../shared/types'
import { readConfigModel } from './cli-resolver'
import { log } from './logger'
import { getProvider, listProviders, readGlobalBaseUrl, sameEndpoint } from './providers'
import type { SessionManager } from './session-manager'
import { readTranscriptModel } from './transcript'

/**
 * Model label + selector entry point.
 *
 * Contract (from the brief):
 *  - NEVER display a vague family alias on its own.
 *  - Prefer the concrete model identifier that the local CLI actually uses.
 *  - If we cannot read a concrete identifier, show "模型 · 打开选择器" and say that
 *    automatic synchronisation is not implemented. Never fabricate a value.
 *  - Never switch models by restarting the session or editing global config.
 *
 * Additionally (user request): when a session is bound to an operator (运营商),
 * show WHICH operator is paying for it, so the user can see at a glance that the
 * key load is spread across providers rather than piled onto one.
 */

export interface ModelView {
  /** Concrete model identifier to show, or null when unknown. */
  modelName: string | null
  /** Whether modelName reflects a real, read-from-config value. */
  verified: boolean
  /** Human-readable provenance for the UI tooltip. */
  sourceNote: string
  /** Whether injecting the native selector is currently allowed for this session. */
  canOpenSelector: boolean
  /** Reason the selector is disabled (when canOpenSelector is false). */
  selectorBlockedReason?: string
  /** Operator (运营商) currently paying for this session, when known. */
  providerName: string | null
  /** Operator id, so the UI can highlight the current choice. */
  providerId: string | null
  /** True when the operator was explicitly bound by the user for this session. */
  providerBound: boolean
  /** Endpoint the session's requests go to (non-secret, for the info dialog). */
  providerBaseUrl: string | null
  /**
   * The model the session's newest turn ACTUALLY used, read from the CLI's own
   * transcript. Distinct from `modelName`, which is the *configured* model: after
   * the user changes it in the native `/model` selector, this is what moves.
   * Null when no concrete id has been recorded yet (never fabricated).
   */
  liveModel: string | null
  /** When that newest live value was recorded (ISO), for provenance. */
  liveModelAt: string | null
  /** Where the live value came from (the transcript file), for provenance. */
  liveModelSource: string | null
  /** True when the live value disagrees with the configured one. */
  liveModelDiffers: boolean
}

export class ModelController {
  private configModel: ConfigModelInfo | null = null
  /** sessionId -> newest live model read from the CLI transcript. */
  private liveCache = new Map<string, { model: string; at: string | null; source: string }>()
  /** sessionId -> the in-flight refresh, so concurrent calls coalesce. */
  private liveInflight = new Map<string, Promise<void>>()

  constructor(private sessions: SessionManager) {}

  refreshConfig(): ConfigModelInfo {
    this.configModel = readConfigModel()
    return this.configModel
  }

  /**
   * Re-read the model the session's newest turn actually used, from the CLI's own
   * transcript on disk. Safe to call often: the read is tail-bounded and the result
   * is cached, so a repeated call after the file has not changed is a cheap no-op.
   *
   * Never fabricates: if no concrete id is recorded, the cache entry is cleared and
   * the view falls back to the configured model (or the honest "not synced" state).
   */
  async refreshLive(sessionId: string): Promise<void> {
    const existing = this.liveInflight.get(sessionId)
    if (existing) return existing
    const meta = this.sessions.get(sessionId)
    if (!meta?.cwd) return
    const task = (async () => {
      try {
        const found = await readTranscriptModel(meta.cwd, meta.claudeSessionId)
        const prev = this.liveCache.get(sessionId)
        if (!found) {
          if (prev) log.event('live model cleared (no concrete id in transcript)')
          this.liveCache.delete(sessionId)
          return
        }
        if (prev && prev.model === found.model && prev.at === found.at) return
        this.liveCache.set(sessionId, found)
        log.event('live model read (from CLI transcript)')
      } catch {
        /* transcript unreadable — stay on the last known value, never guess */
      } finally {
        this.liveInflight.delete(sessionId)
      }
    })()
    this.liveInflight.set(sessionId, task)
    return task
  }

  /** Synchronous snapshot of the last live value (undefined when never read). */
  private liveModel(sessionId: string): { model: string; at: string | null; source: string } | null {
    return this.liveCache.get(sessionId) ?? null
  }

  get(sessionId: string): ModelView {
    const cfg = this.configModel ?? this.refreshConfig()
    const meta = this.sessions.get(sessionId)
    const live = meta ? this.sessions.isLive(sessionId) : false
    const injecting = this.sessions.isInjecting(sessionId)

    // A user-chosen operator wins over the global config, because that is exactly
    // what its per-session settings file does on the CLI side.
    const boundProvider = meta?.providerId ? getProvider(meta.providerId) : null
    const boundModel = meta?.boundModel && meta.boundModel.trim().length > 0 ? meta.boundModel : null
    const name = boundProvider
      ? boundModel || boundProvider.models[0]?.id || null
      : cfg.primaryModel && cfg.primaryModel.trim().length > 0
        ? cfg.primaryModel
        : null

    // When nothing is bound we still report which operator the global config points
    // at, matched by endpoint — this is what the user actually pays with today.
    let providerName: string | null = boundProvider ? boundProvider.name : null
    let providerId: string | null = boundProvider ? boundProvider.id : null
    let providerBaseUrl: string | null = boundProvider ? boundProvider.anthropicBaseUrl : null
    if (!boundProvider) {
      const globalBase = readGlobalBaseUrl()
      const match = globalBase
        ? listProviders().find((p) => sameEndpoint(p, globalBase))
        : undefined
      if (match) {
        providerName = match.name
        providerId = match.id
        providerBaseUrl = globalBase
      } else if (globalBase) {
        providerName = '本机自定义端点'
        providerBaseUrl = globalBase
      }
    }

    let canOpenSelector = false
    let reason: string | undefined
    if (!meta) {
      reason = '会话不存在'
    } else if (!live) {
      reason = '会话未运行，请先恢复'
    } else if (injecting) {
      reason = '正在送入命令，请稍候'
    } else {
      canOpenSelector = true
    }

    // The newest value the CLI actually used wins the display, because that IS the
    // current model — after a native /model change this is what moves. The configured
    // value stays as the fallback for a session that has not answered a turn yet.
    const liveRead = this.liveModel(sessionId)
    const configuredName = name
    const shownName = liveRead?.model || configuredName
    const differs = !!(
      liveRead?.model &&
      configuredName &&
      liveRead.model !== configuredName
    )

    let note: string
    if (liveRead?.model) {
      const at = liveRead.at ? `（最近一次回应 ${liveRead.at}）` : ''
      note = differs
        ? `当前实际使用模型：${liveRead.model}${at}；与本会话配置的「${configuredName}」不同（已通过原生 /model 切换过）`
        : `当前实际使用模型：${liveRead.model}${at}（读自 CLI 本机转录，非猜测）`
    } else if (configuredName) {
      note = boundProvider
        ? `已绑定运营商「${boundProvider.name}」的模型（会话级设置，不影响其它会话）`
        : cfg.note
    } else {
      note = '未读取到具体模型标识，当前不支持自动同步；请使用原生 /model 选择器'
    }
    if (!liveRead?.model && cfg.sourceFile && !boundProvider) note += `（${cfg.sourceFile}）`

    return {
      modelName: shownName,
      verified: shownName !== null,
      sourceNote: note,
      canOpenSelector,
      selectorBlockedReason: reason,
      providerName,
      providerId,
      providerBound: !!boundProvider,
      providerBaseUrl,
      liveModel: liveRead?.model ?? null,
      liveModelAt: liveRead?.at ?? null,
      liveModelSource: liveRead?.source ?? null,
      liveModelDiffers: differs
    }
  }

  /**
   * Send the native `/model` command to a live session's PTY.
   *
   * Only ever called after an explicit user confirmation in the UI, and only when the
   * session is live and no injection is already in flight. We deliberately do NOT try
   * to detect an empty input buffer automatically — the user is warned instead, which
   * is the safe behaviour required by the brief.
   */
  openSelector(sessionId: string): { ok: boolean; error?: string } {
    const view = this.get(sessionId)
    if (!view.canOpenSelector) {
      return { ok: false, error: view.selectorBlockedReason || '当前不可打开选择器' }
    }
    this.sessions.setInjecting(sessionId, true)
    try {
      // Exact native command, submitted with a carriage return. No shell involved.
      this.sessions.write(sessionId, '/model\r')
      log.event('model selector injected')
    } catch (e) {
      this.sessions.setInjecting(sessionId, false)
      return { ok: false, error: (e as Error).message.slice(0, 120) }
    }
    // Clear the flag shortly after; the CLI now owns the interaction.
    setTimeout(() => this.sessions.setInjecting(sessionId, false), 800)
    return { ok: true }
  }
}
