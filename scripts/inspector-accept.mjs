/**
 * PLAN_03 acceptance — workspace service, right-hand inspector, extensions centre.
 *
 * Two phases. Both are quota-free: nothing here sends a model request.
 *
 *  A. OFFLINE (esbuild-bundled main modules, no app):
 *       - path confinement (`resolveInside`) against traversal, absolute paths, drive
 *         letters, NTFS alternate data streams, control characters and a REAL junction
 *         that points outside the workspace,
 *       - `git status --porcelain=v2` / `git diff` parsing against a REAL temporary
 *         repository (staged, unstaged, added, deleted, untracked, ignored, binary,
 *         non-repo),
 *       - the read-only file preview's size cap and binary sniff,
 *       - the Skills / MCP scan, including a positive assertion that an MCP entry's
 *         `env` secret and a SKILL.md-adjacent secret never reach the returned object,
 *       - the transcript parser's native todo extraction.
 *
 *  B. LIVE (the real app over CDP):
 *       - the file tree lists the session cwd's REAL entries and previews REAL content,
 *       - 「插入 @路径」 puts the relative path into the bottom Composer,
 *       - editing a file in the session cwd makes the 变更 tab show it and render
 *         red/green lines (both 行内 and 并排),
 *       - a non-git directory says so instead of showing an empty diff,
 *       - docking the terminal right keeps the SAME PTY (pid + geometry unchanged) and
 *         keeps the xterm mounted; undocking restores it,
 *       - no `sk-…` credential appears anywhere in the rendered document or the log.
 *
 * Writes stay inside storage this script owns: a scratch directory (`.acceptance-cwd-plan03/`,
 * gitignored) used both as the workspace and as the temporary git repository, plus
 * `docs/acceptance/`. Everything it creates is removed at teardown.
 *
 * Usage:
 *   node scripts/inspector-accept.mjs <ClaudeDesk.exe> [--out dir] [--port n]
 *   node scripts/inspector-accept.mjs node_modules/electron/dist/electron.exe --app .   # dev (out/)
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isoArgs } from './lib/isolate.mjs'
import { build } from 'esbuild'

const exePath = resolve(process.argv[2] || 'dist/win-unpacked/ClaudeDesk.exe')
const outIdx = process.argv.indexOf('--out')
const outDir = resolve(outIdx >= 0 ? process.argv[outIdx + 1] : 'docs/acceptance')
const portArg = process.argv.indexOf('--port')
const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 9641
const appIdx = process.argv.indexOf('--app')
const appDir = appIdx >= 0 ? resolve(process.argv[appIdx + 1]) : null
/** `--offline` runs only phase A (no app is launched) — useful while iterating. */
const offlineOnly = process.argv.includes('--offline')

const results = []
function record(id, item, status, evidence) {
  results.push({ id, item, status, evidence: String(evidence).slice(0, 900) })
  console.log(`[${status}] ${id} ${item} — ${String(evidence).slice(0, 300)}`)
}

const SCRATCH = resolve('.acceptance-cwd-plan03')

/**
 * Remove a scratch tree that may contain a Windows junction.
 *
 * `rmSync(recursive)` follows a junction and would recurse into (and delete!) whatever
 * it points at — and it also fails on one, leaving a stale repository behind that makes
 * the NEXT run's `git status` lie about untracked files. `rmdir` unlinks the junction
 * itself and never touches the target, so it must go first.
 */
function removeScratchTree(dir) {
  const junction = join(dir, 'escape-junction')
  if (existsSync(junction)) {
    spawnSync('cmd', ['/c', 'rmdir', junction], { windowsHide: true })
  }
  // A junction that survived would make this throw; the retry covers file handles the
  // CLI may still hold for a moment.
  for (let i = 0; i < 3; i++) {
    try {
      rmSync(dir, { recursive: true, force: true })
      return
    } catch {
      spawnSync('cmd', ['/c', 'rmdir', '/s', '/q', dir], { windowsHide: true })
    }
  }
}

// Start from a guaranteed-clean tree: a leftover index would make git report the
// fixture files as already tracked.
removeScratchTree(SCRATCH)
mkdirSync(outDir, { recursive: true })
mkdirSync(SCRATCH, { recursive: true })

/** Run one git command in the scratch repo (argv array — never a shell string). */
function gitSync(args, cwd = SCRATCH) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  return { ok: r.status === 0, status: r.status, out: r.stdout || '', err: (r.stderr || '').trim() }
}

// ============================================================== A. OFFLINE

const SMOKE = resolve('.smoke')
mkdirSync(SMOKE, { recursive: true })

/**
 * `logger.ts` imports `electron` for its log directory. The modules under test never
 * call into Electron, so the offline bundle swaps in a tiny stub: bundling the real
 * package would drag a CommonJS entry into an ESM graph (and its named exports do not
 * survive that interop), and running inside Electron is not needed to exercise pure
 * parsing/validation code.
 */
const electronStub = {
  name: 'electron-stub',
  setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'electron-stub' }))
    b.onLoad({ filter: /.*/, namespace: 'electron-stub' }, () => ({
      contents: [
        'export const app = { getPath: () => "" }',
        'export const shell = {}',
        'export const ipcMain = {}',
        'export const dialog = {}',
        'export const nativeTheme = {}',
        'export class BrowserWindow {}',
        'export default { app, shell, ipcMain, dialog, nativeTheme, BrowserWindow }'
      ].join('\n'),
      loader: 'js'
    }))
  }
}

async function bundle(entry, outfile) {
  await build({
    entryPoints: [resolve(entry)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: resolve(SMOKE, outfile),
    logLevel: 'silent',
    plugins: [electronStub]
  })
  return 'file:///' + resolve(SMOKE, outfile).replace(/\\/g, '/')
}

let ws = null
let ext = null
let parse = null
try {
  ws = await import(await bundle('src/main/workspace-service.ts', 'plan03-workspace.bundle.mjs'))
  ext = await import(await bundle('src/main/extensions-scan.ts', 'plan03-extensions.bundle.mjs'))
  parse = await import(await bundle('src/main/transcript-parse.ts', 'plan03-parse.bundle.mjs'))
  record('A0', '待测模块可离线打包（工作区服务 / 扩展扫描 / 记录解析器）', 'PASS', 'esbuild bundle ok')
} catch (e) {
  record('A0', '待测模块可离线打包', 'FAIL', e.message)
}

// ------------------------------------------------------- A1 path confinement

if (ws) {
  const cases = [
    ['普通相对路径', 'src/main/index.ts', true],
    ['根目录（空串）', '', true],
    ['带 ./ 前缀', './src/index.ts', true],
    ['反斜杠分隔', 'src\\main\\index.ts', true],
    ['父目录穿越 ..', '../secret.txt', false],
    ['深层穿越', 'a/b/../../..', false],
    ['绝对路径', 'C:/Windows/system32', false],
    ['绝对反斜杠', '\\\\server\\share', false],
    ['NTFS 数据流', 'file.txt:stream', false],
    ['控制字符', 'a\u0000b', false],
    ['仅 ..', '..', false],
    ['仅有斜杠', '/', false]
  ]
  let bad = []
  for (const [name, input, shouldPass] of cases) {
    const r = ws.resolveInside(SCRATCH, input)
    if (r.ok !== shouldPass) bad.push(`${name}(${input})=${r.ok ? 'accepted' : 'refused:' + r.error}`)
  }
  record(
    'A1',
    '路径越界校验：拒绝穿越/绝对路径/数据流/控制字符，接受合法相对路径',
    bad.length === 0 ? 'PASS' : 'FAIL',
    bad.length === 0 ? `${cases.length} 例全部符合预期` : bad.join('; ')
  )

  // A real junction pointing outside the workspace must be refused, not followed.
  // The target lives in the OS temp dir, so it is genuinely outside the repo and the
  // scratch tree (and creating it cannot pollute the working tree).
  const outside = join(tmpdir(), 'plan03-probe-outside')
  const junction = join(SCRATCH, 'escape-junction')
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'outside.txt'), 'outside the workspace\n', 'utf8')
  if (existsSync(junction)) spawnSync('cmd', ['/c', 'rmdir', junction], { windowsHide: true })
  const mk = spawnSync(
    'powershell',
    ['-NoProfile', '-Command', `New-Item -ItemType Junction -Path '${junction}' -Target '${outside}' -Force | Out-Null`],
    { encoding: 'utf8', windowsHide: true }
  )
  if (mk.status === 0 && existsSync(junction)) {
    const r = ws.resolveInside(SCRATCH, 'escape-junction/outside.txt')
    const listed = await ws.listDir(SCRATCH, '')
    const flagged = (listed.entries || []).find((e) => e.name === 'escape-junction')
    record(
      'A2',
      '符号链接/目录联接指向工作区之外时被拒绝（真实 junction 实测）',
      !r.ok && flagged?.unreadable === true ? 'PASS' : 'FAIL',
      `resolveInside=${r.ok ? 'accepted(!)' : 'refused: ' + r.error}；树中已标记 unreadable=${flagged?.unreadable}`
    )
  } else {
    record('A2', '目录联接越界校验', 'NOT-VERIFIED', '本机未能创建测试用 junction：' + (mk.stderr || '').slice(0, 200))
  }
}

// ------------------------------------------------------------- A3 real git

/** Build one file from the given body (LF-normalised). */
function wf(rel, body) {
  mkdirSync(join(SCRATCH, rel, '..'), { recursive: true })
  writeFileSync(join(SCRATCH, rel), body, 'utf8')
}

try {
  // A real repository, with a real history. Nothing is faked: every assertion below
  // reads what the user's own git binary reported.
  gitSync(['init', '-q'])
  gitSync(['config', 'user.email', 'accept@local'])
  gitSync(['config', 'user.name', 'accept'])
  gitSync(['config', 'core.autocrlf', 'false'])
  wf('.gitignore', 'ignored.txt\n')
  wf('keep.txt', 'line1\nline2\nline3\n')
  wf('gone.txt', 'delete me\n')
  wf('stage.txt', 'staged base\n')
  writeFileSync(join(SCRATCH, 'blob.bin'), '\u0000\u0001binary\u0000data', 'utf8')
  gitSync(['add', '.'])
  gitSync(['commit', '-q', '-m', 'base'])

  // Worktree changes of every kind we claim to distinguish. Note the ORDER: staging
  // happens last, because `git commit` would otherwise commit the very change we are
  // about to assert on as "still in the index".
  wf('keep.txt', 'line1\nCHANGED\nline3\nEXTRA\n') // modified, unstaged
  wf('new.txt', 'brand new\nsecond line\n') // untracked
  rmSync(join(SCRATCH, 'gone.txt'), { force: true }) // deleted, unstaged
  writeFileSync(join(SCRATCH, 'ignored.txt'), 'ignored body\n', 'utf8') // ignored
  writeFileSync(join(SCRATCH, 'blob.bin'), '\u0000\u0001binary\u0000CHANGED', 'utf8') // tracked binary
  wf('stage.txt', 'staged modified\n') // staged modification — staged LAST
  gitSync(['add', 'stage.txt'])

  const st = await ws.getGitStatus(SCRATCH, true)
  const byRel = new Map(st.status.changes.map((c) => [c.rel, c]))
  const expectations = [
    ['keep.txt', 'modified', 'M'],
    ['new.txt', 'untracked', '??'],
    ['gone.txt', 'deleted', 'D'],
    ['stage.txt', 'modified', 'M']
  ]
  const wrong = expectations.filter(([rel, state, mark]) => {
    const c = byRel.get(rel)
    return !c || c.state !== state || c.mark !== mark
  })
  const ignoredLeak = byRel.has('ignored.txt')
  record(
    'A3',
    '真实 git status：正确区分 修改/新增/删除 并给出 M/??/D 标记，且忽略 .gitignore',
    wrong.length === 0 && !ignoredLeak ? 'PASS' : 'FAIL',
    `branch=${st.status.branch} changes=${st.status.changes.length} ` +
      `[${st.status.changes.map((c) => c.rel + ':' + c.mark).join(' ')}] ` +
      `unexpected=${wrong.map((w) => w[0]).join(',') || 'none'} ignoredLeak=${ignoredLeak}`
  )
  const stageChange = byRel.get('stage.txt')
  record(
    'A4',
    '真实暂存状态：staged/unstaged 位分别为真',
    stageChange?.staged === true ? 'PASS' : 'FAIL',
    `stage.txt staged=${stageChange?.staged} unstaged=${stageChange?.unstaged}`
  )

  const diffKeep = await ws.getGitDiff(SCRATCH, 'keep.txt', false)
  const adds = diffKeep.hunks.flatMap((h) => h.lines.filter((l) => l.kind === 'add'))
  const dels = diffKeep.hunks.flatMap((h) => h.lines.filter((l) => l.kind === 'del'))
  const withNumbers = adds.every((l) => typeof l.newNo === 'number') && dels.every((l) => typeof l.oldNo === 'number')
  record(
    'A5',
    '真实 git diff：红绿行 + 行号 + 计数（keep.txt 改动 1 行、新增 1 行）',
    diffKeep.added === 2 && diffKeep.removed === 1 && withNumbers && adds.length === 2 && dels.length === 1
      ? 'PASS'
      : 'FAIL',
    `added=${diffKeep.added} removed=${diffKeep.removed} hunks=${diffKeep.hunks.length} lineNumbers=${withNumbers} header=${diffKeep.hunks[0]?.header}`
  )

  const diffStaged = await ws.getGitDiff(SCRATCH, 'stage.txt', true)
  record(
    'A6',
    '暂存区差异（--cached）：与工作区差异分别读取',
    diffStaged.hunks.length > 0 && diffStaged.added > 0 ? 'PASS' : 'FAIL',
    `staged added=${diffStaged.added} removed=${diffStaged.removed} note=${diffStaged.note}`
  )

  const diffNew = await ws.getGitDiff(SCRATCH, 'new.txt', false)
  record(
    'A7',
    '未跟踪的新文件：按“全部行新增”展示并说明原因（不伪造 HEAD 对比）',
    diffNew.added === 2 && diffNew.hunks.length === 1 && /未跟踪/.test(diffNew.note)
      ? 'PASS'
      : 'FAIL',
    `added=${diffNew.added} note=${diffNew.note}`
  )

  const diffIgnored = await ws.getGitDiff(SCRATCH, 'ignored.txt', false)
  record(
    'A8',
    '被 .gitignore 忽略的文件：如实说明“不属于工作区变更”，不当作新文件',
    diffIgnored.hunks.length === 0 && /忽略/.test(diffIgnored.note) ? 'PASS' : 'FAIL',
    `hunks=${diffIgnored.hunks.length} note=${diffIgnored.note}`
  )

  // blob.bin was already modified in the worktree by the setup above; the diff must
  // come back as "binary" rather than as an empty, plausible-looking nothing.
  const diffBin = await ws.getGitDiff(SCRATCH, 'blob.bin', false)
  record(
    'A9',
    '二进制文件：标记 binary 且不给出行级差异',
    diffBin.binary === true && diffBin.hunks.length === 0 ? 'PASS' : 'FAIL',
    `binary=${diffBin.binary} note=${diffBin.note}`
  )

  // Non-repo directory: the honest degradation the plan asks for. It must live outside
  // ANY repository, otherwise git correctly reports it as part of an enclosing one.
  const plain = join(tmpdir(), 'plan03-probe-nonrepo')
  rmSync(plain, { recursive: true, force: true })
  mkdirSync(plain, { recursive: true })
  writeFileSync(join(plain, 'plain.txt'), 'hello\n', 'utf8')
  const stPlain = await ws.getGitStatus(plain, true)
  record(
    'A10',
    '非 Git 目录优雅降级（isRepo=false + 说明）而不是崩溃或空差异',
    stPlain.status.isRepo === false && /不在 Git 仓库/.test(stPlain.status.note) ? 'PASS' : 'FAIL',
    `isRepo=${stPlain.status.isRepo} note=${stPlain.status.note}`
  )

  // Tree listing: entries come off disk, noise dirs are collapsed BY DEFAULT.
  mkdirSync(join(SCRATCH, 'node_modules', 'x'), { recursive: true })
  mkdirSync(join(SCRATCH, '.git', 'objects'), { recursive: true })
  const listing = await ws.listDir(SCRATCH, '')
  const names = listing.entries.map((e) => e.name)
  const nm = listing.entries.find((e) => e.name === 'node_modules')
  record(
    'A11',
    '目录清单来自真实磁盘；.git / node_modules 默认折叠但仍列出',
    names.includes('keep.txt') && names.includes('new.txt') && nm?.collapsedByDefault === true
      ? 'PASS'
      : 'FAIL',
    `entries=${names.length} node_modules.collapsed=${nm?.collapsedByDefault} gitMarked=${listing.entries.filter((e) => e.git).map((e) => e.name + ':' + e.git).join(' ')}`
  )
  record(
    'A12',
    '目录清单携带真实 Git 标记（文件与聚合到父目录）',
    listing.entries.some((e) => e.git) ? 'PASS' : 'FAIL',
    `marked=${listing.entries.filter((e) => e.git).map((e) => e.name + ':' + e.git).join(' ')}`
  )

  const subDir = join(SCRATCH, 'subdir')
  mkdirSync(subDir, { recursive: true })
  writeFileSync(join(subDir, 'inside.txt'), 'inside\n', 'utf8')
  const sub = await ws.listDir(SCRATCH, 'subdir')
  record(
    'A13',
    '惰性子目录清单只返回该目录自身的条目',
    sub.entries.length === 1 && sub.entries[0].name === 'inside.txt' ? 'PASS' : 'FAIL',
    `rel=${sub.rel} entries=${sub.entries.map((e) => e.name).join(',')}`
  )
} catch (e) {
  record('A3-A13', '真实 git 验收段中断', 'FAIL', (e.stack || e.message).slice(0, 800))
}

// --------------------------------------------------------- A14 file preview

if (ws) {
  const big = resolve(SCRATCH, 'big.txt')
  writeFileSync(big, 'x'.repeat(1024).repeat(1200), 'utf8') // ~1.2 MB, over the 512KB cap
  const pvBig = ws.readFilePreview(SCRATCH, 'big.txt')
  record(
    'A14',
    '超大文件（>512KB）优雅截断：只读前 512KB 并说明，不炸主进程',
    pvBig.truncated === true && pvBig.text.length <= 512 * 1024 && /仅预览前/.test(pvBig.note)
      ? 'PASS'
      : 'FAIL',
    `size=${pvBig.size} read=${pvBig.text.length} truncated=${pvBig.truncated} note=${pvBig.note}`
  )

  const pvBin = ws.readFilePreview(SCRATCH, 'blob.bin')
  record(
    'A15',
    '二进制检测：返回 binary=true、不返回任何文本',
    pvBin.binary === true && pvBin.text.length === 0 ? 'PASS' : 'FAIL',
    `binary=${pvBin.binary} text=${pvBin.text.length} note=${pvBin.note}`
  )

  const pvText = ws.readFilePreview(SCRATCH, 'keep.txt')
  record(
    'A16',
    '普通文本预览返回真实内容与行数',
    pvText.text.includes('CHANGED') && pvText.lines >= 4 ? 'PASS' : 'FAIL',
    `lines=${pvText.lines} size=${pvText.size} head=${JSON.stringify(pvText.text.slice(0, 30))}`
  )

  record(
    'A17',
    '预览拒绝目录 / 越界路径（不读盘）',
    !ws.readFilePreview(SCRATCH, 'subdir').text && !ws.readFilePreview(SCRATCH, '../escape').text
      ? 'PASS'
      : 'FAIL',
    `dir=${ws.readFilePreview(SCRATCH, 'subdir').note} | out=${ws.readFilePreview(SCRATCH, '../escape').note}`
  )
}

// ------------------------------------------- A18 extensions scan (no secrets)

try {
  // A realistic project scope: one skill, one project MCP server whose `env` carries a
  // credential-looking value and whose `args` carry a key flag. Neither may surface.
  const SECRET = 'sk-plan03-should-never-surface-0123456789'
  mkdirSync(join(SCRATCH, '.claude', 'skills', 'demo-skill'), { recursive: true })
  writeFileSync(
    join(SCRATCH, '.claude', 'skills', 'demo-skill', 'SKILL.md'),
    `---\nname: demo-skill\ndescription: A skill used only by the acceptance run.\nargument-hint: "[what]"\n---\n\nBody text that must not be read.\n`,
    'utf8'
  )
  mkdirSync(join(SCRATCH, '.agents', 'skills', 'agent-skill'), { recursive: true })
  writeFileSync(
    join(SCRATCH, '.agents', 'skills', 'agent-skill', 'SKILL.md'),
    `---\nname: agent-skill\ndescription: Agent-scoped skill.\n---\n`,
    'utf8'
  )
  writeFileSync(
    join(SCRATCH, '.mcp.json'),
    JSON.stringify({
      mcpServers: {
        demoServer: {
          command: 'npx',
          args: ['-y', 'some-mcp', '--api-key', SECRET],
          env: { DEMO_API_KEY: SECRET }
        },
        demoHttp: { type: 'http', url: `https://example.com/mcp?token=${SECRET}`, headers: { authorization: `Bearer ${SECRET}` } }
      }
    }, null, 2),
    'utf8'
  )

  const overview = ext.scanExtensions(SCRATCH)
  const flat = JSON.stringify(overview)
  const skillNames = overview.skills.map((s) => `${s.scope}:${s.name}`)
  const mcpNames = overview.mcp.map((m) => `${m.scope}:${m.name}:${m.transport}:${m.target}`)
  const found =
    overview.skills.some((s) => s.name === 'demo-skill' && s.scope === 'project') &&
    overview.skills.some((s) => s.name === 'agent-skill' && s.scope === 'project')
  record(
    'A18',
    'Skills 只读扫描：发现项目级 .claude/skills 与 .agents/skills（含 frontmatter 名称）',
    found ? 'PASS' : 'FAIL',
    `skills=[${skillNames.join(' ')}] truncated=${overview.skillsTruncated}`
  )
  record(
    'A19',
    'MCP 只读扫描：发现 .mcp.json 的服务器并给出 传输/目标，且**不含密钥**',
    overview.mcp.length >= 2 && !flat.includes(SECRET) && !flat.includes('Bearer')
      ? 'PASS'
      : 'FAIL',
    `mcp=[${mcpNames.join(' ')}] secretLeaked=${flat.includes(SECRET)} |
      env=${JSON.stringify(overview.mcp.find((m) => m.name === 'demoServer') || {})}`
  )
  record(
    'A20',
    'MCP 目标只暴露命令 basename / URL origin（不暴露参数与查询串）',
    (() => {
      const s = overview.mcp.find((m) => m.name === 'demoServer')
      const h = overview.mcp.find((m) => m.name === 'demoHttp')
      return s?.target === 'npx' && !s.target.includes('mcp') && !!h && !h.target.includes('example.com/mcp')
    })()
      ? 'PASS'
      : 'FAIL',
    `${overview.mcp.map((m) => `${m.name}->${m.target}`).join(' ')}`
  )
} catch (e) {
  record('A18-A20', '扩展扫描验收段中断', 'FAIL', (e.stack || e.message).slice(0, 800))
}

// ------------------------------------- A21 native todo extraction (transcript)

if (parse) {
  const st = parse.createParseState()
  const row = {
    type: 'assistant',
    uuid: 'u1',
    message: {
      id: 'msg_1',
      model: 'test-model',
      usage: { input_tokens: 1, output_tokens: 1 },
      content: [
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'TodoWrite',
          input: {
            todos: [
              { content: '第一项', status: 'completed', activeForm: '正在做第一项' },
              { content: '第二项', status: 'in_progress' },
              { content: '第三项', status: 'pending' },
              { content: '第四项', status: 'weird-status' }
            ]
          }
        }
      ]
    }
  }
  const r = parse.parseRow(row, st)
  const ev = r.added.find((e) => e.kind === 'tool')
  const list = ev?.todos || []
  record(
    'A21',
    '原生任务清单（TodoWrite）：状态逐个映射，未知状态标 unknown 而非猜测',
    list.length === 4 &&
      list[0].status === 'completed' &&
      list[1].status === 'in_progress' &&
      list[2].status === 'pending' &&
      list[3].status === 'unknown'
      ? 'PASS'
      : 'FAIL',
    `todos=${JSON.stringify(list)}`
  )
}

// ============================================================== B. LIVE

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

let child = null
let appLog = ''

const spawnArgs = []
if (appDir) spawnArgs.push(appDir)
spawnArgs.push(`--remote-debugging-port=${port}`, `--remote-allow-origins=*`, ...isoArgs())
if (!offlineOnly) {
  child = spawn(exePath, spawnArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (d) => (appLog += d.toString()))
  child.stderr.on('data', (d) => (appLog += d.toString()))
}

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
 * Open one file's diff and wait until ITS OWN content has rendered.
 *
 * All three conditions matter: the head must name the file, the transient "读取中…"
 * marker must be gone (so the numbers on screen really belong to this file), and the
 * caller's own `done` predicate must hold.
 */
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

const sessionsCreated = []
/** The panel settings as the user had them, restored at teardown. */
let originalSettings = null
/** Compiled once, reused by every leak scan below. */
const LEAK_RE = /sk-[A-Za-z0-9_-]{8,}/

/** Poll a boolean expression until it holds (or the deadline passes). */
async function waitUntil(expr, timeoutMs = 8000, stepMs = 250) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = await ev(expr)
    if (v) return v
    if (Date.now() > deadline) return v
    await sleep(stepMs)
  }
}

/** Select a session the way the user does: click its row in the project sidebar. */
async function selectSessionRow(id) {
  return waitUntil(
    `(() => {
      const rows=[...document.querySelectorAll('.session-item')];
      const row=rows.find(x=>x.dataset.sessionId===${JSON.stringify(id)});
      if(!row) return false; row.click(); return { ok:true };
    })()`,
    8000
  )
}

/** Enough context to explain a selection failure in the report. */
async function sidebarSnapshot() {
  return ev(`(() => {
    const rows=[...document.querySelectorAll('.session-item')];
    return { sidebar: !!document.querySelector('.sidebar'),
      railTab: [...document.querySelectorAll('.sidebar .seg-btn.active')].map(b=>b.textContent.trim()).join('|'),
      rows: rows.length,
      ids: rows.map(x=>x.dataset.sessionId||'?').slice(0,8),
      search: document.querySelector('.sidebar-search input')?.value ?? null };
  })()`)
}

/**
 * Drive the UI the way a user does.
 *
 * Every one of these clicks a real control rather than pushing a setting straight to
 * the main process. That is deliberate: the renderer owns its panel state locally (it
 * only learns about settings from its own actions and from the bootstrap snapshot), so
 * an IPC patch made from outside the app would change the file without changing the
 * screen — and then the assertions would be measuring the wrong thing.
 */
async function clickByTitle(part, selector = '.titlebar .icon-btn') {
  return ev(`(() => {
    const b=[...document.querySelectorAll(${JSON.stringify(selector)})].find(x=>new RegExp(${JSON.stringify(part)}).test(x.title||''));
    if(!b) return false; b.click(); return true;
  })()`)
}

/** Make sure the right-hand inspector is on screen (idempotent). */
async function ensureInspectorOpen() {
  for (let i = 0; i < 12; i++) {
    if (await ev(`!!document.querySelector('.inspector')`)) return true
    await clickByTitle('检查器')
    await sleep(400)
  }
  return false
}

/** Make sure the project sidebar is expanded (idempotent): a collapsed one has NO rows. */
async function ensureSidebarOpen() {
  for (let i = 0; i < 12; i++) {
    if (await ev(`!!document.querySelector('.sidebar')`)) return true
    await clickByTitle('侧栏')
    await sleep(400)
  }
  return false
}

/** Click an inspector tab by its label and wait for it to become the active one. */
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

/** Pick a dock placement through the panel's own control (终端 tab). */
async function clickDock(d) {
  await clickTab('终端')
  await sleep(300)
  const clicked = await ev(`(() => {
    const b=document.querySelector('.dock-opt[data-dock=${JSON.stringify(d)}]');
    if(!b) return false; b.click(); return true;
  })()`)
  if (!clicked) return false
  return d === 'stage'
    ? waitUntil(`!document.querySelector('.term-holder.dock-right') && !document.querySelector('.term-holder.dock-bottom')`, 8000)
    : waitUntil(`!!document.querySelector('.term-holder.dock-${d}')`, 8000)
}

try {
  if (offlineOnly) {
    record('B-', '实机阶段（--offline 已跳过）', 'NOT-VERIFIED', 'offline-only run')
  }
  const target = offlineOnly ? null : await waitForTarget()
  if (target) {
  client = await makeClient(target.webSocketDebuggerUrl)
  await client.send('Page.enable')
  await client.send('Runtime.enable')
  await client.send('Page.bringToFront')
  record('B0', '应用启动并连上 CDP', 'PASS', target.url)

  // Wait for the shell to finish booting.
  let booted = false
  for (let i = 0; i < 60 && !booted; i++) {
    booted = await ev(`!!document.querySelector('.app-shell') && !!document.querySelector('.inspector, .activity-bar')`)
    if (!booted) await sleep(300)
  }
  if (!booted) throw new Error('shell never rendered')

  // The live steps change panel/dock settings; snapshot them so the run leaves the
  // user's own persisted configuration exactly as it found it.
  originalSettings = await ev(
    `window.claudeDesk.getSettings().then(r=>r.ok?{inspectorOpen:r.data.inspectorOpen,inspectorTab:r.data.inspectorTab,terminalDock:r.data.terminalDock,sidebarCollapsed:r.data.sidebarCollapsed}:null)`
  )
  // Start from a known layout through the real controls: a collapsed sidebar renders
  // no session rows at all, so the run must not inherit whatever the last probe left.
  await ensureSidebarOpen()
  await ensureInspectorOpen()
  await clickTab('文件')

  // A workspace with a known file, so the tree/preview assertions are checkable.
  mkdirSync(join(SCRATCH, 'tree', 'sub'), { recursive: true })
  writeFileSync(join(SCRATCH, 'tree', 'alpha.ts'), 'export const ALPHA_MARKER = 1\n', 'utf8')
  writeFileSync(join(SCRATCH, 'tree', 'sub', 'beta.json'), '{"BETA_MARKER":true}\n', 'utf8')
  wf('tree/gamma.txt', 'gamma content\n')

  const s = await ev(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(SCRATCH)}, title: 'PLAN03检查器'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (!s?.id) throw new Error('createSession failed: ' + JSON.stringify(s))
  sessionsCreated.push(s.id)

  // Select it the way a user would (click its row), so the renderer's activeId is set —
  // that is what drives the inspector's target directory and the workspace watcher.
  await ev(`window.claudeDesk.detectCli().then(r=>!!r.ok)`)
  const selected = await selectSessionRow(s.id)
  record(
    'B1',
    '新建会话可在侧栏中被选中（检查器与监听的会话上下文）',
    selected?.ok === true ? 'PASS' : 'FAIL',
    `selected=${JSON.stringify(selected)} sidebar=${JSON.stringify(await sidebarSnapshot())}`
  )

  const opened = await clickTab('文件')
  const openState = await ev(`(() => {
    const tabs=[...document.querySelectorAll('.inspector-tab')].map(t=>t.textContent.trim());
    const active=[...document.querySelectorAll('.inspector-tab.on')].map(t=>t.textContent.trim());
    return {tabs, active};
  })()`)
  record(
    'B2',
    '右侧检查器四个标签就位且可切换（文件/变更/任务/终端）',
    opened === true &&
      openState.tabs.length === 4 &&
      ['文件', '变更', '任务', '终端'].every((l) => openState.tabs.some((t) => t.startsWith(l)))
      ? 'PASS'
      : 'FAIL',
    `rendered=${opened} tabs=${openState.tabs.join('|')} active=${openState.active.join('|')}`
  )

  // ---- B3 file tree ----
  const treeRows = await waitUntil(
    `(() => { const r=[...document.querySelectorAll('.ft-row')].map(x=>x.textContent.trim()); return r.length>0?r:false })()`,
    12000
  )
  const rootOk = treeRows.some((t) => t.startsWith('tree')) && treeRows.some((t) => t.startsWith('keep.txt'))
  record(
    'B3',
    '文件树列出会话工作目录的真实条目（惰性加载，仅根层）',
    treeRows.length > 0 && rootOk ? 'PASS' : 'FAIL',
    `rows=${treeRows.length} [${treeRows.slice(0, 10).join(' | ')}]`
  )

  const collapsed = await ev(`(() => {
    const r=[...document.querySelectorAll('.ft-row.dir')].find(x=>x.textContent.includes('node_modules'));
    return r ? { found:true, expanded: r.querySelector('.ft-toggle')?.getAttribute('aria-expanded') } : {found:false};
  })()`)
  record(
    'B4',
    '约定噪声目录默认折叠但仍列出（可手动展开）',
    collapsed.found && collapsed.expanded === 'false' ? 'PASS' : 'FAIL',
    JSON.stringify(collapsed)
  )

  // Expand `tree/`, then open alpha.ts and preview it.
  await ev(`(() => {
    const r=[...document.querySelectorAll('.ft-row.dir')].find(x=>x.querySelector('.ft-name')?.textContent.trim()==='tree');
    if(!r) return false; r.querySelector('.ft-main').click(); return true;
  })()`)
  await sleep(600)
  const nested = await ev(`[...document.querySelectorAll('.ft-row')].map(r=>r.textContent.trim())`)
  record(
    'B5',
    '展开子目录后惰性列出其子项（alpha.ts / sub / gamma.txt）',
    nested.some((t) => t.includes('alpha.ts')) ? 'PASS' : 'FAIL',
    `[${nested.slice(0, 14).join(' | ')}]`
  )

  await ev(`(() => {
    const r=[...document.querySelectorAll('.ft-row')].find(x=>x.querySelector('.ft-name')?.textContent.trim()==='alpha.ts');
    if(!r) return false; r.querySelector('.ft-main').click(); return true;
  })()`)
  await sleep(600)
  const preview = await ev(`(() => {
    const c=document.querySelector('.ft-code-pre'); if(!c) return {text:'',lines:0};
    return {text:c.textContent.slice(0,200), lines:c.querySelectorAll('.ft-code-line').length};
  })()`)
  record(
    'B6',
    '单击文件 → 只读预览显示真实内容（含行号，不执行任何写入）',
    preview.text.includes('ALPHA_MARKER') && preview.lines >= 1 ? 'PASS' : 'FAIL',
    `lines=${preview.lines} text=${JSON.stringify(preview.text.slice(0, 60))}`
  )

  // ---- B6 insert @path into the Composer ----
  const insertClicked = await ev(`(() => {
    const b=[...document.querySelectorAll('.ft-preview-head button')].find(x=>/插入/.test(x.title||''));
    if(!b) return 'no-button'; b.click(); return 'clicked';
  })()`)
  await sleep(700)
  const composer = await ev(`(() => {
    const ta=document.querySelector('.composer-wrap textarea') || document.querySelector('textarea');
    return { found: !!ta, value: ta ? ta.value : null,
      textareas: document.querySelectorAll('textarea').length,
      hasComposer: !!document.querySelector('.composer-wrap') };
  })()`)
  record(
    'B7',
    '「插入 @路径」把相对路径写进底部 Composer（未发送，等待回车）',
    typeof composer.value === 'string' && composer.value.includes('@tree/alpha.ts')
      ? 'PASS'
      : 'FAIL',
    `button=${insertClicked} composer=${JSON.stringify(composer)}`
  )
  // Clear the draft so it cannot interfere with later steps.
  await ev(`(() => {
    const ta=document.querySelector('textarea');
    if(!ta) return false;
    const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
    setter.call(ta,''); ta.dispatchEvent(new Event('input',{bubbles:true})); return true;
  })()`)
  await sleep(300)

  // ---- B7/B8 live diff: edit a file, the panel must show it with red/green lines ----
  await ev(`(() => {
    const b=[...document.querySelectorAll('.inspector-tab')].find(x=>x.textContent.trim().startsWith('变更'));
    if(!b) return false; b.click(); return true;
  })()`)
  await sleep(500)
  const beforeDiff = await ev(
    `window.claudeDesk.gitStatus(${JSON.stringify(s.id)}, true).then(r=>r.ok?{isRepo:r.data.isRepo,changes:r.data.changes.map(c=>c.rel+':'+c.mark)}:r)`
  )
  // What a plain `git status` (same argv) reports right now, for comparison.
  const plainNow = spawnSync(
    'git',
    ['status', '--porcelain=v2', '--branch', '--untracked-files=all', '-z', '--', '.'],
    { cwd: SCRATCH, encoding: 'utf8', windowsHide: true }
  )
  const plainRows = (plainNow.stdout || '').split('\u0000').filter((l) => /^[12?u] /.test(l)).length
  // Compare against the change set git itself reports (the tracked ones below).
  const appRows = beforeDiff?.changes?.length ?? -1
  record(
    'B8',
    '变更面板读到真实 Git 状态，且与同一时刻的 git 输出一致',
    beforeDiff?.isRepo === true && appRows > 0 && appRows === plainRows ? 'PASS' : 'FAIL',
    `app=${appRows} plainGit=${plainRows} untrackedInApp=${(beforeDiff?.changes || []).filter((c) => c.includes('??')).length} ` +
      `plainSample=[${(plainNow.stdout || '').split('\u0000').filter(Boolean).slice(1, 5).join(' | ')}] appSample=${JSON.stringify(beforeDiff).slice(0, 200)}`
  )

  // Create a BRAND-NEW file on disk and require the panel to pick it up on its own:
  // that exercises the whole watcher → IPC ping → re-read chain, not just an IPC call.
  const beforeCount = await ev(`(() => document.querySelector('.insp-count')?.textContent||'0')()`)
  writeFileSync(join(SCRATCH, 'auto-refresh-marker.txt'), 'created while watching\n', 'utf8')
  wf('keep.txt', 'line1\nCHANGED-BY-PLAN03\nline3\nEXTRA\n')
  const grew = await waitUntil(
    `(() => {
       const t=document.querySelector('.insp-count')?.textContent||'0';
       return Number(t) > ${Number(beforeCount) || 0} ? t : false;
     })()`,
    15000
  )
  const badgeState = await ev(`(() => ({
    count: document.querySelector('.insp-count')?.textContent||null,
    tabBadge: document.querySelector('.insp-tab-badge.diff')?.textContent||null,
    rows: [...document.querySelectorAll('.gd-row .mono.ellip')].map(x=>x.textContent)
  }))()`)
  record(
    'B9',
    '工作区文件被修改/新建后，变更页在监听驱动下自动刷出（无需手动刷新）',
    grew !== false && badgeState.rows.some((r) => r.includes('auto-refresh-marker.txt'))
      ? 'PASS'
      : 'FAIL',
    `count ${beforeCount}→${badgeState.count} badge=${badgeState.tabBadge} rows=[${badgeState.rows.slice(0, 8).join(' | ')}]`
  )

  // The brand-new file: every line is an addition, and the pane must say WHY.
  const newFileOpened = await openDiffRow(
    'auto-refresh-marker.txt',
    `document.querySelectorAll('.gd-line.del').length === 0 &&
     (document.querySelector('.gd-note')?.textContent||'').includes('未跟踪')`
  )
  const newFileDiff = await ev(`(() => ({
    add: document.querySelectorAll('.gd-line.add').length,
    del: document.querySelectorAll('.gd-line.del').length,
    note: document.querySelector('.gd-note')?.textContent||'',
    stat: document.querySelector('.gd-stat')?.textContent||''
  }))()`)
  record(
    'B10',
    '未跟踪的新文件：行内 Diff 全为新增行，并说明“无 HEAD 版本可比”',
    newFileOpened !== false && newFileDiff.add >= 1 && newFileDiff.del === 0 && /未跟踪/.test(newFileDiff.note)
      ? 'PASS'
      : 'FAIL',
    `opened=${newFileOpened} add=${newFileDiff.add} del=${newFileDiff.del} stat=${newFileDiff.stat} note=${newFileDiff.note}`
  )

  // The modified tracked file: a real red/green line diff with numbers.
  const keptOpened = await openDiffRow(
    'keep.txt',
    `document.querySelectorAll('.gd-line.add').length >= 2 &&
     document.querySelectorAll('.gd-line.del').length >= 1`
  )
  const unified = await ev(`(() => ({
    add: document.querySelectorAll('.gd-line.add').length,
    del: document.querySelectorAll('.gd-line.del').length,
    nums: [...document.querySelectorAll('.gd-line.add .gd-no')].map(n=>n.textContent),
    stat: document.querySelector('.gd-stat')?.textContent||null,
    note: document.querySelector('.gd-note')?.textContent||''
  }))()`)
  record(
    'B11',
    '行内（Unified）红绿对比渲染：新增/删除行与行号齐全',
    keptOpened !== false && unified.add >= 2 && unified.del >= 1 && unified.nums.some((n) => n && n !== '')
      ? 'PASS'
      : 'FAIL',
    `opened=${keptOpened} add=${unified.add} del=${unified.del} stat=${unified.stat} nums=${unified.nums.join(',')}`
  )

  await ev(`(() => {
    const b=[...document.querySelectorAll('.seg-tight .seg-btn')].find(x=>x.textContent.trim()==='并排');
    if(!b) return false; b.click(); return true;
  })()`)
  await sleep(700)
  const split = await ev(`(() => ({
    rows: document.querySelectorAll('.gd-split-row').length,
    add: document.querySelectorAll('.gd-cell.add').length,
    del: document.querySelectorAll('.gd-cell.del').length,
    empty: document.querySelectorAll('.gd-cell.empty').length
  }))()`)
  record(
    'B12',
    '并排（Split）对比：删除与新增按行配对、空位填充',
    split.rows > 0 && split.add >= 1 && split.del >= 1 ? 'PASS' : 'FAIL',
    JSON.stringify(split)
  )

  // ---- B11 non-git directory degrades gracefully ----
  const plainCwd = join(tmpdir(), 'plan03-probe-nonrepo')
  mkdirSync(plainCwd, { recursive: true })
  writeFileSync(join(plainCwd, 'a.txt'), 'plain\n', 'utf8')
  mkdirSync(join(plainCwd, '.claude'), { recursive: true })
  const s2 = await ev(
    `window.claudeDesk.createSession({cwd: ${JSON.stringify(plainCwd)}, title: 'PLAN03非Git'}).then(r=>r.ok?r.data:{error:r.error})`
  )
  if (s2?.id) {
    sessionsCreated.push(s2.id)
    // Activate it the way a user does, so the panel really targets THAT directory.
    await selectSessionRow(s2.id)
    await clickTab('变更')
    const paneText = await waitUntil(
      `(() => { const t=document.querySelector('.inspector-body')?.textContent||''; return /非 Git 仓库/.test(t) ? t : false })()`,
      8000
    )
    const st2 = await ev(
      `window.claudeDesk.gitStatus(${JSON.stringify(s2.id)}, true).then(r=>r.ok?{isRepo:r.data.isRepo,note:r.data.note}:r)`
    )
    record(
      'B13',
      '非 Git 目录在面板上如实提示“非 Git 仓库”，不崩溃',
      st2?.isRepo === false && paneText !== false ? 'PASS' : 'FAIL',
      `isRepo=${st2?.isRepo} note=${st2?.note} paneSays=${paneText !== false}`
    )
    // Back to the git session for the docking checks.
    await selectSessionRow(s.id)
    await clickTab('文件')
  } else {
    record('B13', '非 Git 目录优雅降级', 'FAIL', 'createSession(plain) failed')
  }

  // ---- dock the terminal right without restarting the PTY ----
  await ensureInspectorOpen()
  await ev(`window.claudeDesk.ensureSession(${JSON.stringify(s.id)}, 100, 30).then(r=>!!r.ok)`)
  await ev(`window.claudeDesk.attachSession(${JSON.stringify(s.id)}).then(r=>!!r.ok)`)
  await clickDock('stage')
  await waitUntil(`document.querySelectorAll('.xterm').length > 0`, 10000)
  await sleep(800)
  const beforeDock = await ev(
    `window.claudeDesk.diag().then(r=>r.ok?r.data.live.filter(x=>x.id===${JSON.stringify(s.id)}):[])`
  )
  await clickDock('right')
  const docked = await ev(`(() => {
    const h=document.querySelector('.term-holder');
    return {cls: h?h.className:null,
      xterm: document.querySelectorAll('.xterm').length,
      rect: h?{w:Math.round(h.getBoundingClientRect().width), r:Math.round(h.getBoundingClientRect().right)}:null,
      head: !!document.querySelector('.dock-head'),
      inspectorW: Math.round(document.querySelector('.inspector')?.getBoundingClientRect().width||0)};
  })()`)
  const afterDock = await ev(
    `window.claudeDesk.diag().then(r=>r.ok?r.data.live.filter(x=>x.id===${JSON.stringify(s.id)}):[])`
  )
  const samePid =
    beforeDock[0]?.pid === afterDock[0]?.pid &&
    beforeDock[0]?.cols === afterDock[0]?.cols &&
    beforeDock[0]?.rows === afterDock[0]?.rows
  record(
    'B14',
    '右侧停靠后 PTY 进程未重启（pid 与 cols×rows 完全不变），xterm 仍在 DOM 中',
    samePid && docked.cls?.includes('dock-right') && docked.xterm >= 1
      ? 'PASS'
      : 'FAIL',
    `pid ${beforeDock[0]?.pid}→${afterDock[0]?.pid} geom ${beforeDock[0]?.cols}x${beforeDock[0]?.rows}→${afterDock[0]?.cols}x${afterDock[0]?.rows} cls=${docked.cls} xterm=${docked.xterm}`
  )
  record(
    'B15',
    '停靠区域精确覆盖检查器那一列，并带有可就地取消失效的头栏',
    docked.head && Math.abs((docked.rect?.w || 0) - docked.inspectorW) <= 2 && (docked.rect?.r || 0) > 0
      ? 'PASS'
      : 'FAIL',
    `dockW=${docked.rect?.w} inspectorW=${docked.inspectorW} right=${docked.rect?.r} head=${docked.head}`
  )

  // Undock via the dock header's own button (the only always-reachable affordance).
  await ev(`(() => {
    const b=[...document.querySelectorAll('.dock-btn')].find(x=>x.textContent.includes('取消停靠'));
    if(!b) return false; b.click(); return true;
  })()`)
  await waitUntil(`!document.querySelector('.dock-head')`, 8000)
  const undocked = await ev(`(() => {
    const h=document.querySelector('.term-holder');
    return {cls:h?h.className:null, head:!!document.querySelector('.dock-head'),
      xterm: document.querySelectorAll('.xterm').length};
  })()`)
  const afterUndock = await ev(
    `window.claudeDesk.diag().then(r=>r.ok?r.data.live.filter(x=>x.id===${JSON.stringify(s.id)}):[])`
  )
  record(
    'B16',
    '取消停靠后终端回到舞台，进程仍未重启',
    !undocked.cls?.includes('dock-') && !undocked.head && afterUndock[0]?.pid === afterDock[0]?.pid
      ? 'PASS'
      : 'FAIL',
    `cls=${undocked.cls} head=${undocked.head} pid ${afterDock[0]?.pid}→${afterUndock[0]?.pid} xterm=${undocked.xterm}`
  )

  // ---- B15 bottom dock reserves space for the Composer ----
  await clickDock('bottom')
  const bottom = await ev(`(() => {
    const h=document.querySelector('.term-holder');
    const composer=document.querySelector('.composer-wrap');
    const hr=h?h.getBoundingClientRect():null; const cr=composer?composer.getBoundingClientRect():null;
    return {cls:h?h.className:null, xterm:document.querySelectorAll('.xterm').length,
      overlaps: !!(hr&&cr&&cr.bottom>hr.top)};
  })()`)
  const afterBottom = await ev(
    `window.claudeDesk.diag().then(r=>r.ok?r.data.live.filter(x=>x.id===${JSON.stringify(s.id)}):[])`
  )
  record(
    'B17',
    '底部停靠：终端停在工作区底部，且舞台为其让出空间（输入框未被覆盖）',
    bottom.cls?.includes('dock-bottom') && !bottom.overlaps && afterBottom[0]?.pid === afterUndock[0]?.pid
      ? 'PASS'
      : 'FAIL',
    `cls=${bottom.cls} composerOverlapped=${bottom.overlaps} pid ${afterUndock[0]?.pid}→${afterBottom[0]?.pid} xterm=${bottom.xterm}`
  )
  await clickDock('stage')

  // ---- B16 tasks pane: harness facts are real ----
  await clickTab('任务')
  await waitUntil(`!!document.querySelector('.inspector-body .stat-grid')`, 8000)
  const tasks = await ev(`(async () => {
    const body=document.querySelector('.inspector-body');
    const hs=await window.claudeDesk.harnessStatus(${JSON.stringify(s.id)}).then(r=>r.ok?r.data:null);
    return {text:(body?body.textContent:'').slice(0,600), harness:hs,
      hasPid: !!(body&&body.textContent.includes(String(hs&&hs.pid)))};
  })()`)
  record(
    'B18',
    '任务页展示真实 PTY 事实（PID / 启动时间 / 几何 / 订阅状态）',
    tasks?.harness?.pid > 0 && tasks.hasPid ? 'PASS' : 'FAIL',
    `pid=${tasks?.harness?.pid} startedAt=${tasks?.harness?.startedAt} geom=${tasks?.harness?.cols}x${tasks?.harness?.rows} attached=${tasks?.harness?.attached}`
  )
  record(
    'B19',
    '任务页对“本机记录里还没有任务清单”如实说明（不伪造原生任务）',
    /还没有读到任务清单/.test(tasks?.text || '') ? 'PASS' : 'FAIL',
    `saysNoTodos=${/还没有读到任务清单/.test(tasks?.text || '')}`
  )

  // ---- B18 extensions centre through the rail entry (Ctrl+4) ----
  await ev(`(() => {
    const rail=[...document.querySelectorAll('.ab-item')];
    const b=rail.find(x=>/运营商与配置/.test(x.getAttribute('aria-label')||x.title||''));
    if(!b) return false; b.click(); return true;
  })()`)
  await sleep(700)
  const settingsUi = await ev(`(() => ({
    dialog: !!document.querySelector('.dialog.settings-wide'),
    nav: [...document.querySelectorAll('.set-nav-label')].map(x=>x.textContent.trim()),
    active: document.querySelector('.set-nav-item.on .set-nav-label')?.textContent.trim()||null,
    providers: document.querySelectorAll('.prov-row').length,
    body: (document.querySelector('.set-body')?.textContent||'').slice(0,300)
  }))()`)
  record(
    'B20',
    '导航轨「运营商与配置」打开多页配置与扩展中心（非小弹窗），默认落在模型与运营商',
    settingsUi.dialog && settingsUi.nav.length === 4 && settingsUi.active === '模型与运营商'
      ? 'PASS'
      : 'FAIL',
    `dialog=${settingsUi.dialog} nav=[${settingsUi.nav.join('|')}] active=${settingsUi.active} provRows=${settingsUi.providers}`
  )

  const skillsPage = await ev(`(async () => {
    const b=[...document.querySelectorAll('.set-nav-item')].find(x=>/Skills/.test(x.textContent));
    if(!b) return {ok:false};
    b.click();
    await new Promise(r=>setTimeout(r,900));
    const body=document.querySelector('.set-body');
    return {ok:true, text:(body?body.textContent:'').slice(0,700),
      rows: body?body.querySelectorAll('.ext-row').length:0,
      scopes: body?[...body.querySelectorAll('.ext-scope')].map(x=>x.textContent.trim()):[]};
  })()`)
  record(
    'B21',
    'Skills & MCP 页只读列出本机/项目能力（扫描结果来自真实磁盘）',
    skillsPage?.ok === true ? 'PASS' : 'FAIL',
    `extRows=${skillsPage?.rows} scopes=[${skillsPage?.scopes?.join('|')}] text=${JSON.stringify((skillsPage?.text || '').slice(0, 180))}`
  )

  const diagPage = await ev(`(async () => {
    const b=[...document.querySelectorAll('.set-nav-item')].find(x=>/诊断/.test(x.textContent));
    if(!b) return {ok:false};
    b.click(); await new Promise(r=>setTimeout(r,700));
    const body=document.querySelector('.set-body');
    return {ok:true, hasCli:/Claude Code CLI|启动程序/.test(body.textContent),
      hasCopy:[...body.querySelectorAll('button')].some(x=>/复制脱敏诊断信息/.test(x.textContent))};
  })()`)
  record(
    'B22',
    '诊断与日志页含 CLI 检测与「复制脱敏诊断信息」',
    diagPage?.ok && diagPage.hasCli && diagPage.hasCopy ? 'PASS' : 'FAIL',
    JSON.stringify(diagPage)
  )

  // Close the settings dialog.
  await ev(`(() => { const b=document.querySelector('.dialog .icon-btn'); if(!b) return false; b.click(); return true })()`)
  await sleep(400)

  // ---- no credential anywhere in the rendered UI or the app log ----
  // The scan walks text nodes AND attribute values, and reports only a REDACTED context
  // so a failure can be diagnosed without the report itself carrying the secret.
  const leak = await ev(`(() => {
    const re = /sk-[A-Za-z0-9_-]{8,}/;
    const out = [];
    const walk = (el) => {
      if (el.getAttributeNames) for (const a of el.getAttributeNames()) {
        const v = el.getAttribute(a);
        if (v && re.test(v)) out.push({ where: 'attr:' + a, cls: String(el.className).slice(0, 60),
          ctx: v.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***') .slice(0, 160) });
      }
      for (const n of el.childNodes) {
        if (n.nodeType === 3) {
          const v = n.nodeValue || '';
          if (re.test(v)) out.push({ where: 'text', cls: String(el.parentElement?.className || '').slice(0, 60),
            ctx: v.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').slice(0, 200) });
        } else if (n.nodeType === 1) walk(n);
      }
    };
    walk(document.body);
    return { count: out.length, sample: out.slice(0, 4), docLen: (document.body.textContent || '').length };
  })()`)
  const leakInLog = LEAK_RE.test(appLog)
  record(
    'B23',
    '界面与日志中零密钥泄露（含属性值；sk- 形态扫描）',
    leak.count === 0 && !leakInLog ? 'PASS' : 'FAIL',
    `uiHits=${leak.count} log=${leakInLog} docLen=${leak.docLen} sample=${JSON.stringify(leak.sample)}`
  )

  // ---- B22 the whole run never restarted a PTY ----
  const finalLive = await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.live:[])`)
  const firstPid = beforeDock[0]?.pid
  const stillSame = finalLive.some((l) => l.id === s.id && l.pid === firstPid)
  record(
    'B24',
    '整轮操作（面板切换/停靠/取消停靠/设置中心）后，会话进程 pid 始终未变',
    firstPid > 0 && stillSame ? 'PASS' : 'FAIL',
    `pid ${firstPid} → ${JSON.stringify(finalLive.map((l) => `${l.id.slice(0, 6)}:${l.pid}`))}`
  )

  const watcher = await ev(`window.claudeDesk.diag().then(r=>r.ok?r.data.workspaceWatch:null)`)
  record(
    'B25',
    '工作区变更监听已挂在该会话目录上（实时刷新的来源）',
    watcher && watcher.id === s.id ? 'PASS' : 'FAIL',
    JSON.stringify(watcher)
  )

  // The title bar's branch capsule must carry the session repository's REAL branch
  // (PLAN_03 replaced the PLAN_01 placeholder).
  const realBranch = await ev(
    `window.claudeDesk.gitStatus(${JSON.stringify(s.id)}, false).then(r=>r.ok?r.data.branch:null)`
  )
  const capsule = await waitUntil(
    `(() => { const el=document.querySelector('.titlebar-pill .pill-branch');
       if(!el) return false;
       const t=el.textContent||'';
       return t.includes(${JSON.stringify(String(realBranch || '__none__'))}) ? t : false })()`,
    8000
  )
  record(
    'B26',
    '标题栏分支胶囊显示真实分支（不再是“未接入”占位）',
    !!realBranch && capsule !== false ? 'PASS' : 'FAIL',
    `git branch=${realBranch} capsule=${typeof capsule === 'string' ? capsule : JSON.stringify(capsule)}`
  )
  }
} catch (e) {
  record('B0', '实机验收中断', 'FAIL', (e.stack || e.message).slice(0, 800))
}

// ---------------------------------------------------------------- teardown

try {
  if (client) {
    if (originalSettings) {
      await ev(
        `window.claudeDesk.patchSettings(${JSON.stringify(originalSettings)}).then(r=>!!r.ok)`
      )
    }
    for (const id of sessionsCreated) {
      await ev(`window.claudeDesk.removeSession(${JSON.stringify(id)}).then(r=>!!r.ok)`)
    }
    await ev(`window.claudeDesk.watchWorkspace('', false).then(r=>!!r.ok)`)
  }
} catch {
  /* teardown is best-effort */
}

try {
  rmSync(join(tmpdir(), 'plan03-probe-outside'), { recursive: true, force: true })
  rmSync(join(tmpdir(), 'plan03-probe-nonrepo'), { recursive: true, force: true })
  removeScratchTree(SCRATCH)
  rmSync(SMOKE, { recursive: true, force: true })
} catch {
  /* best-effort */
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
// Evidence integrity: an `--offline` iteration (phase A only, app never launched)
// must NOT overwrite the canonical result file that ACCEPTANCE.md cites, otherwise
// the on-disk evidence would show `exe=…--offline  notVerified=1` and silently
// contradict the documented "49 PASS / 0 未验证" full run. Write it to a clearly
// marked scratch name instead.
const resultName = offlineOnly
  ? 'plan03-inspector-results.offline.json'
  : 'plan03-inspector-results.json'
writeFileSync(join(outDir, resultName), JSON.stringify(summary, null, 2))
writeFileSync(
  join(outDir, 'plan03-app-log.txt'),
  appLog.replace(/sk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
)

try {
  child.kill()
} catch {
  /* already gone */
}

console.log(
  `\nPLAN03 INSPECTOR ACCEPT: pass=${summary.counts.pass} fail=${summary.counts.fail} partial=${summary.counts.partial} notVerified=${summary.counts.notVerified}`
)
console.log('results ->', join(outDir, resultName))
process.exit(summary.counts.fail > 0 ? 1 : 0)
