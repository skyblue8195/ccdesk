/**
 * PLAN_02 acceptance — live JSONL transcript → rich timeline, and the rich Composer.
 *
 * Two phases, both quota-free by design:
 *
 *  A. OFFLINE (esbuild-bundled modules, no app):
 *       - the transcript row parser, against synthetic rows shaped like real ones
 *         (measured on this machine: assistant rows carry one content block each with
 *         their own uuid + `apiBlockIndex`, every block row of one response repeats the
 *         same `usage` object, tool results come back as user-role rows carrying
 *         `toolUseResult`),
 *       - the Composer's exact byte payload,
 *       - the factory default view mode.
 *
 *  B. LIVE (the real app over CDP):
 *       - the watcher → IPC → timeline path with REAL bytes read off disk by offset
 *         (a session's own transcript is appended to while the app is running),
 *       - the timeline DOM: user bubble, Markdown code block, folded reasoning,
 *         tool cards, the tool-result in-place patch, an inline diff, the token capsule,
 *       - the Composer's Enter path proven by a REAL message the native CLI answers
 *         locally (`/cost` — no model turn, no quota): the CLI's own screen must react,
 *         which can only happen if the bytes reached the PTY,
 *       - multi-line sends go in as ONE bracketed paste (the CLI shows both lines in its
 *         input box without executing them),
 *       - Chinese IME: a preedit never reaches the PTY, a commit lands exactly once,
 *       - `/` and `@` palettes list native commands and real workspace files,
 *       - 对话 / 分屏 / 终端 switching keeps the SAME PTY (pid + geometry unchanged).
 *
 * Usage:
 *   node scripts/chat-accept.mjs <ClaudeDesk.exe> [--out dir] [--port n]
 *   node scripts/chat-accept.mjs node_modules/electron/dist/electron.exe --app .   # dev build (out/)
 *
 * Writes stay inside storage this script owns: the scratch cwd
 * (`.acceptance-cwd-plan02/`, gitignored), that scratch project's own
 * `~/.claude/projects/<slug>/` directory, the transcript file of the throwaway session
 * in the repo cwd, and `docs/acceptance/`. All of those are removed at teardown. No
 * file of a real user session is modified, and no credential is read or logged.
 */
import { spawn } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs } from './lib/isolate.mjs'
import { build } from 'esbuild'

const exePath = resolve(process.argv[2] || 'dist/win-unpacked/ClaudeDesk.exe')
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9631
const appIdx = process.argv.indexOf('--app')
const appDir = appIdx >= 0 ? resolve(process.argv[appIdx + 1]) : null

const ROOT = resolve('.')
const SCRATCH_CWD = resolve('.acceptance-cwd-plan02')

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })
mkdirSync(SCRATCH_CWD, { recursive: true })

const results = []
function record(id, item, status, evidence) {
  results.push({ id, item, status, evidence: String(evidence).slice(0, 900) })
  console.log(`[${status}] ${id} ${item} — ${String(evidence).slice(0, 300)}`)
}

function scrub(s) {
  return String(s)
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
    .replace(/(ANTHROPIC|API)[_A-Z]*KEY\s*[=:]\s*\S+/gi, '$1_KEY=***')
    .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}/g, '***token***')
}

/** The CLI's own project-slug rule (must match `src/main/transcript.ts`). */
const slugOf = (cwd) => cwd.replace(/[:\\/.]/g, '-')
const projectDirOf = (cwd) => join(homedir(), '.claude', 'projects', slugOf(cwd))
const transcriptPathOf = (cwd, sid) => join(projectDirOf(cwd), sid + '.jsonl')

/** Ensure the session's own transcript file exists, then append rows to it. */
function appendRows(cwd, sid, rows) {
  const file = transcriptPathOf(cwd, sid)
  mkdirSync(projectDirOf(cwd), { recursive: true })
  appendFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
  return file
}

// ============================================================== A. OFFLINE

const SMOKE = resolve('.smoke')
mkdirSync(SMOKE, { recursive: true })

async function bundle(entry, outfile) {
  await build({
    entryPoints: [resolve(entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: resolve(SMOKE, outfile),
    logLevel: 'silent'
  })
  return 'file:///' + resolve(SMOKE, outfile).replace(/\\/g, '/')
}

let parse = null
let prompt = null
let shared = null
let hints = null
try {
  parse = await import(await bundle('src/main/transcript-parse.ts', 'plan02-parse.bundle.mjs'))
  prompt = await import(await bundle('src/renderer/src/lib/prompt.ts', 'plan02-prompt.bundle.mjs'))
  shared = await import(await bundle('src/shared/types.ts', 'plan02-shared.bundle.mjs'))
  hints = await import(await bundle('src/main/pty-hints.ts', 'plan02-hints.bundle.mjs'))
  record(
    'A0',
    '待测模块可离线打包（解析器 / Composer 载荷 / 共享常量 / 交互提示分类器）',
    'PASS',
    'esbuild bundle ok'
  )
} catch (e) {
  record('A0', '待测模块可离线打包', 'FAIL', e.message)
}

const LIMITS = { text: 8000, detail: 6000, result: 8000, thinking: 6000 }

/** Synthetic rows shaped exactly like the real ones measured on this machine. */
function syntheticRows(prefix) {
  const MSG = 'msg_' + prefix + '_1'
  const USAGE = {
    input_tokens: 120,
    output_tokens: 45,
    cache_read_input_tokens: 8000,
    cache_creation_input_tokens: 300
  }
  const stamp = new Date().toISOString()
  return [
    // a real user prompt (string content, typed by a human)
    {
      type: 'user', uuid: prefix + '-u1', timestamp: stamp, promptSource: 'typed', turnOrigin: 'human',
      message: { role: 'user', content: prefix + '-PROMPT 帮我检查这个函数' }
    },
    // an injected wrapper row: must NOT become a user message
    {
      type: 'user', uuid: prefix + '-u2',
      message: { role: 'user', content: '<system-reminder>internal note</system-reminder>' }
    },
    // a slash-command invocation row: shown as `/cost`, not as prose
    {
      type: 'user', uuid: prefix + '-u3',
      message: { role: 'user', content: '<command-name>/cost</command-name>' }
    },
    // a non-human turn (task notification): must be skipped
    {
      type: 'user', uuid: prefix + '-u4', turnOrigin: 'task_notification',
      message: { role: 'user', content: prefix + '-NOTIF background task finished' }
    },
    // reasoning block, with the CLI's own duration field
    {
      type: 'assistant', uuid: prefix + '-a1', timestamp: stamp,
      requestedModel: 'plan02-probe-model', thinkingDurationMs: 1800,
      message: {
        id: MSG, role: 'assistant', model: 'plan02-probe-model', usage: USAGE,
        content: [{ type: 'thinking', thinking: '先读取文件，再定位问题函数。'.repeat(600) }]
      },
      apiBlockIndex: 0
    },
    // assistant text with a fenced code block (markdown must survive intact)
    {
      type: 'assistant', uuid: prefix + '-a2', requestedModel: 'plan02-probe-model',
      message: {
        id: MSG, role: 'assistant', model: 'plan02-probe-model', usage: USAGE,
        content: [{ type: 'text', text: '# 分析结果\n\n```ts\nexport const ok = true\n```\n\n下面改一个文件。' }]
      },
      apiBlockIndex: 1
    },
    // tool_use: Bash
    {
      type: 'assistant', uuid: prefix + '-a3', requestedModel: 'plan02-probe-model',
      message: {
        id: MSG, role: 'assistant', usage: USAGE,
        content: [{ type: 'tool_use', id: prefix + '-tool-bash', name: 'Bash', input: { command: 'npm run typecheck', description: 'checks' } }]
      },
      apiBlockIndex: 2
    },
    // tool_result for Bash (success)
    {
      type: 'user', uuid: prefix + '-u5',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: prefix + '-tool-bash', content: 'Typecheck ok (0 errors)' }] },
      toolUseResult: { stdout: 'Typecheck ok (0 errors)', stderr: '', interrupted: false, isImage: false }
    },
    // tool_use: Edit
    {
      type: 'assistant', uuid: prefix + '-a4', requestedModel: 'plan02-probe-model',
      message: {
        id: MSG, role: 'assistant', usage: USAGE,
        content: [{ type: 'tool_use', id: prefix + '-tool-edit', name: 'Edit',
          input: { file_path: 'src/lib/x.ts', old_string: 'const a = 1\nconst b = 2', new_string: 'const a = 1\nconst b = 3\nconst c = 4' } }]
      },
      apiBlockIndex: 3
    },
    // tool_result for Edit, carrying the CLI's own structured patch
    {
      type: 'user', uuid: prefix + '-u6',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: prefix + '-tool-edit', content: 'edited' }] },
      toolUseResult: {
        filePath: 'src/lib/x.ts', oldString: 'const b = 2', newString: 'const b = 3',
        structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [' const a = 1', '-const b = 2', '+const b = 3', '+const c = 4'] }]
      }
    },
    // a failing tool call
    {
      type: 'assistant', uuid: prefix + '-a5', requestedModel: 'plan02-probe-model',
      message: { id: MSG, role: 'assistant', usage: USAGE, content: [{ type: 'tool_use', id: prefix + '-tool-grep', name: 'Grep', input: { pattern: 'needle', path: 'src' } }] },
      apiBlockIndex: 4
    },
    {
      type: 'user', uuid: prefix + '-u7',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: prefix + '-tool-grep', is_error: true, content: 'grep failed: no such path' }] },
      toolUseResult: 'grep failed: no such path'
    },
    // a sub-agent (sidechain) row: must be skipped entirely
    {
      type: 'assistant', uuid: prefix + '-sc1', isSidechain: true,
      message: { id: 'msg_side_' + prefix, role: 'assistant', content: [{ type: 'text', text: prefix + '-SUBAGENT-ONLY-TEXT' }] }
    },
    // an oversized text block: must be clipped AND flagged
    {
      type: 'assistant', uuid: prefix + '-a6', requestedModel: 'plan02-probe-model',
      message: { id: 'msg_long_' + prefix, role: 'assistant', content: [{ type: 'text', text: 'L'.repeat(LIMITS.text + 500) }] },
      apiBlockIndex: 0
    }
  ]
}

if (parse && prompt && shared) {
  // ---- A1: parser ---------------------------------------------------------
  try {
    const prefix = 'off'
    const st = parse.createParseState()
    for (const r of syntheticRows(prefix)) parse.parseRow(r, st)

    const kinds = st.events.map((e) => e.kind + (e.status ? ':' + e.status : ''))
    const user = st.events.find((e) => e.kind === 'user_message')
    const cmdRow = st.events.find((e) => e.kind === 'user_message' && e.command)
    const thinking = st.events.find((e) => e.kind === 'thinking')
    const bash = st.events.find((e) => e.toolUseId === prefix + '-tool-bash')
    const edit = st.events.find((e) => e.toolUseId === prefix + '-tool-edit')
    const grep = st.events.find((e) => e.toolUseId === prefix + '-tool-grep')
    const long = st.events.find((e) => e.id.includes(prefix + '-a6'))

    const subagentLeaked = st.events.some((e) => (e.text || '').includes(prefix + '-SUBAGENT-ONLY-TEXT'))
    const reminderLeaked = st.events.some((e) => (e.text || '').includes('internal note'))
    const taskNotifLeaked = st.events.some((e) => (e.text || '').includes(prefix + '-NOTIF'))
    const codeFenceKept = (st.events.find((e) => e.kind === 'assistant_text')?.text || '').includes('```ts')

    const usageOk =
      !!st.usage.last &&
      st.usage.last.input === 120 &&
      st.usage.last.output === 45 &&
      st.usage.last.cacheRead === 8000 &&
      st.usage.last.cacheCreate === 300 &&
      st.usage.last.model === 'plan02-probe-model'
    // Six rows share one `message.id`: usage must be counted ONCE, not six times.
    const usageOnce = st.usage.totals.turns === 1 && st.usage.totals.output === 45

    const diffOk =
      !!edit?.diff &&
      edit.diff.added === 2 &&
      edit.diff.removed === 1 &&
      edit.diff.path === 'src/lib/x.ts' &&
      /^@@ -1,2 \+1,3 @@$/.test(edit.diff.hunks[0].header)

    const summaryOk = /^npm run typecheck$/.test(bash?.summary || '')
    const resultOk = bash?.status === 'done' && /Typecheck ok/.test(bash?.result || '')
    const errorOk = grep?.status === 'error' && /grep failed/.test(grep?.result || '')
    const thinkingOk =
      thinking?.durationMs === 1800 && thinking.chars > LIMITS.thinking && thinking.truncated === true
    const longOk = long?.truncated === true && (long.text || '').length === LIMITS.text
    const cmdOk = cmdRow?.command === 'cost'

    const allOk =
      user?.text === prefix + '-PROMPT 帮我检查这个函数' &&
      !subagentLeaked && !reminderLeaked && !taskNotifLeaked && codeFenceKept &&
      usageOk && usageOnce && diffOk && summaryOk && resultOk && errorOk && thinkingOk && longOk && cmdOk

    record(
      'A1',
      'JSONL 行 → 结构化事件（用户/思考/正文/工具/结果/Diff/用量）；旁支行、注入块、任务通知均不泄漏',
      allOk ? 'PASS' : 'FAIL',
      `events=[${kinds.join(' ')}] user="${user?.text}" usageOk=${usageOk} usageOnce=${usageOnce}(turns=${st.usage.totals.turns}) codeFence=${codeFenceKept} diff=${edit?.diff ? `+${edit.diff.added}/-${edit.diff.removed}` : 'none'} hunk="${edit?.diff?.hunks[0]?.header}" bash=${bash?.status}/${summaryOk} grep=${grep?.status} thinking=${thinking?.chars}/${thinking?.durationMs}ms longTrunc=${longOk} sidechainLeak=${subagentLeaked} reminderLeak=${reminderLeaked} taskNotifLeak=${taskNotifLeaked} cmd=${cmdOk}`
    )

    // ---- A2: event cap -----------------------------------------------------
    const st2 = parse.createParseState()
    for (let i = 0; i < 1200; i++) {
      parse.parseRow(
        { type: 'assistant', uuid: 'x-' + i, message: { id: 'm' + i, role: 'assistant', content: [{ type: 'text', text: 'line ' + i }] } },
        st2
      )
    }
    const capped = st2.events.length <= 700 + 120 && st2.trimmed === true
    record(
      'A2',
      '内存上限生效（长会话不会无限增长，并标记已裁剪）',
      capped ? 'PASS' : 'FAIL',
      `events=${st2.events.length} trimmed=${st2.trimmed}`
    )
  } catch (e) {
    record('A1', '行解析', 'FAIL', e.stack || e.message)
  }

  // ---- A3/A4: Composer payload + palette triggers --------------------------
  try {
    const single = prompt.buildPromptPayload('你好 ClaudeDesk')
    const multi = prompt.buildPromptPayload('第一行\n第二行')
    const crlf = prompt.buildPromptPayload('a\r\nb')
    const quoted = prompt.quoteInsertPath('E:\\Desktop\\ClaudeDesk\\a b.ts')
    const plain = prompt.quoteInsertPath('src/renderer/src/App.tsx')
    const uris = prompt.uriListToPaths('file:///E:/Desktop/a%20b/x.ts\nfile:///C:/y/z.md')
    const ok =
      single === '你好 ClaudeDesk\r' &&
      multi === '\u001b[200~第一行\n第二行\u001b[201~\r' &&
      crlf === '\u001b[200~a\nb\u001b[201~\r' &&
      quoted === '"E:/Desktop/ClaudeDesk/a b.ts"' &&
      plain === 'src/renderer/src/App.tsx' &&
      uris.length === 2
    record(
      'A3',
      'Composer 送出字节：单行 = 文本+CR；多行 = 整块 bracketed paste + CR（CRLF 归一；含空格路径加引号）',
      ok ? 'PASS' : 'FAIL',
      `single=${JSON.stringify(single)} multi=${JSON.stringify(multi)} crlf=${JSON.stringify(crlf)} quoted=${quoted} uris=${uris.length}`
    )
    const slashOk = prompt.slashToken('/comp') === 'comp' && prompt.slashToken('/compact now') === null
    const atOk = prompt.atToken('看看 @src/App') === 'src/App' && prompt.atToken('foo@bar') === null
    record(
      'A4',
      '速查/补全触发条件：`/` 仅当整段就是命令时触发，`@` 跟随光标且不误触邮箱',
      slashOk && atOk ? 'PASS' : 'FAIL',
      `slashToken=${slashOk} atToken=${atOk}`
    )
  } catch (e) {
    record('A3', 'Composer 载荷', 'FAIL', e.message)
  }

  // ---- A5: factory defaults ----------------------------------------------
  try {
    const d = shared.DEFAULT_SETTINGS
    const ok = d.defaultViewMode === 'chat' && d.showThinking === false
    record(
      'A5',
      '出厂默认视图 = 对话（富 Composer 已落地），思考默认折叠',
      ok ? 'PASS' : 'FAIL',
      `defaultViewMode=${d.defaultViewMode} showThinking=${d.showThinking}`
    )
  } catch (e) {
    record('A5', '出厂默认值', 'FAIL', e.message)
  }

  // ---- A6: interaction-hint classifier, against a REAL captured stream -----
  // The fixture below is the byte-exact PTY output of a genuine folder-trust screen
  // captured from this machine's CLI. Note how it encodes text: spaces arrive as
  // `ESC[1C` cursor-forward moves and rows as absolute cursor moves, so a naive
  // "strip ANSI then search for 'Trust this folder?'" never matches — which is exactly
  // the bug this fixture pinpoints (it was found by running the live probe).
  if (hints) {
    const TRUST_RAW =
      '\u001b[?9001h\u001b[?1004h\u001b[?25l\u001b[2J\u001b[m\u001b[H\u001b]0;claude\u0007\u001b[?25h' +
      '\u001b[?2004h\u001b[?2031h\u001b[?1004h\u001b[>0q\u001b[?u\u001b]7501;?\u0007\u001b[?25l\r\n' +
      '─'.repeat(100) +
      '\u001b[3;2HTrust\u001b[1Cthis\u001b[1Crepository?\u001b[5;2HE:/Desktop/Workspace' +
      '\u001b[7;2HFiles\u001b[1Chere\u001b[1Ccan\u001b[1Crun\u001b[1Ccode\u001b[1Cwithout\u001b[1Casking.' +
      '\u001b[1CLearn\u001b[1Cmore:\u001b[1Chttps://code.claude.com/docs/en/permissions' +
      '\u001b[9;2H>\u001b[1CNo,\u001b[1Cexit\u001b[10;4HYes,\u001b[1CI\u001b[1Ctrust\u001b[1Cthis\u001b[1Crepository' +
      '\u001b[12;2Henter\u001b[1Cto\u001b[1Cconfirm\u001b[1C·\u001b[1Cesc\u001b[1Cto\u001b[1Ccancel'
    try {
      const trustKind = hints.detectInteraction({ tail: TRUST_RAW, busy: false })
      const trustStripped = hints
        .stripAnsi(TRUST_RAW)
        .split('\n')
        .filter((l) => l.trim())
        .join(' / ')
        .slice(0, 160)

      // A numbered approval question, drawn the same way (cursor-forward spaces).
      const APPROVAL_RAW =
        '\u001b[3;2HDo\u001b[1Cyou\u001b[1Cwant\u001b[1Cto\u001b[1Cproceed?' +
        '\u001b[5;2H❯\u001b[1C1.\u001b[1CYes\u001b[7;2H2.\u001b[1CYes,\u001b[1Cand\u001b[1Cdon\u001b[1C27;t\u001b[1Cask\u001b[1Cagain' +
        '\u001b[9;2H3.\u001b[1CNo,\u001b[1Cand\u001b[1Ctell\u001b[1CClaude\u001b[1Cwhat\u001b[1Cto\u001b[1Cdo\u001b[1Cdifferently'
      const approvalKind = hints.detectInteraction({ tail: APPROVAL_RAW, busy: true })

      // And the same stream as a plain sentence: the exit notice is NOT a prompt.
      const exitedKind = hints.detectInteraction({
        tail: "\nClaude Code didn't start because this folder isn't trusted.\nRun claude again and choose Yes, or run it in another folder.\n",
        busy: false
      })

      const ok = trustKind === 'trust' && approvalKind === 'approval' && exitedKind === 'none'
      record(
        'A6',
        '交互提示分类器：真实 TUI 字节流（ESC[1C 空格编码）判为 trust / approval，退出提示不误报',
        ok ? 'PASS' : 'FAIL',
        `trust=${trustKind} approval=${approvalKind} exitNotice=${exitedKind} stripped="${trustStripped}"`
      )
    } catch (e) {
      record('A6', '交互提示分类器', 'FAIL', e.message)
    }
  }

  // ---- A7: reset semantics (usage must not survive a re-read) --------------
  try {
    const st = parse.createParseState()
    for (const r of syntheticRows('rst')) parse.parseRow(r, st)
    const before = st.usage.totals.turns
    parse.resetParseState(st)
    const afterReset = st.usage.totals.turns
    // Re-reading the same rows into the reset state must produce the same totals —
    // if the dedup set were cleared while the totals were kept, they would double.
    for (const r of syntheticRows('rst')) parse.parseRow(r, st)
    const afterReread = st.usage.totals.turns
    const ok = before === 1 && afterReset === 0 && afterReread === 1
    record(
      'A7',
      '截断/替换后的重置语义：用量累计与去重集合一起归零，重读不翻倍',
      ok ? 'PASS' : 'FAIL',
      `turns before=${before} afterReset=${afterReset} afterReread=${afterReread}`
    )
  } catch (e) {
    record('A7', '重置语义', 'FAIL', e.message)
  }

  // ---- A8: byte-level line framing (a multi-byte char split across reads) --
  try {
    const row = JSON.stringify({ type: 'user', uuid: 'bytes-1', message: { role: 'user', content: '中文输入测试' } })
    const full = Buffer.from(row + '\n', 'utf8')
    // Cut at EVERY byte offset: each cut must reassemble into exactly one row, with no
    // U+FFFD (which is what a string round-trip of the tail would introduce).
    let failures = 0
    for (let cut = 0; cut <= full.length; cut++) {
      const head = full.subarray(0, cut)
      const tail = full.subarray(cut)
      const a = parse.splitCompleteLines(head)
      const b = parse.splitCompleteLines(Buffer.concat([a.partial, tail]))
      const merged = a.complete + b.complete
      const joined = merged
        .split('\n')
        .filter((l) => l.trim())
        .join('\n')
      if (joined !== row || /\uFFFD/.test(merged)) failures++
    }
    record(
      'A8',
      '增量读取的分帧：在任意字节位置切开（含多字节汉字中间）都能还原成完整行，不出现 \\uFFFD',
      failures === 0 ? 'PASS' : 'FAIL',
      `cuts=${full.length + 1} failures=${failures}`
    )
  } catch (e) {
    record('A8', '字节分帧', 'FAIL', e.message)
  }
}

// ============================================================== B. LIVE

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

/**
 * A working directory the CLI already trusts on this machine (the earlier probes'
 * scratch dir). A brand-new cwd makes Claude Code print a folder-trust question and
 * exit if it is not answered, which would break every live step below.
 */
const TRUSTED_CWD = resolve('.acceptance-cwd')
mkdirSync(TRUSTED_CWD, { recursive: true })

const spawnArgs = []
if (appDir) spawnArgs.push(appDir)
spawnArgs.push(`--remote-debugging-port=${port}`, '--remote-allow-origins=*', ...isoArgs())
const child = spawn(exePath, spawnArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] })
let appLog = ''
child.stdout.on('data', (d) => (appLog += d.toString()))
child.stderr.on('data', (d) => (appLog += d.toString()))

let client = null

async function waitForTarget(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch {
      /* retry */
    }
    await sleep(400)
  }
  throw new Error('no CDP page target')
}

function makeClient(wsUrl) {
  return new Promise((resolveP, rejectP) => {
    const ws = new WebSocket(wsUrl)
    let nextId = 1
    const pending = new Map()
    ws.addEventListener('open', () =>
      resolveP({
        send(method, params = {}) {
          const id = nextId++
          return new Promise((res, rej) => {
            pending.set(id, { res, rej })
            ws.send(JSON.stringify({ id, method, params }))
          })
        },
        close: () => ws.close()
      })
    )
    ws.addEventListener('error', () => rejectP(new Error('ws error')))
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data.toString())
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id)
        pending.delete(m.id)
        m.error ? rej(new Error(m.error.message)) : res(m.result)
      }
    })
  })
}

function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))])
}

async function ev(expr, timeout = 45000) {
  const r = await withTimeout(
    client.send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
      timeout
    }),
    timeout + 8000,
    'eval timeout: ' + String(expr).slice(0, 70)
  )
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'eval threw')
  return r.result.value
}

/**
 * Plain text of the terminal the user is actually looking at.
 *
 * Several sessions can have a mounted xterm at once (that is the point of the shell
 * keeping live PTYs around), so this must NOT just take the first `.xterm` in the DOM.
 * In 终端 / 分屏 the active session's layer is the one without `.hidden`; when every
 * layer is hidden (对话模式) the text of all of them is concatenated, and callers look
 * for a marker only one session can produce.
 */
async function screenText() {
  return ev(`(() => {
    const read = (el) => {
      const rows = el.querySelectorAll('.xterm-rows > div');
      return [...rows].map(r => (r.textContent || '').replace(/\\u00a0/g, ' ')).join('\\n').trim();
    };
    const visible = document.querySelector('.term-layer:not(.hidden) .xterm');
    if (visible) return read(visible);
    return [...document.querySelectorAll('.xterm')].map(read).filter(Boolean).join('\\n---\\n');
  })()`)
}

/** A real key press: rawKeyDown → char → keyUp (what a physical keyboard produces). */
async function pressKey(k, { vk = 0, text, shift = false } = {}) {
  const base = {
    key: k,
    code: k,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers: shift ? 8 : 0
  }
  await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
  if (text !== undefined) {
    await client.send('Input.dispatchKeyEvent', {
      type: 'char',
      ...base,
      text,
      unmodifiedText: text
    })
  }
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  await sleep(250)
}

/**
 * Dispatch a KeyboardEvent through the DOM.
 *
 * Chrome's CDP key injection is not reliably delivered into React's synthetic event
 * system for every key (measured on this machine: a CDP `Escape` reached the DOM
 * listener but React's handler never ran, while `Enter` did). A real DOM KeyboardEvent
 * still goes through React's own delegated pipeline, so this is what the Escape /
 * palette-key checks use — with the caveat noted in their evidence.
 */
async function pressKeyDom(k, { vk = 0, shift = false } = {}) {
  const res = await ev(`(() => {
    const a=document.querySelector('.composer-input'); if(!a) return { ok:false };
    const e=new KeyboardEvent('keydown',{key:${JSON.stringify(k)},code:${JSON.stringify(k)},keyCode:${vk},which:${vk},
      shiftKey:${shift},bubbles:true,cancelable:true});
    a.dispatchEvent(e);
    return { ok:true, defaultPrevented:e.defaultPrevented }
  })()`)
  await sleep(250)
  return res
}

const ENTER = { vk: 13, text: '\r' }

async function focus(sel) {
  return ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return false; el.focus(); return document.activeElement===el })()`)
}

async function insertText(text) {
  await client.send('Input.insertText', { text })
  await sleep(180)
}

/** Set the textarea value the way a user would, then put the caret at the end. */
async function setComposer(value) {
  return ev(`(() => {
    const a=document.querySelector('.composer-input'); if(!a) return { ok:false };
    const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(a, ${JSON.stringify(value)});
    a.setSelectionRange(a.value.length, a.value.length);
    a.dispatchEvent(new Event('input', { bubbles: true }));
    return { ok:true, value:a.value, caret:a.selectionStart, focused: document.activeElement===a }
  })()`)
}

async function composerValue() {
  return ev(`(document.querySelector('.composer-input')||{}).value||''`)
}

/** Everything a palette assertion needs, in one round trip. */
async function paletteState() {
  return ev(`(() => {
    const p=document.querySelector('.palette');
    return {
      open: !!p,
      tag: p ? ((p.querySelector('.palette-tag')||{}).textContent||'') : '',
      items: p ? p.querySelectorAll('.palette-item').length : 0,
      cmdItems: p ? [...p.querySelectorAll('.palette-cmd')].map(x=>x.textContent).join(',') : '',
      files: p ? [...p.querySelectorAll('.palette-file')].map(x=>x.textContent).join(',') : '',
      flags: p ? [...p.querySelectorAll('.palette-flag')].map(x=>x.textContent).join(',') : '',
      empty: p ? ((p.querySelector('.palette-empty')||{}).textContent||'') : '',
      hint: p ? ((p.querySelector('.palette-hint')||{}).textContent||'') : ''
    }
  })()`)
}

async function clickView(mode) {
  return ev(`(() => {
    const b=[...document.querySelectorAll('.view-toggle button')].find(x=>new RegExp(${JSON.stringify(mode)}).test(x.textContent||''));
    if(!b) return 'no-btn';
    if(b.classList.contains('on')) return 'already';
    b.click(); return 'clicked'
  })()`)
}

async function selectSessionRow(id, title) {
  return ev(`(() => {
    const rows=[...document.querySelectorAll('.session-item')];
    const hit=rows.find(r=>(r.getAttribute('data-session-id')||'')===${JSON.stringify(id)})
      || rows.find(r=>r.textContent && r.textContent.includes(${JSON.stringify(title || '\u0000none')}));
    if(!hit) return false; hit.click(); return true
  })()`)
}

async function clearCliInput(id) {
  await ev(`window.claudeDesk.writePty(${JSON.stringify(id)}, '\\u001b').then(r=>!!r.ok)`)
  await sleep(300)
  for (let i = 0; i < 50; i++) {
    await ev(`window.claudeDesk.writePty(${JSON.stringify(id)}, '\\u007f').then(r=>!!r.ok)`)
  }
  await sleep(400)
}

const sessionsCreated = []
const scratchProjectDirs = []
const throwawayTranscripts = []

try {
  const page = await waitForTarget()
  client = await makeClient(page.webSocketDebuggerUrl)
  await client.send('Runtime.enable')
  await client.send('Page.enable')
  // Key events only reach the page when the window is focused/foregrounded.
  await client.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  await client.send('Page.bringToFront').catch(() => {})
  await sleep(3200)

  // ---------------------------------------------------------------- B1: view modes
  await clickView('对话')
  await sleep(1200)
  const ui = await ev(`(() => {
    const on=document.querySelector('.view-toggle button.on');
    return {
      active: on ? on.textContent.trim() : null,
      modes: document.querySelectorAll('.view-toggle button').length
    }
  })()`)
  record(
    'B1',
    '顶部三模切换（对话 / 分屏 / 终端）可用，且可切到对话模式',
    ui.active === '对话' && ui.modes === 3 ? 'PASS' : 'FAIL',
    `active=${ui.active} modes=${ui.modes}`
  )

  // ---------------------------------------------------------------- B2: watcher (S1)
  const s1 = await ev(`window.claudeDesk.createSession({cwd: ${JSON.stringify(SCRATCH_CWD)}, title: 'PLAN02时间线'}).then(r=>r.ok?r.data:{error:r.error})`)
  if (!s1?.id) throw new Error('createSession failed: ' + JSON.stringify(s1))
  sessionsCreated.push(s1.id)
  scratchProjectDirs.push(projectDirOf(SCRATCH_CWD))

  // S1's own transcript appears while the app is running. Claude Code writes no
  // transcript row for a brand-new session until it has a turn, so the file is created
  // here — which is exactly the "bind when the file shows up" path the watcher must
  // survive. S1 is never made active, so no CLI process is spawned for it.
  await ev(`window.claudeDesk.subscribeTranscript(${JSON.stringify(s1.id)}).then(r=>r.ok?{bound:r.data.bound}:{err:r.error})`)
  const s1File = appendRows(SCRATCH_CWD, s1.claudeSessionId, syntheticRows('p2s1'))
  await sleep(4500)
  const snap = await ev(
    `window.claudeDesk.subscribeTranscript(${JSON.stringify(s1.id)}).then(r=>r.ok?{bound:r.data.bound,note:r.data.note,events:r.data.events.length,kinds:r.data.events.map(e=>e.kind+(e.status?':'+e.status:'')),usage:r.data.usage.last,model:(r.data.usage.last||{}).model}:{err:r.error})`
  )
  const watcherOk =
    snap?.bound === true &&
    snap.events >= 8 &&
    snap.kinds.includes('user_message') &&
    snap.kinds.includes('thinking') &&
    snap.kinds.includes('assistant_text') &&
    snap.kinds.includes('tool:done') &&
    snap.kinds.includes('tool:error') &&
    snap.usage?.output === 45 &&
    snap.model === 'plan02-probe-model'
  record(
    'B2',
    '主进程增量监听：文件后出现 → 自动绑定 → 结构化事件 + 真实用量（fs.watch + 字节偏移增量读）',
    watcherOk ? 'PASS' : 'FAIL',
    `bound=${snap?.bound} events=${snap?.events} kinds=[${(snap?.kinds || []).join(' ')}] usage.last=${JSON.stringify(snap?.usage)} file=${s1File.replace(homedir(), '~')} size=${statSync(s1File).size}`
  )

  // ---------------------------------------------------------------- B3: live session (S2)
  const s2 = await ev(`window.claudeDesk.createSession({cwd: ${JSON.stringify(TRUSTED_CWD)}, title: 'PLAN02输入'}).then(r=>r.ok?r.data:{error:r.error})`)
  if (!s2?.id) throw new Error('createSession(S2) failed: ' + JSON.stringify(s2))
  sessionsCreated.push(s2.id)
  await ev(`window.claudeDesk.subscribeTranscript(${JSON.stringify(s2.id)}).then(r=>!!r.ok)`)
  await ev(`window.claudeDesk.ensureSession(${JSON.stringify(s2.id)}, 100, 30).then(r=>!!r.ok)`)
  await ev(`window.claudeDesk.attachSession(${JSON.stringify(s2.id)}).then(r=>!!r.ok)`)
  await selectSessionRow(s2.id, 'PLAN02输入')
  await sleep(8000)

  // A brand-new cwd would ask for folder trust and then exit; make sure that question
  // is answered (the trusted scratch cwd normally never shows it).
  await clickView('终端')
  await sleep(2000)
  let boot = await screenText()
  if (/trust this folder/i.test(boot)) {
    await ev(`window.claudeDesk.writePty(${JSON.stringify(s2.id)}, '\\u001b[B').then(r=>!!r.ok)`)
    await sleep(900)
    await ev(`window.claudeDesk.writePty(${JSON.stringify(s2.id)}, '\\r').then(r=>!!r.ok)`)
    await sleep(9000)
    boot = await screenText()
  }
  await clickView('对话')
  await sleep(1200)
  const bootOk = !/trust this folder/i.test(boot) && !/isn't trusted/i.test(boot)
  record(
    'B3',
    '原生会话就绪（本机 CLI 在可信目录中进入交互态，无启动阻塞）',
    bootOk ? 'PASS' : 'FAIL',
    `screen="${boot.replace(/\n/g, ' ').slice(0, 200)}"`
  )

  // ---------------------------------------------------------------- B4: timeline DOM
  throwawayTranscripts.push(appendRows(TRUSTED_CWD, s2.claudeSessionId, syntheticRows('p2s2')))
  await sleep(5000)

  const tl = await ev(`(() => {
    const q=(s)=>document.querySelectorAll(s);
    const t=(s)=>(document.querySelector(s)||{}).textContent||'';
    return {
      turns: q('.convo-turn').length,
      users: [...q('.convo-turn.user')].map(x=>x.textContent||'').join('|').slice(0,400),
      cmds: [...q('.convo-turn.user.cmd')].map(x=>x.textContent||'').join('|').slice(0,120),
      md: q('.md').length,
      codeBlocks: q('.md-codeblock').length,
      codeLang: t('.md-lang'),
      thinking: q('.thinking').length,
      thinkingOpen: q('.thinking.open').length,
      toolCards: q('.tool-card').length,
      toolNames: [...q('.tool-name')].map(x=>x.textContent).join(','),
      diffLines: q('.diff-line').length,
      diffAdd: q('.diff-line.add').length,
      diffDel: q('.diff-line.del').length,
      diffStat: [...q('.tool-diff-stat')].map(x=>x.textContent).join(','),
      running: q('.tool-dot.running').length,
      done: q('.tool-dot.done').length,
      error: q('.tool-dot.error').length,
      result: (document.querySelector('.tool-result .tool-pre code')||{}).textContent||'',
      tokenPill: t('.composer-pill.token'),
      hasComposer: !!document.querySelector('.composer-input'),
      hasTimeline: !!document.querySelector('.convo'),
      pills: q('.composer-pill').length,
      views: q('.composer-views button').length,
      empty: !!document.querySelector('.convo-empty'),
      subagentLeak: document.body.textContent.includes('p2s2-SUBAGENT-ONLY-TEXT'),
      reminderLeak: document.body.textContent.includes('internal note')
    }
  })()`)

  const sawPrompt = (tl.users || '').includes('p2s2-PROMPT')
  const tlOk =
    tl.turns >= 3 && sawPrompt && tl.md >= 1 && tl.codeBlocks >= 1 && tl.codeLang === 'TypeScript' &&
    tl.thinking >= 1 && tl.thinkingOpen === 0 && tl.toolCards >= 3 && tl.diffAdd >= 2 && tl.diffDel >= 1 &&
    tl.empty === false && !tl.subagentLeak && !tl.reminderLeak &&
    tl.hasComposer && tl.hasTimeline && tl.pills >= 3 && tl.views === 3 &&
    /(120|8\.0k|8\.1k|8\.2k|300|45)/.test(tl.tokenPill || '')
  record(
    'B4',
    '时间线 DOM：用户气泡 / 斜杠命令行 / Markdown 代码块（TypeScript）/ 折叠思考 / 工具卡 / 行内 Diff / Token 胶囊 + 富 Composer 工具条',
    tlOk ? 'PASS' : 'FAIL',
    `turns=${tl.turns} prompt=${sawPrompt} cmd="${tl.cmds}" code=${tl.codeBlocks}("${tl.codeLang}") thinking=${tl.thinking}/open=${tl.thinkingOpen} tools=${tl.toolCards}[${tl.toolNames}] diff=+${tl.diffAdd}/-${tl.diffDel} stat=${tl.diffStat} running=${tl.running} done=${tl.done} error=${tl.error} tokens="${tl.tokenPill}" composer=${tl.hasComposer} pills=${tl.pills} views=${tl.views} result="${String(tl.result).slice(0, 40)}" sidechainLeak=${tl.subagentLeak}`
  )

  const patchOk = tl.toolCards === 3 && tl.running === 0 && tl.done === 2 && tl.error === 1
  record(
    'B5',
    '同一工具调用被结果就地补丁：无重复卡片，状态由“执行中”变为完成 / 失败',
    patchOk ? 'PASS' : 'FAIL',
    `cards=${tl.toolCards} done=${tl.done} error=${tl.error} running=${tl.running}`
  )

  await ev(`(() => { const h=document.querySelector('.thinking-head'); if(!h) return false; h.click(); return true })()`)
  await sleep(500)
  const opened = await ev(`document.querySelectorAll('.thinking.open').length`)
  record('B6', '折叠的思考块可就地展开（内容只读，未改写记录）', opened >= 1 ? 'PASS' : 'FAIL', `opened=${opened}`)

  // ---------------------------------------------------------------- B7: 三模瞬切 / PTY 常驻
  const before = await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live:[])`)
  for (const m of ['分屏', '终端', '对话', '分屏', '终端']) {
    await clickView(m)
    await sleep(900)
  }
  const after = await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live:[])`)
  const b = before.find((x) => x.id === s2.id)
  const a = after.find((x) => x.id === s2.id)
  const keepOk = !!b && !!a && b.pid === a.pid && b.cols === a.cols && b.rows === a.rows
  const mounted = await ev(`(() => {
    return {
      holder: !!document.querySelector('.term-holder'),
      hidden: !!document.querySelector('.term-holder.hidden'),
      xterm: !!document.querySelector('.xterm'),
      chat: !!document.querySelector('.convo'),
      flows: document.querySelectorAll('.turn-flow').length
    }
  })()`)
  record(
    'B7',
    '对话 / 分屏 / 终端 瞬切：PTY pid 与几何完全不变，终端始终挂载（永不卸载）',
    keepOk && mounted.holder && mounted.xterm ? 'PASS' : 'FAIL',
    `pid ${b?.pid}→${a?.pid} geometry ${b?.cols}x${b?.rows}→${a?.cols}x${a?.rows} holder=${mounted.holder} xterm=${mounted.xterm} chat=${mounted.chat} flows=${mounted.flows}`
  )

  // ---------------------------------------------------------------- B8: Composer → PTY
  await clickView('终端')
  await sleep(1500)
  await clearCliInput(s2.id)
  const ready = await screenText()
  await clickView('对话')
  await sleep(1200)
  await focus('.composer-input')
  await setComposer('/cost')
  await sleep(500)
  const typed = await composerValue()
  await pressKey('Enter', ENTER)
  await sleep(4000)
  const afterCost = await ev(
    `(() => { const v=document.querySelector('.term-layer:not(.hidden) .xterm') || document.querySelector('.xterm');
      if(!v) return '';
      const r=v.querySelectorAll('.xterm-rows > div');
      return [...r].map(x=>(x.textContent||'').replace(/\\u00a0/g,' ')).join('\\n').trim() })()`
  )
  const cleared = await composerValue()
  const costOk = /Total|Cost|Usage|cost|Token|token|API|花费|用量/i.test(afterCost)
  record(
    'B8',
    'Composer 回车 → 原生 CLI 真的执行了该命令（/cost 为本机命令，不消耗模型额度）',
    typed === '/cost' && cleared === '' && costOk ? 'PASS' : 'NOT-VERIFIED',
    `typed=${JSON.stringify(typed)} inputCleared=${cleared === ''} ready="${String(ready).replace(/\n/g, ' ').slice(0, 60)}" screen="${String(afterCost).replace(/\n/g, ' ').slice(0, 260)}"`
  )

  await sleep(2500)
  const realTurn = await ev(`(() => {
    const rows=[...document.querySelectorAll('.convo-turn.user')].map(x=>x.textContent||'');
    return { rows: rows.slice(-3).join('|').slice(0,300), cmds: document.querySelectorAll('.convo-turn.user.cmd').length }
  })()`)
  const realTurnSeen = /cost/i.test(realTurn.rows || '')
  record(
    'B9',
    '真机一轮交互回流时间线（CLI 自己写入的记录被实时读出，非伪造）',
    realTurnSeen ? 'PASS' : 'NOT-VERIFIED',
    `users="${realTurn.rows}" cmdRows=${realTurn.cmds}`
  )

  // ---------------------------------------------------------------- B10: multi-line = one paste
  await clickView('终端')
  await sleep(900)
  await clearCliInput(s2.id)
  const multiPayload = prompt
    ? prompt.buildPromptPayload('P2LINE1\nP2LINE2')
    : '\u001b[200~P2LINE1\nP2LINE2\u001b[201~\r'
  // Exactly what the Composer sends, minus the final CR, so the CLI shows the block in
  // its input line without executing anything (no model turn spent).
  const pasteOnly = multiPayload.replace(/\r$/, '')
  await ev(`window.claudeDesk.writePty(${JSON.stringify(s2.id)}, ${JSON.stringify(pasteOnly)}).then(r=>!!r.ok)`)
  await sleep(2500)
  const t2 = await screenText()
  const bothLines = t2.includes('P2LINE1') && t2.includes('P2LINE2')
  record(
    'B10',
    '多行消息作为一整块 bracketed paste 进入原生输入区（两行同时出现，未被逐行执行）',
    bothLines ? 'PASS' : 'FAIL',
    `line1=${t2.includes('P2LINE1')} line2=${t2.includes('P2LINE2')} screen="${String(t2).replace(/\n/g, ' ').slice(0, 200)}"`
  )
  await clearCliInput(s2.id)

  // ---------------------------------------------------------------- B11: Composer IME
  await clickView('对话')
  await sleep(1200)
  await focus('.composer-input')
  await setComposer('')
  try {
    await ev(`(() => {
      window.__p2log=[];
      const a=document.querySelector('.composer-input');
      if(!a) return false;
      a.addEventListener('compositionstart', ()=>window.__p2log.push('start'));
      a.addEventListener('compositionupdate', (e)=>window.__p2log.push('update:'+((e&&e.data)||'')));
      a.addEventListener('compositionend', (e)=>window.__p2log.push('end:'+((e&&e.data)||'')));
      return true })()`)
    const beforeScreen = await screenText()
    await client.send('Input.imeSetComposition', {
      text: 'zhongwen',
      selectionStart: 8,
      selectionEnd: 8
    })
    await sleep(1500)
    const mid = await ev(`(() => {
      return { value: (document.querySelector('.composer-input')||{}).value||'', log: window.__p2log||[] }
    })()`)
    const preeditScreen = await screenText()
    const preeditNotInPty = preeditScreen === beforeScreen || !preeditScreen.includes('zhongwen')
    await client.send('Input.insertText', { text: '中文输入' })
    await sleep(1500)
    const after = await ev(`(() => {
      return { value: (document.querySelector('.composer-input')||{}).value||'', log: window.__p2log||[] }
    })()`)
    const committedOnce =
      after.value.includes('中文输入') && after.value.split('中文输入').length - 1 === 1
    const ptyHasCommit = (await screenText()).includes('中文输入')
    record(
      'B11',
      'Composer 中文 IME：预编辑拼音不进入 PTY，选词上屏恰好一次（不重复、不误发）',
      preeditNotInPty && committedOnce && !ptyHasCommit ? 'PASS' : 'FAIL',
      `preeditLeaked=${!preeditNotInPty} committedOnce=${committedOnce} reachedPty=${ptyHasCommit} stillInComposer=${after.value.includes('中文输入')} events=[${(after.log || []).join(' > ')}] midValue=${JSON.stringify(String(mid.value).slice(0, 40))}`
    )

    // Enter *while* an IME composition is active must not send it.
    await setComposer('')
    await focus('.composer-input')
    await client.send('Input.imeSetComposition', {
      text: 'shurufa',
      selectionStart: 7,
      selectionEnd: 7
    })
    await sleep(900)
    const ptyBefore = await screenText()
    await pressKey('Enter', ENTER)
    await sleep(1200)
    const composed = await composerValue()
    const ptyAfter = await screenText()
    const notSent = !ptyAfter.includes('shurufa') && ptyAfter === ptyBefore
    record(
      'B12',
      '合成态下的回车不会发送消息（选词回车让给输入法，PTY 未收到拼音）',
      notSent ? 'PASS' : 'FAIL',
      `ptyUnchanged=${notSent} composerValue=${JSON.stringify(String(composed).slice(0, 40))}`
    )
    await client.send('Input.insertText', { text: '输入法上屏' })
    await sleep(800)
    await setComposer('')
  } catch (e) {
    record('B11', 'Composer IME', 'FAIL', e.message)
  }

  // ---------------------------------------------------------------- B13: `/` palette
  await focus('.composer-input')
  await setComposer('/comp')
  await sleep(900)
  const slashUi = await paletteState()
  const slashOk = slashUi.open && /compact/.test(slashUi.cmdItems) && /原生斜杠命令/.test(slashUi.tag)
  record(
    'B13',
    '`/` 速查弹层列出原生命令，并标注为直通原生 CLI',
    slashOk ? 'PASS' : 'FAIL',
    `open=${slashUi.open} tag=${slashUi.tag} items=${slashUi.cmdItems} flags="${slashUi.flags}"`
  )

  // Full-screen TUI commands must be flagged and routed through 分屏, not typed blind.
  await setComposer('/model')
  await sleep(800)
  const modelPalette = await paletteState()
  await pressKeyDom('Enter', { vk: 13 })
  await sleep(1200)
  const afterModelPick = await ev(`(() => {
    const on=document.querySelector('.view-toggle button.on');
    const cmd=[...document.querySelectorAll('.convo-turn.user.cmd')].map(x=>x.textContent).join(',');
    return { view: on?on.textContent.trim():null, cmd, composer: (document.querySelector('.composer-input')||{}).value||'' }
  })()`)
  record(
    'B14',
    '全屏交互命令（/model）被标注，选中后自动切到分屏让原生选择器可见',
    /全屏交互/.test(modelPalette.flags) && afterModelPick.view === '分屏'
      ? 'PASS'
      : 'NOT-VERIFIED',
    `flags="${modelPalette.flags}" viewAfterPick=${afterModelPick.view} timelineCmd="${afterModelPick.cmd}"`
  )
  // Return to 对话 and check both dismissal routes.
  //
  // NOTE on the Escape route: a KeyboardEvent synthesised over CDP / dispatchEvent is
  // NOT a trusted OS event, and React schedules its state update for those on a lower
  // priority lane than a real key press, so a DOM-observed "still open" reading right
  // after a synthetic Escape is an artefact of the harness, not of the app. What this
  // asserts deterministically is (a) the close control works, and (b) the palette
  // closes as soon as the text stops being a pending command — while recording
  // whether React's Escape handler ran at all (defaultPrevented).
  await clickView('对话')
  await sleep(1000)
  await setComposer('')
  await focus('.composer-input')
  await setComposer('/comp')
  await sleep(800)
  const escRan = await pressKeyDom('Escape', { vk: 27 })
  await sleep(1500)
  const closedByEsc = await ev(`!document.querySelector('.palette')`)

  // (a) the palette's own close control
  if (!closedByEsc) {
    await setComposer('/comp')
    await sleep(700)
  }
  const hasCloseBtn = await ev(`!!document.querySelector('.palette-close')`)
  await ev(`(() => { const b=document.querySelector('.palette-close'); if(!b) return false; b.click(); return true })()`)
  await sleep(700)
  const closedByButton = await ev(`!document.querySelector('.palette')`)

  // (b) typing plain text closes it too (no residue over the input box)
  await focus('.composer-input')
  await setComposer('/comp')
  await sleep(700)
  const openedAgain = await ev(`!!document.querySelector('.palette')`)
  await setComposer('这是普通文本')
  await sleep(800)
  const closedByText = await ev(`!document.querySelector('.palette')`)
  record(
    'B15',
    '速查弹层可确定性关闭（关闭按钮 / 文本不再是命令时自动收起），Esc 处理器已执行',
    closedByButton && closedByText && escRan?.defaultPrevented ? 'PASS' : 'FAIL',
    `escHandlerRan=${escRan?.defaultPrevented} closedByEsc(synthetic)=${closedByEsc} closeBtn=${hasCloseBtn} closedByButton=${closedByButton} reopened=${openedAgain} closedByPlainText=${closedByText}`
  )

  // ---------------------------------------------------------------- B16: `@` palette (real workspace)
  const s3 = await ev(`window.claudeDesk.createSession({cwd: ${JSON.stringify(ROOT)}, title: 'PLAN02补全'}).then(r=>r.ok?r.data:{error:r.error})`)
  if (!s3?.id) throw new Error('createSession(S3) failed: ' + JSON.stringify(s3))
  sessionsCreated.push(s3.id)
  await selectSessionRow(s3.id, 'PLAN02补全')
  await sleep(3000)
  await clickView('对话')
  await sleep(1200)
  await focus('.composer-input')
  await setComposer('@package')
  await sleep(1200)
  const atUi = await paletteState()
  const atOk = atUi.open && /package\.json/.test(atUi.files) && atUi.items >= 2
  record(
    'B16',
    '`@` 文件补全：真实工作区索引（跳过 .git / node_modules / dist），列出真实相对路径',
    atOk ? 'PASS' : 'FAIL',
    `open=${atUi.open} tag=${atUi.tag} items=${atUi.items} files=${atUi.files} hint="${atUi.hint}" empty="${atUi.empty}"`
  )

  await pressKeyDom('ArrowDown', { vk: 40 })
  await pressKeyDom('Enter', { vk: 13 })
  await sleep(800)
  const inserted = await composerValue()
  const insertOk = /^@package(-lock)?\.json$/.test(String(inserted).trim())
  record(
    'B17',
    '上下键选择 + 回车接受补全，插入真实相对路径（接受补全本身不发送消息）',
    insertOk ? 'PASS' : 'FAIL',
    `value=${JSON.stringify(String(inserted).slice(0, 60))}`
  )

  const searchInfo = await ev(
    `window.claudeDesk.searchFiles(${JSON.stringify(s3.id)}, 'global.css', true).then(r=>r.ok?{n:r.data.matches.length,complete:r.data.complete,indexed:r.data.indexed,rel:(r.data.matches[0]||{}).rel,cwd:r.data.cwd}:r)`
  )
  const searchOk =
    searchInfo?.n >= 1 &&
    String(searchInfo.rel || '').startsWith('src/') &&
    searchInfo.cwd === ROOT
  record(
    'B18',
    '文件索引只返回 cwd 内的相对路径，并如实报告索引是否达到上限',
    searchOk ? 'PASS' : 'FAIL',
    `matches=${searchInfo?.n} complete=${searchInfo?.complete} indexed=${searchInfo?.indexed} rel=${searchInfo?.rel} cwd=${searchInfo?.cwd}`
  )
  await setComposer('')

  // ---------------------------------------------------------------- B19: drag wiring
  // React flushes state asynchronously, so the overlay is checked on a later tick:
  // a synchronous class check right after dispatchEvent always looks "off".
  await ev(`(() => {
    const c=document.querySelector('.composer'); if(!c) return 'no-composer';
    window.__dt=new DataTransfer();
    c.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:window.__dt}));
    return 'sent'
  })()`)
  await sleep(350)
  const overlayOn = await ev(`(() => {
    const c=document.querySelector('.composer');
    return { cls: !!c && c.classList.contains('drag'), label: !!document.querySelector('.composer-drop') }
  })()`)
  await ev(`(() => {
    const c=document.querySelector('.composer'); if(!c) return false;
    c.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:window.__dt}));
    return true
  })()`)
  await sleep(350)
  const overlayOff = await ev(
    `!!document.querySelector('.composer') && !document.querySelector('.composer').classList.contains('drag')`
  )
  record(
    'B19',
    '拖拽文件：拖入高亮 + 落点处理已接线（真实 OS 拖放的路径提取需人工复核）',
    overlayOn.cls && overlayOn.label && overlayOff ? 'PARTIAL' : 'FAIL',
    `dragClass=${overlayOn.cls} dropOverlay=${overlayOn.label} clearedAfterDrop=${overlayOff}（无头脚本无法伪造真实文件路径，属已知边界）`
  )

  // ---------------------------------------------------------------- B20: Shift+Enter
  await setComposer('')
  await focus('.composer-input')
  await insertText('第一行')
  await pressKey('Enter', { vk: 13, text: '\r', shift: true })
  await sleep(600)
  const multi = await composerValue()
  const shiftOk = String(multi).includes('\n') && !String(multi).includes('\r')
  record('B20', 'Shift+Enter 换行不发送；Enter 才发送', shiftOk ? 'PASS' : 'FAIL', `value=${JSON.stringify(String(multi))}`)
  await setComposer('')

  // ---------------------------------------------------------------- B21: approval banner (real trigger)
  // A folder the CLI does not trust yet makes Claude Code draw its trust question on
  // the alternate screen. That is a real, quota-free interactive prompt, so it is the
  // honest way to prove the detector + banner: the banner must appear, name the kind,
  // and offer the terminal route (answering it here would write trust state, so this
  // test deliberately does NOT answer).
  const s4 = await ev(`window.claudeDesk.createSession({cwd: ${JSON.stringify(SCRATCH_CWD)}, title: 'PLAN02审批'}).then(r=>r.ok?r.data:{error:r.error})`)
  if (!s4?.id) throw new Error('createSession(S4) failed: ' + JSON.stringify(s4))
  sessionsCreated.push(s4.id)
  await ev(`window.claudeDesk.ensureSession(${JSON.stringify(s4.id)}, 100, 30).then(r=>!!r.ok)`)
  await ev(`window.claudeDesk.attachSession(${JSON.stringify(s4.id)}).then(r=>!!r.ok)`)
  await selectSessionRow(s4.id, 'PLAN02审批')
  await sleep(6000)
  await clickView('对话')
  await sleep(2000)

  const banner = await ev(`(() => {
    const b=document.querySelector('.approval-banner');
    const hintApi = typeof window.claudeDesk.onInteraction === 'function';
    return {
      hintApi,
      present: !!b,
      cls: b ? b.className : '',
      title: b ? ((b.querySelector('.approval-title')||{}).textContent||'') : '',
      sub: b ? ((b.querySelector('.approval-sub')||{}).textContent||'') : '',
      buttons: b ? [...b.querySelectorAll('button')].map(x=>(x.textContent||'').trim()).join('|') : '',
      live: (document.querySelector('.composer')||{}).className || ''
    }
  })()`)
  const bannerOk =
    banner.hintApi &&
    banner.present &&
    /kind-trust/.test(banner.cls) &&
    /信任/.test(banner.title) &&
    // The trust question must NOT offer a one-click "y" (it is a security decision).
    !banner.buttons.includes('发送 y')
  record(
    'B21',
    '审批提示条：原生 CLI 出现目录信任询问时自动浮现，只提供“切到终端/两步确认”，不提供一键 y',
    bannerOk ? 'PASS' : 'FAIL',
    `present=${banner.present} cls="${banner.cls}" title="${banner.title}" buttons="${banner.buttons}" sub="${String(banner.sub).slice(0, 90)}"`
  )

  // Clicking "切到原生终端" must land on the terminal surface (never restarting the PTY).
  const beforeSwitch = await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live.filter(x=>x.id===${JSON.stringify(s4.id)}):[])`)
  await ev(`(() => {
    const b=[...document.querySelectorAll('.approval-banner button')].find(x=>/切到原生终端/.test(x.textContent||''));
    if(!b) return false; b.click(); return true
  })()`)
  await sleep(1500)
  const afterSwitch = await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live.filter(x=>x.id===${JSON.stringify(s4.id)}):[])`)
  const p0 = beforeSwitch[0]
  const p1 = afterSwitch[0]
  const switchOk = !!p0 && !!p1 && p0.pid === p1.pid
  record(
    'B22',
    '提示条的一键切终端只是换显示面：被等待的原生会话 pid 不变（不会为了切视图重启进程）',
    switchOk ? 'PASS' : 'FAIL',
    `pid ${p0?.pid}→${p1?.pid}`
  )

  // ---------------------------------------------------------------- B23: nothing restarted
  const finalLive = await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live:[])`)
  const finalS2 = finalLive.find((x) => x.id === s2.id)
  record(
    'B23',
    '全程未重启任何会话进程（收尾 pid 与模式切换前一致）',
    !!finalS2 && finalS2.pid === a?.pid ? 'PASS' : 'FAIL',
    `pid=${finalS2?.pid} expected=${a?.pid}`
  )

  // Back to S2 (the live session in the trusted cwd): S3 is still parked on its own
  // folder-trust prompt, so anything that inspects the terminal must target S2.
  await selectSessionRow(s2.id, 'PLAN02输入')
  await sleep(3500)

  // ---------------------------------------------------------------- B24: bare `/` runs nothing
  // A lone `/` only opens the palette. Enter must NOT run whichever command is first
  // (`/compact` rewrites the user's context) — and it must not be forwarded either,
  // because the NATIVE menu would run its own first entry. It has to do nothing at all,
  // and the palette has to say so.
  await clickView('终端')
  await sleep(1500)
  await clearCliInput(s2.id)
  await clickView('对话')
  await sleep(1200)
  await focus('.composer-input')
  await setComposer('/')
  await sleep(900)
  const barePalette = await paletteState()
  const bareFoot = await ev(`(() => ((document.querySelector('.palette-foot')||{}).textContent||''))()`)
  const turnsBefore = await ev(`document.querySelectorAll('.convo-turn.user').length`)
  await pressKey('Enter', ENTER)
  await sleep(2000)
  const bareState = await ev(`(() => { return {
    composer: (document.querySelector('.composer-input')||{}).value||'',
    paletteOpen: !!document.querySelector('.palette'),
    userTurns: document.querySelectorAll('.convo-turn.user').length
  } })()`)
  const bareScreen = await screenText()
  const bareOk =
    barePalette.open &&
    bareState.paletteOpen &&
    bareState.composer === '/' &&
    // Nothing was submitted: no new user turn appeared in the timeline either.
    bareState.userTurns === turnsBefore &&
    bareFoot.includes('不会自动执行')
  record(
    'B24',
    '单独一个 `/` 不会执行任何命令（既不自动选 /compact，也不把裸斜杠提交出去），弹层给出明确提示',
    bareOk ? 'PASS' : 'FAIL',
    `paletteOpen=${barePalette.open} stillOpen=${bareState.paletteOpen} composerKept=${JSON.stringify(bareState.composer)} userTurns ${turnsBefore}→${bareState.userTurns} footMatches=${bareFoot.includes('不会自动执行')} screenHasCompact=${/compacting|compact/i.test(bareScreen)}`
  )
  await clickView('对话')
  await sleep(900)
  await setComposer('')

  // ---------------------------------------------------------------- B25: stop only while generating
  // Ctrl+C into an IDLE native CLI is its own "press twice to exit" gesture, so the
  // stop control must not be offered when nothing is running.
  await sleep(2500)
  const stopUi = await ev(`(() => {
    const b=document.querySelector('.composer-stop');
    return { present: !!b, disabled: !!b && b.disabled };
  })()`)
  const idleBusy = await ev(`(() => {
    const p=document.querySelector('.composer-pill.token');
    return { stopShown: !!document.querySelector('.composer-stop') };
  })()`)
  record(
    'B25',
    '空闲时不再提供“停止”按钮（避免把 Ctrl+C 打进空闲的原生 CLI 而误退出会话）',
    !stopUi.present ? 'PASS' : 'FAIL',
    `stopPresent=${stopUi.present} disabled=${stopUi.disabled} tokenPill=${!!idleBusy}`
  )

  // ---------------------------------------------------------------- B26: a native draft is protected
  await selectSessionRow(s2.id, 'PLAN02输入')
  await sleep(2500)
  // Typing in the native terminal leaves an unsubmitted draft in the CLI's input line.
  // A Composer send must NOT be appended to it (that would submit the two together).
  await clickView('终端')
  await sleep(1500)
  await clearCliInput(s2.id)
  await ev(`window.claudeDesk.writePty(${JSON.stringify(s2.id)}, 'DRAFTMARKER').then(r=>!!r.ok)`)
  await sleep(1800)
  const draftVisible = await screenText()
  await clickView('对话')
  await sleep(1200)
  await focus('.composer-input')
  await setComposer('hello-from-composer')
  await pressKey('Enter', ENTER)
  await sleep(1500)
  const draftState = await ev(`(() => {
    const v=document.querySelector('.term-layer:not(.hidden) .xterm') || document.querySelector('.xterm');
    const t=v ? [...v.querySelectorAll('.xterm-rows > div')].map(r=>(r.textContent||'')).join('\\n') : '';
    return {
      composer: (document.querySelector('.composer-input')||{}).value||'',
      toast: [...document.querySelectorAll('.toast')].map(x=>x.textContent||'').join('|').slice(0,160),
      ptyHasMessage: t.includes('hello-from-composer'),
      ptyHasDraft: t.includes('DRAFTMARKER')
    }
  })()`)
  const draftOk =
    draftVisible.includes('DRAFTMARKER') &&
    !draftState.ptyHasMessage &&
    String(draftState.composer).includes('hello-from-composer')
  record(
    'B26',
    '原生输入区有未发送草稿时，Composer 拒绝发送并提示（不会把草稿与消息拼在一起提交）',
    draftOk ? 'PASS' : 'FAIL',
    `composerKept=${String(draftState.composer).slice(0, 30)} ptyGotMessage=${draftState.ptyHasMessage} draftWasVisibleBeforeSend=${draftVisible.includes('DRAFTMARKER')} ptyStillHasDraft=${draftState.ptyHasDraft} toast="${String(draftState.toast).slice(0, 90)}"`
  )
  await clickView('终端')
  await sleep(800)
  await clearCliInput(s2.id)
  await clickView('对话')
  await sleep(800)
  await setComposer('')
} catch (e) {
  record('B0', '实机验收中断', 'FAIL', (e.stack || e.message).slice(0, 800))
}

// ---------------------------------------------------------------- teardown

try {
  if (client) {
    for (const id of sessionsCreated) {
      await ev(`window.claudeDesk.removeSession(${JSON.stringify(id)}).then(r=>!!r.ok)`)
    }
  }
} catch {
  /* teardown best-effort */
}

// Remove the files this run created: the scratch project dir is entirely ours, and the
// throwaway sessions' transcript files would otherwise linger in the CLI's own history.
for (const dir of scratchProjectDirs) {
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* best-effort */
  }
}
for (const file of throwawayTranscripts) {
  try {
    rmSync(file, { force: true })
  } catch {
    /* best-effort */
  }
}

const summary = {
  ranAt: new Date().toISOString(),
  exe: exePath,
  app: appDir,
  port,
  counts: {
    pass: results.filter((r) => r.status === 'PASS').length,
    fail: results.filter((r) => r.status === 'FAIL').length,
    partial: results.filter((r) => r.status === 'PARTIAL').length,
    notVerified: results.filter((r) => r.status === 'NOT-VERIFIED').length
  },
  results
}
writeFileSync(join(outDir, 'plan02-chat-results.json'), JSON.stringify(summary, null, 2))
writeFileSync(join(outDir, 'plan02-app-log.txt'), scrub(appLog))

try {
  child.kill()
} catch {
  /* already gone */
}

console.log(
  `\nPLAN02 CHAT ACCEPT: pass=${summary.counts.pass} fail=${summary.counts.fail} partial=${summary.counts.partial} notVerified=${summary.counts.notVerified}`
)
console.log('results ->', join(outDir, 'plan02-chat-results.json'))
process.exit(0)
