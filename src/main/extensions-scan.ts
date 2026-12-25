/**
 * Read-only Skills & MCP discovery (PLAN_03 §2.3).
 *
 * Answers one question honestly: *what capabilities does the CLI on this machine
 * actually have available right now?* It reads; it never writes, never enables, never
 * disables, and never edits the user's global configuration.
 *
 * Secret handling is the hard constraint here, and it is the reason this module reads
 * files so selectively rather than "just parsing the config":
 *
 *   - `~/.claude/settings.json` holds the user's API tokens in its `env` block. We read
 *     only the keys we need and never touch `env` — let alone echo it.
 *   - An MCP server entry routinely carries credentials in `env` and in `args` (a
 *     `--api-key sk-…` argument, for instance). Only the server's NAME, its transport
 *     and a non-secret target (command basename, or URL origin) are ever surfaced.
 *   - Nothing here is logged with a value attached.
 */

import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SKILL_HEAD_MAX, SKILL_SCAN_MAX } from '../shared/ipc'
import type { ExtensionsOverview, McpServerEntry, SkillEntry, SkillScope } from '../shared/types'
import { log } from './logger'

const HOME = homedir()

/** Largest `~/.claude.json` we will parse (it also holds per-project history). */
const JSON_MAX_BYTES = 16 * 1024 * 1024

// ------------------------------------------------------------------- utilities

function toSlashes(p: string): string {
  return p.replace(/\\/g, '/')
}

function dirsIn(dir: string): string[] {
  let list: Dirent[]
  try {
    list = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  return list
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, 'en'))
}

/**
 * Extract the YAML-ish frontmatter of a SKILL.md.
 *
 * Only `name`, `description` and `argument-hint` are read: the body of a skill is not
 * our business, and reading the whole file for a header would be wasteful.
 */
function readSkillHead(file: string): { name: string; description: string; hint?: string } {
  let raw = ''
  try {
    raw = readFileSync(file, 'utf8').slice(0, SKILL_HEAD_MAX)
  } catch {
    return { name: '', description: '' }
  }
  if (!raw.startsWith('---')) return { name: '', description: '' }
  const end = raw.indexOf('\n---', 3)
  const head = end === -1 ? raw : raw.slice(3, end)
  const out: { name: string; description: string; hint?: string } = { name: '', description: '' }
  // Frontmatter values here are single-line scalars; a folded/block scalar is not worth
  // interpreting, so a multi-line value simply yields its first line.
  for (const line of head.split(/\r?\n/)) {
    const m = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    let value = m[2].trim()
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1)
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1)
    }
    if (key === 'name' && !out.name) out.name = value
    else if (key === 'description' && !out.description) out.description = value
    else if ((key === 'argument-hint' || key === 'argumenthint') && !out.hint) out.hint = value
  }
  return out
}

/** One skill directory (`<dir>/<skill>/SKILL.md`). */
function collectSkill(
  dir: string,
  skillName: string,
  scope: SkillScope,
  source: string,
  out: SkillEntry[]
): void {
  const file = join(dir, skillName, 'SKILL.md')
  try {
    if (!statSync(file).isFile()) return
  } catch {
    return
  }
  const head = readSkillHead(file)
  out.push({
    name: head.name || skillName,
    description: head.description,
    scope,
    source,
    argumentHint: head.hint,
    path: file
  })
}

function scanSkillDir(
  dir: string,
  scope: SkillScope,
  source: string,
  out: SkillEntry[],
  cap: number
): boolean
{
  for (const name of dirsIn(dir)) {
    if (out.length >= cap) return true
    collectSkill(dir, name, scope, source, out)
  }
  return out.length >= cap
}

/** Plugin marketplaces: `<market>/plugins|external_plugins/<plugin>/skills/<skill>/SKILL.md`. */
function scanPlugins(out: SkillEntry[], cap: number): boolean {
  const root = join(HOME, '.claude', 'plugins', 'marketplaces')
  for (const market of dirsIn(root)) {
    for (const group of ['plugins', 'external_plugins']) {
      const groupDir = join(root, market, group)
      for (const plugin of dirsIn(groupDir)) {
        if (out.length >= cap) return true
        const skillsDir = join(groupDir, plugin, 'skills')
        if (!existsSync(skillsDir)) continue
        if (scanSkillDir(skillsDir, 'plugin', `插件 ${plugin}`, out, cap)) return true
      }
    }
  }
  return false
}

// ----------------------------------------------------------------------- MCP

interface RawMcp {
  type?: unknown
  command?: unknown
  url?: unknown
  env?: unknown
  args?: unknown
}

/** Non-secret target: the command's basename, or the URL's origin. */
function mcpTarget(cfg: RawMcp): { transport: string; target: string } {
  const url = typeof cfg.url === 'string' ? cfg.url.trim() : ''
  if (url) {
    let transport = typeof cfg.type === 'string' ? cfg.type.toLowerCase() : ''
    if (transport !== 'http' && transport !== 'sse') transport = 'http'
    let origin = ''
    try {
      const u = new URL(url)
      origin = `${u.protocol}//${u.host}`
    } catch {
      origin = '（地址无法解析）'
    }
    return { transport, target: origin }
  }
  const command = typeof cfg.command === 'string' ? cfg.command.trim() : ''
  if (command) {
    // The basename only: the full command line can carry a token, and `args` certainly
    // can (`-y`, then a key). Neither is surfaced.
    const base = command.split(/[\\/]/).pop() || command
    return { transport: typeof cfg.type === 'string' ? cfg.type.toLowerCase() : 'stdio', target: base }
  }
  return { transport: 'unknown', target: '—' }
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    if (!existsSync(file)) return null
    const st = statSync(file)
    if (!st.isFile() || st.size > JSON_MAX_BYTES) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

const EMPTY_FLAGS: { enabled: string[]; disabled: string[] } = { enabled: [], disabled: [] }

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

function addServers(
  map: unknown,
  scope: McpServerEntry['scope'],
  source: string,
  out: McpServerEntry[],
  flags: { enabled: string[]; disabled: string[] }
): void {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return
  for (const [name, cfgRaw] of Object.entries(map as Record<string, unknown>)) {
    const cfg = (cfgRaw && typeof cfgRaw === 'object' ? cfgRaw : {}) as RawMcp
    const { transport, target } = mcpTarget(cfg)
    const enabled = flags.disabled.includes(name)
      ? false
      : flags.enabled.includes(name)
        ? true
        : null
    out.push({ name, scope, transport, target, enabled, source })
  }
}

// ----------------------------------------------------------------- public API

/**
 * Scan the machine + the given working directory.
 *
 * `cwd` may be null (no session selected): then only the machine-level scopes are
 * reported, and the caller can say so.
 */
export function scanExtensions(cwd: string | null): ExtensionsOverview {
  const notes: string[] = []
  const skills: SkillEntry[] = []
  const mcp: McpServerEntry[] = []

  // ---- Skills, in the order a reader expects: user, project, then plugins ----
  let truncated = scanSkillDir(
    join(HOME, '.claude', 'skills'),
    'user',
    '~/.claude/skills',
    skills,
    SKILL_SCAN_MAX
  )

  if (cwd) {
    if (scanSkillDir(join(cwd, '.claude', 'skills'), 'project', '.claude/skills', skills, SKILL_SCAN_MAX)) {
      truncated = true
    }
    if (scanSkillDir(join(cwd, '.agents', 'skills'), 'project', '.agents/skills', skills, SKILL_SCAN_MAX)) {
      truncated = true
    }
  } else {
    notes.push('未选择会话：只扫描了机器级位置，项目级 Skills/MCP 需要先打开一个会话。')
  }

  if (!truncated) truncated = scanPlugins(skills, SKILL_SCAN_MAX)
  if (truncated) notes.push(`Skills 数量超过 ${SKILL_SCAN_MAX} 个，已截断显示。`)
  if (skills.length === 0) {
    notes.push('未在本机发现已安装的 Skill（已扫描 ~/.claude/skills、项目 .claude/skills 与 .agents/skills、插件市场）。')
  }
  // Plugin-marketplace skills exist on disk but whether the CLI has a given plugin
  // ENABLED is the CLI's own bookkeeping, which we do not read. Say so, rather than
  // implying every listed plugin skill is live in this session.
  if (skills.some((s) => s.scope === 'plugin')) {
    notes.push('插件市场中的 Skill 是否在当前会话启用，由原生 CLI 的插件配置决定；此处只做只读列出。')
  }

  // ---- MCP: user scope, project scope, then the project `.mcp.json` ----
  const claudeJson = readJson(join(HOME, '.claude.json'))
  if (!claudeJson) {
    notes.push('未能读取 ~/.claude.json（文件不存在、过大或不是合法 JSON）；MCP 信息可能不完整。')
  } else {
    addServers(claudeJson['mcpServers'], 'user', '~/.claude.json · 用户级', mcp, EMPTY_FLAGS)

    const key = toSlashes(cwd || '')
    const projects = claudeJson['projects']
    let proj: Record<string, unknown> | null = null
    if (projects && typeof projects === 'object' && !Array.isArray(projects) && key) {
      const table = projects as Record<string, unknown>
      // Keys are stored forward-slashed; match case-insensitively for Windows.
      const found = Object.keys(table).find((k) => k.toLowerCase() === key.toLowerCase())
      const entry = found ? table[found] : null
      proj =
        entry && typeof entry === 'object' && !Array.isArray(entry)
          ? (entry as Record<string, unknown>)
          : null
    }

    // `.mcp.json` servers are the ones the CLI records an explicit on/off for; those
    // lists live on the project entry, so they are computed once and reused below.
    const flags = {
      enabled: strList(proj?.['enabledMcpjsonServers']),
      disabled: strList(proj?.['disabledMcpjsonServers'])
    }
    if (proj) {
      addServers(proj['mcpServers'], 'project', '~/.claude.json · 项目级', mcp, flags)
    }

    if (cwd) {
      const mcpJson = readJson(join(cwd, '.mcp.json'))
      if (mcpJson) addServers(mcpJson['mcpServers'], 'project', '.mcp.json', mcp, flags)
      // settings.json may declare servers in some configurations; read only that key.
      for (const name of ['settings.json', 'settings.local.json']) {
        const j = readJson(join(cwd, '.claude', name))
        if (j?.['mcpServers']) {
          addServers(j['mcpServers'], 'project', `.claude/${name}`, mcp, EMPTY_FLAGS)
        }
      }
    }
  }

  if (mcp.length === 0) {
    notes.push('未在本机发现已配置的 MCP 服务器（已扫描 ~/.claude.json 与项目 .mcp.json）。')
  }
  notes.push('本页为只读总览：ClaudeDesk 不启用/停用任何 Skill 或 MCP，也不修改你的全局配置。')

  log.info('extensions scanned', { skills: skills.length, mcp: mcp.length, truncated })
  return { cwd, skills, mcp, skillsTruncated: truncated, notes }
}
