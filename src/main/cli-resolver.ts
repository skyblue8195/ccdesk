import { app } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import type { CliInfo, ConfigModelInfo } from '../shared/types'
import { log, redact } from './logger'

/** Names we accept as real Claude Code launchers, most-preferred first. */
const NATIVE_NAMES = ['claude.exe', 'claude']

interface Candidate {
  executable: string
  baseArgs: string[]
  source: CliInfo['source']
}

/** Run `--version` with a completely neutral cwd so no project config interferes. */
function probeVersion(exe: string, baseArgs: string[]): Promise<string | null> {
  return new Promise((resolveP) => {
    let settled = false
    const done = (v: string | null): void => {
      if (!settled) {
        settled = true
        resolveP(v)
      }
    }
    try {
      const child = spawn(exe, [...baseArgs, '--version'], {
        cwd: app.getPath('temp'),
        windowsHide: true,
        env: buildCliEnv(),
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let out = ''
      const timer = setTimeout(() => {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
        done(null)
      }, 15000)
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString('utf8')
      })
      child.stderr.on('data', (d: Buffer) => {
        out += d.toString('utf8')
      })
      child.on('error', () => {
        clearTimeout(timer)
        done(null)
      })
      child.on('close', () => {
        clearTimeout(timer)
        const m = out.match(/(\d+\.\d+\.\d+(?:[.\-][\w.]+)?)/)
        done(m ? m[1] : null)
      })
    } catch {
      done(null)
    }
  })
}

/**
 * Environment for launching the CLI.
 *
 * We intentionally do NOT dump the parent process environment into logs. We forward
 * PATH/system basics so the CLI behaves like it does in a normal terminal, and we
 * never invent or replace credentials — the CLI reads the user's own config.
 */
export function buildCliEnv(): NodeJS.Dict<string> {
  const keep = [
    'PATH',
    'PATHEXT',
    'SystemRoot',
    'SystemDrive',
    'windir',
    'COMSPEC',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'PROGRAMDATA',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'OS',
    'LANG',
    'LC_ALL',
    'TERM',
    'TERM_PROGRAM',
    'SESSIONNAME',
    'USERNAME',
    'USERDOMAIN',
    'COMPUTERNAME'
  ]
  const out: NodeJS.Dict<string> = {}
  for (const k of keep) {
    const v = process.env[k]
    if (v !== undefined) out[k] = v
  }
  // Explicitly pass through the user's own Claude-related vars if present, since
  // they may legitimately configure a gateway. We never print them.
  for (const k of Object.keys(process.env)) {
    if (k.startsWith('ANTHROPIC_') || k === 'CLAUDE_CODE_MAX_OUTPUT_TOKENS') {
      out[k] = process.env[k]
    }
  }
  if (!out.TERM) out.TERM = 'xterm-256color'
  return out
}

/** Directories worth checking beyond PATH. Derived, never hardcoded to one machine. */
function extraSearchDirs(): string[] {
  const dirs: string[] = []
  const appData = process.env.APPDATA
  if (appData) dirs.push(join(appData, 'npm'))
  const localAppData = process.env.LOCALAPPDATA
  if (localAppData) {
    dirs.push(join(localAppData, 'Programs', 'claude'))
    dirs.push(join(localAppData, 'claude'))
  }
  dirs.push(join(homedir(), '.local', 'bin'))
  dirs.push(join(homedir(), '.claude', 'local'))
  return dirs
}

function pathDirs(): string[] {
  const p = process.env.PATH || ''
  return p
    .split(delimiter)
    .map((d) => d.trim())
    .filter((d) => d.length > 0 && existsSync(d))
}

/** Given a native npm bin dir, find the packaged claude.exe inside node_modules. */
function exeFromNpmBin(binDir: string): string | null {
  const rel = [
    join(binDir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'),
    join(binDir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.exe')
  ]
  for (const p of rel) if (existsSync(p)) return p
  return null
}

/** Node-based entry, as a last-resort fallback (real CLI, just run via node.exe). */
function nodeEntryFromNpmBin(binDir: string): Candidate | null {
  const nodeExe = findSystemNode()
  if (!nodeExe) return null
  const entries = [
    join(binDir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'),
    join(binDir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'cli.js'),
    join(binDir, 'node_modules', 'claude-code', 'cli.js')
  ]
  for (const e of entries) {
    if (existsSync(e)) {
      return { executable: nodeExe, baseArgs: [e], source: 'npm-global-node-entry' }
    }
  }
  return null
}

/** Find a real system node.exe; skip bundled/interpreter-specific copies. */
function findSystemNode(): string | null {
  const pf = process.env['ProgramFiles']
  if (pf) {
    const p = join(pf, 'nodejs', 'node.exe')
    if (existsSync(p)) return p
  }
  for (const d of pathDirs()) {
    for (const n of ['node.exe', 'node']) {
      const p = join(d, n)
      if (existsSync(p)) {
        // Exclude the editor's internal runtime: we want the user's own toolchain.
        if (p.toLowerCase().includes('workbuddy')) continue
        return p
      }
    }
  }
  return null
}

function isClaudeNative(p: string): boolean {
  if (!existsSync(p)) return false
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/**
 * Resolve a trusted launcher for the user's locally installed Claude Code.
 *
 * We never treat a `.ps1` shim as an executable, and we never build a shell command
 * string — the caller receives an executable plus an argument array.
 */
export async function resolveCli(preferredPath?: string | null): Promise<CliInfo> {
  const candidatesTried: string[] = []
  const list: Candidate[] = []

  // 1. Explicit, user-chosen path from settings.
  if (preferredPath && isClaudeNative(preferredPath)) {
    candidatesTried.push(preferredPath)
    const lower = preferredPath.toLowerCase()
    if (lower.endsWith('.exe')) {
      list.unshift({ executable: preferredPath, baseArgs: [], source: 'settings' })
    } else if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
      const n = findSystemNode()
      if (n) list.unshift({ executable: n, baseArgs: [preferredPath], source: 'settings' })
    }
  } else if (preferredPath) {
    candidatesTried.push(preferredPath + ' (missing)')
  }

  // 2. npm global bin dirs (native exe preferred).
  for (const dir of [...extraSearchDirs(), ...pathDirs()]) {
    const exe = exeFromNpmBin(dir)
    if (exe) {
      candidatesTried.push(exe)
      list.push({ executable: exe, baseArgs: [], source: 'npm-global-native' })
    }
  }

  // 3. Direct native names on PATH (scanned last so npm layout wins ties).
  for (const dir of pathDirs()) {
    for (const name of NATIVE_NAMES) {
      const p = join(dir, name)
      if (p.toLowerCase().endsWith('.ps1')) continue
      if (isClaudeNative(p)) {
        candidatesTried.push(p)
        list.push({ executable: p, baseArgs: [], source: 'path-scan' })
        break
      }
    }
  }

  // 4. Node-entry fallback.
  for (const dir of extraSearchDirs()) {
    const c = nodeEntryFromNpmBin(dir)
    if (c) {
      candidatesTried.push(`${c.executable} ${c.baseArgs.join(' ')}`)
      list.push(c)
    }
  }

  const seen = new Set<string>()
  const unique = list.filter((c) => {
    const key = c.executable + '|' + c.baseArgs.join(' ')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  for (const c of unique) {
    const version = await probeVersion(c.executable, c.baseArgs)
    if (version) {
      log.info('cli resolved', { source: c.source, version })
      return {
        found: true,
        executable: c.executable,
        baseArgs: c.baseArgs,
        version,
        source: c.source,
        candidatesTried,
        configModel: readConfigModel()
      }
    }
  }

  log.warn('cli not resolved', { tried: candidatesTried.length })
  return {
    found: false,
    executable: null,
    baseArgs: [],
    version: null,
    source: 'not-found',
    candidatesTried,
    configModel: readConfigModel()
  }
}

/**
 * Read the concrete model identifiers from the user's own configuration.
 * We extract ONLY model-name fields — never tokens, never the whole file.
 */
export function readConfigModel(): ConfigModelInfo {
  const file = join(homedir(), '.claude', 'settings.json')
  const base: ConfigModelInfo = {
    primaryModel: null,
    sourceFile: null,
    note: '未从本机配置读取到模型信息'
  }
  try {
    if (!existsSync(file)) return base
    const raw = readFileSync(file, 'utf8')
    const json = JSON.parse(raw) as {
      env?: Record<string, unknown>
      model?: unknown
    }
    const env = json.env || {}
    const str = (v: unknown): string | null =>
      typeof v === 'string' && v.trim().length > 0 ? v.trim() : null

    const primary =
      str(env.ANTHROPIC_MODEL) ?? str(json.model) ?? null
    const info: ConfigModelInfo = {
      primaryModel: primary,
      opusModel: str(env.ANTHROPIC_DEFAULT_OPUS_MODEL),
      sonnetModel: str(env.ANTHROPIC_DEFAULT_SONNET_MODEL),
      haikuModel: str(env.ANTHROPIC_DEFAULT_HAIKU_MODEL),
      sourceFile: file,
      note:
        str(env.ANTHROPIC_MODEL) != null
          ? '模型标识来自本机 ~/.claude/settings.json 的 env.ANTHROPIC_MODEL'
          : json.model != null
            ? '模型标识来自本机 ~/.claude/settings.json 的 model 字段'
            : '未在设置中显式指定具体模型'
    }
    return info
  } catch (e) {
    return {
      ...base,
      sourceFile: file,
      note: '读取本机配置失败：' + redact((e as Error).message).slice(0, 120)
    }
  }
}

/** Validate a user-supplied executable path in the settings UI. */
export function validateExecutable(p: string): boolean {
  if (!p || !isAbsolute(p)) return false
  const lower = p.toLowerCase()
  if (lower.endsWith('.ps1') || lower.endsWith('.bat')) return false
  if (!existsSync(p)) return false
  const name = dirname(p) !== '' ? p : resolve(p)
  void name
  return true
}
