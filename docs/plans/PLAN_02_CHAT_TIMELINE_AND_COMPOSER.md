# PLAN 02 — DSH 风格富对话时间线、底部 Composer 与原生 CC 双引擎融合

> 前置依赖：`PLAN_01` 完成。
> 前置阅读：`src/main/transcript.ts`、`src/main/session-manager.ts`、`src/renderer/src/components/ConversationView.tsx`、`src/renderer/src/components/SessionTerminal.tsx`、`src/renderer/src/components/ModelDock.tsx`

---

## 1. 目标

打造**体验与 DSH 一致、内核是 100% 原生 Claude Code** 的中央核心交互体验：
- 不再让用户默认盯着黑框终端，而是默认看到**实时流式更新的 DSH 风格富对话时间线**（用户气泡、助手 Markdown 回复、思考/推理折叠块、工具调用与输出折叠卡、代码编辑 Diff 预览卡）。
- 底部提供 **DSH 风格富 Composer 输入框**，将用户输入安全送入常驻 Claude Code PTY（保留原生中文 IME 合成保护、多行整块粘贴、`/` 命令提示、`@` 文件路径补全、拖拽文件/图片路径插入、一键停止 `Ctrl+C`、模型/运营商快速切换）。
- **零妥协双模 / 分屏**：顶部一键在 `对话（Chat）` / `分屏（Split：上对话下终端或左对话右终端）` / `原生终端（Terminal）` 间瞬切；**`SessionTerminal` 始终保活挂载不卸载**。当 CLI 弹出交互式审批或 TUI 选择器时，自动弹出提示条支持一键聚焦终端或直接发送按键（如 `y/n/Esc`）。

---

## 2. 具体实现清单

### 2.1 主进程实时 Transcript 监听引擎（`src/main/transcript-watcher.ts`）
- 复用并升级现有 `src/main/transcript.ts`：
  - 定位当前活跃会话对应的 `~/.claude/projects/<encoded-cwd>/<claudeSessionId>.jsonl`（若新建会话尚未拿到 `claudeSessionId`，通过目录内最新修改的 `.jsonl` 增量绑定并在 `session-store` 中落盘）。
  - 使用 `fs.watch` + 轻量轮询防抖（150ms）增量读取新增 JSONL 行（只按字节偏移增量读，绝不每次全量重读大文件）。
  - 解析完整结构化事件块并通过 IPC `transcript:delta` / `transcript:snapshot` 推送给渲染层：
    - `user_message`（文本、附带路径）
    - `assistant_text`（Markdown 正文）
    - `thinking`（可折叠思考块，标注字数/耗时）
    - `tool_use`（工具名如 `Bash / Read / Edit / Write / Grep / Glob / WebFetch / Task`、参数摘要、状态 `running / done / error`）
    - `tool_result`（与对应 `tool_use_id` 关联折叠展示，超长输出支持截断展开与一键复制）
    - `token_usage`（从 transcript usage 字段提取真实 input/output/cache tokens，展示在会话状态栏，读不到时不伪造）

### 2.2 富对话时间线渲染器（`src/renderer/src/components/chat/`）
- 按需引入轻量安全的渲染依赖（如 `marked` + `dompurify` + `highlight.js` 或纯自研安全 AST 渲染器，严禁未经消毒的 `dangerouslySetInnerHTML`）。
- 核心组件：
  - `ChatTimeline.tsx`：智能自动滚底（用户向上翻阅历史时暂停自动滚底，底部出现“回到底部”浮标）；空会话时展示 DSH 风格欢迎页（项目名、快捷提示卡片、最近会话恢复入口）。
  - `MessageBubble.tsx`：用户消息卡片（支持一键复制、折叠超长粘贴）与助手消息块（清晰排版、代码块带语言标签与一键复制按钮）。
  - `ToolCallCard.tsx`：按工具类型差异化呈现——`Read/Glob/Grep` 紧凑单行折叠；`Bash` 显示命令与可展开输出；`Edit/Write` 显示红绿行内 Diff 摘要；执行中带脉冲指示点。
  - `ApprovalBanner.tsx`：检测 PTY 尾部输出是否处于交互审批 / 菜单状态（如 `Allow / Deny`、`/model` 选择器），在对话流底部温和浮现「原生 CLI 等待交互 — 点击切入终端 / 发送 y / 发送 n / Esc」操作条，绝不阻断原生行为。

### 2.3 DSH 风格底部富 Composer（`src/renderer/src/components/chat/Composer.tsx`）
- 自适应高度多行输入区（`Enter` 发送、`Shift+Enter` 换行；完整监听 `compositionstart / compositionupdate / compositionend` 确保中文输入法选词回车绝不误发送）。
- **原生体验桥接**：
  - 发送文本时通过已验证的 `api.writePty(sessionId, payload)` 写入（多行走 bracketed paste `\x1b[200~...\x1b[201~` + `\r`），确保与直接在终端敲击 100% 一致。
  - 输入 `/` 开头时，展示常用原生 Claude Code 斜杠命令速查弹层（`/compact`、`/clear`、`/model`、`/cost`、`/status`、`/mcp`、`/memory`、`/review` 等，明确标注为“直通原生 CLI”，选中后发往 PTY；涉及 TUI 交互的命令如 `/model` 自动提示或切到分屏终端）。
  - 输入 `@` 时，通过主进程快速索引当前 `cwd` 文件（忽略 `.git`、`node_modules`、`dist`）弹出模糊搜索下拉，选中即插入相对路径。
  - 支持拖放本地文件/图片到输入框，自动插入安全转义路径。
- 底部工具栏集成：
  - 模型与运营商选择胶囊（复用 `ProviderDialog` + 原生 `/model` 入口，展示真实模型 ID 或“未同步”）。
  - Token 用量胶囊（来自真实 transcript usage）。
  - 视图快速切换（对话 / 分屏 / 终端）与停止按钮（发送 `\x03` 中断当前生成）。

---

## 3. 验收标准

1. 在对话模式输入中英文与多行代码并回车，消息实时送入原生 CC 并流式渲染出助手回复与 Tool Call 折叠卡。
2. 切换到分屏或终端模式，看到同一活会话完整画面，无进程重启、无输入丢失。
3. 中文 IME 合成事件测试（`probe-ime.mjs`）在终端与 Composer 两条路径均 100% PASS（预编辑拼音绝不误发，选词上屏不重复）。
4. 大型长会话（>500 条消息 / >2MB JSONL）切换与滚动流畅无卡顿。
