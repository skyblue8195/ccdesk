/**
 * Operator connectivity test (PLAN_03 §2.3) — the honest version of
 * `scripts/probe-anthropic-endpoints.mjs`, run from inside the app.
 *
 * What it does: POSTs the smallest possible Anthropic Messages request at the exact
 * endpoint the CLI would be pointed at, using the credential the CLI itself would use,
 * and reports only what came back.
 *
 * What it never does:
 *   - it never returns, renders or logs the credential. The response body is scrubbed
 *     of the key before it is even considered, and the key is never part of any string
 *     that leaves this module;
 *   - it never writes anything — the credential is read from the user's own dsh store
 *     at request time (the same store the CLI's `apiKeyHelper` reads), exactly as if the
 *     user had run the probe script themselves;
 *   - it never tests an operator the CLI cannot use: an unbindable endpoint has no
 *     meaningful answer, so it is reported as such rather than probed.
 *
 * A failed test is a normal outcome: a 401 means the key was refused, a 404 means the
 * endpoint does not serve the Anthropic shape, and a network error means it did not
 * answer in time. All three are reported verbatim instead of being softened.
 */

import type { ProviderInfo, ProviderProbeResult } from '../shared/types'
import { redact } from './logger'
import { readCredentialRefs } from './providers'

/** Bound on the whole request. Long enough for a slow gateway, short enough to answer. */
const PROBE_TIMEOUT_MS = 20_000
/** Deliberately tiny: this is a reachability check, not a real turn. */
const PROBE_MAX_TOKENS = 16
/** Characters of the response we are willing to look at. */
const BODY_SNIFF = 4096

/** Remove every occurrence of a secret from a string, then clamp it. */
function scrub(text: string, secrets: string[]): string {
  let out = text
  for (const s of secrets) {
    if (s.length >= 4) out = out.split(s).join('[redacted]')
  }
  return redact(out).replace(/\s+/g, ' ').trim().slice(0, 240)
}

async function post(
  url: string,
  key: string,
  authStyle: 'x-api-key' | 'bearer',
  model: string
): Promise<{ status: number; body: string; error: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01'
    }
    if (authStyle === 'x-api-key') headers['x-api-key'] = key
    else headers['authorization'] = 'Bearer ' + key

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        max_tokens: PROBE_MAX_TOKENS,
        messages: [{ role: 'user', content: 'ping' }]
      }),
      signal: controller.signal
    })
    const text = await res.text()
    return { status: res.status, body: text.slice(0, BODY_SNIFF), error: '' }
  } catch (e) {
    const aborted = (e as Error).name === 'AbortError'
    return {
      status: 0,
      body: '',
      error: aborted ? `超时（${PROBE_TIMEOUT_MS / 1000}s 内没有响应）` : (e as Error).message.slice(0, 160)
    }
  } finally {
    clearTimeout(timer)
  }
}

/** Does this body look like an Anthropic Messages reply? */
function anthropicShaped(body: string): boolean {
  return /"type"\s*:\s*"message"/.test(body) || /"content"\s*:\s*\[/.test(body)
}

/**
 * Test one operator.
 *
 * `provider` must come from the real registry (`listProviders()`), so its endpoint and
 * credential reference are the user's own configuration rather than anything the
 * renderer supplied.
 */
export async function probeProvider(provider: ProviderInfo): Promise<ProviderProbeResult> {
  const now = new Date().toISOString()
  const base: Omit<ProviderProbeResult, 'ok' | 'httpStatus' | 'anthropicShaped' | 'detail'> = {
    providerId: provider.id,
    name: provider.name,
    endpoint: provider.anthropicBaseUrl,
    testedAt: now
  }
  const fail = (detail: string, httpStatus = 0): ProviderProbeResult => ({
    ...base,
    ok: false,
    httpStatus,
    anthropicShaped: false,
    detail
  })

  if (!provider.bindable || !provider.anthropicBaseUrl) {
    return fail('该运营商的端点未实测支持 Anthropic Messages 协议，原生 CLI 无法使用，无需测试连通性。')
  }
  if (!provider.credentialPresent) {
    return fail(`本机 dsh 凭据库中没有该运营商对应的密钥（${provider.credentialRef}），无法测试。`)
  }

  const key = readCredentialRefs()[provider.credentialRef]
  if (!key) return fail('无法读取本机凭据（引用存在但取值为空）。')
  // From here on the key lives in this local variable only. Every string that can leave
  // this function goes through `scrub`, which removes it by value as well as by pattern.
  const secrets = [key]

  const model = provider.models.find((m) => m.available !== false)?.id || 'test'
  const endpoint = provider.anthropicBaseUrl.replace(/\/+$/, '') + '/v1/messages'

  let res = await post(endpoint, key, 'x-api-key', model)
  let authUsed: 'x-api-key' | 'bearer' = 'x-api-key'
  // Some gateways only accept one of the two auth styles; the probe script measured that
  // both exist in the wild, so try the other one before reporting a refusal.
  if (res.status === 401 || res.status === 403) {
    const alt = await post(endpoint, key, 'bearer', model)
    if (alt.status !== 401 && alt.status !== 403) {
      res = alt
      authUsed = 'bearer'
    }
  }

  if (res.status === 0) {
    return fail('网络请求失败：' + scrub(res.error, secrets))
  }

  const shaped = anthropicShaped(res.body)
  if (res.status === 200 && shaped) {
    return {
      ...base,
      ok: true,
      httpStatus: 200,
      anthropicShaped: true,
      detail: `连通正常（HTTP 200，Anthropic Messages 响应，认证方式 ${authUsed}，测试模型 ${model}）`
    }
  }

  // Read the provider's own error type out of the body, scrubbed.
  let hint = ''
  try {
    const j = JSON.parse(res.body) as { error?: { type?: unknown; code?: unknown; message?: unknown } }
    const t = j.error?.type ?? j.error?.code
    if (typeof t === 'string') hint = `，错误类型 ${t}`
    else if (typeof j.error?.message === 'string') hint = `，${scrub(j.error.message, secrets)}`
  } catch {
    /* a non-JSON body is itself the answer; nothing to extract */
  }

  if (res.status === 401 || res.status === 403) {
    return {
      ...base,
      ok: false,
      httpStatus: res.status,
      anthropicShaped: false,
      detail: `HTTP ${res.status}：该密钥在此端点被拒绝${hint}（两种认证方式均已尝试）`
    }
  }
  if (res.status === 404) {
    return {
      ...base,
      ok: false,
      httpStatus: 404,
      anthropicShaped: shaped,
      detail: 'HTTP 404：该端点没有 /v1/messages，可能只提供 OpenAI 兼容协议'
    }
  }
  return {
    ...base,
    ok: false,
    httpStatus: res.status,
    anthropicShaped: shaped,
    detail: `HTTP ${res.status}：端点有响应但未返回可用的 Anthropic 消息${hint}`
  }
}
