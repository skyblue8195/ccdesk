import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { IPC, MAX_INPUT_CHUNK } from '../shared/ipc'
import type { IpcResult, SessionMeta } from '../shared/types'
import { resolveCli, validateExecutable } from './cli-resolver'
import { listHistory } from './history-index'
import { getLogDir, initLogger, log } from './logger'
import { ModelController, type ModelView } from './model-controller'
import {
  bindingPath,
  getProvider,
  listProviders,
  removeBinding,
  writeBinding
} from './providers'
import { SessionManager, newSessionId } from './session-manager'
import { loadSessions, saveSessions } from './session-store'
import { loadSettings, saveSettings } from './settings'
import { readTranscript } from './transcript'

const sessions = new SessionManager()
const model = new ModelController(sessions)
let mainWindow: BrowserWindow | null = null
let quitting = false
/** Sessions explicitly stopped by the user — must not be auto-resumed on reopen. */
const userStopped = new Set<string>()

const ok = <T>(data: T): IpcResult<T> => ({ ok: true, data })
const err = (error: string, code?: string): IpcResult<never> => ({ ok: false, error, code })

function persist(): void {
  saveSessions(
    sessions.list().map((s) => ({
      ...s,
      // Persist the durable facts only; liveness is recomputed on the next launch.
      status: s.status === 'running' || s.status === 'starting' ? 'exited' : s.status
    }))
  )
}

function broadcastModel(sessionId?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const target = sessionId || currentSessionId()
  if (!target) return
  mainWindow.webContents.send(IPC.evtModelChanged, { id: target, view: model.get(target) })
}

let lastActiveId: string | null = null
function currentSessionId(): string | null {
  if (lastActiveId && sessions.get(lastActiveId)) return lastActiveId
  const list = sessions.list()
  return list.length > 0 ? list[0].id : null
}

// --------------------------------------------------------------------- IPC

function registerIpc(): void {
  ipcMain.handle(IPC.appInfo, () =>
    ok({
      name: 'ClaudeDesk',
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      userData: app.getPath('userData'),
      logDir: getLogDir()
    })
  )

  ipcMain.handle(IPC.cliDetect, async () => {
    const s = loadSettings()
    const info = await resolveCli(s.claudePath)
    if (info.executable) {
      saveSettings({
        claudePath: info.executable,
        nodePath: info.baseArgs.length > 0 ? info.executable : s.nodePath
      })
    }
    model.refreshConfig()
    return ok(info)
  })

  ipcMain.handle(IPC.cliRestart, async () => {
    const s = loadSettings()
    await sessions.initCli(s.claudePath)
    return ok(sessions.getCliInfoCached())
  })

  ipcMain.handle(IPC.settingsGet, () => ok(loadSettings()))
  ipcMain.handle(IPC.settingsPatch, (_e, patch: unknown) => {
    if (!patch || typeof patch !== 'object') return err('invalid patch')
    const clean = sanitizeSettingsPatch(patch as Record<string, unknown>)
    return ok(saveSettings(clean))
  })

  ipcMain.handle(IPC.sessionsList, () => ok(sessions.list()))

  ipcMain.handle(IPC.sessionCreate, async (_e, req: unknown) => {
    const r = (req || {}) as { cwd?: unknown; title?: unknown }
    const cwd = typeof r.cwd === 'string' ? r.cwd : ''
    if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) {
      return err('无效的工作目录')
    }
    const settings = loadSettings()
    const meta: SessionMeta = {
      id: 's-' + newSessionId(),
      claudeSessionId: newSessionId(),
      cwd,
      title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 120) : defaultTitle(cwd),
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      // NOT 'starting': nothing is running yet, and the spawn is deliberately lazy.
      // The renderer reports 'starting' through its own startingIds while the
      // terminal pane fits and calls session:ensure. Marking the meta as 'starting'
      // here would make every newly-created (even never-opened) session look "live",
      // so the renderer would mount a terminal for it and silently spawn a CLI
      // process — burning the user's quota and contradicting the task book's
      // "spawn only when the user actually opens the session" rule.
      status: 'exited',
      exitCode: null,
      pinned: false,
      archived: false,
      fromHistory: false,
      hasHistory: false,
      cols: 100,
      rows: 30
    }
    sessions.register(meta)
    const settings2 = saveSettings({
      lastCwd: cwd,
      projects: Array.from(new Set([...settings.projects, cwd])).slice(0, 50)
    })
    void settings2
    persist()
    lastActiveId = meta.id
    // Spawn lazily: the renderer will call session:ensure after mounting the terminal
    // with a real, fitted size, so the first paint is not the wrong geometry.
    return ok(meta)
  })

  ipcMain.handle(IPC.sessionEnsure, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; cols?: unknown; rows?: unknown }
    const id = String(r.id || '')
    const meta = sessions.get(id)
    if (!meta) return err('会话不存在')
    const cols = Number(r.cols) || meta.cols || 100
    const rows = Number(r.rows) || meta.rows || 30
    if (sessions.isLive(id)) {
      sessions.resize(id, cols, rows)
      return ok({ resumed: false, meta: sessions.get(id) })
    }
    userStopped.delete(id)
    const res = sessions.start(id, {
      cwd: meta.cwd,
      claudeSessionId: meta.claudeSessionId,
      // Resume when this session ever ran before (so a restart continues the same
      // native conversation instead of colliding with an existing --session-id).
      resume: meta.hasHistory || meta.fromHistory || sessions.hasStarted(id),
      cols,
      rows
    })
    if (!res.ok) return err(res.error || '启动失败')
    persist()
    return ok({ resumed: true, meta: sessions.get(id) })
  })

  ipcMain.handle(IPC.sessionAttach, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    const res = sessions.attach(id)
    if (!res) return err('会话不存在')
    lastActiveId = id
    broadcastModel(id)
    return ok(res)
  })

  ipcMain.handle(IPC.sessionDetach, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    sessions.detach(String(r.id || ''))
    return ok(true)
  })

  ipcMain.handle(IPC.sessionUpdateMeta, (_e, req: unknown) => {
    const r = (req || {}) as {
      id?: unknown
      title?: unknown
      pinned?: unknown
      archived?: unknown
      taskTitle?: unknown
      taskDone?: unknown
    }
    const id = String(r.id || '')
    const patch: Partial<
      Pick<SessionMeta, 'title' | 'pinned' | 'archived' | 'taskTitle' | 'taskDone'>
    > = {}
    if (typeof r.title === 'string') patch.title = r.title.trim().slice(0, 120)
    if (typeof r.pinned === 'boolean') patch.pinned = r.pinned
    if (typeof r.archived === 'boolean') patch.archived = r.archived
    if (typeof r.taskTitle === 'string') patch.taskTitle = r.taskTitle.trim().slice(0, 120)
    if (typeof r.taskDone === 'boolean') patch.taskDone = r.taskDone
    const updated = sessions.updateMeta(id, patch)
    if (!updated) return err('会话不存在')
    persist()
    return ok(updated)
  })

  ipcMain.handle(IPC.sessionStop, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    userStopped.add(id)
    const stopped = sessions.stop(id)
    persist()
    return ok({ stopped })
  })

  ipcMain.handle(IPC.sessionRemove, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    sessions.remove(id)
    if (lastActiveId === id) lastActiveId = null
    persist()
    return ok(true)
  })

  ipcMain.handle(IPC.sessionClose, () => ok(true))

  ipcMain.handle(IPC.sessionRestore, async (_e, req: unknown) => {
    const r = (req || {}) as { claudeSessionId?: unknown; cwd?: unknown; title?: unknown }
    const sid = String(r.claudeSessionId || '')
    const cwd = String(r.cwd || '')
    if (!sid || !cwd || !existsSync(cwd)) return err('无法恢复：缺少会话 ID 或目录不可用')
    const existing = sessions.list().find((s) => s.claudeSessionId === sid)
    if (existing) return ok(existing)
    const meta: SessionMeta = {
      id: 's-' + newSessionId(),
      claudeSessionId: sid,
      cwd,
      title: typeof r.title === 'string' && r.title.trim() ? r.title.trim().slice(0, 120) : defaultTitle(cwd),
      createdAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
      status: 'exited',
      exitCode: null,
      pinned: false,
      archived: false,
      fromHistory: true,
      hasHistory: true,
      cols: 100,
      rows: 30
    }
    sessions.register(meta)
    persist()
    lastActiveId = meta.id
    return ok(meta)
  })

  ipcMain.handle(IPC.historyList, async () => ok(await listHistory(60)))

  ipcMain.handle(IPC.historyImport, () => ok(true))

  ipcMain.handle(IPC.modelGet, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || currentSessionId() || '')
    if (!id) {
      const cfg = model.refreshConfig()
      const view: ModelView = {
        modelName: cfg.primaryModel,
        verified: !!cfg.primaryModel,
        sourceNote: '当前无会话；显示本机配置模型',
        canOpenSelector: false,
        selectorBlockedReason: '当前无会话',
        providerName: null,
        providerId: null,
        providerBound: false,
        providerBaseUrl: null
      }
      return ok(view)
    }
    return ok(model.get(id))
  })

  ipcMain.handle(IPC.providersList, () => ok(listProviders()))

  /**
   * Bind (or unbind) this session's operator.
   *
   * Binding writes a per-session settings file naming the operator and its model.
   * It NEVER writes a credential: the file only references a helper that reads the
   * user's own dsh store at request time. Changing the binding of a live session is
   * refused — the endpoint is fixed for the lifetime of a process, so the honest
   * answer is "stop it first and resume", not a silent restart.
   */
  ipcMain.handle(IPC.sessionBindProvider, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; providerId?: unknown; model?: unknown }
    const id = String(r.id || '')
    const meta = sessions.get(id)
    if (!meta) return err('会话不存在')

    const providerId = typeof r.providerId === 'string' ? r.providerId.trim() : ''
    const modelId = typeof r.model === 'string' ? r.model.trim() : ''

    if (providerId === '') {
      // Unbind -> fall back to the CLI's own global configuration.
      removeBinding(app.getPath('userData'), id)
      sessions.setSettingsPath(id, null)
      sessions.updateMeta(id, { providerId: '', boundModel: '' })
      persist()
      broadcastModel(id)
      return ok({ bound: false, live: sessions.isLive(id) })
    }

    const live = sessions.isLive(id)
    if (live) {
      return err('该会话正在运行。请先停止它，再切换运营商后恢复——不会为了切换而重启进程。')
    }

    const res = writeBinding(app.getPath('userData'), id, providerId, modelId)
    if (!res.ok) return err(res.error || '绑定失败')

    sessions.setSettingsPath(id, res.settingsPath || null)
    const updated = sessions.updateMeta(id, { providerId, boundModel: modelId })!
    persist()
    broadcastModel(id)
    log.event(`provider bound (session ${id.slice(0, 8)})`)
    return ok({ bound: true, live: false, summary: res.summary, meta: updated })
  })

  ipcMain.handle(IPC.transcriptGet, async (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown }
    const id = String(r.id || '')
    const meta = sessions.get(id)
    if (!meta) return err('会话不存在')
    const res = await readTranscript(meta.cwd, meta.claudeSessionId)
    return ok({
      messages: res.messages,
      // Report the locator only, never file contents.
      source: res.source ? '本机会话记录文件' : null,
      available: res.messages.length > 0
    })
  })

  ipcMain.handle(IPC.modelOpenSelector, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; confirm?: unknown }
    const id = String(r.id || currentSessionId() || '')
    if (r.confirm !== true) return err('需要用户确认后才能送入 /model')
    if (!id) return err('当前无会话')
    const res = model.openSelector(id)
    if (!res.ok) return err(res.error || '无法打开选择器')
    return ok(true)
  })

  ipcMain.handle(IPC.dirPick, async () => {
    if (!mainWindow) return err('窗口不可用')
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: '选择项目目录',
      properties: ['openDirectory', 'createDirectory']
    })
    if (picked.canceled || picked.filePaths.length === 0) return ok(null)
    return ok(picked.filePaths[0])
  })

  ipcMain.handle(IPC.dirPickFile, async (_e, req: unknown) => {
    if (!mainWindow) return err('窗口不可用')
    const r = (req || {}) as { kind?: unknown }
    if (r.kind === 'executable') {
      const picked = await dialog.showOpenDialog(mainWindow, {
        title: '选择 claude 可执行文件',
        properties: ['openFile'],
        filters: [
          { name: '可执行文件', extensions: ['exe'] },
          { name: '全部文件', extensions: ['*'] }
        ]
      })
      if (picked.canceled || picked.filePaths.length === 0) return ok(null)
      const p = picked.filePaths[0]
      if (!validateExecutable(p)) return err('该文件不可作为启动程序（不接受脚本 shim）')
      saveSettings({ claudePath: p })
      return ok(p)
    }
    return err('unsupported')
  })

  ipcMain.handle(IPC.shellOpenPath, async (_e, req: unknown) => {
    const r = (req || {}) as { path?: unknown }
    const p = String(r.path || '')
    if (!p || !existsSync(p)) return err('路径不存在')
    const e = await shell.openPath(p)
    return e ? err(e) : ok(true)
  })

  ipcMain.handle(IPC.shellOpenExternal, async (_e, req: unknown) => {
    const r = (req || {}) as { url?: unknown }
    const u = String(r.url || '')
    let parsed: URL
    try {
      parsed = new URL(u)
    } catch {
      return err('无效链接')
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return err('仅允许 http/https')
    await shell.openExternal(u)
    return ok(true)
  })

  ipcMain.handle(IPC.logsReveal, async () => {
    await shell.openPath(getLogDir())
    return ok(true)
  })

  ipcMain.handle(IPC.diagGet, () => {
    const s = loadSettings()
    const cli = sessions.getCliInfoCached()
    return ok({
      settings: { theme: s.theme, claudePath: s.claudePath, projects: s.projects.length },
      cli: { exe: cli.exe, baseArgsCount: cli.baseArgs.length },
      sessionCount: sessions.list().length,
      liveCount: sessions.list().filter((x) => sessions.isLive(x.id)).length,
      // Per-session OS pids: lets acceptance prove a UI rebind/tab close never
      // restarts a running session. Ids and pids only — no input or terminal text.
      live: sessions
        .list()
        .filter((x) => sessions.isLive(x.id))
        .map((x) => ({ id: x.id, pid: sessions.pid(x.id) }))
    })
  })

  ipcMain.handle(IPC.ptyWrite, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; data?: unknown }
    const id = String(r.id || '')
    const data = r.data
    if (typeof data !== 'string') return err('invalid input')
    if (data.length > MAX_INPUT_CHUNK) return err('输入过长')
    const res = sessions.write(id, data)
    return res.ok ? ok(true) : err(res.error || '写入失败')
  })

  ipcMain.handle(IPC.ptyResize, (_e, req: unknown) => {
    const r = (req || {}) as { id?: unknown; cols?: unknown; rows?: unknown }
    const id = String(r.id || '')
    if (!sessions.get(id)) return err('会话不存在')
    sessions.resize(id, Number(r.cols) || 100, Number(r.rows) || 30)
    return ok(true)
  })
}

function sanitizeSettingsPatch(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system') out.theme = raw.theme
  if (typeof raw.sidebarWidth === 'number') out.sidebarWidth = raw.sidebarWidth
  if (typeof raw.sidebarCollapsed === 'boolean') out.sidebarCollapsed = raw.sidebarCollapsed
  if (typeof raw.terminalFontSize === 'number') out.terminalFontSize = raw.terminalFontSize
  if (typeof raw.terminalFontFamily === 'string') out.terminalFontFamily = raw.terminalFontFamily
  if (typeof raw.lastCwd === 'string') out.lastCwd = raw.lastCwd
  if (Array.isArray(raw.projects))
    out.projects = (raw.projects as unknown[]).filter((x) => typeof x === 'string').slice(0, 50)
  return out
}

function defaultTitle(cwd: string): string {
  const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd
  return base + ' · 新会话'
}

// ------------------------------------------------------------------ window

function attachGuards(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Never open new windows internally; external links must be an explicit user action.
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl && url.startsWith(devUrl)) return
    e.preventDefault()
    log.warn('navigation blocked')
  })
}

function createWindow(): void {
  const settings = loadSettings()
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: settings.theme === 'dark' ? '#1a1a1a' : '#f7f7f5',
    autoHideMenuBar: true,
    title: 'ClaudeDesk',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  })
  sessions.setWindow(mainWindow)
  attachGuards(mainWindow)

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.on('closed', () => {
    sessions.setWindow(null)
    mainWindow = null
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// ------------------------------------------------------------- app lifecycle

/**
 * Guard against ELECTRON_RUN_AS_NODE leaking in from a host environment: in that mode
 * the app would behave like plain Node and never show a window.
 */
if (process.env.ELECTRON_RUN_AS_NODE) {
  delete process.env.ELECTRON_RUN_AS_NODE
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  app.whenReady().then(async () => {
    initLogger()
    log.info('app start', { version: app.getVersion(), electron: process.versions.electron })
    registerIpc()
    createWindow()

    // Restore the ClaudeDesk session list (metadata only) and remember which ones the
    // user had explicitly stopped, so we do not silently relaunch them.
    const restored = loadSessions()
    for (const m of restored) {
      sessions.register(m)
      // Re-attach a persisted operator binding so a resumed session keeps routing
      // to the same provider. A stale binding (provider gone / file missing) is
      // dropped rather than silently falling back to a different key.
      if (m.providerId) {
        const file = bindingPath(app.getPath('userData'), m.id)
        if (existsSync(file) && getProvider(m.providerId)) {
          sessions.setSettingsPath(m.id, file)
        } else {
          removeBinding(app.getPath('userData'), m.id)
          sessions.updateMeta(m.id, { providerId: '', boundModel: '' })
        }
      }
      if (m.status === 'exited' && m.exitCode !== null && m.exitCode !== 0) continue
    }
    persist()

    // Resolve the CLI once at startup, then push the result to the renderer.
    const settings = loadSettings()
    await sessions.initCli(settings.claudePath)

    // Unattended acceptance harness (inert unless CLAUDEDESK_SMOKE is set).
    if (process.env.CLAUDEDESK_SMOKE && mainWindow) {
      const { runSmoke } = await import('./smoke')
      await new Promise<void>((resolveP) => {
        if (mainWindow!.isVisible()) return resolveP()
        mainWindow!.once('ready-to-show', () => resolveP())
      })
      const res = await runSmoke({
        win: mainWindow,
        sessions,
        removeSession: (sid) => {
          sessions.remove(sid)
          persist()
        }
      })
      log.info('smoke finished', { ok: res.ok })
      app.exit(res.ok ? 0 : 5)
      return
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  // Do not kill running CLI work on window close; the tray/exit choice lives in the UI.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    quitting = true
    sessions.disposeAll()
    persist()
  })

  process.on('exit', () => {
    if (!quitting) sessions.disposeAll()
  })
}
