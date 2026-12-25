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

/** Persisted app settings (ClaudeDesk-owned file in userData; never touches .claude). */
export interface AppSettings {
  version: number
  theme: 'light' | 'dark' | 'system'
  sidebarWidth: number
  sidebarCollapsed: boolean
  terminalFontSize: number
  terminalFontFamily: string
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
  version: 2,
  theme: 'light',
  sidebarWidth: 260,
  sidebarCollapsed: false,
  terminalFontSize: 14,
  terminalFontFamily:
    "'Cascadia Mono', 'Consolas', 'Sarasa Mono SC', 'Microsoft YaHei Mono', monospace",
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
