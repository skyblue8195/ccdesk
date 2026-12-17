/**
 * Root component: owns all app state, effects and the window layout.
 *
 * Layout mirrors the WorkBuddy desktop shell:
 *   [ left rail (resizable / collapsible) ] [ center stage ]  with the model
 *   dock pinned to the bottom-right of the stage.
 *
 * Hard rules enforced here:
 *   - Every session is a real, persistent native Claude Code PTY; switching the
 *     visible session only rebinds the display and never restarts a process.
 *   - No simulated slash commands: raw keystrokes go straight to the CLI.
 *   - The model control shows a concrete model id or says it is not synced;
 *     it never fabricates a family alias.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useReducer } from 'react'
import type { AppSettings, CliInfo, HistoryEntry, ProviderInfo, SessionMeta } from '@shared/types'
import { DEFAULT_SETTINGS } from '@shared/types'
import {
  api,
  unwrap,
  type AppInfo,
  type DiagInfo,
  type ModelView,
  type TranscriptResult
} from './api'
import { initialState, reducer, statusLabel } from './state/store'
import {
  archiveSession,
  bindProvider as bindProviderAction,
  createSession as createSessionAction,
  loadTranscript,
  makeToast,
  refreshModelView,
  removeSession as removeSessionAction,
  renameSession,
  restoreSession as restoreSessionAction,
  stopSession as stopSessionAction,
  togglePin,
  unbindProvider as unbindProviderAction
} from './state/actions'
import { shortPath } from './lib/format'
import Rail, { type RailTab } from './components/Rail'
import TerminalStage from './components/TerminalStage'
import ConversationView from './components/ConversationView'
import ModelDock from './components/ModelDock'
import ProviderDialog from './components/ProviderDialog'
import type { TerminalHandle } from './components/SessionTerminal'
import {
  AboutDialog,
  HistoryDialog,
  ModelInfoDialog,
  NewSessionDialog,
  SettingsDialog,
  TaskDialog
} from './components/Dialogs'
import { IconClose } from './components/icons'

const isLive = (s: SessionMeta): boolean => s.status === 'running' || s.status === 'starting'

export default function App(): React.JSX.Element {
  const [state, dispatch] = useReducer(reducer, initialState)

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [cli, setCli] = useState<CliInfo | null>(null)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [diag, setDiag] = useState<DiagInfo | null>(null)
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [railTab, setRailTab] = useState<RailTab>('chats')
  const [search, setSearch] = useState('')
  const [taskTarget, setTaskTarget] = useState<SessionMeta | null>(null)
  const [providers, setProviders] = useState<ProviderInfo[]>([])
  const [providerBusy, setProviderBusy] = useState(false)
  const [transcript, setTranscript] = useState<TranscriptResult | null>(null)
  const [transcriptLoading, setTranscriptLoading] = useState(false)

  const handles = useRef<Map<string, TerminalHandle>>(new Map())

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
        setSettings(s)
        setCli(info)
        setAppInfo(ai)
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
    return () => {
      offStatus()
      offExit()
      offModel()
      offCli()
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

  // ---- 对话模式: read-only transcript for the active session --------------

  const refreshTranscript = useCallback(async (id: string): Promise<void> => {
    setTranscriptLoading(true)
    const res = await loadTranscript(id)
    setTranscript(res)
    setTranscriptLoading(false)
  }, [])

  useEffect(() => {
    if (state.viewMode !== 'conversation' || !state.activeId) return
    void refreshTranscript(state.activeId)
  }, [state.viewMode, state.activeId, refreshTranscript])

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
      if (state.activeId === s.id) dispatch({ type: 'active/set', id: null })
    },
    [state.activeId]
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

  // ---- window-level shortcuts --------------------------------------------

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault()
        openNew()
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
  }, [openNew])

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

  // ---- render -------------------------------------------------------------

  const modelView: ModelView | null = state.modelView

  return (
    <div className="app-shell">
      <Rail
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
        hasActive={!!active}
        onToggleCollapse={() => void patchSettings({ sidebarCollapsed: !settings.sidebarCollapsed })}
        onResize={(w) => void patchSettings({ sidebarWidth: w })}
        onTab={setRailTab}
        onSearch={setSearch}
        onSelect={selectSession}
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
        <div className="tab-strip">
          <div className="tab-scroll">
            {state.sessions
              .filter((s) => !s.archived)
              .slice()
              .sort((a, b) => {
                if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
                return new Date(b.lastActiveAt).getTime() - new Date(a.lastActiveAt).getTime()
              })
              .map((s) => (
                <div
                  key={s.id}
                  className={'tab' + (s.id === state.activeId ? ' active' : '')}
                  title={s.cwd}
                  role="button"
                  tabIndex={0}
                  onClick={() => selectSession(s.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      selectSession(s.id)
                    }
                  }}
                >
                  <span
                    className={
                      'tab-dot ' +
                      (state.startingIds.includes(s.id)
                        ? 'starting'
                        : s.status === 'error'
                          ? 'error'
                          : state.liveIds.includes(s.id)
                            ? 'running'
                            : '')
                    }
                  />
                  <span className="tab-label">{s.title}</span>
                  <button
                    className="tab-close"
                    title="从工作区移除该对话（不影响其它会话）"
                    aria-label={'移除 ' + s.title}
                    onClick={(e) => closeTab(e, s)}
                  >
                    <IconClose />
                  </button>
                </div>
              ))}
            {state.sessions.filter((s) => !s.archived).length === 0 && (
              <span className="tab-strip-empty">暂无打开的对话</span>
            )}
          </div>

          {active && (
            <div className="strip-right">
              <div className="view-toggle" role="tablist" aria-label="显示模式">
                <button
                  role="tab"
                  aria-selected={state.viewMode === 'terminal'}
                  className={state.viewMode === 'terminal' ? 'on' : ''}
                  onClick={() => dispatch({ type: 'view/set', mode: 'terminal' })}
                  title="终端模式：原生 Claude Code 交互界面（唯一输入入口）"
                >
                  终端
                </button>
                <button
                  role="tab"
                  aria-selected={state.viewMode === 'conversation'}
                  className={state.viewMode === 'conversation' ? 'on' : ''}
                  onClick={() => dispatch({ type: 'view/set', mode: 'conversation' })}
                  title="对话模式：只读展示本机已落盘的会话记录"
                >
                  对话
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="stage">
          {active ? (
            <>
              {/* The terminal stays mounted even in conversation mode, just hidden:
                  unmounting would detach output and could disturb a live session. */}
              <div className={'term-holder' + (state.viewMode === 'terminal' ? '' : ' hidden')}>
                <TerminalStage
                  sessions={state.sessions}
                  liveIds={state.liveIds}
                  startingIds={state.startingIds}
                  activeId={state.activeId}
                  surfaceVisible={state.viewMode === 'terminal'}
                  fontFamily={settings.terminalFontFamily}
                  fontSize={settings.terminalFontSize}
                  theme={
                    settings.theme === 'system'
                      ? window.matchMedia('(prefers-color-scheme: dark)').matches
                        ? 'dark'
                        : 'light'
                      : settings.theme
                  }
                  nonces={state.nonces}
                  onReady={onTerminalReady}
                  onExit={(id, code) => dispatch({ type: 'exit/set', exit: { id, exitCode: code } })}
                  onStatus={() => void refresh()}
                  onError={onTerminalError}
                  onFocusRequest={selectSession}
                />
              </div>

              {state.viewMode === 'conversation' && (
                <ConversationView
                  messages={transcript?.messages || []}
                  loading={transcriptLoading}
                  available={!!transcript?.available}
                  cwd={active.cwd}
                  onRefresh={() => void refreshTranscript(active.id)}
                  onOpenTerminal={() => dispatch({ type: 'view/set', mode: 'terminal' })}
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
                  background: state.errorBanner ? 'var(--danger)' : 'var(--warn)',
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

          {active && (
            <ModelDock
              view={modelView}
              loading={state.modelLoading}
              connLabel={connState.label}
              connClass={connState.cls}
              cwd={active.cwd}
              shortPath={shortPath(active.cwd, 36)}
              onOpen={() => {
                void (async () => {
                  if (!state.activeId) return
                  // Guard (checklist item 6): never inject keyboard events into the
                  // native prompt while the user's own draft is still there. We only
                  // inject when the input line is confirmed empty.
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
              }}
              onInfo={() => dispatch({ type: 'dialog/set', dialog: 'model-info' })}
              onProvider={openProvider}
            />
          )}
        </div>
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
                    t.kind === 'err' ? 'var(--danger)' : t.kind === 'ok' ? 'var(--ok)' : 'var(--info)'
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
