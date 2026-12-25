/**
 * Root component: owns all app state, effects and the DSH-style shell.
 *
 * Four regions, left to right:
 *
 *   [ title bar ]                                     draggable, custom window chrome
 *   [ activity rail 48px ][ sidebar 200-420px ][ stage ][ inspector 260-560px ]
 *
 * The stage shows one of three surfaces for the active session — 对话 (chat timeline +
 * rich Composer, PLAN_02), 分屏 (both) or 原生终端. Hard rules enforced here:
 *   - Every session is a real, persistent native Claude Code PTY; switching the visible
 *     session or the view mode only rebinds the display and never restarts a process.
 *     The terminal stays MOUNTED in every mode, including 对话模式.
 *   - The Composer writes to the SAME PTY channel the terminal uses (`pty:write`), so
 *     typing there and typing in the native terminal are the same act.
 *   - No simulated slash commands: `/` types a native command into the CLI and lets it
 *     handle it; ClaudeDesk implements none of them.
 *   - The model control shows a concrete model id or says it is not synced;
 *     it never fabricates a family alias.
 *   - Panels that PLAN_03 owns render an honest dashed placeholder, never fake data.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useReducer } from 'react'
import type {
  AppSettings,
  CliInfo,
  HistoryEntry,
  InteractionHint,
  InspectorTab,
  ProviderInfo,
  ProviderProbeResult,
  SessionMeta,
  TerminalDock
} from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/types'
import {
  api,
  unwrap,
  type AppInfo,
  type DiagInfo,
  type ModelView
} from './api'
import { initialState, reducer, statusLabel, type ViewMode } from './state/store'
import { useChatStream, usePendingEchoes } from './state/chat'
import { useGitStatus } from './state/workspace'
import {
  archiveSession,
  bindProvider as bindProviderAction,
  createSession as createSessionAction,
  makeToast,
  refreshModelView,
  removeSession as removeSessionAction,
  renameSession,
  restoreSession as restoreSessionAction,
  stopSession as stopSessionAction,
  togglePin,
  unbindProvider as unbindProviderAction
} from './state/actions'
import TitleBar from './components/layout/TitleBar'
import ActivityBar, { type ActivityKey } from './components/layout/ActivityBar'
import Sidebar, { type SidebarTab } from './components/layout/Sidebar'
import WorkspaceHeader from './components/layout/WorkspaceHeader'
import TabStrip from './components/layout/TabStrip'
import InspectorPanel from './components/inspector/InspectorPanel'
import TerminalStage from './components/TerminalStage'
import ChatSurface from './components/chat/ChatSurface'
import ProviderDialog from './components/ProviderDialog'
import type { TerminalHandle } from './components/SessionTerminal'
import {
  AboutDialog,
  HistoryDialog,
  ModelInfoDialog,
  NewSessionDialog,
  TaskDialog
} from './components/Dialogs'
import SettingsDialog, { type SettingsPage } from './components/settings/SettingsDialog'
import { IconGear, IconInfo } from './components/icons'

const isLive = (s: SessionMeta): boolean => s.status === 'running' || s.status === 'starting'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Poll the main process until a session reports a running CLI (or we give up). */
async function waitForRunning(id: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const list = await api.listSessions()
    if (list.ok && list.data.some((s) => s.id === id && s.status === 'running')) return true
    await sleep(250)
  }
  return false
}

export default function App(): React.JSX.Element {
  const [state, dispatch] = useReducer(reducer, initialState)

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [cli, setCli] = useState<CliInfo | null>(null)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [diag, setDiag] = useState<DiagInfo | null>(null)
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [activity, setActivity] = useState<ActivityKey>('chats')
  const [railTab, setRailTab] = useState<SidebarTab>('chats')
  const [search, setSearch] = useState('')
  const [taskTarget, setTaskTarget] = useState<SessionMeta | null>(null)
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [providerBusy, setProviderBusy] = useState(false)
  /**
   * PLAN_03: which page the 配置与扩展中心 opens on. The rail's 运营商与配置 entry lands on
   * 模型与运营商; Ctrl+, keeps whatever was last opened.
   */
  const [settingsPage, setSettingsPage] = useState<SettingsPage>('appearance')
  /**
   * PLAN_03: bumped whenever the workspace watcher reports a change on disk. It is the
   * "re-read the tree / harness facts" signal for the inspector, and it is separate from
   * the git status reload so the two can be triggered independently.
   */
  const [wsTick, setWsTick] = useState(0)
  /**
   * PLAN_03: text to push into the Composer. Hoisted to App so the inspector's
   * 「插入 @路径」/「让 CC 审查当前变更」 actions write into the SAME input surface the user
   * types in — and therefore into the same PTY the terminal writes to.
   */
  const [composerInject, setComposerInject] = useState<{ text: string; nonce: number } | null>(
    null
  )
  /**
   * PLAN_02: native-interaction hints per session, pushed by main whenever the CLI's
   * screen changes into (or out of) a prompt. Keyed by session so switching sessions
   * shows the right banner without asking main again.
   */
  const [hints, setHints] = useState<Record<string, InteractionHint>>({})

  const handles = useRef<Map<string, TerminalHandle>>(new Map())
  /** Latest hints, readable from async callbacks without a stale closure. */
  const hintsRef = useRef<Record<string, InteractionHint>>({})
  /** The persisted view mode is applied exactly once, at bootstrap. */
  const viewSeeded = useRef(false)
  /**
   * True once anything has patched settings from this renderer.
   *
   * The bootstrap below reads a settings SNAPSHOT at mount and applies it after
   * `Promise.all` settles — and `cli:detect` in that batch resolves the CLI (and may run
   * `claude --version`), which can take seconds. Without this flag, any settings change
   * made during that window (a panel toggle, an inspector tab click) would be silently
   * reverted in the UI while the main process kept it — so the app would look like the
   * click did nothing, and the next restart would show a state the user never chose.
   */
  const settingsPatched = useRef(false)

  useEffect(() => {
    hintsRef.current = hints
  }, [hints])

  /**
   * Wait until the CLI looks idle, so a message is not typed into a screen that is
   * still painting (which could drop it before the input box exists).
   *
   * The signal is the sanitized PTY tail main already computes: `busy` goes true on
   * output and back to false when it stops. If we never observe a busy period we
   * fall back to a short fixed grace, and we always cap the total wait.
   */
  const waitForPrompt = useCallback(async (id: string, timeoutMs: number): Promise<void> => {
    const start = Date.now()
    let sawBusy = false
    while (Date.now() - start < timeoutMs) {
      const h = hintsRef.current[id]
      if (h?.busy) sawBusy = true
      else if (sawBusy) return
      else if (Date.now() - start > 2500) return
      await sleep(150)
    }
  }, [])

  // ---- helpers ------------------------------------------------------------

  const applySessions = useCallback((list: SessionMeta[]): void => {
    dispatch({ type: 'sessions/set', sessions: list })
    dispatch({ type: 'live/set', ids: list.filter(isLive).map((s) => s.id) })
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const list = await unwrap(api.listSessions())
      applySessions(list)
    } catch {
      /* transient; the next event will retry */
    }
  }, [applySessions])

  const patchSettings = useCallback(
    async (patch: Partial<AppSettings>): Promise<void> => {
      // From this moment the renderer's own state is authoritative: see the guard in the
      // bootstrap effect below.
      settingsPatched.current = true
      try {
        const s = await unwrap(api.patchSettings(patch))
        setSettings(s)
      } catch (e) {
        makeToast(dispatch, 'err', '保存设置失败：' + (e as Error).message)
      }
    },
    []
  )

  const loadHistory = useCallback(async (): Promise<void> => {
    setHistoryLoading(true)
    try {
      const list = await unwrap(api.listHistory())
      setHistory(list)
    } catch (e) {
      makeToast(dispatch, 'err', '读取历史失败：' + (e as Error).message)
    } finally {
      setHistoryLoading(false)
    }
  }, [])

  // ---- bootstrap ----------------------------------------------------------

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [s, info, ai] = await Promise.all([
          unwrap(api.getSettings()),
          unwrap(api.detectCli()),
          unwrap(api.appInfo())
        ])
        if (!alive) return
        // Do not clobber a newer local patch with this (possibly stale) snapshot — see
        // the `settingsPatched` ref. A patch response already carries the full merged
        // settings, so nothing is lost by skipping the snapshot here.
        if (!settingsPatched.current) setSettings(s)
        setCli(info)
        setAppInfo(ai)
        // Apply the user's persisted surface once; afterwards the UI owns it.
        if (!viewSeeded.current) {
          viewSeeded.current = true
          dispatch({ type: 'view/set', mode: s.defaultViewMode })
        }
        await refresh()
      } catch (e) {
        if (alive) dispatch({ type: 'error/set', error: { id: 'boot', text: (e as Error).message } })
      } finally {
        if (alive) dispatch({ type: 'ready' })
      }
    })()
    return () => {
      alive = false
    }
  }, [refresh])

  // ---- push events from main ----------------------------------------------

  useEffect(() => {
    const offStatus = api.onSessionStatus(() => void refresh())
    const offExit = api.onPtyExit((p) => {
      dispatch({ type: 'live/remove', id: p.id })
      dispatch({ type: 'exit/set', exit: { id: p.id, exitCode: p.exitCode } })
      void refresh()
    })
    const offModel = api.onModelChanged((p) => {
      if (p.id === state.activeId) dispatch({ type: 'model/set', view: p.view as ModelView })
    })
    const offCli = api.onCliChanged((info) => setCli(info))
    // PLAN_02: the CLI looks like it is waiting for input on some session's PTY.
    const offHint = api.onInteraction((h) => {
      setHints((prev) => (prev[h.sessionId] === h ? prev : { ...prev, [h.sessionId]: h }))
    })
    return () => {
      offStatus()
      offExit()
      offModel()
      offCli()
      offHint()
    }
  }, [refresh, state.activeId])

  // ---- theme --------------------------------------------------------------

  useEffect(() => {
    const apply = (): void => {
      const resolved =
        settings.theme === 'system'
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light'
          : settings.theme
      document.documentElement.dataset.theme = resolved
    }
    apply()
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [settings.theme])

  // ---- model view follows the active session ------------------------------

  useEffect(() => {
    if (!state.activeId) {
      dispatch({ type: 'model/set', view: null })
      return
    }
    void refreshModelView(dispatch, state.activeId)
  }, [state.activeId])

  // ---- 对话模式: live transcript (PLAN_02) ---------------------------------

  /**
   * Subscribe to the active session's live transcript via the main-process watcher.
   * This starts an fs.watch on the CLI's own JSONL (read-only) and pushes events; it
   * never touches the PTY.
   */
  const { chat, refresh: refreshChat, drop: chatDrop } = useChatStream(state.activeId)

  /** Optimistic user echo: dropped as soon as the real row lands in the transcript. */
  const echoes = usePendingEchoes(chat.events)

  // Operators are read once at startup and on demand; they come from the user's
  // own local dsh configuration and contain no credentials.
  const loadProviders = useCallback(async (): Promise<void> => {
    try {
      setProviders(await unwrap(api.listProviders()))
    } catch {
      setProviders([])
    }
  }, [])

  useEffect(() => {
    void loadProviders()
  }, [loadProviders])

  // ---- derived ------------------------------------------------------------

  const active = useMemo(
    () => state.sessions.find((s) => s.id === state.activeId) || null,
    [state.sessions, state.activeId]
  )

  // ---- PLAN_03: live git status of the active session's own cwd -------------
  // This also turns on the main-side directory watcher, which is what makes the Diff
  // panel refresh itself after the CLI edits a file, and keeps the title bar's branch
  // capsule honest. Watching is one subscription on the main side, not one per panel.
  const {
    status: gitStatus,
    loading: gitLoading,
    error: gitError,
    reload: reloadGit
  } = useGitStatus(active?.id ?? null, true)

  /**
   * Sessions carrying a ClaudeDesk task mark, for the inspector's 任务 page.
   *
   * These are OUR session-level tasks (the same rows the sidebar's task page shows),
   * never the CLI's own todo list — the inspector labels both explicitly so they cannot
   * be confused.
   */
  const taskRows = useMemo(() => {
    const rows = state.sessions.filter((s) => s.taskTitle || s.taskDone)
    rows.sort((a, b) => {
      if (!!a.taskDone !== !!b.taskDone) return a.taskDone ? 1 : -1
      return new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime()
    })
    return rows
  }, [state.sessions])

  /** A workspace change ping bumps the inspector's re-read counter. */  useEffect(() => {
    const off = api.onWorkspaceChanged((p) => {
      if (p.id !== state.activeId) return
      setWsTick((t) => t + 1)
    })
    return off
  }, [state.activeId])

  /** Panel refresh: re-read git state AND the file tree / process facts. */
  const refreshWorkspace = useCallback(
    (force: boolean): void => {
      reloadGit(force)
      setWsTick((t) => t + 1)
    },
    [reloadGit]
  )


  const connState = useMemo((): { label: string; cls: 'ok' | 'warn' | 'err' | 'idle' } => {
    if (!active) return { label: '未选择会话', cls: 'idle' }
    if (state.startingIds.includes(active.id) || active.status === 'starting') {
      return { label: '启动中', cls: 'warn' }
    }
    if (active.status === 'error') return { label: '启动失败', cls: 'err' }
    if (active.status === 'exited') return { label: '已退出', cls: 'idle' }
    if (state.liveIds.includes(active.id)) return { label: '运行中', cls: 'ok' }
    return { label: statusLabel(active.status, false), cls: 'idle' }
  }, [active, state.startingIds, state.liveIds])

  // Keep the project list fresh so the new-session dialog shows recent dirs.
  const projects = useMemo(() => {
    const known = new Set(settings.projects)
    for (const s of state.sessions) known.add(s.cwd)
    return Array.from(known)
  }, [settings.projects, state.sessions])

  const liveCount = useMemo(
    () => state.sessions.filter((s) => isLive(s) || state.liveIds.includes(s.id)).length,
    [state.sessions, state.liveIds]
  )
  const errorCount = useMemo(
    () => state.sessions.filter((s) => s.status === 'error').length,
    [state.sessions]
  )

  // ---- handlers -----------------------------------------------------------

  const selectSession = useCallback((id: string): void => {
    dispatch({ type: 'active/set', id })
  }, [])

  const openNew = useCallback(() => dispatch({ type: 'dialog/set', dialog: 'new-session' }), [])

  const doCreate = useCallback(
    async (cwd: string, title?: string): Promise<void> => {
      const meta = await createSessionAction(dispatch, cwd, title)
      if (meta) {
        patchSettings({ lastCwd: cwd })
        dispatch({ type: 'dialog/set', dialog: null })
        dispatch({ type: 'starting/add', id: meta.id })
      }
    },
    [patchSettings]
  )

  const doRestore = useCallback(async (e: HistoryEntry): Promise<void> => {
    await restoreSessionAction(dispatch, {
      claudeSessionId: e.claudeSessionId,
      cwd: e.cwd,
      title: e.title
    })
    dispatch({ type: 'dialog/set', dialog: null })
  }, [])

  const doRemove = useCallback(
    async (s: SessionMeta): Promise<void> => {
      await removeSessionAction(dispatch, s.id)
      // Forget everything we cached for it: its transcript timeline (the main process
      // watcher is dropped by the IPC handler) and its terminal handle.
      chatDrop(s.id)
      handles.current.delete(s.id)
      if (state.activeId === s.id) dispatch({ type: 'active/set', id: null })
    },
    [state.activeId, chatDrop]
  )

  const doStop = useCallback(async (s: SessionMeta): Promise<void> => {
    await stopSessionAction(dispatch, s.id)
  }, [])

  const doRename = useCallback(async (s: SessionMeta): Promise<void> => {
    const next = window.prompt('重命名会话', s.title)
    if (next === null) return
    const trimmed = next.trim()
    if (!trimmed || trimmed === s.title) return
    await renameSession(dispatch, s.id, trimmed)
  }, [])

  /** Inline rename from the workspace header (same IPC as the prompt version). */
  const doRenameInline = useCallback(async (s: SessionMeta, title: string): Promise<void> => {
    await renameSession(dispatch, s.id, title)
  }, [])

  const doPin = useCallback(async (s: SessionMeta): Promise<void> => {
    await togglePin(dispatch, s)
  }, [])

  const doArchive = useCallback(async (s: SessionMeta): Promise<void> => {
    await archiveSession(dispatch, s)
  }, [])

  const openTask = useCallback((s: SessionMeta): void => {
    setTaskTarget(s)
    dispatch({ type: 'dialog/set', dialog: 'task' })
  }, [])

  const saveTask = useCallback(
    async (taskTitle: string | null, done: boolean): Promise<void> => {
      if (!taskTarget) return
      try {
        const updated = await unwrap(
          api.updateSessionMeta({ id: taskTarget.id, taskTitle: taskTitle ?? '', taskDone: done })
        )
        dispatch({ type: 'session/upsert', session: updated })
      } catch (e) {
        makeToast(dispatch, 'err', '保存任务失败：' + (e as Error).message)
      }
      dispatch({ type: 'dialog/set', dialog: null })
      setTaskTarget(null)
    },
    [taskTarget]
  )

  /** Resume a specific exited session in place (native --resume, no restart). */
  const resumeSession = useCallback((s: SessionMeta): void => {
    dispatch({ type: 'active/set', id: s.id })
    dispatch({ type: 'starting/add', id: s.id })
    dispatch({ type: 'nonce/bump', id: s.id })
  }, [])

  // Enter on an exited session resumes the native conversation via --resume.
  const resumeActive = useCallback((): void => {
    if (!state.activeId) return
    dispatch({ type: 'starting/add', id: state.activeId })
    dispatch({ type: 'nonce/bump', id: state.activeId })
  }, [state.activeId])

  const onTerminalReady = useCallback((id: string, h: TerminalHandle): void => {
    handles.current.set(id, h)
    dispatch({ type: 'starting/remove', id })
    dispatch({ type: 'live/add', id })
  }, [])

  const onTerminalError = useCallback((id: string, text: string): void => {
    dispatch({ type: 'starting/remove', id })
    dispatch({ type: 'error/set', error: { id, text } })
  }, [])

  // ---- PLAN_02 Composer bridge -------------------------------------------
  // Every Composer action funnels through the SAME PTY channel the terminal uses.

  /**
   * Send raw bytes to the active session's PTY.
   *
   * A session whose process has ended is resumed first (native `--resume`, exactly what
   * the terminal does when it mounts), so the user's first message never just bounces.
   */
  const sendToActive = useCallback(
    async (payload: string): Promise<boolean> => {
      const id = state.activeId
      if (!id) return false
      if (!state.liveIds.includes(id)) {
        // Not live: the terminal pane is mounted but idle. Bump its nonce so it
        // re-ensures (spawn/resume) the PTY, then send once the CLI is at its prompt.
        dispatch({ type: 'starting/add', id })
        dispatch({ type: 'nonce/bump', id })
        const started = await waitForRunning(id, 12_000)
        if (!started) {
          // Say why, and show the native screen where the reason is visible.
          setViewMode('terminal')
          makeToast(dispatch, 'err', '该会话未能启动，已切到终端查看原因。')
          return false
        }
        // The CLI has produced output; wait until it has been quiet for a moment
        // (i.e. its input prompt is drawn) before typing the message into it.
        await waitForPrompt(id, 8000)
      }
      try {
        await unwrap(api.writePty(id, payload))
        return true
      } catch (e) {
        makeToast(dispatch, 'err', '发送失败：' + (e as Error).message)
        return false
      }
    },
    [state.activeId, state.liveIds]
  )

  /** Ctrl+C to the active session — identical to pressing it in the terminal. */
  const stopActive = useCallback((): void => {
    const id = state.activeId
    if (!id || !state.liveIds.includes(id)) return
    void api.writePty(id, '\u0003')
    makeToast(dispatch, 'info', '已向该会话发送 Ctrl+C（原生中断）')
  }, [state.activeId, state.liveIds])

  /** Send one key from the approval banner (`y`, `n`, Enter, Esc). */
  const sendKeyToActive = useCallback(
    (key: string): void => {
      const id = state.activeId
      if (!id) return
      void api.writePty(id, key)
    },
    [state.activeId]
  )

  /**
   * Does the active session's native terminal hold an UNSUBMITTED draft?
   *
   * Writing a message while it does would append to that draft and submit both together,
   * so the Composer refuses and hands the focus back to the terminal instead.
   */
  const hasActiveDraft = useCallback((): boolean => {
    const id = state.activeId
    return id ? handles.current.get(id)?.hasDraft() === true : false
  }, [state.activeId])

  const toggleThinking = useCallback((): void => {
    void patchSettings({ showThinking: !settings.showThinking })
  }, [patchSettings, settings.showThinking])

  /** The active session's native-interaction hint, if main has pushed one. */
  const activeHint = state.activeId ? hints[state.activeId] ?? null : null

  // ---- view mode + panel chrome -------------------------------------------

  const setViewMode = useCallback(
    (m: ViewMode): void => {
      dispatch({ type: 'view/set', mode: m })
      // Persist the choice so a restart lands on the same surface.
      void patchSettings({ defaultViewMode: m })
    },
    [patchSettings]
  )

  /**
   * Put text into the Composer (PLAN_03).
   *
   * The inspector uses this for 「插入 @路径」 and 「让 CC 审查当前变更」. If the stage is
   * showing the native terminal there is no Composer mounted, so we move to 分屏 first —
   * the injected text lives in App state and the Composer applies it on mount. Nothing is
   * sent from here: the user still presses Enter, exactly as if they had typed it.
   */
  const compose = useCallback(
    (text: string): void => {
      if (!text) return
      setComposerInject({ text, nonce: Date.now() })
      if (state.viewMode === 'terminal') setViewMode('split')
    },
    [state.viewMode, setViewMode]
  )

  /** Move the native terminal between the stage, the right column and the bottom. */
  const setDock = useCallback(
    (d: TerminalDock): void => {
      void patchSettings({ terminalDock: d })
      // Docking needs somewhere to dock INTO: make sure the inspector is showing.
      if (d !== 'stage' && !settings.inspectorOpen) void patchSettings({ inspectorOpen: true })
    },
    [patchSettings, settings.inspectorOpen]
  )

  const focusActiveTerminal = useCallback((): void => {
    const id = state.activeId
    if (!id) return
    if (state.viewMode === 'chat') setViewMode('split')
    makeToast(
      dispatch,
      'info',
      '原生终端输入区还有未发送的内容：为避免把它和这条消息拼在一起提交，请先在终端里处理它（已切到分屏并聚焦终端）。'
    )
    window.setTimeout(() => handles.current.get(id)?.focus(), 340)
  }, [state.activeId, state.viewMode, setViewMode])

  // Stable identities: these are passed to the panels' drag effects, so a fresh
  // arrow every render would re-register their window listeners on every push event.
  const onSidebarResize = useCallback(
    (w: number): void => void patchSettings({ sidebarWidth: w }),
    [patchSettings]
  )
  const onInspectorResize = useCallback(
    (w: number): void => void patchSettings({ inspectorWidth: w }),
    [patchSettings]
  )

  const toggleSidebar = useCallback((): void => {
    void patchSettings({ sidebarCollapsed: !settings.sidebarCollapsed })
  }, [patchSettings, settings.sidebarCollapsed])

  const toggleInspector = useCallback((): void => {
    void patchSettings({ inspectorOpen: !settings.inspectorOpen })
  }, [patchSettings, settings.inspectorOpen])

  const setInspectorTab = useCallback(
    (t: InspectorTab): void => {
      // While the terminal is docked RIGHT it occupies the inspector column, so picking
      // another tab would look like nothing happened. Give the column back to the panel
      // first (the terminal returns to the stage) — a click always has a visible effect.
      if (settings.terminalDock === 'right' && settings.inspectorOpen && t !== 'terminal') {
        void patchSettings({ terminalDock: 'stage', inspectorTab: t, inspectorOpen: true })
        return
      }
      void patchSettings({ inspectorTab: t, inspectorOpen: true })
    },
    [patchSettings, settings.terminalDock, settings.inspectorOpen]
  )

  // ---- activity rail ------------------------------------------------------

  const pickActivity = useCallback(
    (k: ActivityKey): void => {
      setActivity(k)
      if (k === 'chats') {
        setRailTab('chats')
        if (settings.sidebarCollapsed) void patchSettings({ sidebarCollapsed: false })
        return
      }
      if (k === 'tasks') {
        setRailTab('tasks')
        if (settings.sidebarCollapsed) void patchSettings({ sidebarCollapsed: false })
        return
      }
      if (k === 'files') {
        // Files belong to the right inspector; give it the room by folding the
        // project sidebar away (the rail keeps it one click from coming back).
        void patchSettings({
          sidebarCollapsed: true,
          inspectorOpen: true,
          inspectorTab: 'files'
        })
        return
      }
      // providers -> the 配置与扩展中心, opened on its 模型与运营商 page. The per-session
      // binding action lives INSIDE that page (and the workspace header), so the rail
      // entry no longer forces a modal operator picker on users who have no session yet.
      void loadProviders()
      setSettingsPage('models')
      if (!active) {
        makeToast(dispatch, 'info', '运营商与模型是按会话绑定的；当前无会话，已打开配置中心。')
      }
      dispatch({ type: 'dialog/set', dialog: 'settings' })
    },
    [settings.sidebarCollapsed, patchSettings, loadProviders, active]
  )

  // ---- window-level shortcuts ---------------------------------------------
  // Ctrl+1..4 and Ctrl+N are unambiguous and always ours. The rest are skipped
  // while the native terminal owns the keyboard: the CLI legitimately uses
  // Ctrl+J (newline) and Ctrl+B, and stealing those would break real editing.

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const inTerminal = !!(e.target as HTMLElement | null)?.closest?.('.xterm')

      if (e.key === '1') {
        e.preventDefault()
        pickActivity('chats')
        return
      }
      if (e.key === '2') {
        e.preventDefault()
        pickActivity('files')
        return
      }
      if (e.key === '3') {
        e.preventDefault()
        pickActivity('tasks')
        return
      }
      if (e.key === '4') {
        e.preventDefault()
        pickActivity('providers')
        return
      }
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault()
        openNew()
        return
      }
      if (inTerminal) return
      if (e.key.toLowerCase() === 'b') {
        e.preventDefault()
        toggleSidebar()
      } else if (e.key.toLowerCase() === 'j') {
        e.preventDefault()
        toggleInspector()
      } else if (e.key === '`') {
        e.preventDefault()
        setViewMode(state.viewMode === 'terminal' ? 'chat' : 'terminal')
      } else if (e.key.toLowerCase() === 'h') {
        e.preventDefault()
        dispatch({ type: 'dialog/set', dialog: 'history' })
      } else if (e.key === ',') {
        e.preventDefault()
        dispatch({ type: 'dialog/set', dialog: 'settings' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openNew, pickActivity, toggleSidebar, toggleInspector, setViewMode, state.viewMode])

  const onRevealLogs = useCallback((): void => {
    void api.revealLogs()
  }, [])

  const pickDirectory = useCallback(async (): Promise<string | null> => {
    const r = await api.pickDirectory()
    return r.ok ? r.data : null
  }, [])

  const pickExecutable = useCallback(async (): Promise<string | null> => {
    const r = await api.pickExecutable()
    return r.ok ? r.data : null
  }, [])

  const loadDiag = useCallback(async (): Promise<void> => {
    try {
      setDiag(await unwrap(api.diag()))
    } catch {
      setDiag(null)
    }
  }, [])

  // Refresh diagnostics whenever the About dialog opens.
  useEffect(() => {
    if (state.dialog === 'about') void loadDiag()
  }, [state.dialog, loadDiag])

  const closeDialog = useCallback(() => dispatch({ type: 'dialog/set', dialog: null }), [])

  // Close a tab from the top strip = remove the session from the workspace.
  // It never touches any OTHER session's process.
  const closeTab = useCallback(
    (e: React.MouseEvent, s: SessionMeta): void => {
      e.stopPropagation()
      e.preventDefault()
      void doRemove(s)
    },
    [doRemove]
  )

  const openProvider = useCallback((): void => {
    void loadProviders()
    dispatch({ type: 'dialog/set', dialog: 'provider' })
  }, [loadProviders])

  const pickProvider = useCallback(
    async (providerId: string, model: string): Promise<void> => {
      if (!state.activeId) return
      setProviderBusy(true)
      await bindProviderAction(dispatch, state.activeId, providerId, model)
      setProviderBusy(false)
      dispatch({ type: 'dialog/set', dialog: null })
    },
    [state.activeId]
  )

  const clearProvider = useCallback(async (): Promise<void> => {
    if (!state.activeId) return
    setProviderBusy(true)
    await unbindProviderAction(dispatch, state.activeId)
    setProviderBusy(false)
  }, [state.activeId])

  /**
   * Run the operator connectivity test for one provider (PLAN_03).
   *
   * The request itself is made on the MAIN side with the key read from the user's own
   * dsh store; the renderer only receives a scrubbed status line. A failure here is a
   * normal answer (refused key, wrong protocol, no route), so it is returned as a
   * result rather than thrown.
   */
  const probeProvider = useCallback(
    async (providerId: string): Promise<ProviderProbeResult | null> => {
      const r = await api.probeProvider(providerId)
      if (!r.ok) {
        makeToast(dispatch, 'err', r.error)
        return null
      }
      if (r.data.ok) makeToast(dispatch, 'ok', `「${r.data.name}」连通正常`)
      return r.data
    },
    []
  )

  /** Copy text to the system clipboard, reporting whether it worked. */
  const copyToClipboard = useCallback(async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }, [])

  /** Open the native /model selector. PLAN_02: 对话模式下终端不可见，而 /model 是全屏
   *  原生选择器，所以先把分屏切出来，再交给原生交互。 */
  const openModelSelector = useCallback((): void => {
    void (async () => {
      if (!state.activeId) return
      if (state.viewMode === 'chat') {
        setViewMode('split')
        makeToast(dispatch, 'info', '原生 /model 选择器是全屏交互界面，已切到分屏视图，请在弹出的选择器中操作。')
        await sleep(340)
      }
      const h = handles.current.get(state.activeId)
      if (h?.hasDraft()) {
        makeToast(
          dispatch,
          'info',
          '输入区还有未发送的内容：为免冲掉你的草稿，已改为提示你在原生输入区使用 /model。'
        )
        h.focus()
        return
      }
      try {
        await unwrap(api.openModelSelector(state.activeId))
        h?.releaseDraft()
        makeToast(dispatch, 'info', '已把 /model 送入原生交互会话，请在弹出的原生选择器中操作。')
      } catch (e) {
        makeToast(dispatch, 'err', (e as Error).message)
      }
    })()
  }, [state.activeId, state.viewMode, setViewMode])

  // ---- render -------------------------------------------------------------

  const modelView: ModelView | null = state.modelView
  const themeResolved: 'light' | 'dark' =
    settings.theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light'
      : settings.theme

  const projectName = active
    ? active.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || active.cwd
    : null

  /**
   * The title bar's branch capsule now carries the REAL branch, read from the session's
   * own repository. Outside a repo (or with no session) it stays null and the capsule
   * renders 未接入 — a placeholder is fine, an invented branch name is not.
   */
  const branchLabel = gitStatus?.isRepo
    ? `${gitStatus.branch || '（未知分支）'}${gitStatus.detached ? ' · 游离' : ''}` +
      (gitStatus.ahead > 0 ? ` ↑${gitStatus.ahead}` : '') +
      (gitStatus.behind > 0 ? ` ↓${gitStatus.behind}` : '')
    : null

  /**
   * PLAN_03 terminal docking.
   *
   * `docked` only changes WHERE the (single, permanently mounted) terminal holder sits:
   * `dock-right` pins it over the inspector column, `dock-bottom` spans the bottom of the
   * work area, both via CSS. The React tree position never changes, so the xterm instance
   * and the ConPTY behind it are never re-created — the same guarantee 对话模式 already
   * relies on. Docked terminals are always visible, which is the point of docking.
   */
  const docked = settings.terminalDock !== 'stage' && settings.inspectorOpen
  const dockRight = docked && settings.terminalDock === 'right'
  const dockBottom = docked && settings.terminalDock === 'bottom'
  const termHidden = state.viewMode === 'chat' && !docked

  return (
    <div
      className={
        'app-shell' +
        (docked ? ' docked' : '') +
        (dockRight ? ' docked-right' : '') +
        (dockBottom ? ' docked-bottom' : '')
      }
    >
      <TitleBar
        projectName={projectName}
        projectPath={active?.cwd || null}
        branchLabel={branchLabel}
        viewMode={state.viewMode}
        onViewMode={setViewMode}
        sidebarCollapsed={settings.sidebarCollapsed}
        onToggleSidebar={toggleSidebar}
        inspectorOpen={settings.inspectorOpen}
        onToggleInspector={toggleInspector}
        onNewSession={openNew}
        onOpenCwd={(cwd) => void api.openPath(cwd)}
      />

      <div
        className="app-body"
        // Panel widths as custom properties: the docked-terminal CSS needs to know the
        // exact column boundaries, and reading them from here keeps the two in sync with
        // no measurement pass (and no layout thrash while dragging).
        style={
          {
            '--sidebar-w': `${settings.sidebarCollapsed ? 0 : settings.sidebarWidth}px`,
            '--inspector-w': `${settings.inspectorOpen ? settings.inspectorWidth : 0}px`
          } as React.CSSProperties
        }
      >
        <ActivityBar
          active={activity}
          liveCount={liveCount}
          errorCount={errorCount}
          onPick={pickActivity}
          footer={
            <>
              <button
                className="ab-item"
                title="设置（主题 / 终端字体 / CLI）(Ctrl+,)"
                aria-label="设置"
                onClick={() => dispatch({ type: 'dialog/set', dialog: 'settings' })}
              >
                <IconGear width={17} height={17} />
              </button>
              <button
                className="ab-item"
                title="关于与诊断"
                aria-label="关于与诊断"
                onClick={() => dispatch({ type: 'dialog/set', dialog: 'about' })}
              >
                <IconInfo width={17} height={17} />
              </button>
            </>
          }
        />

        <Sidebar
          sessions={state.sessions}
          activeId={state.activeId}
          liveIds={state.liveIds}
          startingIds={state.startingIds}
          collapsedProjects={state.collapsedProjects}
          tab={railTab}
          search={search}
          cliVersion={cli?.version || null}
          cliFound={!!cli?.found}
          width={settings.sidebarCollapsed ? 0 : settings.sidebarWidth}
          inspectorWidth={settings.inspectorOpen ? settings.inspectorWidth : 0}
          onToggleCollapse={toggleSidebar}
          onResize={onSidebarResize}
          onTab={setRailTab}
          onSearch={setSearch}
          onSelect={selectSession}
          onResume={resumeSession}
          onNewSession={openNew}
          onOpenHistory={() => dispatch({ type: 'dialog/set', dialog: 'history' })}
          onOpenSettings={() => dispatch({ type: 'dialog/set', dialog: 'settings' })}
          onOpenAbout={() => dispatch({ type: 'dialog/set', dialog: 'about' })}
          onToggleProject={(cwd) => dispatch({ type: 'project/toggle', cwd })}
          onPin={doPin}
          onArchive={doArchive}
          onRename={doRename}
          onRemove={doRemove}
          onStop={doStop}
          onOpenCwd={(cwd) => void api.openPath(cwd)}
          onOpenTask={openTask}
        />

        <div className="main-area">
          {active && (
            <WorkspaceHeader
              session={active}
              connLabel={connState.label}
              connClass={connState.cls}
              modelView={modelView}
              modelLoading={state.modelLoading}
              onRename={(s, title) => void doRenameInline(s, title)}
              onOpenCwd={(cwd) => void api.openPath(cwd)}
              onOpenModelSelector={openModelSelector}
              onProvider={openProvider}
              onModelInfo={() => dispatch({ type: 'dialog/set', dialog: 'model-info' })}
            />
          )}

          <TabStrip
            sessions={state.sessions}
            activeId={state.activeId}
            liveIds={state.liveIds}
            startingIds={state.startingIds}
            onSelect={selectSession}
            onCloseTab={closeTab}
          />

          <div className={'stage' + (state.viewMode === 'split' && !docked ? ' split' : '')}>
            {active ? (
              <>
                {/* The terminal stays mounted in EVERY mode, just hidden in 对话模式:
                    unmounting would detach output and could disturb a live session.
                    It is hidden with `visibility` (not `display`) so the box keeps its
                    exact size and the ResizeObserver never re-fits the live ConPTY to a
                    degenerate geometry; `inert` then restores the other half of the
                    guarantee — a hidden terminal can neither be focused nor clicked,
                    so it cannot steal the keyboard from the conversation pane. */}
                <div
                  className={
                    'term-holder' +
                    (termHidden ? ' hidden' : '') +
                    (dockRight ? ' dock-right' : '') +
                    (dockBottom ? ' dock-bottom' : '')
                  }
                  // `inert=""` (a string, not `true`): React 18 refuses to render
                  // `inert={true}` as a boolean attribute, and presence is what makes
                  // the subtree inert.
                  {...({ inert: termHidden ? '' : undefined } as Record<string, unknown>)}
                >
                  {/* A docked terminal covers the inspector column, which is where the
                      dock controls live — so the dock carries its own header with a way
                      back. Without it, docking right would have no visible undo. */}
                  {docked && active && (
                    <div className="dock-head">
                      <span className={'dock-dot' + (connState.cls === 'ok' ? ' on' : '')} />
                      <span className="dock-head-title ellip" title={active.title}>
                        {active.title}
                      </span>
                      <span className="dock-head-meta ellip" title={active.cwd}>
                        {projectName} · {connState.label}
                      </span>
                      <div className="spacer" />
                      <button
                        className="dock-btn"
                        title="取消停靠：终端回到中央舞台"
                        onClick={() => setDock('stage')}
                      >
                        取消停靠
                      </button>
                      <button
                        className="dock-btn"
                        title="切到全屏终端模式"
                        onClick={() => setViewMode('terminal')}
                      >
                        全屏
                      </button>
                    </div>
                  )}
                  <TerminalStage
                    sessions={state.sessions}
                    liveIds={state.liveIds}
                    startingIds={state.startingIds}
                    activeId={state.activeId}
                    // The terminal is a real, usable surface in 终端, in 分屏, and
                    // whenever it is DOCKED (even in 对话模式 — that is the point).
                    surfaceVisible={!termHidden}
                    fontFamily={settings.terminalFontFamily}
                    fontSize={settings.terminalFontSize}
                    theme={themeResolved}
                    nonces={state.nonces}
                    onReady={onTerminalReady}
                    onExit={(id, code) => dispatch({ type: 'exit/set', exit: { id, exitCode: code } })}
                    onStatus={() => void refresh()}
                    onError={onTerminalError}
                    onFocusRequest={selectSession}
                  />
                </div>

                {state.viewMode !== 'terminal' && (
                  <ChatSurface
                    sessionId={active.id}
                    cwd={active.cwd}
                    projectName={projectName || active.title}
                    live={isLive(active) || state.liveIds.includes(active.id)}
                    busy={activeHint?.busy === true}
                    viewMode={state.viewMode}
                    onViewMode={setViewMode}
                    events={chat.events}
                    pending={echoes.pending}
                    usage={chat.usage}
                    bound={chat.bound}
                    note={chat.note}
                    loading={chat.loading}
                    error={chat.error}
                    trimmed={chat.trimmed}
                    onRefresh={refreshChat}
                    hint={activeHint}
                    onSendKey={sendKeyToActive}
                    onSend={sendToActive}
                    onStop={stopActive}
                    onSent={echoes.add}
                    hasTerminalDraft={hasActiveDraft}
                    onTerminalDraft={focusActiveTerminal}
                    inject={composerInject}
                    onInjectRequest={(text) => setComposerInject({ text, nonce: Date.now() })}
                    onRequireTerminal={(reason) => {
                      if (reason) makeToast(dispatch, 'info', reason)
                    }}
                    onOpenHistory={() => dispatch({ type: 'dialog/set', dialog: 'history' })}
                    onToast={(kind, text) => makeToast(dispatch, kind, text)}
                    showThinking={settings.showThinking}
                    onToggleThinking={toggleThinking}
                    modelView={modelView}
                    modelLoading={state.modelLoading}
                    onOpenModel={openModelSelector}
                    onOpenProvider={openProvider}
                  />
                )}
              </>
            ) : (
              <div className="placeholder">
                <div className="placeholder-mark">CD</div>
                <h2>开始一个新的原生 Claude Code 会话</h2>
                <p>
                  点击左侧「新建对话」并选择项目目录。ClaudeDesk 会在该目录下启动一个真正的
                  Claude Code 常驻交互会话（Windows ConPTY），沿用你本机已有的登录、Skills、
                  MCP、权限审批与模型配置。斜杠命令、中文输入与多行输入都直接由原生 CLI 处理。
                </p>
                <button className="btn primary" onClick={openNew}>
                  新建对话
                </button>
              </div>
            )}

            {(state.lastExit || state.errorBanner) && (
              <div className="exit-banner fade-in">
                <span
                  className="dot"
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: '50%',
                    background: state.errorBanner ? 'var(--err)' : 'var(--warn)',
                    flex: '0 0 auto'
                  }}
                />
                <span>
                  {state.errorBanner
                    ? state.errorBanner.text
                    : `该会话的进程已结束（退出码 ${state.lastExit?.exitCode}）。可按 Enter 或点击下方按钮继续该会话（原生 --resume）。`}
                </span>
                <div className="spacer" />
                <button className="btn ghost" onClick={resumeActive}>
                  继续该会话
                </button>
              </div>
            )}
          </div>
        </div>

        <InspectorPanel
          open={settings.inspectorOpen}
          width={settings.inspectorWidth}
          sidebarWidth={settings.sidebarCollapsed ? 0 : settings.sidebarWidth}
          tab={settings.inspectorTab}
          session={active}
          live={!!active && (state.liveIds.includes(active.id) || isLive(active))}
          busy={activeHint?.busy === true}
          git={gitStatus}
          gitLoading={gitLoading}
          gitError={gitError}
          onGitRefresh={refreshWorkspace}
          tick={wsTick}
          chatEvents={chat.events}
          taskRows={taskRows}
          dock={settings.terminalDock}
          viewMode={state.viewMode}
          onResize={onInspectorResize}
          onTab={setInspectorTab}
          onClose={toggleInspector}
          onSelectSession={selectSession}
          onViewMode={setViewMode}
          onDock={setDock}
          onCompose={compose}
          onEditTask={openTask}
          onToast={(kind, text) => makeToast(dispatch, kind, text)}
        />
      </div>

      {/* ---- toasts ---- */}
      {state.toasts.length > 0 && (
        <div className="toast-stack">
          {state.toasts.map((t) => (
            <div key={t.id} className={'toast ' + (t.kind === 'err' ? 'err' : t.kind === 'ok' ? 'ok' : '')}>
              <span
                className="dot"
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  marginTop: 4,
                  flex: '0 0 auto',
                  background:
                    t.kind === 'err' ? 'var(--err)' : t.kind === 'ok' ? 'var(--ok)' : 'var(--info)'
                }}
              />
              <span style={{ flex: 1 }}>{t.text}</span>
              <button className="btn subtle" onClick={() => dispatch({ type: 'toast/dismiss', id: t.id })}>
                关闭
              </button>
            </div>
          ))}
        </div>
      )}

      {/* ---- dialogs ---- */}
      {state.dialog === 'new-session' && (
        <NewSessionDialog
          dialog="new-session"
          lastCwd={settings.lastCwd}
          projects={projects}
          onPickDirectory={pickDirectory}
          onCreate={doCreate}
          onClose={closeDialog}
        />
      )}

      {state.dialog === 'history' && (
        <HistoryDialog
          dialog="history"
          entries={history}
          loading={historyLoading}
          knownIds={state.sessions.map((s) => s.claudeSessionId)}
          onRefresh={() => void loadHistory()}
          onRestore={doRestore}
          onClose={closeDialog}
        />
      )}

      {state.dialog === 'settings' && (
        <SettingsDialog
          dialog="settings"
          settings={settings}
          cli={cli}
          app={appInfo}
          diag={diag}
          providers={providers}
          session={active}
          modelView={modelView}
          live={!!active && (state.liveIds.includes(active.id) || isLive(active))}
          providerBusy={providerBusy}
          initialPage={settingsPage}
          onPatch={patchSettings}
          onRedetect={async () => {
            try {
              const info = await unwrap(api.detectCli())
              setCli(info)
              makeToast(dispatch, 'ok', info.found ? `已找到 CLI：${info.version || ''}` : '仍未找到 CLI')
            } catch (e) {
              makeToast(dispatch, 'err', (e as Error).message)
            }
          }}
          onPickExecutable={pickExecutable}
          onRevealLogs={onRevealLogs}
          onOpenProviderDialog={openProvider}
          onUnbindProvider={() => void clearProvider()}
          onReloadProviders={loadProviders}
          onProbe={probeProvider}
          onCopy={copyToClipboard}
          onToast={(kind, text) => makeToast(dispatch, kind, text)}
          onClose={closeDialog}
        />
      )}

      {state.dialog === 'about' && (
        <AboutDialog dialog="about" app={appInfo} diag={diag} onClose={closeDialog} />
      )}

      {state.dialog === 'model-info' && (
        <ModelInfoDialog dialog="model-info" view={modelView} onClose={closeDialog} />
      )}

      {state.dialog === 'provider' && active && (
        <ProviderDialog
          providers={providers}
          currentProviderId={modelView?.providerId || null}
          currentModel={modelView?.modelName || null}
          sessionTitle={active.title}
          live={isLive(active)}
          busy={providerBusy}
          onPick={(pid, m) => void pickProvider(pid, m)}
          onUnbind={() => void clearProvider()}
          onClose={closeDialog}
        />
      )}

      {state.dialog === 'task' && taskTarget && (
        <TaskDialog
          dialog="task"
          session={taskTarget}
          onSave={saveTask}
          onClose={() => {
            setTaskTarget(null)
            closeDialog()
          }}
        />
      )}
    </div>
  )
}
