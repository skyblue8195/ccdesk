/**
 * IPC surface shared between main, preload and renderer.
 * Keep channel names explicit and the payloads narrow.
 */

export const IPC = {
  // ---- invoke (renderer -> main, request/response) ----
  appInfo: 'app:info',
  cliDetect: 'cli:detect',
  cliRestart: 'cli:restart',

  settingsGet: 'settings:get',
  settingsPatch: 'settings:patch',

  sessionsList: 'sessions:list',
  sessionCreate: 'session:create',
  sessionClose: 'session:close',
  sessionRestore: 'session:restore',
  sessionUpdateMeta: 'session:update-meta',
  sessionEnsure: 'session:ensure', // make the PTY live if it was exited -> resume
  sessionAttach: 'session:attach', // renderer mounted an xterm for this session; flush backlog
  sessionDetach: 'session:detach', // renderer unmounted the terminal for this session
  sessionStop: 'session:stop', // user-initiated stop of a live PTY
  sessionRemove: 'session:remove', // forget a session from the ClaudeDesk list

  historyList: 'history:list',
  historyImport: 'history:import',

  modelGet: 'model:get',
  modelOpenSelector: 'model:open-selector',

  providersList: 'providers:list', // operators (运营商) + their models
  sessionBindProvider: 'session:bind-provider', // bind this session to an operator
  transcriptGet: 'transcript:get', // read-only native transcript for the chat view

  // ---- PLAN_02: live JSONL transcript stream + completion helpers ----
  transcriptSubscribe: 'transcript:subscribe', // start watching this session's JSONL
  transcriptUnsubscribe: 'transcript:unsubscribe', // stop watching (never touches the PTY)
  filesSearch: 'files:search', // fuzzy file index of the session cwd, for `@` completion

  dirPick: 'dialog:pick-directory',
  dirPickFile: 'dialog:pick-file',
  shellOpenPath: 'shell:open-path',
  shellOpenExternal: 'shell:open-external',

  // ---- PLAN_03: workspace service (read-only, confined to the session cwd) ----
  workspaceListDir: 'workspace:list-dir', // lazy directory listing + git marks
  workspacePreview: 'workspace:read-file-preview', // read-only, size-capped preview
  workspaceGitStatus: 'workspace:git-status', // branch + ahead/behind + changes
  workspaceGitDiff: 'workspace:git-diff', // one file's unified diff
  workspaceWatch: 'workspace:watch', // subscribe/unsubscribe to change pings
  workspaceReveal: 'workspace:reveal', // reveal a workspace file in Explorer
  workspaceOpen: 'workspace:open', // hand a workspace file to the default app
  harnessStatus: 'harness:status', // real PTY pid / start time / watcher state
  extensionsOverview: 'extensions:overview', // read-only Skills & MCP scan
  providersProbe: 'providers:probe', // live connectivity test (never leaks a key)

  logsReveal: 'logs:reveal',
  diagGet: 'diag:get',

  // ---- custom (frameless) title bar window controls ----
  windowMinimize: 'window:minimize',
  windowMaximize: 'window:maximize',
  windowClose: 'window:close',
  windowState: 'window:state', // query: is the window maximized?

  ptyWrite: 'pty:write', // raw terminal input -> bound PTY
  ptyResize: 'pty:resize', // terminal geometry -> bound PTY

  // ---- events (main -> renderer, push) ----
  evtPtyData: 'evt:pty-data',
  evtPtyExit: 'evt:pty-exit',
  evtSessionStatus: 'evt:session-status',
  evtModelChanged: 'evt:model-changed',
  evtCliChanged: 'evt:cli-changed',
  evtWindowState: 'evt:window-state',
  /** PLAN_02: incremental chat events derived from the JSONL transcript. */
  evtTranscript: 'evt:transcript',
  /** PLAN_02: the CLI looks like it is waiting for input on the PTY. */
  evtInteraction: 'evt:interaction',
  /**
   * PLAN_03: something inside a watched working directory changed.
   *
   * A ping only — the payload carries the cwd and nothing else, so the renderer
   * re-reads git state through the normal (validated) invokes instead of trusting a
   * pushed diff. Debounced on the main side.
   */
  evtWorkspaceChanged: 'evt:workspace-changed'
} as const

/** Max characters accepted for a single keyboard/paste chunk sent to a PTY. */
export const MAX_INPUT_CHUNK = 65536
/** Max bytes buffered per session before the renderer is throttled/trimmed. */
export const MAX_PTY_BACKLOG = 2 * 1024 * 1024

/* ===========================================================================
   PLAN_02 limits, shared by main and renderer so both agree on the caps.
   =========================================================================== */

/** Largest single text body kept for one timeline event (chars). */
export const CHAT_TEXT_MAX = 8000
/** Largest tool argument detail kept for one card (chars). */
export const CHAT_DETAIL_MAX = 6000
/** Largest tool output kept for one card (chars). */
export const CHAT_RESULT_MAX = 8000
/** Largest thinking body kept for one folded block (chars). */
export const CHAT_THINKING_MAX = 6000
/** Diff lines kept per hunk / hunks kept per edit. */
export const CHAT_DIFF_LINES_MAX = 400
export const CHAT_DIFF_HUNKS_MAX = 12
/** Timeline events kept in memory per session (older ones are dropped). */
export const CHAT_EVENTS_MAX = 700
/** Bytes read from the tail of a transcript for the initial snapshot. */
export const CHAT_SNAPSHOT_BYTES = 1536 * 1024
/** Todo rows kept per native task list, and characters kept per row (PLAN_03). */
export const CHAT_TODO_MAX = 60
export const CHAT_TODO_TEXT_MAX = 240
/** Max entries in the `@` file index for one cwd. */
export const FILE_INDEX_MAX = 4000
/** Max `@` completion matches returned per query. */
export const FILE_MATCH_MAX = 24

/** Max characters of a rendered user message inserted into the composer. */
export const COMPOSER_MAX_CHARS = 20000

/* ===========================================================================
   PLAN_03 limits — shared so the UI can state honestly when something was cut.
   =========================================================================== */

/** Entries returned for a single directory listing (per level). */
export const WORKSPACE_DIR_MAX = 2000
/** Largest file we will preview (bytes). Bigger files are reported, not read. */
export const WORKSPACE_PREVIEW_MAX = 512 * 1024
/** Hard cap on the bytes we read for a preview, even under the size limit. */
export const WORKSPACE_PREVIEW_READ_MAX = 512 * 1024
/** Unified-diff text we accept from `git diff` (chars). */
export const WORKSPACE_DIFF_MAX_CHARS = 240_000
/** Hunks kept per file diff, and lines kept per hunk. */
export const WORKSPACE_DIFF_HUNKS_MAX = 60
export const WORKSPACE_DIFF_LINES_MAX = 400
/** Changed paths listed by the git panel. */
export const WORKSPACE_CHANGES_MAX = 400
/** Every `git` invocation is bounded: a hung git must never stall the app. */
export const GIT_TIMEOUT_MS = 3000
/** Skills returned by the read-only extensions scan. */
export const SKILL_SCAN_MAX = 240
/** Bytes read from a SKILL.md when extracting its frontmatter. */
export const SKILL_HEAD_MAX = 4096
/** Debounce for the workspace change ping. */
export const WORKSPACE_WATCH_DEBOUNCE_MS = 450
