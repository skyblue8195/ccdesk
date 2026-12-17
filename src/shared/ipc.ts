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

  dirPick: 'dialog:pick-directory',
  dirPickFile: 'dialog:pick-file',
  shellOpenPath: 'shell:open-path',
  shellOpenExternal: 'shell:open-external',

  logsReveal: 'logs:reveal',
  diagGet: 'diag:get',

  ptyWrite: 'pty:write', // raw terminal input -> bound PTY
  ptyResize: 'pty:resize', // terminal geometry -> bound PTY

  // ---- events (main -> renderer, push) ----
  evtPtyData: 'evt:pty-data',
  evtPtyExit: 'evt:pty-exit',
  evtSessionStatus: 'evt:session-status',
  evtModelChanged: 'evt:model-changed',
  evtCliChanged: 'evt:cli-changed'
} as const

/** Max characters accepted for a single keyboard/paste chunk sent to a PTY. */
export const MAX_INPUT_CHUNK = 65536
/** Max bytes buffered per session before the renderer is throttled/trimmed. */
export const MAX_PTY_BACKLOG = 2 * 1024 * 1024
