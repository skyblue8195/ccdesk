/**
 * Provider registry — the "运营商" (operator / API-key holder) layer.
 *
 * Why this exists
 * ---------------
 * The native Claude Code CLI speaks ONE protocol (Anthropic Messages) and reads
 * ONE endpoint + ONE credential per process. A user who owns several vendors and
 * several keys therefore cannot spread load through the CLI alone.
 *
 * What we do
 * ----------
 *  1. Read the operator + model inventory the user already maintains in dsh
 *     (`~/.dsh/profiles/desktop/cordis.patch.yml`) and the credential store
 *     (`~/.dsh/.credentials.yaml`). Nothing is invented: every provider, model id
 *     and display name comes straight from the user's own dsh configuration.
 *  2. Decide HONESTLY which of those endpoints the native CLI can actually use.
 *     dsh talks OpenAI-compatible `/chat/completions`; the CLI needs
 *     `/v1/messages`. We only mark a provider bindable when its host is known to
 *     serve the Anthropic shape (established by a real probe, see
 *     `scripts/probe-anthropic-endpoints.mjs`), and we say so plainly otherwise.
 *  3. Bind ONE provider per session (not per process) by handing the CLI a
 *     per-session `--settings` file. That channel is authoritative over the global
 *     config — measured, not assumed.
 *
 * Secret handling
 * ---------------
 * The per-session settings file NEVER contains a credential. It carries only
 * `apiKeyHelper` = "run this helper", and the helper reads the key out of the
 * user's own dsh store at request time. So binding a provider writes no secret
 * anywhere, and the original copy stays the single source of truth.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ProviderInfo, ProviderModel } from '../shared/types'
import { log } from './logger'
import { loadYaml } from './yaml'

/**
 * Hosts PROVEN to serve the Anthropic Messages API.
 *
 * Verified with a real request against the user's own key
 * (`scripts/probe-anthropic-endpoints.mjs`, POST <origin>/v1/messages):
 *   llmapi.paratera.com        -> HTTP 200, {"type":"message"}   (bindable)
 *   maas.qianwenaiapi.com      -> /compatible-mode/v1 is OpenAI shape only,
 *                                 but /apps/anthropic/v1/messages -> HTTP 200,
 *                                 {"type":"message"} with the same key   (bindable)
 *
 * Ali (dsh provider `dashscope`) is therefore bound through its Anthropic-compatible
 * base `<origin>/apps/anthropic`, not the OpenAI-compatible base dsh itself uses.
 * Re-measured 2026-12-24 with models deepseek-v4.1-flash, -1017, -1214, qwen3.8-flash.
 *
 * A host is only listed here when the CLI's own protocol was actually observed to
 * work. Everything else is reported as unbindable rather than guessed at.
 */
const ANTHROPIC_HOSTS: Record<string, { baseUrl: string; note: string }> = {
  'llmapi.paratera.com': {
    baseUrl: 'https://llmapi.paratera.com',
    note: '该端点实测支持 Anthropic Messages 协议（POST /v1/messages → 200）'
  },
  'maas.qianwenaiapi.com': {
    baseUrl: 'https://maas.qianwenaiapi.com/apps/anthropic',
    note: '该端点实测支持 Anthropic Messages 协议（POST /apps/anthropic/v1/messages → 200）'
  }
}

/**
 * Models that exist in the user's dsh inventory but that the operator's Anthropic
 * endpoint refuses for the stored key. They stay visible (nothing is hidden from the
 * inventory) but cannot be picked as a binding.
 *
 * Measured 2026-12-24 on maas.qianwenaiapi.com/apps/anthropic: glm-5.3-flash returns
 * HTTP 403 AccessDenied with both x-api-key and bearer auth. The other four models
 * of the same provider answer HTTP 200.
 */
const MODEL_DENIED: Record<string, string> = {
  'dashscope:glm-5.3-flash': '该密钥在此 Anthropic 端点返回 403 AccessDenied（2026-12-24 实测），无法绑定'
}

const DSH_PATCH = join(homedir(), '.dsh', 'profiles', 'desktop', 'cordis.patch.yml')
const DSH_CREDS = join(homedir(), '.dsh', '.credentials.yaml')

// ------------------------------------------------------------------ parsing

interface RawModel {
  id?: unknown
  name?: unknown
}
interface RawProvider {
  displayName?: unknown
  baseURL?: unknown
  apiKeyEnv?: unknown
  models?: unknown
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' && v.length > 0 ? v : fallback
}

/**
 * Read the dsh credential refs block WITHOUT a YAML dependency in the helper path.
 * Values are single-line plaintext tokens by construction.
 */
export function readCredentialRefs(): Record<string, string> {
  const out: Record<string, string> = {}
  if (!existsSync(DSH_CREDS)) return out
  try {
    const raw = readFileSync(DSH_CREDS, 'utf8')
    const start = raw.indexOf('\nrefs:')
    if (start === -1) return out
    const rest = raw.slice(start + 6)
    for (const line of rest.split(/\r?\n/)) {
      // Stop at the next top-level key (no indentation).
      if (/^[A-Za-z_]/.test(line)) break
      const m = line.match(/^\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(\S+)\s*$/)
      if (m) out[m[1]] = m[2]
    }
  } catch (e) {
    log.warn('credential refs unreadable', { reason: (e as Error).message.slice(0, 80) })
  }
  return out
}

/** Does the dsh credential store hold a value for this ref? (never returns the value) */
export function credentialPresent(ref: string): boolean {
  return typeof readCredentialRefs()[ref] === 'string'
}

// ------------------------------------------------------------------ registry

let cache: ProviderInfo[] | null = null

export function listProviders(force = false): ProviderInfo[] {
  if (cache && !force) return cache
  const providers: ProviderInfo[] = []
  if (!existsSync(DSH_PATCH)) {
    cache = providers
    return providers
  }
  let doc: unknown
  try {
    doc = loadYaml(readFileSync(DSH_PATCH, 'utf8'))
  } catch (e) {
    log.warn('dsh patch unreadable', { reason: (e as Error).message.slice(0, 80) })
    cache = providers
    return providers
  }
  const items = Array.isArray(doc) ? doc : []
  const refs = readCredentialRefs()

  for (const item of items) {
    const cfg = (item as { config?: { providers?: Record<string, RawProvider> } })?.config
    const map = cfg?.providers
    if (!map || typeof map !== 'object') continue
    for (const [pid, pv] of Object.entries(map)) {
      const dshBase = str(pv.baseURL)
      const ref = str(pv.apiKeyEnv)
      let host = ''
      try {
        host = new URL(dshBase).host
      } catch {
        host = ''
      }
      const override = ANTHROPIC_HOSTS[host]
      const models: ProviderModel[] = Array.isArray(pv.models)
        ? (pv.models as RawModel[])
            .map((m) => {
              const id = str(m.id)
              const denied = MODEL_DENIED[`${pid}:${id}`]
              const row: ProviderModel = { id, name: str(m.name, id) }
              if (denied) {
                row.available = false
                row.unavailableReason = denied
              }
              return row
            })
            .filter((m) => m.id.length > 0)
        : []
      providers.push({
        id: pid,
        name: str(pv.displayName, pid),
        bindable: !!override,
        anthropicBaseUrl: override ? override.baseUrl : null,
        dshBaseUrl: dshBase,
        credentialRef: ref,
        credentialPresent: !!refs[ref],
        models,
        note: override
          ? override.note
          : 'dsh 使用 OpenAI 兼容端点（/chat/completions），该端点实测不支持 Anthropic Messages 协议，' +
            '原生 Claude Code 无法绑定向它请求；因此仅在 ClaudeDesk 中展示，不参与绑定。'
      })
    }
  }
  log.info('providers indexed', {
    count: providers.length,
    bindable: providers.filter((p) => p.bindable).length
  })
  cache = providers
  return providers
}

export function getProvider(id: string): ProviderInfo | null {
  return listProviders().find((p) => p.id === id) || null
}

/** The endpoint the CLI's own global config points at, if any (non-secret). */
export function readGlobalBaseUrl(): string | null {
  const file = join(homedir(), '.claude', 'settings.json')
  if (!existsSync(file)) return null
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { env?: Record<string, unknown> }
    const v = j.env?.ANTHROPIC_BASE_URL
    return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null
  } catch {
    return null
  }
}

/** Compare two endpoints ignoring a trailing slash and scheme differences. */
export function sameEndpoint(p: ProviderInfo, base: string): boolean {
  const norm = (u: string): string =>
    u
      .trim()
      .replace(/^https?:\/\//, '')
      .replace(/\/+$/, '')
      .toLowerCase()
  const a = norm(base)
  const b = norm(p.anthropicBaseUrl || '')
  const c = norm(p.dshBaseUrl || '')
  // The dsh URL carries an OpenAI path suffix; compare hosts too so a match is found
  // even when the CLI is pointed at the bare origin.
  const hostOf = (u: string): string => u.split('/')[0]
  return a === b || a === c || (a.length > 0 && hostOf(a) === hostOf(b))
}

// ------------------------------------------- per-session settings file

/** Directory holding our generated per-session settings + helper (inside userData). */
function providerDir(userData: string): string {
  return join(userData, 'provider-settings')
}

const HELPER_NAME = 'provider-key.cjs'
const HELPER_SOURCE = `/**
 * ClaudeDesk credential helper (generated).
 *
 * Prints ONE API key to stdout, read live from the user's own dsh credential
 * store. Writes nothing, logs nothing, and is only ever invoked by the Claude
 * Code CLI as its \`apiKeyHelper\`.
 *
 * Usage: node provider-key.cjs <REF_NAME>
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const name = process.argv[2] || ''
if (!name) process.exit(1)

let raw = ''
try {
  raw = fs.readFileSync(path.join(os.homedir(), '.dsh', '.credentials.yaml'), 'utf8')
} catch {
  process.exit(1)
}

const esc = name.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')
const re = new RegExp('^\\\\s+' + esc + ':\\\\s*(\\\\S+)\\\\s*$', 'm')
const m = raw.match(re)
if (!m) process.exit(1)
process.stdout.write(m[1].trim())
`

/** Absolute path to the generated helper, creating it on first use. */
export function ensureHelper(userData: string): string {
  const dir = providerDir(userData)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, HELPER_NAME)
  writeFileSync(file, HELPER_SOURCE, 'utf8')
  return file
}

const RUNNER_NAME = 'provider-key.cmd'

/**
 * Windows needs a shim to run our `.cjs` helper.
 *
 * `process.execPath` inside Electron is ClaudeDesk.exe, not node. Launching it
 * plainly would boot a SECOND copy of the app (it would try to create a window
 * and fight the single-instance lock), so the wrapper sets
 * ELECTRON_RUN_AS_NODE=1 first. That exact mechanism was measured to work from a
 * packaged Windows/Electron context (scripts/probe-helper-runner.mjs, mechanism R1).
 */
function ensureHelperRunner(userData: string): string {
  ensureHelper(userData)
  const dir = providerDir(userData)
  const file = join(dir, RUNNER_NAME)
  const src = [
    '@echo off',
    'setlocal',
    'set ELECTRON_RUN_AS_NODE=1',
    '"' + process.execPath + '" "%~dp0' + HELPER_NAME + '" %1',
    ''
  ].join('\r\n')
  writeFileSync(file, src, 'utf8')
  return file
}

/**
 * Build the command string the CLI stores as `apiKeyHelper`.
 *
 * On Windows we route through the `.cmd` shim above. On other platforms plain
 * `node` semantics apply and `process.execPath` already is the runtime.
 */
export function helperCommand(userData: string, credentialRef: string): string {
  if (process.platform === 'win32') {
    return `${quoteArg(ensureHelperRunner(userData))} ${credentialRef}`
  }
  return `${quoteArg(process.execPath)} ${quoteArg(ensureHelper(userData))} ${credentialRef}`
}

function quoteArg(p: string): string {
  return '"' + p.replace(/"/g, '\\"') + '"'
}

export interface BindingResult {
  ok: boolean
  settingsPath?: string
  error?: string
  /** Non-secret summary for logs / UI. */
  summary?: string
}

/**
 * Write a per-session settings file that binds one provider + model.
 *
 * Shape (measured to win over the global config):
 *   {
 *     "apiKeyHelper": "<node> \"<helper>\" <REF>",
 *     "env": { "ANTHROPIC_AUTH_TOKEN": "", "ANTHROPIC_API_KEY": "",
 *              "ANTHROPIC_BASE_URL": "<anthropic base>",
 *              "ANTHROPIC_MODEL": "<model>", ... }
 *   }
 *
 * Blanking the two auth vars is what lets `apiKeyHelper` run: when they are set
 * the CLI skips the helper entirely (measured — see
 * `scripts/probe-blank-auth-helper.mjs`). No key is written here; only its ref name.
 */
export function writeBinding(
  userData: string,
  sessionId: string,
  providerId: string,
  model: string
): BindingResult {
  const p = getProvider(providerId)
  if (!p) return { ok: false, error: '未知运营商：' + providerId }
  if (!p.bindable || !p.anthropicBaseUrl) {
    return { ok: false, error: `「${p.name}」的端点不支持 Anthropic 协议，无法绑定到原生 Claude Code` }
  }
  if (!p.credentialPresent) {
    return { ok: false, error: `「${p.name}」在本机 dsh 凭据库中没有对应密钥（${p.credentialRef}）` }
  }
  const modelId = model && model.trim().length > 0 ? model.trim() : (p.models[0]?.id ?? '')
  if (!modelId) return { ok: false, error: `「${p.name}」没有可用模型` }

  try {
    const settings = {
      apiKeyHelper: helperCommand(userData, p.credentialRef),
      env: {
        // Blank the global credentials so the helper is authoritative.
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_BASE_URL: p.anthropicBaseUrl,
        ANTHROPIC_MODEL: modelId,
        ANTHROPIC_DEFAULT_OPUS_MODEL: modelId,
        ANTHROPIC_DEFAULT_SONNET_MODEL: modelId,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: modelId,
        CLAUDE_CODE_SUBAGENT_MODEL: modelId
      }
    }
    const file = join(providerDir(userData), `session-${sessionId}.json`)
    mkdirSync(providerDir(userData), { recursive: true })
    writeFileSync(file, JSON.stringify(settings, null, 2), 'utf8')
    return {
      ok: true,
      settingsPath: file,
      summary: `${p.name} · ${modelId}`
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message.slice(0, 160) }
  }
}

export function removeBinding(userData: string, sessionId: string): void {
  try {
    rmSync(join(providerDir(userData), `session-${sessionId}.json`), { force: true })
  } catch {
    /* ignore */
  }
}

export function bindingPath(userData: string, sessionId: string): string {
  return join(providerDir(userData), `session-${sessionId}.json`)
}
