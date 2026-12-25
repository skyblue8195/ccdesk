/**
 * Diagnostic 9 — before promising "migrate all dsh models to Claude Code", verify
 * which provider endpoints actually speak the ANTHROPIC Messages protocol.
 *
 * dsh talks OpenAI-compatible `/chat/completions`. Claude Code needs
 * `/v1/messages`, so a provider that only serves the OpenAI shape can NOT be
 * used by the CLI. This probe answers that per provider, using the user's own
 * key for its intended purpose. No credential is ever printed (responses are
 * scrubbed of the key before display).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import yaml from 'js-yaml'

const dshDir = path.join(os.homedir(), '.dsh')
const providers = yaml.load(
  fs.readFileSync(path.join(dshDir, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
)
const creds = yaml.load(fs.readFileSync(path.join(dshDir, '.credentials.yaml'), 'utf8'))
const refs = creds.refs || {}

const scrubs = []
function scrub(s) {
  let out = String(s)
  for (const r of scrubs) out = out.split(r).join('<redacted>')
  return out.slice(0, 200)
}

async function tryUrl(label, url, key, model, authStyle) {
  const headers = { 'content-type': 'application/json', 'anthropic-version': '2023-06-01' }
  if (authStyle === 'x-api-key') headers['x-api-key'] = key
  else headers['authorization'] = 'Bearer ' + key
  const body = JSON.stringify({
    model,
    max_tokens: 16,
    messages: [{ role: 'user', content: 'hi' }]
  })
  try {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), 25000)
    const res = await fetch(url, { method: 'POST', headers, body, signal: ac.signal })
    clearTimeout(t)
    const text = await res.text()
    const looksAnthropic = /"type"\s*:\s*"message"/.test(text) || /"content"\s*:/.test(text)
    let hint = ''
    try {
      const j = JSON.parse(text)
      hint = j.error ? 'error=' + (j.error.type || j.error.code || '') : 'ok type=' + (j.type || '')
    } catch {
      hint = 'non-json'
    }
    console.log(
      `  ${label.padEnd(46)} HTTP ${res.status}  anthropicShaped=${looksAnthropic}  ${hint}`
    )
    if (!looksAnthropic && res.status !== 200) console.log('       body: ' + scrub(text))
    return { status: res.status, looksAnthropic }
  } catch (e) {
    console.log(`  ${label.padEnd(46)} NETWORK-FAIL ${String(e.message).slice(0, 80)}`)
    return { status: 0, looksAnthropic: false }
  }
}

console.log('=== Anthropic-protocol reachability per provider ===\n')

for (const item of providers) {
  const cfg = item.config || {}
  if (!cfg.providers) continue
  for (const [pid, pv] of Object.entries(cfg.providers)) {
    const key = refs[pv.apiKeyEnv]
    console.log(`[${pid}] ${pv.displayName}`)
    console.log(`  baseURL(dsh/openai) = ${pv.baseURL}`)
    console.log(`  keyEnv=${pv.apiKeyEnv} present=${!!key} len=${key ? String(key).length : 0}`)
    if (key) scrubs.push(String(key))
    const model = (pv.models && pv.models[0] && pv.models[0].id) || 'test'
    if (!key) {
      console.log('  -> NO KEY, skipped\n')
      continue
    }
    const base = pv.baseURL.replace(/\/+$/, '')
    await tryUrl('base + /v1/messages (x-api-key)', base + '/v1/messages', key, model, 'x-api-key')
    await tryUrl('base + /v1/messages (bearer)', base + '/v1/messages', key, model, 'bearer')
    const root = new URL(base).origin
    if (root + '/v1/messages' !== base + '/v1/messages') {
      await tryUrl('origin + /v1/messages (x-api-key)', root + '/v1/messages', key, model, 'x-api-key')
    }
    // Alibaba Cloud MaaS / Model Studio: the OpenAI-compatible base is not the
    // Anthropic-compatible one. The latter lives at <origin>/apps/anthropic
    // (measured 2026-12-24 against maas.qianwenaiapi.com and dashscope.aliyuncs.com).
    if (/qianwenaiapi\.com|dashscope\.aliyuncs\.com/i.test(root)) {
      const ali = root + '/apps/anthropic/v1/messages'
      await tryUrl('origin + /apps/anthropic/v1/messages (x-api-key)', ali, key, model, 'x-api-key')
      await tryUrl('origin + /apps/anthropic/v1/messages (bearer)', ali, key, model, 'bearer')
    }
    console.log('')
  }
}
