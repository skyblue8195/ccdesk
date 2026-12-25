/**
 * Native Claude Code slash commands, for the Composer's `/` palette (PLAN_02 §2.3).
 *
 * IMPORTANT: this list is a *shortcut hint* only. ClaudeDesk does not implement any of
 * these commands — selecting one types the command into the PTY, exactly as if the
 * user had typed it, and the CLI does the rest. Anything not listed still works: the
 * user can type any command and press Enter.
 *
 * `opensTui` marks the commands that put the CLI into a full-screen interactive mode
 * (`/model`, `/mcp`, …). Those are usefully run in the split/terminal surface, so
 * choosing one offers to show the terminal first instead of silently typing into an
 * invisible screen.
 */

export interface SlashCommand {
  /** The command without the leading slash, e.g. `compact`. */
  cmd: string
  /** One-line Chinese description of what the native command does. */
  desc: string
  /** True when the command takes over the screen with an interactive selector. */
  opensTui?: boolean
  /** True when the command needs arguments to be useful. */
  needsArgs?: boolean
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { cmd: 'compact', desc: '压缩上下文，保留要点，释放上下文窗口' },
  { cmd: 'clear', desc: '清空当前会话上下文，重新开始' },
  { cmd: 'model', desc: '打开原生模型选择器（全屏交互）', opensTui: true },
  { cmd: 'cost', desc: '查看本会话的 token 用量与花费' },
  { cmd: 'status', desc: '查看当前会话状态（模型、目录、版本）' },
  { cmd: 'mcp', desc: '查看 / 管理 MCP 服务器（全屏交互）', opensTui: true },
  { cmd: 'memory', desc: '编辑 CLAUDE.md 记忆文件（全屏交互）', opensTui: true },
  { cmd: 'review', desc: '请求对本仓库进行代码审查' },
  { cmd: 'init', desc: '为当前项目生成 CLAUDE.md' },
  { cmd: 'resume', desc: '切换到历史会话（全屏交互）', opensTui: true },
  { cmd: 'agents', desc: '查看 / 管理子代理（全屏交互）', opensTui: true },
  { cmd: 'permissions', desc: '查看 / 修改工具权限（全屏交互）', opensTui: true },
  { cmd: 'hooks', desc: '查看 / 配置 hooks（全屏交互）', opensTui: true },
  { cmd: 'config', desc: '查看 / 修改原生配置' },
  { cmd: 'doctor', desc: '检查本机安装与配置是否健康' },
  { cmd: 'help', desc: '查看原生 CLI 的内置帮助' },
  { cmd: 'export', desc: '导出当前会话记录' },
  { cmd: 'add-dir', desc: '把另一个目录加入本会话工作范围', needsArgs: true },
  { cmd: 'terminal-setup', desc: '安装 Shift+Enter 换行所需的终端绑定' }
]

/** Case-insensitive filter used while the user is still typing the slash name. */
export function filterSlashCommands(query: string): SlashCommand[] {
  const q = query.replace(/^\//, '').trim().toLowerCase()
  if (!q) return SLASH_COMMANDS
  const starts = SLASH_COMMANDS.filter((c) => c.cmd.startsWith(q))
  const contains = SLASH_COMMANDS.filter(
    (c) => !c.cmd.startsWith(q) && (c.cmd.includes(q) || c.desc.toLowerCase().includes(q))
  )
  return [...starts, ...contains].slice(0, 12)
}
