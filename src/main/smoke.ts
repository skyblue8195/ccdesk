/**
 * Unattended acceptance harness.
 *
 * This module exists ONLY to let an automated verifier drive the *packaged*
 * app end to end. It is inert unless the environment variable
 * `CLAUDEDESK_SMOKE` is set, and it refuses to run in a normal user launch.
 *
 * What it does (all in-process, using the exact same code paths the UI uses):
 *   1. Waits for the window + `initCli` to finish.
 *   2. Creates a throwaway session in `CLAUDEDESK_SMOKE_CWD` (defaults to the
 *      user's HOME), spawns a real ConPTY running the user's own Claude Code
 *      CLI, attaches it, and waits for the CLI to reach `running`.
 *   3. Captures the window as a PNG and dumps a JSON report beside it.
 *   4. Quits.
 *
 * It never edits the user's Claude config, never types into the session, and
 * never touches any pre-existing session. The throwaway session is removed
 * from the persisted list on the way out.
 */

import type { BrowserWindow } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionManager } from './session-manager'
import { newSessionId } from './session-manager'
import type { SessionMeta } from '../shared/types'

interface SmokeResult {
  ok: boolean
  startedAt: string
  finishedAt: string
  outDir: string
  cli: { exe: string | null; baseArgs: number }
  steps: Array<{ step: string; ok: boolean; detail?: string; ms?: number }>
  error?: string
}

function now(): string {
  return new Date().toISOString()
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export interface SmokeDeps {
  win: BrowserWindow
  sessions: SessionManager
  removeSession: (id: string) => void
}

export async function runSmoke(deps: SmokeDeps): Promise<SmokeResult> {
  const outDir = process.env.CLAUDEDESK_SMOKE_OUT || join(process.cwd(), 'smoke-out')
  mkdirSync(outDir, { recursive: true })
  const result: SmokeResult = {
    ok: false,
    startedAt: now(),
    finishedAt: '',
    outDir,
    cli: { exe: null, baseArgs: 0 },
    steps: []
  }
  const mark = (
    step: string,
    ok: boolean,
    detail?: string,
    ms?: number
  ): void => {
    result.steps.push({ step, ok, detail, ms })
    // eslint-disable-next-line no-console
    console.log(`[smoke] ${ok ? 'PASS' : 'FAIL'} ${step}${detail ? ' :: ' + detail : ''}`)
  }

  const cwd = process.env.CLAUDEDESK_SMOKE_CWD || process.env.USERPROFILE || process.cwd()
  let sessionId: string | null = null

  try {
    // 1. CLI resolved?
    const t0 = Date.now()
    const info = deps.sessions.getCliInfoCached()
    result.cli = { exe: info.exe, baseArgs: info.baseArgs.length }
    mark('cli.resolved', !!info.exe, info.exe || 'no executable', Date.now() - t0)
    if (!info.exe) throw new Error('CLI 未解析，无法继续')

    // 2. Create + start a real PTY session.
    const t1 = Date.now()
    sessionId = 's-' + newSessionId()
    const meta: SessionMeta = {
      id: sessionId,
      claudeSessionId: newSessionId(),
      cwd,
      title: 'smoke · 验收会话',
      createdAt: now(),
      lastActiveAt: now(),
      status: 'exited',
      exitCode: null,
      pinned: false,
      archived: false,
      fromHistory: false,
      hasHistory: false,
      cols: 120,
      rows: 30
    }
    deps.sessions.register(meta)
    const started = deps.sessions.start(sessionId, {
      cwd,
      claudeSessionId: meta.claudeSessionId,
      resume: false,
      cols: 120,
      rows: 30
    })
    mark('pty.start', started.ok, started.error || 'spawned', Date.now() - t1)
    if (!started.ok) throw new Error(started.error || '启动失败')

    // 3. Attach + wait for real CLI output ("running").
    const t2 = Date.now()
    const att = deps.sessions.attach(sessionId)
    mark('pty.attach', !!att, att ? `backlog=${att.backlog.length}` : 'no session')
    let becameRunning = false
    for (let i = 0; i < 120; i++) {
      const cur = deps.sessions.get(sessionId)
      if (cur && cur.status === 'running') {
        becameRunning = true
        break
      }
      if (cur && cur.status === 'error') break
      await sleep(500)
    }
    const after = deps.sessions.get(sessionId)
    mark(
      'cli.running',
      becameRunning,
      `status=${after?.status ?? 'gone'}`,
      Date.now() - t2
    )

    // 4. Resize round-trip (proves PTY resize works after spawn).
    const t3 = Date.now()
    deps.sessions.resize(sessionId, 100, 26)
    const rsz = deps.sessions.get(sessionId)
    mark('pty.resize', rsz?.cols === 100 && rsz?.rows === 26, `cols=${rsz?.cols} rows=${rsz?.rows}`, Date.now() - t3)

    // 5. Screenshot the live window.
    const t4 = Date.now()
    try {
      const img = await deps.win.webContents.capturePage()
      const png = join(outDir, 'smoke-window.png')
      writeFileSync(png, img.toPNG())
      mark('window.screenshot', img.getSize().width > 0, png, Date.now() - t4)
    } catch (e) {
      mark('window.screenshot', false, (e as Error).message)
    }

    result.ok = result.steps.every((s) => s.ok)
  } catch (e) {
    result.error = (e as Error).message
  } finally {
    // Tidy up: stop the throwaway PTY and forget it, without touching anything else.
    if (sessionId) {
      try {
        deps.sessions.stop(sessionId)
      } catch {
        /* ignore */
      }
      try {
        deps.removeSession(sessionId)
      } catch {
        /* ignore */
      }
    }
    result.finishedAt = now()
    try {
      writeFileSync(join(outDir, 'smoke-report.json'), JSON.stringify(result, null, 2))
    } catch {
      /* ignore */
    }
  }

  return result
}
