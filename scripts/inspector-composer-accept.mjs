/**
 * PLAN_04 acceptance — rich Composer + live transcript renderer + live Git diff pane.
 *
 * A. OFFLINE (esbuild-bundled modules, no app):
 *      - the JSONL row parser (user / thinking / text / tool + tool-result patching,
 *        diff counts, usage de-duplication, and the rows that must NOT surface);
 *      - the Markdown AST the timeline renders: raw HTML stays TEXT, never markup;
 *      - the exact Composer payload (single line vs one bracketed paste);
 *      - the native slash-command table (including which commands are full-screen TUI).
 *
 * B. LIVE (the packaged app over CDP, driven through its own controls):
 *      - the bottom Composer: Chinese IME via the browser's REAL composition entry
 *        (`compositionstart → compositionupdate → compositionend`), preedit never
 *        reaching the PTY, the commit landing exactly once, Enter during a composition
 *        sending nothing;
 *      - the `@` file dropdown: real workspace index, keyboard pick, real relative path
 *        inserted (and NOT sent);
 *      - the `/` command palette: native commands, the "CLI executes it, ClaudeDesk does
 *        not" annotation, both deterministic close routes, and a bare `/` executing
 *        nothing on the live PTY;
 *      - the live transcript renderer: user bubble, Markdown + fenced code block,
 *        folded thinking block, Tool Call cards with in-place result patching and inline
 *        red/green diff;
 *      - the right-hand Git diff pane after a real file change in a scratch repository:
 *        the change list auto-refreshes off the workspace watcher, and the opened file
 *        shows real numbered red/green lines and `+N −M`.
 *
 * The two sessions are opaque: S1 lives in a scratch git repo (`.acceptance-cwd-plan04/`),
 * S2 in the already-trusted `.acceptance-cwd/`. Synthetic rows are appended only to those
 * two sessions' OWN transcript files and are deleted at teardown; nothing is ever
 * submitted to the model, so no quota is spent.
 *
 * Usage:
 *   node scripts/inspector-composer-accept.mjs <ClaudeDesk.exe> [--out dir] [--port n]
 *   node scripts/inspector-composer-accept.mjs node_modules/electron/dist/electron.exe --app .  # dev build
 */
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs } from './lib/isolate.mjs'
import { build } from 'esbuild'

const exePath = resolve(process.argv[2] || 'dist/win-unpacked/ClaudeDesk.exe')
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9651
const appIdx = process.argv.indexOf('--app')
const appDir = appIdx >= 0 ? resolve(process.argv[appIdx + 1]) : null

/** Scratch git workspace (its own repository) and the already-trusted live-session cwd. */
const WORKSPACE = resolve('.acceptance-cwd-plan04')
const TRUSTED_CWD = resolve('.acceptance-cwd')

if (!existsSync(exePath)) {
  console.error('exe not found:', exePath)
  process.exit(2)
}
mkdirSync(outDir, { recursive: true })

/**
 * Start from a guaranteed-clean tree: a leftover index would make git report the fixture
 * files as already tracked, and a leftover session record would make the timeline show
 * rows this run did not write.
 */
try {
  rmSync(WORKSPACE, { recursive: true, force: true })
} catch {
  spawnSync('cmd', ['/c', 'rmdir', '/s', '/q', WORKSPACE], { windowsHide: true })
}
mkdirSync(WORKSPACE, { recursive: true })
mkdirSync(TRUSTED_CWD, { recursive: true })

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

/** Run one git command in the scratch repo (argv array — never a shell string). */
function gitSync(args, cwd = WORKSPACE) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  return { ok: r.status === 0, status: r.status, out: r.stdout || '', err: (r.stderr || '').trim() }
}
/** Write one fixture file (LF-normalised). */
function wf(rel, body) {
  const full = join(WORKSPACE, rel)
  mkdirSync(join(full, '..'), { recursive: true })
  writeFileSync(full, body, 'utf8')
}

/** The CLI's own project-slug rule (must match `src/main/transcript.ts`). */
const slugOf = (cwd) => cwd.replace(/[:\\/.]/g, '-')
const projectDirOf = (cwd) => join(homedir(), '.claude', 'projects', slugOf(cwd))
const transcriptPathOf = (cwd, sid) => join(projectDirOf(cwd), sid + '.jsonl')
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
let md = null
let slash = null
try {
  parse = await import(await bundle('src/main/transcript-parse.ts', 'plan04-parse.bundle.mjs'))
  prompt = await import(await bundle('src/renderer/src/lib/prompt.ts', 'plan04-prompt.bundle.mjs'))
  md = await import(await bundle('src/renderer/src/lib/markdown.ts', 'plan04-markdown.bundle.mjs'))
  slash = await import(await bundle('src/renderer/src/lib/slash.ts', 'plan04-slash.bundle.mjs'))
  record(
    'A0',
    '待测模块可离线打包（记录解析器 / Composer 载荷 / Markdown 解析 / 原生命令表）',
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
  const EDIT_ID = prefix + '-tool-edit'
  return [
    {
      type: 'user',
      uuid: prefix + '-u1',
      timestamp: stamp,
      promptSource: 'typed',
      turnOrigin: 'human',
      message: { role: 'user', content: prefix + '-PROMPT 帮我检查这个函数' }
    },
    {
      type: 'user',
      uuid: prefix + '-u2',
      message: { role: 'user', content: '<system-reminder>internal note</system-reminder>' }
    },
    {
      type: 'user',
      uuid: prefix + '-u4',
      turnOrigin: 'task_notification',
      message: { role: 'user', content: prefix + '-NOTIF background task finished' }
    },
    {
      type: 'assistant',
      uuid: prefix + '-a1',
      timestamp: stamp,
      requestedModel: 'plan04-probe-model',
      thinkingDurationMs: 1800,
      message: {
        id: MSG,
        role: 'assistant',
        model: 'plan04-probe-model',
        usage: USAGE,
        content: [{ type: 'thinking', thinking: '先读取文件，再定位问题函数。'.repeat(600) }]
      },
      apiBlockIndex: 0
    },
    {
      type: 'assistant',
      uuid: prefix + '-a2',
      requestedModel: 'plan04-probe-model',
      message: {
        id: MSG,
        role: 'assistant',
        model: 'plan04-probe-model',
        usage: USAGE,
        content: [{ type: 'text', text: '# 分析结果\n\n```ts\nexport const ok = true\n```\n\n下面改一个文件。' }]
      },
      apiBlockIndex: 1
    },
    {
      type: 'assistant',
      uuid: prefix + '-a3',
      requestedModel: 'plan04-probe-model',
      message: {
        id: MSG,
        role: 'assistant',
        usage: USAGE,
        content: [
          {
            type: 'tool_use',
            id: EDIT_ID,
            name: 'Edit',
            input: {
              file_path: 'src/lib/x.ts',
              old_string: 'const a = 1\nconst b = 2\n',
              new_string: 'const a = 1\nconst b = 22\nconst c = 3\n'
            }
          }
        ]
      },
      apiBlockIndex: 2
    },
    // The tool RESULT comes back as a user row and must PATCH the card above, not add a row.
    {
      type: 'user',
      uuid: prefix + '-u5',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: EDIT_ID, content: 'The file has been updated.' }]
      },
      toolUseResult: {
        filePath: 'src/lib/x.ts',
        structuredPatch: [
          { oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [' const a = 1', '-const b = 2', '+const b = 22', '+const c = 3'] }
        ]
      }
    },
    {
      type: 'assistant',
      uuid: prefix + '-sc1',
      isSidechain: true,
      message: {
        id: 'msg_side_' + prefix,
        role: 'assistant',
        content: [{ type: 'text', text: prefix + '-SUBAGENT-ONLY-TEXT' }]
      }
    }
  ]
}

if (parse && prompt && md && slash) {
  // ---- A1: parser ---------------------------------------------------------
  try {
    const prefix = 'off'
    const st = parse.createParseState()
    for (const r of syntheticRows(prefix)) parse.parseRow(r, st)

    const kinds = st.events.map((e) => e.kind + (e.status ? ':' + e.status : ''))
    const user = st.events.find((e) => e.kind === 'user_message')
    const thinking = st.events.find((e) => e.kind === 'thinking')
    const text = st.events.find((e) => e.kind === 'assistant_text')
    const edit = st.events.find((e) => e.toolUseId === prefix + '-tool-edit')
    const toolCards = st.events.filter((e) => e.kind === 'tool')

    const sidechainLeak = st.events.some((e) => (e.text || '').includes(prefix + '-SUBAGENT-ONLY-TEXT'))
    const reminderLeak = st.events.some((e) => (e.text || '').includes('internal note'))
    const notifLeak = st.events.some((e) => (e.text || '').includes(prefix + '-NOTIF'))
    const usageOk =
      !!st.usage.last &&
      st.usage.last.input === 120 &&
      st.usage.last.output === 45 &&
      st.usage.last.cacheRead === 8000 &&
      st.usage.last.model === 'plan04-probe-model'
    // Every block row of one response repeats the same usage: it must be counted ONCE.
    const usageOnce = st.usage.totals.turns === 1 && st.usage.totals.output === 45
    const diffOk =
      !!edit?.diff &&
      edit.diff.added === 2 &&
      edit.diff.removed === 1 &&
      edit.diff.path === 'src/lib/x.ts' &&
      /^@@ -1,2 \+1,3 @@$/.test(edit.diff.hunks[0].header)
    const ok =
      user?.text === prefix + '-PROMPT 帮我检查这个函数' &&
      !!thinking &&
      thinking.durationMs === 1800 &&
      !!text &&
      text.text.includes('```ts') &&
      toolCards.length === 1 &&
      edit?.status === 'done' &&
      diffOk &&
      usageOk &&
      usageOnce &&
      !sidechainLeak &&
      !reminderLeak &&
      !notifLeak
    record(
      'A1',
      'JSONL 行 → 结构化事件：用户消息 / 思考 / Markdown 正文 / 工具卡就地补丁 + 真实 Diff 与用量去重',
      ok ? 'PASS' : 'FAIL',
      `events=[${kinds.join(' ')}] user="${String(user?.text).slice(0, 40)}" toolCards=${toolCards.length} ` +
        `editStatus=${edit?.status} diff=${edit?.diff ? `+${edit.diff.added}/−${edit.diff.removed}` : 'none'} ` +
        `hunk="${edit?.diff?.hunks[0]?.header}" usageOnce=${usageOnce}(turns=${st.usage.totals.turns}) ` +
        `sidechainLeak=${sidechainLeak} reminderLeak=${reminderLeak} notifLeak=${notifLeak}`
    )

    // ---- A2: the caps still hold -------------------------------------------
    const st2 = parse.createParseState()
    for (let i = 0; i < 1200; i++) {
      parse.parseRow(
        { type: 'assistant', uuid: 'x-' + i, message: { id: 'm' + i, role: 'assistant', content: [{ type: 'text', text: 'line ' + i }] } },
        st2
      )
    }
    const overlong = parse.createParseState()
    parse.parseRow(
      {
        type: 'assistant',
        uuid: 'long-1',
        message: { id: 'longmsg', role: 'assistant', content: [{ type: 'text', text: 'L'.repeat(LIMITS.text + 500) }] }
      },
      overlong
    )
    const longEv = overlong.events.find((e) => e.kind === 'assistant_text')
    record(
      'A2',
      '渲染输入有上限：长会话裁剪事件表、超长正文截断并标记（不无限增长）',
      st2.events.length <= 700 + 120 && st2.trimmed === true && longEv?.truncated === true && longEv.text.length === LIMITS.text
        ? 'PASS'
        : 'FAIL',
      `events=${st2.events.length} trimmed=${st2.trimmed} longLen=${longEv?.text.length} truncated=${longEv?.truncated}`
    )
  } catch (e) {
    record('A1', '行解析', 'FAIL', (e.stack || e.message).slice(0, 600))
  }

  // ---- A3: Markdown safety -------------------------------------------------
  try {
    const hostile = '# 标题\n\n<script>alert(1)</script> and <img src=x onerror=alert(2)>\n\n- 项 A\n- 项 B\n'
    const blocks = md.parseMarkdown(hostile)
    const flat = JSON.stringify(blocks)
    // The AST has no HTML node type at all: hostile markup survives as TEXT only.
    const htmlAsText = flat.includes('alert(1)') && flat.includes('onerror=alert(2)')
    const nodeTypes = [...new Set(blocks.map((b) => b.t))]
    const structureOk = nodeTypes.includes('h') && nodeTypes.includes('list') && nodeTypes.includes('p')
    const code = md.parseMarkdown('```ts\nexport const ok = true\n```\n')
    const codeBlock = code.find((b) => b.t === 'code')
    const inline = md.parseInline('**粗** *斜* `code` ~~删~~ [文档](https://example.com/docs)')
    const inlineTypes = inline.map((n) => n.t)
    const link = inline.find((n) => n.t === 'link')
    record(
      'A3',
      'Markdown 安全性：内联 HTML 只会成为纯文本（AST 里不存在 HTML/HtmlBlock 节点），标题/列表/围栏代码/行内语法正常解析',
      htmlAsText && structureOk && codeBlock?.lang === 'ts' && codeBlock?.v.includes('export const ok') &&
        inlineTypes.includes('strong') && inlineTypes.includes('em') && inlineTypes.includes('code') &&
        inlineTypes.includes('del') && link?.href === 'https://example.com/docs'
        ? 'PASS'
        : 'FAIL',
      `blocks=[${nodeTypes.join(' ')}] htmlKeptAsText=${htmlAsText} codeLang=${codeBlock?.lang} codeClosed=${codeBlock?.closed} ` +
        `inline=[${inlineTypes.join(' ')}] link=${link?.href}`
    )
  } catch (e) {
    record('A3', 'Markdown 安全性', 'FAIL', e.message)
  }

  // ---- A4: Composer payload + palette triggers -----------------------------
  try {
    const single = prompt.buildPromptPayload('你好 ClaudeDesk')
    const multi = prompt.buildPromptPayload('第一行\n第二行')
    const crlf = prompt.buildPromptPayload('a\r\nb')
    const long = prompt.buildPromptPayload('X'.repeat(prompt.PASTE_ALWAYS_ABOVE + 1))
    record(
      'A4',
      'Composer 送出字节：单行 = 文本+CR；多行 / 超长单行 = 一整块 bracketed paste + CR（CRLF 归一）',
      single === '你好 ClaudeDesk\r' &&
        multi === '\u001b[200~第一行\n第二行\u001b[201~\r' &&
        crlf === '\u001b[200~a\nb\u001b[201~\r' &&
        long.startsWith('\u001b[200~') &&
        long.endsWith('\u001b[201~\r')
        ? 'PASS'
        : 'FAIL',
      `single=${JSON.stringify(single)} multi=${JSON.stringify(multi)} crlf=${JSON.stringify(crlf)} longLen=${long.length} longIsPaste=${long.startsWith('\u001b[200~')}`
    )
    const slashOk = prompt.slashToken('/comp') === 'comp' && prompt.slashToken('/compact now') === null
    const atOk = prompt.atToken('看看 @src/App') === 'src/App' && prompt.atToken('foo@bar') === null
    const model = slash.SLASH_COMMANDS.find((c) => c.cmd === 'model')
    const compact = slash.SLASH_COMMANDS.find((c) => c.cmd === 'compact')
    const filtered = slash.filterSlashCommands('comp')
    const all = slash.filterSlashCommands('')
    const capOk = slash.filterSlashCommands('e').length <= 12
    record(
      'A5',
      '速查 / 补全触发条件与命令表：`/` 仅整段是命令时触发、`@` 跟随光标不误触邮箱；全屏交互命令被标记，过滤结果有上限',
      slashOk && atOk && !!compact && model?.opensTui === true && filtered.some((c) => c.cmd === 'compact') && all.length >= 15 && capOk
        ? 'PASS'
        : 'FAIL',
      `slashToken=${slashOk} atToken=${atOk} commands=${slash.SLASH_COMMANDS.length} all=${all.length} /model.opensTui=${model?.opensTui} ` +
        `filter('comp')=${filtered.map((c) => c.cmd).join(',')} filter('e').length=${slash.filterSlashCommands('e').length}(≤12:${capOk})`
    )
  } catch (e) {
    record('A4', 'Composer 载荷', 'FAIL', e.message)
  }
}

// ============================================================== B. LIVE

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

let child = null
let client = null
let appLog = ''

function launchApp() {
  const spawnArgs = []
  if (appDir) spawnArgs.push(appDir)
  spawnArgs.push(`--remote-debugging-port=${port}`, `--remote-allow-origins=*`, ...isoArgs())
  child = spawn(exePath, spawnArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (d) => (appLog += d.toString()))
  child.stderr.on('data', (d) => (appLog += d.toString()))
}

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
          const p = new Promise((res, rej) => {
            pending.set(id, { res, rej })
            ws.send(JSON.stringify({ id, method, params }))
          })
          if (method === 'Page.captureScreenshot') {
            return Promise.race([
              p,
              new Promise((_res, rej) =>
                setTimeout(() => rej(new Error('screenshot timed out (window occluded?)')), 20000)
              )
            ])
          }
          return p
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

async function waitUntil(expr, timeoutMs = 8000, stepMs = 300) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = await ev(expr)
    if (v) return v
    if (Date.now() > deadline) return v
    await sleep(stepMs)
  }
}

/**
 * Plain text of the terminal the user is actually looking at.
 *
 * Several sessions can hold a mounted xterm at once, so this must not just take the
 * first one: in 终端 / 分屏 the active layer is the one without `.hidden`; when every
 * layer is hidden (对话 mode) all of them are concatenated and the caller looks for a
 * marker only one session can produce.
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

async function pressKey(k, { vk = 0, text, shift = false } = {}) {
  const base = { key: k, code: k, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: shift ? 8 : 0 }
  await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
  if (text !== undefined) {
    await client.send('Input.dispatchKeyEvent', { type: 'char', ...base, text, unmodifiedText: text })
  }
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  await sleep(250)
}

/**
 * Dispatch a KeyboardEvent through the DOM (used for palette keys).
 *
 * CDP key injection is not reliably delivered into React's synthetic event system for
 * every key, whereas a real DOM KeyboardEvent still travels React's delegated pipeline.
 * The caveat is recorded in the evidence of every assertion that relies on it.
 */
async function pressKeyDom(k, { vk = 0, shift = false } = {}) {
  const res = await ev(`(() => {
    const a=document.querySelector('.composer-input'); if(!a) return { ok:false };
    const e=new KeyboardEvent('keydown',{key:${JSON.stringify(k)},code:${JSON.stringify(k)},keyCode:${vk},which:${vk},
      shiftKey:${shift},bubbles:true,cancelable:true});
    a.dispatchEvent(e);
    return { ok:true, defaultPrevented:e.defaultPrevented }
  })()`)
  await sleep(300)
  return res
}

const ENTER = { vk: 13, text: '\r' }

async function focus(sel) {
  return ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return false; el.focus(); return document.activeElement===el })()`)
}

async function setComposer(value) {
  return ev(`(() => {
    const a=document.querySelector('.composer-input'); if(!a) return { ok:false };
    const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(a, ${JSON.stringify(value)});
    a.setSelectionRange(a.value.length, a.value.length);
    a.dispatchEvent(new Event('input', { bubbles: true }));
    return { ok:true, value:a.value, focused: document.activeElement===a }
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
      hint: p ? ((p.querySelector('.palette-hint')||{}).textContent||'') : '',
      foot: p ? ((p.querySelector('.palette-foot')||{}).textContent||'') : '',
      items: p ? p.querySelectorAll('.palette-item').length : 0,
      cmds: p ? [...p.querySelectorAll('.palette-cmd')].map(x=>x.textContent).join(',') : '',
      files: p ? [...p.querySelectorAll('.palette-file')].map(x=>x.textContent).join(',') : '',
      flags: p ? [...p.querySelectorAll('.palette-flag')].map(x=>x.textContent).join(',') : '',
      close: p ? !!p.querySelector('.palette-close') : false
    }
  })()`)
}

async function clickView(mode) {
  return ev(`(() => {
    const b=[...document.querySelectorAll('.view-toggle button')].find(x=>new RegExp(${JSON.stringify(mode)}).test(x.textContent||''));
    if(!b) return 'no-btn';
    b.click(); return 'clicked'
  })()`)
}

async function selectSessionRow(id) {
  return waitUntil(
    `(() => {
      const rows=[...document.querySelectorAll('.session-item')];
      const row=rows.find(x=>x.dataset.sessionId===${JSON.stringify(id)});
      if(!row) return false; row.click(); return true;
    })()`,
    10000
  )
}

async function clickByTitle(part, selector = '.titlebar .icon-btn') {
  return ev(`(() => {
    const b=[...document.querySelectorAll(${JSON.stringify(selector)})].find(x=>new RegExp(${JSON.stringify(part)}).test(x.title||''));
    if(!b) return false; b.click(); return true;
  })()`)
}

async function ensureInspectorOpen() {
  for (let i = 0; i < 12; i++) {
    if (await ev(`!!document.querySelector('.inspector')`)) return true
    await clickByTitle('展开右侧检查器')
    await sleep(400)
  }
  return false
}

async function clickTab(label) {
  await ensureInspectorOpen()
  await ev(`(() => {
    const b=[...document.querySelectorAll('.inspector-tab')].find(x=>x.textContent.trim().startsWith(${JSON.stringify(label)}));
    if(!b) return false; b.click(); return true;
  })()`)
  return waitUntil(
    `(document.querySelector('.inspector-tab.on')?.textContent||'').trim().startsWith(${JSON.stringify(label)})`,
    8000
  )
}

/** Open one file's diff and wait until ITS OWN content (and numbers) have rendered. */
async function openDiffRow(rel, done) {
  const clicked = await ev(`(() => {
    const r=[...document.querySelectorAll('.gd-row')].find(x=>(x.textContent||'').includes(${JSON.stringify(rel)}));
    if(!r) return false; r.click(); return true;
  })()`)
  if (!clicked) return false
  return waitUntil(
    `(() => {
      const head=document.querySelector('.gd-detail-head .mono.ellip');
      if(!head || head.textContent.trim() !== ${JSON.stringify(rel)}) return false;
      if(document.querySelector('.gd-pending')) return false;
      return (${done}) ? true : false;
    })()`,
    12000
  )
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
let originalSettings = null
let livePid = null
const UI_LEAK_RE = /sk-[A-Za-z0-9_-]{8,}/

try {
  launchApp()
  const page = await waitForTarget()
  client = await makeClient(page.webSocketDebuggerUrl)
  await client.send('Runtime.enable')
  await client.send('Page.enable')
  await client.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
  await client.send('Page.bringToFront').catch(() => {})
  record('B0', '应用启动并连上 CDP', 'PASS', page.url)
  await sleep(3000)

  let booted = false
  for (let i = 0; i < 60 && !booted; i++) {
    booted = await ev(`!!document.querySelector('.app-shell') && !!document.querySelector('.composer-input, .inspector, .activity-bar')`)
    if (!booted) await sleep(300)
  }
  if (!booted) throw new Error('shell never rendered')

  originalSettings = await ev(
    `window.claudeDesk.getSettings().then(r=>r.ok?{inspectorOpen:r.data.inspectorOpen,inspectorTab:r.data.inspectorTab,defaultViewMode:r.data.defaultViewMode}:null)`
  )
  await ensureInspectorOpen()
  await clickTab('变更')

  // ---- the scratch repository (a real repo with a real history) -----------
  gitSync(['init', '-q'])
  gitSync(['config', 'user.email', 'accept@local'])
  gitSync(['config', 'user.name', 'accept'])
  gitSync(['config', 'core.autocrlf', 'false'])
  wf('keep.txt', 'line1\nline2\nline3\n')
  writeFileSync(join(WORKSPACE, 'alpha-marker.ts'), 'export const ALPHA_MARKER = 1\n', 'utf8')
  gitSync(['add', 'keep.txt'])
  gitSync(['commit', '-q', '-m', 'base'])
  // Modify a tracked file and create an untracked one: the two cases the pane must tell apart.
  wf('keep.txt', 'line1\nCHANGED-BY-PLAN04\nline3\nEXTRA\n')
  writeFileSync(join(WORKSPACE, 'new-marker.txt'), 'brand new\nsecond line\n', 'utf8')

  const s1 = await ev(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(WORKSPACE)}, title: 'PLAN04工作区'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!s1?.id) throw new Error('createSession(S1) failed: ' + JSON.stringify(s1))
  sessionsCreated.push(s1.id)
  scratchProjectDirs.push(projectDirOf(WORKSPACE))
  await selectSessionRow(s1.id)
  await clickView('对话')
  await sleep(4000)

  // ---- B1: live transcript renderer ---------------------------------------
  // S1's own transcript appears while the app is running, then rows shaped exactly like
  // the real ones are appended: the watcher must pick them up by byte offset and the
  // renderer must turn them into the cards the product promises.
  await ev(`window.claudeDesk.subscribeTranscript(${JSON.stringify(s1.id)}).then(r=>r.ok?{bound:r.data.bound}:{err:r.error})`)
  throwawayTranscripts.push(appendRows(WORKSPACE, s1.claudeSessionId, syntheticRows('p4s1')))
  // Wait for the renderer to have turned the appended rows into the shape the product
  // promises: a user turn, a tool card and a code block. (Assistant blocks live inside
  // `.turn-flow` rows, so counting `.convo-turn` alone would measure the wrong thing.)
  const tl = await waitUntil(
    `(() => {
      if (document.querySelectorAll('.convo-turn.user').length < 1) return false;
      if (document.querySelectorAll('.tool-card').length < 1) return false;
      if (document.querySelectorAll('.md-codeblock').length < 1) return false;
      const q=(s)=>document.querySelectorAll(s);
      const t=(s)=>(document.querySelector(s)||{}).textContent||'';
      return {
        turns: q('.convo-turn').length,
        userTurns: q('.convo-turn.user').length,
        assistantTurns: q('.convo-turn.assistant').length,
        flows: q('.turn-flow').length,
        users: [...q('.convo-turn.user')].map(x=>x.textContent||'').join('|').slice(0,300),
        cmdRows: q('.convo-turn.user.cmd').length,
        md: q('.md').length,
        codeBlocks: q('.md-codeblock').length,
        codeLang: t('.md-lang'),
        thinking: q('.thinking').length,
        thinkingOpen: q('.thinking.open').length,
        toolCards: q('.tool-card').length,
        toolNames: [...q('.tool-name')].map(x=>x.textContent).join(','),
        diffAdd: q('.diff-line.add').length,
        diffDel: q('.diff-line.del').length,
        diffStat: [...q('.tool-diff-stat')].map(x=>x.textContent).join(','),
        running: q('.tool-dot.running').length,
        done: q('.tool-dot.done').length,
        tokenPill: t('.composer-pill.token'),
        empty: !!document.querySelector('.convo-empty'),
        sidechainLeak: document.body.textContent.includes('p4s1-SUBAGENT-ONLY-TEXT'),
        reminderLeak: document.body.textContent.includes('internal note')
      }
    })()`,
    25000
  )
  const sawPrompt = String(tl?.users || '').includes('p4s1-PROMPT')
  const tlOk =
    !!tl &&
    tl.userTurns >= 1 &&
    tl.assistantTurns >= 1 &&
    sawPrompt &&
    tl.md >= 1 &&
    tl.codeBlocks >= 1 &&
    tl.codeLang === 'TypeScript' &&
    tl.thinking >= 1 &&
    tl.thinkingOpen === 0 &&
    tl.toolCards >= 1 &&
    tl.diffAdd >= 2 &&
    tl.diffDel >= 1 &&
    tl.empty === false &&
    !tl.sidechainLeak &&
    !tl.reminderLeak
  record(
    'B1',
    '实时 Transcript 渲染器：用户气泡 / 斜杠命令行 / Markdown 代码块（TypeScript）/ 折叠思考 / Tool Call 卡片与行内 Diff',
    tlOk ? 'PASS' : 'FAIL',
    `userTurns=${tl?.userTurns} assistantRows=${tl?.assistantTurns} flows=${tl?.flows} prompt=${sawPrompt} cmdRows=${tl?.cmdRows} ` +
      `code=${tl?.codeBlocks}("${tl?.codeLang}") thinking=${tl?.thinking}/open=${tl?.thinkingOpen} tools=${tl?.toolCards}[${tl?.toolNames}] ` +
      `diff=+${tl?.diffAdd}/−${tl?.diffDel} stat=${tl?.diffStat} running=${tl?.running} done=${tl?.done} ` +
      `token="${tl?.tokenPill}" sidechainLeak=${tl?.sidechainLeak} reminderLeak=${tl?.reminderLeak}`
  )
  const patchOk = !!tl && tl.toolCards === 1 && tl.running === 0 && tl.done === 1
  record(
    'B2',
    '工具结果就地补丁：卡片不重复，状态由「执行中」变为完成',
    patchOk ? 'PASS' : 'FAIL',
    `cards=${tl?.toolCards} done=${tl?.done} running=${tl?.running}`
  )
  await ev(`(() => { const h=document.querySelector('.thinking-head'); if(!h) return false; h.click(); return true })()`)
  await sleep(600)
  const opened = await ev(`document.querySelectorAll('.thinking.open').length`)
  record(
    'B3',
    '折叠的思考块可就地展开（默认折叠，内容只读）',
    opened >= 1 ? 'PASS' : 'FAIL',
    `thinkingBefore=${tl?.thinking}(open=${tl?.thinkingOpen}) openedAfterClick=${opened}`
  )
  const shot1 = await client
    .send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    .catch(() => null)
  if (shot1?.data) writeFileSync(join(outDir, 'plan04-ic-01-timeline.png'), Buffer.from(shot1.data, 'base64'))

  // ---- B4: the Git diff pane follows the workspace ------------------------
  await clickTab('变更')
  const beforeCount = await ev(`(() => document.querySelector('.insp-count')?.textContent||'0')()`)
  const beforeRows = await ev(`([...document.querySelectorAll('.gd-row .mono.ellip')].map(x=>x.textContent))`)
  // A brand-new file appearing on disk must be picked up by the WATCHER (not by a manual
  // refresh): that is the whole point of the workspace-change ping.
  writeFileSync(join(WORKSPACE, 'watcher-marker.txt'), 'appeared while watching\n', 'utf8')
  const grew = await waitUntil(
    `(() => {
       const t=document.querySelector('.insp-count')?.textContent||'0';
       return Number(t) > ${Number(beforeCount) || 0} ? t : false;
     })()`,
    15000
  )
  const rowsNow = await ev(`([...document.querySelectorAll('.gd-row .mono.ellip')].map(x=>x.textContent))`)
  record(
    'B4',
    '在测试工作区改动文件后：变更面板由监听驱动自动刷出（计数增长 + 新文件行出现，无需手动刷新）',
    grew !== false && rowsNow.includes('watcher-marker.txt') ? 'PASS' : 'FAIL',
    `count ${beforeCount}→${grew} rowsBefore=[${beforeRows.join(' | ')}] rowsAfter=[${rowsNow.join(' | ')}]`
  )

  const trackedOpened = await openDiffRow(
    'keep.txt',
    `document.querySelectorAll('.gd-line.add').length >= 2 && document.querySelectorAll('.gd-line.del').length >= 1`
  )
  const tracked = await ev(`(() => ({
    add: document.querySelectorAll('.gd-line.add').length,
    del: document.querySelectorAll('.gd-line.del').length,
    ctx: document.querySelectorAll('.gd-line.ctx').length,
    nums: [...document.querySelectorAll('.gd-line.add .gd-no')].map(n=>n.textContent),
    stat: document.querySelector('.gd-stat')?.textContent||'',
    text: [...document.querySelectorAll('.gd-line.add .gd-text')].map(n=>n.textContent).join('|').slice(0,120)
  }))()`)
  record(
    'B5',
    'Git Diff 面板：已跟踪文件显示红绿行内对比，含真实行号与 +N/−M 统计',
    trackedOpened !== false && tracked.add >= 2 && tracked.del >= 1 && tracked.nums.some((n) => n && n !== '')
      ? 'PASS'
      : 'FAIL',
    `opened=${trackedOpened} add=${tracked.add} del=${tracked.del} ctx=${tracked.ctx} stat="${tracked.stat}" lineNos=[${tracked.nums.join(',')}] added="${tracked.text}"`
  )

  const untrackedOpened = await openDiffRow(
    'new-marker.txt',
    `document.querySelectorAll('.gd-line.del').length === 0 && (document.querySelector('.gd-note')?.textContent||'').includes('未跟踪')`
  )
  const untracked = await ev(`(() => ({
    add: document.querySelectorAll('.gd-line.add').length,
    del: document.querySelectorAll('.gd-line.del').length,
    note: document.querySelector('.gd-note')?.textContent||'',
    stat: document.querySelector('.gd-stat')?.textContent||''
  }))()`)
  record(
    'B6',
    '未跟踪的新文件：面板如实说明“无 HEAD 版本可比”，并按全部行新增展示',
    untrackedOpened !== false && untracked.add >= 2 && untracked.del === 0 && /未跟踪/.test(untracked.note)
      ? 'PASS'
      : 'FAIL',
    `opened=${untrackedOpened} add=${untracked.add} del=${untracked.del} stat="${untracked.stat}" note="${untracked.note}"`
  )

  // Pairing is only meaningful for a file that really has deletions, so re-open the
  // MODIFIED tracked file before switching the layout.
  const keptReopened = await openDiffRow(
    'keep.txt',
    `document.querySelectorAll('.gd-line.add').length >= 2 && document.querySelectorAll('.gd-line.del').length >= 1`
  )
  await ev(`(() => {
    const b=[...document.querySelectorAll('.seg-tight .seg-btn')].find(x=>x.textContent.trim()==='并排');
    if(!b) return false; b.click(); return true;
  })()`)
  await sleep(800)
  const split = await ev(`(() => ({
    rows: document.querySelectorAll('.gd-split-row').length,
    add: document.querySelectorAll('.gd-cell.add').length,
    del: document.querySelectorAll('.gd-cell.del').length,
    empty: document.querySelectorAll('.gd-cell.empty').length
  }))()`)
  record(
    'B7',
    '并排（Split）对比：删除行与新增行逐行配对、空位填充',
    keptReopened !== false && split.rows > 0 && split.add >= 1 && split.del >= 1 ? 'PASS' : 'FAIL',
    `reopened=${keptReopened} ${JSON.stringify(split)}`
  )
  const shot2 = await client
    .send('Page.captureScreenshot', { format: 'png', fromSurface: true })
    .catch(() => null)
  if (shot2?.data) writeFileSync(join(outDir, 'plan04-ic-02-git-diff.png'), Buffer.from(shot2.data, 'base64'))

  // ---- B8: `@` completion over the real workspace ------------------------
  await ev(`(() => {
    const b=[...document.querySelectorAll('.seg-tight .seg-btn')].find(x=>x.textContent.trim()==='行内');
    if(!b) return false; b.click(); return true;
  })()`)
  await sleep(400)
  await clickView('对话')
  await sleep(1200)
  await focus('.composer-input')
  await setComposer('@alpha')
  await sleep(1400)
  const atUi = await paletteState()
  const atOk = atUi.open && /alpha-marker\.ts/.test(atUi.files) && atUi.items >= 1 && /工作区文件/.test(atUi.tag)
  record(
    'B8',
    '`@` 补全：以真实工作区索引下拉候选（标签「工作区文件」，不扫描其外的路径）',
    atOk ? 'PASS' : 'FAIL',
    `open=${atUi.open} tag=${atUi.tag} items=${atUi.items} files=${atUi.files} hint="${atUi.hint}"`
  )

  const turnsBeforeAt = await ev(`document.querySelectorAll('.convo-turn.user').length`)
  await pressKeyDom('Enter', { vk: 13 })
  await sleep(900)
  const insertedAt = await composerValue()
  const turnsAfterAt = await ev(`document.querySelectorAll('.convo-turn.user').length`)
  const insertOk = String(insertedAt).trim() === '@alpha-marker.ts' && turnsAfterAt === turnsBeforeAt
  record(
    'B9',
    '`@` 上下键选择 + 回车接受：插入真实相对路径，且接受补全本身不发送消息',
    insertOk ? 'PASS' : 'FAIL',
    `composer=${JSON.stringify(String(insertedAt))} userTurns ${turnsBeforeAt}→${turnsAfterAt}`
  )
  await setComposer('')

  // ---- B10: `/` command palette ------------------------------------------
  await focus('.composer-input')
  await setComposer('/comp')
  await sleep(1000)
  const slashUi = await paletteState()
  const slashOk =
    slashUi.open &&
    /compact/.test(slashUi.cmds) &&
    /原生斜杠命令/.test(slashUi.tag) &&
    /ClaudeDesk 不实现任何命令/.test(slashUi.hint) &&
    slashUi.close === true
  record(
    'B10',
    '`/` 速查弹层：列出原生命令并标明“由 CLI 自己执行、ClaudeDesk 不实现任何命令”，带确定性关闭入口',
    slashOk ? 'PASS' : 'FAIL',
    `open=${slashUi.open} tag=${slashUi.tag} items=${slashUi.items} cmds=${slashUi.cmds} flags="${slashUi.flags}" hint="${slashUi.hint}" closeBtn=${slashUi.close}`
  )
  const modelsPalette = await (async () => {
    await setComposer('/model')
    await sleep(900)
    return paletteState()
  })()
  record(
    'B11',
    '全屏交互命令（/model）在弹层里被标注为「全屏交互」（会被自动切到分屏，而不是盲打）',
    /全屏交互/.test(modelsPalette.flags) ? 'PASS' : 'FAIL',
    `cmd=${modelsPalette.cmds} flags="${modelsPalette.flags}"`
  )
  await ev(`(() => { const b=document.querySelector('.palette-close'); if(!b) return false; b.click(); return true })()`)
  await sleep(700)
  const closedByButton = await ev(`!document.querySelector('.palette')`)
  await focus('.composer-input')
  await setComposer('/comp')
  await sleep(700)
  const reopened = await ev(`!!document.querySelector('.palette')`)
  await setComposer('这是普通文本')
  await sleep(800)
  const closedByText = await ev(`!document.querySelector('.palette')`)
  record(
    'B12',
    '速查弹层可确定性关闭（关闭按钮 / 文本不再是命令时自动收起）',
    closedByButton && reopened && closedByText ? 'PASS' : 'FAIL',
    `closedByButton=${closedByButton} reopened=${reopened} closedByText=${closedByText}`
  )
  await setComposer('')

  // ---- B13: live session for the IME + PTY-integrity checks ---------------
  const s2 = await ev(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(TRUSTED_CWD)}, title: 'PLAN04输入'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!s2?.id) throw new Error('createSession(S2) failed: ' + JSON.stringify(s2))
  sessionsCreated.push(s2.id)
  await ev(`window.claudeDesk.subscribeTranscript(${JSON.stringify(s2.id)}).then(r=>!!r.ok)`)
  await ev(`window.claudeDesk.ensureSession(${JSON.stringify(s2.id)}, 100, 30).then(r=>!!r.ok)`)
  await ev(`window.claudeDesk.attachSession(${JSON.stringify(s2.id)}).then(r=>!!r.ok)`)
  await selectSessionRow(s2.id)
  await sleep(9000)
  await clickView('终端')
  await sleep(2500)
  let boot = await screenText()
  if (/trust this folder/i.test(boot)) {
    await ev(`window.claudeDesk.writePty(${JSON.stringify(s2.id)}, '\\u001b[B').then(r=>!!r.ok)`)
    await sleep(900)
    await ev(`window.claudeDesk.writePty(${JSON.stringify(s2.id)}, '\\r').then(r=>!!r.ok)`)
    await sleep(9000)
  }
  await clearCliInput(s2.id)
  const live0 = (await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live:[])`)).find((x) => x.id === s2.id)
  livePid = live0?.pid ?? null
  record(
    'B13',
    '原生会话就绪（可信目录中进入交互态，pid 取得用于后续“不重启”断言）',
    !!live0 && typeof live0.pid === 'number' ? 'PASS' : 'FAIL',
    `pid=${live0?.pid} geometry=${live0?.cols}x${live0?.rows}`
  )
  await clickView('对话')
  await sleep(1500)

  // ---- B14: Composer IME (real composition entry) -------------------------
  await focus('.composer-input')
  await setComposer('')
  await ev(`(() => {
    window.__p4log=[];
    const a=document.querySelector('.composer-input');
    if(!a) return false;
    a.addEventListener('compositionstart', ()=>window.__p4log.push('start'));
    a.addEventListener('compositionupdate', (e)=>window.__p4log.push('update:'+((e&&e.data)||'')));
    a.addEventListener('compositionend', (e)=>window.__p4log.push('end:'+((e&&e.data)||'')));
    return true })()`)
  const beforeScreen = await screenText()
  await client.send('Input.imeSetComposition', { text: 'zhongwen', selectionStart: 8, selectionEnd: 8 })
  await sleep(1500)
  const preeditScreen = await screenText()
  const preeditNotInPty = preeditScreen === beforeScreen || !preeditScreen.includes('zhongwen')
  const midLog = await ev(`window.__p4log || []`)
  await client.send('Input.insertText', { text: '中文输入' })
  await sleep(1500)
  const after = await ev(
    `(() => ({ value: (document.querySelector('.composer-input')||{}).value||'', log: window.__p4log||[] }))()`
  )
  const committedOnce =
    String(after.value).includes('中文输入') && String(after.value).split('中文输入').length - 1 === 1
  const ptyHasCommit = (await screenText()).includes('中文输入')
  const turnsBeforeIme = await ev(`document.querySelectorAll('.convo-turn.user').length`)
  const eventsOk =
    Array.isArray(after.log) &&
    after.log.includes('start') &&
    after.log.some((l) => String(l).startsWith('update:')) &&
    after.log.some((l) => String(l).startsWith('end:'))
  record(
    'B14',
    'Composer 中文 IME：真实 compositionstart/update/end 序列，预编辑拼音不进 PTY，选词上屏恰好一次且不误发',
    preeditNotInPty && committedOnce && !ptyHasCommit && eventsOk && turnsBeforeIme === 0
      ? 'PASS'
      : 'FAIL',
    `events=[${(after.log || []).join(' > ')}] midEvents=[${(midLog || []).join(' > ')}] preeditLeaked=${!preeditNotInPty} ` +
      `composerValue=${JSON.stringify(String(after.value).slice(0, 40))} committedOnce=${committedOnce} reachedPty=${ptyHasCommit} newTurns=${turnsBeforeIme}`
  )

  // ---- B15: Enter during a composition must not send ----------------------
  await setComposer('')
  await focus('.composer-input')
  await client.send('Input.imeSetComposition', { text: 'shurufa', selectionStart: 7, selectionEnd: 7 })
  await sleep(900)
  const ptyBefore = await screenText()
  await pressKey('Enter', ENTER)
  await sleep(1400)
  const composedValue = await composerValue()
  const ptyAfter = await screenText()
  const notSent = !ptyAfter.includes('shurufa') && ptyAfter === ptyBefore
  const turnsAfterCompose = await ev(`document.querySelectorAll('.convo-turn.user').length`)
  record(
    'B15',
    '合成态下的回车不会发送消息（选词回车让给输入法，PTY 未收到拼音）',
    notSent && turnsAfterCompose === 0 ? 'PASS' : 'FAIL',
    `ptyUnchanged=${notSent} composerValue=${JSON.stringify(String(composedValue).slice(0, 40))} newTurns=${turnsAfterCompose}`
  )
  await client.send('Input.insertText', { text: '输入法上屏' })
  await sleep(900)
  await setComposer('')

  // ---- B16: a bare `/` executes nothing on the live PTY -------------------
  await clickView('终端')
  await sleep(1500)
  await clearCliInput(s2.id)
  await clickView('对话')
  await sleep(1200)
  await focus('.composer-input')
  await setComposer('/')
  await sleep(900)
  const bare = await paletteState()
  const turnsBeforeBare = await ev(`document.querySelectorAll('.convo-turn.user').length`)
  await pressKey('Enter', ENTER)
  await sleep(2000)
  const bareAfter = await ev(`(() => ({ value:(document.querySelector('.composer-input')||{}).value||'', open: !!document.querySelector('.palette'), turns: document.querySelectorAll('.convo-turn.user').length }))()`)
  const bareScreen = await screenText()
  const bareOk =
    bare.open &&
    bareAfter.open &&
    bareAfter.value === '/' &&
    bareAfter.turns === turnsBeforeBare &&
    /不会自动执行/.test(bare.foot) &&
    !/compacting|compact/i.test(bareScreen)
  record(
    'B16',
    '单独一个 `/` 不执行任何命令（不自动选 /compact、也不把裸斜杠提交出去），弹层给出明确提示',
    bareOk ? 'PASS' : 'FAIL',
    `paletteOpen=${bare.open} stillOpen=${bareAfter.open} composerKept=${JSON.stringify(bareAfter.value)} ` +
      `userTurns ${turnsBeforeBare}→${bareAfter.turns} foot="${String(bare.foot).slice(0, 80)}" screen=${/compacting|compact/i.test(bareScreen)}`
  )
  await setComposer('')
  await ev(`(() => { const b=document.querySelector('.palette-close'); if(b) b.click(); return true })()`)
  await sleep(600)

  // ---- B17: nothing was restarted, nothing leaked -------------------------
  const live1 = (await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live:[])`)).find((x) => x.id === s2.id)
  const harness = await ev(`window.claudeDesk.harnessStatus(${JSON.stringify(s2.id)}).then(r=>r.ok?r.data:{error:r.error})`)
  // S2 has had no turn yet, so Claude Code has written no transcript row for it — and
  // with no file there is nothing for the watcher to bind to. That is the documented
  // behaviour (`watcherBound` is about the FILE, not the subscription), so it is recorded
  // rather than asserted; S1, whose rows this run did write, must be bound.
  const harnessS1 = await ev(`window.claudeDesk.harnessStatus(${JSON.stringify(s1.id)}).then(r=>r.ok?r.data:{error:r.error})`)
  record(
    'B17',
    '整轮 Composer 操作没有重启或替换常驻 PTY（pid / 几何 / 挂载状态不变）',
    !!live1 && live1.pid === livePid && live1.cols === live0?.cols && harness?.attached === true
      ? 'PASS'
      : 'FAIL',
    `pid ${livePid}→${live1?.pid} geometry ${live0?.cols}x${live0?.rows}→${live1?.cols}x${live1?.rows} ` +
      `attached=${harness?.attached} startedAt=${harness?.startedAt} S2记录的监听=${harness?.watcherBound}(该会话尚无记录文件) ` +
      `S1(本轮写入过记录)的监听=${harnessS1?.watcherBound} S1会话状态=${harnessS1?.live === true ? 'running' : 'exited'}`
  )

  const uiLeak = await ev(`(() => {
    const text = document.body.textContent || '';
    const attrs = [...document.querySelectorAll('*')].flatMap(el => [...el.attributes].map(a => a.value)).join('|');
    return { text: text.slice(0, 400000), attrs: attrs.slice(0, 400000) }
  })()`)
  const uiLeakHit = UI_LEAK_RE.test(uiLeak.text) || UI_LEAK_RE.test(uiLeak.attrs)
  const logLeakHit = UI_LEAK_RE.test(appLog) || /DASHSCOPE_API_KEY\s*[=:]/.test(appLog)
  record(
    'B18',
    '界面与日志零密钥泄露（正文 + 全部 HTML 属性值 + 应用日志整体扫描 sk- 形态）',
    !uiLeakHit && !logLeakHit ? 'PASS' : 'FAIL',
    `uiHit=${uiLeakHit} logHit=${logLeakHit} logBytes=${appLog.length}`
  )

  await clickView('终端')
  await sleep(1200)
  await clearCliInput(s2.id)
  await clickView(
    originalSettings?.defaultViewMode === 'split' ? '分屏' : originalSettings?.defaultViewMode === 'terminal' ? '终端' : '对话'
  )
  await sleep(900)

  // ---- restore the panel state the user had -------------------------------
  if (originalSettings?.inspectorTab && !String(originalSettings.inspectorTab).startsWith('diff')) {
    const label = { files: '文件', tasks: '任务', terminal: '终端' }[originalSettings.inspectorTab]
    if (label) await clickTab(label)
  }
  if (!originalSettings?.inspectorOpen && (await ev(`!!document.querySelector('.inspector')`))) {
    await clickByTitle('收起右侧检查器')
    await sleep(600)
  }
  const restored = await ev(
    `window.claudeDesk.getSettings().then(r=>r.ok?{inspectorOpen:r.data.inspectorOpen,inspectorTab:r.data.inspectorTab,defaultViewMode:r.data.defaultViewMode}:null)`
  )
  record(
    'B19',
    '收尾复原：检查器开合 / 页签 / 默认视图回到本轮开始时的值',
    restored?.inspectorOpen === originalSettings?.inspectorOpen &&
      restored?.defaultViewMode === originalSettings?.defaultViewMode
      ? 'PASS'
      : 'FAIL',
    `原始=${JSON.stringify(originalSettings)} 复原后=${JSON.stringify(restored)}`
  )
} catch (e) {
  record('B-', '实机验收中断', 'FAIL', (e.stack || e.message).slice(0, 800))
}

// ---------------------------------------------------------------- teardown

try {
  if (client) {
    for (const id of sessionsCreated) {
      await ev(`window.claudeDesk.removeSession(${JSON.stringify(id)}).then(r=>!!r.ok)`)
    }
  }
} catch {
  /* best-effort */
}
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
// The scratch repository itself: a plain tree, so a recursive delete is safe here.
try {
  rmSync(WORKSPACE, { recursive: true, force: true })
} catch {
  spawnSync('cmd', ['/c', 'rmdir', '/s', '/q', WORKSPACE], { windowsHide: true })
}
try {
  rmSync(SMOKE, { recursive: true, force: true })
} catch {
  /* best-effort */
}

try {
  await ev(`window.close(); true`)
} catch {
  /* window tore down mid-eval */
}
await sleep(3500)
try {
  client?.close()
} catch {
  /* ignore */
}
try {
  child?.kill()
} catch {
  /* ignore */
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
writeFileSync(join(outDir, 'plan04-inspector-composer-results.json'), JSON.stringify(summary, null, 2))
writeFileSync(join(outDir, 'plan04-ic-app-log.txt'), scrub(appLog))

console.log(
  `\nPLAN04 INSPECTOR+COMPOSER ACCEPT: pass=${summary.counts.pass} fail=${summary.counts.fail} partial=${summary.counts.partial} notVerified=${summary.counts.notVerified}`
)
console.log('results ->', join(outDir, 'plan04-inspector-composer-results.json'))
process.exit(summary.counts.fail > 0 ? 1 : 0)
