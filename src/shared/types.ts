/**
 * Shared domain types for ClaudeDesk.
 *
 * IMPORTANT: This project drives the user's real, locally installed Claude Code CLI
 * through a genuine persistent PTY (ConPTY on Windows). There is no model API and no
 * `claude -p` usage anywhere in the product path.
 */

export type SessionStatus =
  | 'starting' // PTY spawning, CLI has not produced its first output yet
  | 'running' // CLI alive and idle at its prompt
  | 'exited' // CLI process ended (cleanly or not)
  | 'error' // failed to spawn or crashed during startup

/** A ClaudeDesk-managed interactive session. One session === one live PTY (while running). */
export interface SessionMeta {
  /** Internal, stable identifier owned by ClaudeDesk (not the CLI session id). */
  id: string
  /** The `--session-id` UUID handed to the CLI, used for `--resume`. */
  claudeSessionId: string
  /** Working directory the CLI runs in. */
  cwd: string
  /** User-facing title (editable). */
  title: string
  /** ISO timestamps. */
  createdAt: string
  lastActiveAt: string
  status: SessionStatus
  /** Last exit code if the process has ended. */
  exitCode: number | null
  pinned: boolean
  archived: boolean
  /** True when this session was recovered from native history (read-only index entry). */
  fromHistory: boolean
  /** True when this session is known to have resumable native history. */
  hasHistory: boolean
  /** Last PTY dimensions we asked for (for resize sync when hidden). */
  cols: number
  rows: number
  /** Short note shown when status is 'error'. */
  errorNote?: string

  // ---- session-level task (ClaudeDesk-owned; NOT a native CLI task) ----
  /** Optional task title chosen by the user for this session. */
  taskTitle?: string
  /** True when the user has marked this session's task complete. */
  taskDone?: boolean

  // ---- provider (运营商) binding, ClaudeDesk-owned ----
  /**
   * The operator (API-key holder) this session is bound to, when the user chose
   * one. Absent means "follow the CLI's own configured endpoint" (the default).
   */
  providerId?: string
  /** Concrete model bound for this session (used with providerId). */
  boundModel?: string
}

/** A model row advertised by one operator. */
export interface ProviderModel {
  id: string
  name: string
  /** False when the operator's Anthropic endpoint refused this model for the stored key. */
  available?: boolean
  /** Non-secret reason shown when `available` is false. */
  unavailableReason?: string
}

/**
 * One operator (运营商) — i.e. one endpoint + credential pair that can hold a key.
 *
 * `bindable` is decided honestly: the native CLI only speaks the Anthropic
 * Messages protocol, so an operator whose endpoint serves a different shape can be
 * listed but never bound. See `main/providers.ts` for the measured evidence.
 */
export interface ProviderInfo {
  id: string
  name: string
  /** True when this endpoint was measured to serve the Anthropic Messages API. */
  bindable: boolean
  /** Endpoint the CLI must be pointed at (only when bindable). */
  anthropicBaseUrl: string | null
  /** The endpoint dsh itself uses, for display/explanation. */
  dshBaseUrl: string
  /** Name of the variable in the user's dsh credential store (never the value). */
  credentialRef: string
  /** Whether that credential exists locally. Never exposes the value. */
  credentialPresent: boolean
  models: ProviderModel[]
  /** Non-secret explanation shown in the UI. */
  note: string
}

/** One rendered turn of a native transcript, for the conversation view. */
export interface TranscriptMessage {
  /** Stable index within the transcript. */
  index: number
  role: 'user' | 'assistant'
  text: string
  /** ISO timestamp when recoverable. */
  at?: string
  /** Model that produced an assistant turn, when recorded. */
  model?: string
  /** Tool names used by an assistant turn (labels only, never arguments). */
  tools?: string[]
}

/* ===========================================================================
   PLAN_02 — structured chat timeline (live JSONL projection)
   ===========================================================================

   These are the events the main process derives from the CLI's own JSONL
   transcript and streams to the timeline. The transcript file stays the single
   source of truth: nothing here is invented, and a field we could not read stays
   absent rather than being filled with a plausible-looking placeholder.
   =========================================================================== */

/**
 * Event kinds the timeline renders.
 *
 *  - `user_message`  a real prompt the user typed (slash commands included),
 *  - `assistant_text` one Markdown body block,
 *  - `thinking`      one reasoning block (collapsed by default in the UI),
 *  - `tool`          one tool call, patched in place when its result lands,
 *  - `notice`        a structural transcript note we could actually read
 *                    (e.g. an API error row). Never a fabricated status.
 */
export type ChatEventKind = 'user_message' | 'assistant_text' | 'thinking' | 'tool' | 'notice'

/** One line of an inline diff summary. */
export interface ChatDiffLine {
  kind: 'add' | 'del' | 'ctx'
  text: string
}

export interface ChatDiffHunk {
  /** e.g. `@@ -12,7 +12,9 @@`. */
  header: string
  lines: ChatDiffLine[]
}

/** Red/green summary of a file edit, taken from the CLI's own structured patch. */
export interface ChatDiff {
  path: string
  added: number
  removed: number
  hunks: ChatDiffHunk[]
  /** True when hunks were dropped/cut for size. */
  truncated: boolean
}

/** One raw usage reading from a transcript row (never estimated). */
export interface TokenUsageCounts {
  input: number
  output: number
  cacheRead: number
  cacheCreate: number
}

/**
 * Token usage for the active session.
 *
 * `last` is the newest row's own numbers (what the status bar shows); `totals`
 * sums every assistant row we parsed. Nothing is extrapolated — when the
 * transcript records no usage, `last` stays null and the UI says "未读到".
 */
export interface TokenUsage {
  last: (TokenUsageCounts & { model: string | null; at?: string }) | null
  totals: TokenUsageCounts & { turns: number }
}

/**
 * One row of a todo list the CLI itself recorded (the `TodoWrite` tool's argument).
 *
 * PLAN_03 shows these in the inspector's 任务 page. They are the CLI's OWN task rows,
 * read back out of the transcript — never a ClaudeDesk invention, and labelled as
 * native in the UI so they can never be confused with a session-level task.
 */
export interface ChatTodo {
  content: string
  /** `unknown` when the row carried a status we do not recognise. */
  status: 'pending' | 'in_progress' | 'completed' | 'unknown'
  /** Present-tense form the CLI records alongside `content`. */
  activeForm?: string
}

export type ChatToolStatus = 'running' | 'done' | 'error'

/** One timeline event. `id` is stable so a later patch replaces it in place. */
export interface ChatEvent {
  /** Stable identity (`t-<toolUseId>`, `<rowUuid>:<blockIndex>`, …). */
  id: string
  /** Monotonic order within the session (used for the timeline's scroll anchor). */
  seq: number
  kind: ChatEventKind
  /** ISO timestamp from the row. */
  at?: string
  /** Body text for user/assistant/thinking/notice events (bounded). */
  text?: string
  /** True when `text` was cut for size (the UI offers no fake "full" view). */
  truncated?: boolean
  /** Thinking: full source length, so the folded header can state it honestly. */
  chars?: number
  /** Thinking: duration the transcript recorded, when it recorded one. */
  durationMs?: number

  // ---- tool events ----
  toolName?: string
  toolUseId?: string
  /** One-line argument summary (e.g. the Bash command, the edited path). */
  summary?: string
  /** Bounded argument detail shown when the card is expanded. */
  detail?: string
  status?: ChatToolStatus
  /** Bounded tool output, shown when the card is expanded. */
  result?: string
  resultTruncated?: boolean
  /** Inline diff summary for Edit/Write (from the CLI's structured patch). */
  diff?: ChatDiff

  // ---- provenance ----
  /** API message id this block belongs to (groups one assistant response). */
  turnId?: string
  /** Model recorded on the row, when the transcript records one. */
  model?: string
  /** Slash command name when a user row was produced by one. */
  command?: string
  /**
   * PLAN_03: the CLI's own todo list, when this tool call carried one
   * (`TodoWrite`). Read straight out of the recorded arguments.
   */
  todos?: ChatTodo[]
}

/** Full timeline state for one session (sent when the renderer subscribes). */
export interface TranscriptSnapshot {
  sessionId: string
  /** True once a real `.jsonl` file has been located for this session. */
  bound: boolean
  /** Non-secret, human explanation of the current binding state. */
  note: string
  events: ChatEvent[]
  usage: TokenUsage
  /** True when older events were dropped by the in-memory cap. */
  trimmed: boolean
}

/** Incremental update: `events` are new, `patches` replace existing ids. */
export interface TranscriptDelta {
  sessionId: string
  events: ChatEvent[]
  patches: ChatEvent[]
  usage: TokenUsage
  bound: boolean
  note?: string
  trimmed?: boolean
  /**
   * True when the transcript file was replaced/truncated and the receiver must drop
   * everything it holds before applying `events` (the timeline starts over).
   */
  reset?: boolean
}

/**
 * What the CLI appears to be waiting for on the PTY.
 *
 * Derived ONLY from the last few lines of sanitized PTY output — it is a hint for
 * a convenience banner, never a claim about the CLI's internal state, and it never
 * changes what the terminal does.
 */
export type InteractionKind = 'none' | 'trust' | 'approval' | 'menu'

export interface InteractionHint {
  sessionId: string
  kind: InteractionKind
  /** True while the PTY is actively producing output. */
  busy: boolean
  /** Short ANSI-free tail excerpt that produced the hint (for the banner text). */
  excerpt: string
  /** Option labels we could read off the screen (e.g. `["1. Yes", "2. No"]`). */
  options: string[]
}

/** One entry of the `@` file completion index. */
export interface FileMatch {
  /** Path relative to the session cwd, forward-slashed for safe insertion. */
  rel: string
  /** Basename, for display. */
  name: string
  /** Parent directory (relative), for display; empty at the root. */
  dir: string
  isDir: boolean
}

/**
 * A flattened task row for the left rail's task page.
 *
 * IMPORTANT: these are ClaudeDesk session-level tasks only. They are clearly labelled
 * as such and never presented as the CLI's own background tasks — the brief forbids
 * inventing native-looking progress.
 */
export interface TaskRow {
  sessionId: string
  claudeSessionId: string
  cwd: string
  projectName: string
  title: string
  done: boolean
  archived: boolean
  pinned: boolean
  status: SessionStatus
  lastActiveAt: string
  /** Origin marker so the UI never implies a native task. */
  origin: 'session'
}

/** A project group: a working directory that owns one or more sessions. */
export interface ProjectGroup {
  cwd: string
  /** Best-effort display name (basename of cwd). */
  name: string
  sessionIds: string[]
}

/**
 * Which surface the central stage shows for the active session.
 *
 *  - `chat`     — the structured chat timeline + rich Composer (default since
 *                 PLAN_02); the terminal stays MOUNTED (never detached, never
 *                 unmounted) but is hidden, so a live session is untouched.
 *  - `split`    — both at once: chat on the left, native terminal on the right.
 *  - `terminal` — only the native ConPTY terminal.
 *
 * Switching between the three only rebinds the display: no code path here stops,
 * respawns or re-attaches a PTY.
 */
export type ViewModeSetting = 'chat' | 'split' | 'terminal'

/** Tabs of the right-hand inspector slot. PLAN_03 fills `files` / `diff`. */
export type InspectorTab = 'files' | 'diff' | 'tasks' | 'terminal'

/** Drag clamps, shared by the renderer (UI) and the main process (validation). */
export const SIDEBAR_WIDTH_MIN = 200
export const SIDEBAR_WIDTH_MAX = 420
export const INSPECTOR_WIDTH_MIN = 260
export const INSPECTOR_WIDTH_MAX = 560
/**
 * Minimum width the central stage must keep. The two side panels are resizable
 * independently, so without this a wide sidebar plus a wide inspector could crush
 * the stage (and the live terminal inside it) to nothing on a 900px-minimum window.
 * 48 (rail) + 200 (sidebar min) + 320 + 260 (inspector min) = 828 ≤ 900.
 */
export const STAGE_MIN_WIDTH = 320

/** Width of the activity rail; part of every stage-width calculation. */
export const ACTIVITY_BAR_WIDTH = 48

/* ===========================================================================
   PLAN_03 — workspace service (file tree / read-only preview / live git)
   ===========================================================================

   Everything below is produced by `src/main/workspace-service.ts` from the ACTIVE
   session's own working directory. Two rules hold throughout:

    1. Paths are confined to the session cwd. Every request is resolved and then
       checked against the cwd's real path, so `..`, absolute paths and symlinks
       that point outside are refused rather than silently followed.
    2. Nothing is synthesised. Git answers come from the real `git` binary; a
       directory we could not read is reported as unreadable, not as empty.
   =========================================================================== */

/** How a path differs from HEAD, derived from `git status --porcelain=v2`. */
export type GitFileState =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'conflicted'
  | 'untracked'

/** One changed path, with both staged and worktree state. */
export interface GitChange {
  /** Path relative to the session cwd, forward-slashed. */
  rel: string
  /** Previous path for a rename/copy (also forward-slashed). */
  origRel?: string
  state: GitFileState
  /** Short marker used in the file list and the tree: `M A D R C U ??`. */
  mark: string
  /** True when the index differs from HEAD (staged). */
  staged: boolean
  /** True when the worktree differs from the index. */
  unstaged: boolean
}

/** Result of `git status` for one working directory. */
export interface GitStatus {
  /** False when the cwd is not inside a git repository (a normal, supported state). */
  isRepo: boolean
  /** Repository top level, when it could be read. */
  root: string | null
  branch: string | null
  /** True for a detached HEAD (then `branch` holds the short sha). */
  detached: boolean
  upstream: string | null
  ahead: number
  behind: number
  changes: GitChange[]
  /** True when the change list hit the cap and was cut. */
  truncated: boolean
  /** Human, non-secret explanation of the current state. */
  note: string
}

/** One line of a unified diff, with the real file line numbers when known. */
export interface GitDiffLine {
  kind: 'add' | 'del' | 'ctx' | 'meta'
  text: string
  oldNo: number | null
  newNo: number | null
}

export interface GitDiffHunk {
  /** e.g. `@@ -12,7 +12,9 @@`. */
  header: string
  lines: GitDiffLine[]
}

/** One file's unified diff (working tree vs HEAD, or index vs HEAD when staged). */
export interface GitDiff {
  rel: string
  staged: boolean
  /**
   * True when the file has no version at HEAD at all (a new, untracked file). The diff
   * is then every line as an addition, and the UI must say so rather than implying an
   * ordinary edit against a previous version.
   */
  untracked?: boolean
  /** True when git reported the path as binary — no line diff exists for it. */
  binary: boolean
  added: number
  removed: number
  hunks: GitDiffHunk[]
  /** True when hunks/lines were cut for size (the counts above stay whole-file). */
  truncated: boolean
  note: string
}

/** One row of a lazily-expanded directory listing. */
export interface WorkspaceEntry {
  name: string
  /** Path relative to the session cwd, forward-slashed. */
  rel: string
  isDir: boolean
  /** Byte size, for files only (directories carry no size). */
  size?: number
  /** Git marker when this path is changed: `M A D R C U ??`, else null. */
  git?: string | null
  /**
   * True for directories ClaudeDesk deliberately does not descend into by default
   * (`.git`, `node_modules`, `dist`, …). They stay listed and can be opened on
   * request — they are collapsed, not hidden.
   */
  collapsedByDefault?: boolean
  /** True when the entry is a symlink or a Windows junction (shown with a marker). */
  symlink?: boolean
  /** True when `readdir` failed for this directory (permissions, vanished, …). */
  unreadable?: boolean
}

export interface WorkspaceListing {
  cwd: string
  /** Directory that was listed, relative to cwd ('' = the root). */
  rel: string
  entries: WorkspaceEntry[]
  /** True when the directory held more entries than the cap. */
  truncated: boolean
  /** Whether git markers are available for this listing (false outside a repo). */
  gitAvailable: boolean
  /** Non-secret reason the listing is empty, when it is. */
  note: string
}

/** Read-only file preview. */
export interface FilePreview {
  rel: string
  /** UTF-8 body; empty when the file is binary, too large or unreadable. */
  text: string
  /** Real byte size on disk. */
  size: number
  /** Lines in the body we returned. */
  lines: number
  binary: boolean
  /** True when the file is larger than the preview cap. */
  truncated: boolean
  /** Non-secret reason `text` is empty. */
  note: string
}

/* ---------------------------------------------- extensions (Skills & MCP) */

export type SkillScope = 'user' | 'project' | 'plugin'

/** One installed Skill discovered by a read-only scan. */
export interface SkillEntry {
  name: string
  /** From the SKILL.md frontmatter; empty when it declares none. */
  description: string
  scope: SkillScope
  /** Short origin label, e.g. `~/.claude/skills` — never a secret. */
  source: string
  argumentHint?: string
  /** Absolute path of the SKILL.md (for "在资源管理器定位"). */
  path: string
}

/** One MCP server discovered by a read-only scan. */
export interface McpServerEntry {
  name: string
  scope: 'user' | 'project'
  /** `stdio` / `http` / `sse` / `unknown`, as the config declares it. */
  transport: string
  /**
   * Non-secret target: the command's basename, or the URL's origin. Arguments and
   * environment values are NEVER surfaced — they routinely carry credentials.
   */
  target: string
  /** Tri-state from the CLI's own json config; null when it records nothing. */
  enabled: boolean | null
  /** Where this entry came from, non-secret. */
  source: string
}

/** The whole read-only extensions picture for one working directory. */
export interface ExtensionsOverview {
  cwd: string | null
  skills: SkillEntry[]
  mcp: McpServerEntry[]
  /** True when the skill scan hit its cap. */
  skillsTruncated: boolean
  /** Non-secret notes about anything that could not be read. */
  notes: string[]
}

/** Result of a live connectivity test against one operator's Anthropic endpoint. */
export interface ProviderProbeResult {
  providerId: string
  name: string
  /** The endpoint the CLI would actually use. Null when the operator is unbindable. */
  endpoint: string | null
  ok: boolean
  httpStatus: number
  /** True when the reply looked like an Anthropic Messages response. */
  anthropicShaped: boolean
  /** Scrubbed human summary. Never contains a credential. */
  detail: string
  testedAt: string
}

/** Live harness facts about one session, for the inspector's 任务 page. */
export interface HarnessStatus {
  sessionId: string
  live: boolean
  /** OS process id of the live PTY (null when not running). */
  pid: number | null
  /** When the CURRENT PTY was spawned. */
  startedAt: string | null
  /** Whole minutes since the spawn, computed on the main side. */
  uptimeMinutes: number | null
  cols: number
  rows: number
  /** Whether a renderer terminal currently holds this session's output stream. */
  attached: boolean
  exitCode: number | null
  /** Whether the live transcript watcher is bound to a real JSONL file. */
  watcherBound: boolean
  /** Local log directory (non-secret; the user's own machine). */
  logDir: string
}

/** Where the native terminal is docked (PLAN_03 §2.2.4). */
export type TerminalDock = 'stage' | 'right' | 'bottom'


/** Persisted app settings (ClaudeDesk-owned file in userData; never touches .claude). */
export interface AppSettings {
  version: number
  theme: 'light' | 'dark' | 'system'
  sidebarWidth: number
  sidebarCollapsed: boolean
  terminalFontSize: number
  terminalFontFamily: string
  /** Right inspector visibility. */
  inspectorOpen: boolean
  /** Right inspector width in px, clamped to INSPECTOR_WIDTH_MIN..MAX. */
  inspectorWidth: number
  /** Last inspector tab the user looked at. */
  inspectorTab: InspectorTab
  /**
   * Surface the app opens with.
   *
   * NOTE (PLAN_02): the factory default is now `'chat'` (chat-first, as the master
   * plan requires). PLAN_01 deliberately shipped `'terminal'` because the chat
   * surface was still read-only; PLAN_02 lands the rich Composer, so the chat
   * surface is now a complete input surface and opening on it loses nothing.
   * The terminal is still mounted in every mode (a live PTY is never unloaded).
   * Any value the user has already persisted is respected.
   */
  defaultViewMode: ViewModeSetting
  /** Default collapsed/expanded state of the reasoning (thinking) blocks. */
  showThinking: boolean
  /**
   * PLAN_03: where the native terminal is placed.
   *
   *  - `stage`  — inside the central stage (PLAN_01/02 behaviour; 对话 hides it),
   *  - `right`  — docked into the right-hand inspector column,
   *  - `bottom` — docked across the bottom of the work area.
   *
   * Docking only changes CSS placement of the SAME mounted terminal: the ConPTY
   * process, its pid and its geometry are untouched (see App.tsx).
   */
  terminalDock: TerminalDock
  /** Resolved path to the claude launcher we actually use (validated at runtime). */
  claudePath: string | null
  /** Path to node.exe when launching via the npm JS entry (unused if we run claude.exe). */
  nodePath: string | null
  /** Last working directory picked in the new-session dialog. */
  lastCwd: string | null
  /** Known local project directories (user-added). */
  projects: string[]
}

export const DEFAULT_SETTINGS: AppSettings = {
  version: 5,
  theme: 'light',
  sidebarWidth: 260,
  sidebarCollapsed: false,
  terminalFontSize: 14,
  terminalFontFamily:
    "'Cascadia Mono', 'Consolas', 'Sarasa Mono SC', 'Microsoft YaHei Mono', monospace",
  inspectorOpen: false,
  inspectorWidth: 340,
  inspectorTab: 'files',
  // PLAN_02: chat-first, now that the chat surface has a real Composer.
  defaultViewMode: 'chat',
  // Reasoning blocks start folded: the transcript is the user's own data, but the
  // default view stays readable. The Composer's toolbar can unfold them per session.
  showThinking: false,
  // PLAN_03: the terminal keeps its PLAN_01/02 home in the stage; docking is opt-in.
  terminalDock: 'stage',
  claudePath: null,
  nodePath: null,
  lastCwd: null,
  projects: []
}

/** Result of resolving the local Claude Code installation. */
export interface CliInfo {
  found: boolean
  /** Absolute path to an executable (claude.exe or node.exe). */
  executable: string | null
  /** Extra leading args (when executable is node.exe, this is the JS entry script). */
  baseArgs: string[]
  /** Version string reported by `claude --version`, if detectable. */
  version: string | null
  /** How we found it, for the settings UI (no secrets). */
  source: 'settings' | 'npm-global-native' | 'npm-global-node-entry' | 'path-scan' | 'not-found'
  /** Search locations tried (display only). */
  candidatesTried: string[]
  /** Model fields read from the user's real config, if readable. */
  configModel: ConfigModelInfo | null
}

/** The genuinely-configured model, as read from the user's own Claude config. */
export interface ConfigModelInfo {
  /** The concrete model identifier actually used by the CLI (e.g. a full provider id). */
  primaryModel: string | null
  opusModel?: string | null
  sonnetModel?: string | null
  haikuModel?: string | null
  /** Where these values came from. */
  sourceFile: string | null
  /** Non-secret human note (e.g. "defined in ~/.claude/settings.json env block"). */
  note: string
}

/** A read-only entry discovered from the CLI's own on-disk history index. */
export interface HistoryEntry {
  claudeSessionId: string
  cwd: string
  title: string
  lastActiveAt: string
  /** Number of user turns we could count (cheap, best-effort). */
  turnCount: number
}

export type IpcOk<T> = { ok: true; data: T }
export type IpcErr = { ok: false; error: string; code?: string }
export type IpcResult<T> = IpcOk<T> | IpcErr
