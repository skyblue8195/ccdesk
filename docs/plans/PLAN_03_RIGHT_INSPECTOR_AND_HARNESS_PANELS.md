# PLAN 03 — 右侧工作台检查器（文件树 / 实时 Git Diff / 任务进程 / 扩展中心）

> 前置依赖：`PLAN_01` 完成（可与 `PLAN_02` 并行开发）。
> 前置阅读：`src/main/providers.ts`、`src/main/settings.ts`、`src/renderer/src/components/Dialogs.tsx`、`src/renderer/src/components/ProviderDialog.tsx`

---

## 1. 目标

让 ClaudeDesk 真正具备 **DSH 级别的工程工作台（Harness）能力**，用户无需频繁切回 VS Code 或命令行即可审阅 CC 的一切改动、管理文件、监控后台任务与配置扩展。

---

## 2. 具体实现清单

### 2.1 主进程工作区服务（`src/main/workspace-service.ts` + IPC 注册）
所有路径严格做规范化与越界校验（仅允许访问当前会话 `cwd` 内部，严禁路径穿越）：
- **文件树接口**：`workspace:listDir(cwd, relPath)`，惰性展开目录，默认折叠/置灰 `.git / node_modules / __pycache__ / dist / out`，返回文件名、类型、大小与 Git 状态标记（`M / A / D / ?`）。
- **只读文件预览**：`workspace:readFilePreview(cwd, relPath)`，带大小上限（如 512KB）与二进制检测，用于侧边快速查看代码与点击“引用到对话（`@path`）”。
- **实时 Git 检查器**：`workspace:gitStatus(cwd)` 与 `workspace:gitDiff(cwd, relPath, staged?)`：
  - 使用 `execFile('git', [...], { cwd })`（严禁 shell 拼接防注入），超时 3 秒。
  - 返回当前分支名、领先/落后提交数、变更文件列表（Staged / Unstaged / Untracked）、以及单文件 unified diff。
  - 非 Git 目录优雅降级，展示“当前目录非 Git 仓库”。

### 2.2 右侧检查器四标签面板（`src/renderer/src/components/inspector/`）
- `InspectorPanel.tsx`：顶部 4 个紧凑标签页 + 刷新按钮 + 关闭按钮：
  1. **变更（Git Diff）**：
     - 展示当前会话工作区的变更文件数徽标（如 `Diff 4`）。
     - 列表分组显示修改/新增/删除文件，点击展开专业红绿行号 Diff 视图（Unified / Split 可选）。
     - 提供快捷操作：「让 CC 审查当前变更」「在资源管理器定位」「复制文件路径」。
  2. **文件（Explorer）**：
     - 惰性加载项目文件树 + 顶部快速过滤框。
     - 单击预览代码，右键/悬浮按钮支持「插入 `@路径` 到输入框」「系统默认程序打开」「复制相对路径」。
  3. **任务与状态（Tasks & Harness）**：
     - 展示当前会话的实时任务清单（自动从 transcript 中解析 CC 的 `TodoWrite` / 任务列表，并兼容已有会话级手动任务标记，明确标注来源不混淆）。
     - 展示活跃子会话/后台运行状态与当前会话真实 PTY PID、启动时间、已运行分钟数、历史日志一键定位。
  4. **终端停靠（Docked Terminal）**：
     - 允许把原生 ConPTY 终端直接停靠在右侧或底部，实现“左看对话、右看实时终端”的 DSH 联调工作流。

### 2.3 统一扩展与配置中心（升级 `SettingsDialog` 与 `ProviderDialog`）
- 在左侧导航轨「配置与扩展」入口整合为清爽的多页设置视图（非简陋小弹窗）：
  - **模型与运营商**：完整保留已验证的 dsh 凭据库 + Ali/DeepSeek Anthropic 兼容网关 + 官方 Claude 配置，清晰展示可用模型与 `MODEL_DENIED` 状态，支持一键连通性测试（复用 `scripts/probe-anthropic-endpoints.mjs` 逻辑）。
  - **Skills & MCP 只读总览**：只读扫描 `~/.claude/` 与当前项目 `.claude/` / `.agents/skills/` 中的已安装 Skills 与 MCP 配置，让用户一目了然当前会话挂载了哪些能力（不私自篡改用户全局配置）。
  - **外观与终端**：浅/深/跟随系统主题、字体族与字号、默认视图模式（对话/分屏/终端）、快捷键总览。
  - **诊断与日志**：CLI 路径与版本检测、一键打开日志目录、脱敏诊断信息复制。

---

## 3. 验收标准

1. 在会话中让 CC（或手动）修改工作区文件，右侧 `Diff` 面板 1 秒内（或点击刷新）准确列出变更并正确渲染红绿行内对比。
2. 文件树点击「插入 `@路径`」可准确将相对路径填入底部 Composer。
3. 非 Git 目录与超大文件（>1MB）均优雅提示，不崩溃、不卡死主进程。
4. Skills / MCP / 运营商只读扫描严守零密钥泄露（绝不在 UI 或日志中打印任何 `sk-` / token 明文）。
