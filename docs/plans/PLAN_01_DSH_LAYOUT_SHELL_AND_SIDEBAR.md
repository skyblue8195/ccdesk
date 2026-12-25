# PLAN 01 — DSH 风格应用外壳、Design System 与四区布局重构

> 前置阅读：`HANDOVER.md`、`docs/plans/PLAN_00_MASTER_ARCHITECTURE.md`、`src/main/index.ts`、`src/renderer/src/App.tsx`、`src/renderer/src/components/Rail.tsx`、`src/renderer/src/styles/global.css`

---

## 1. 目标

把当前偏向“终端壳”的布局彻底重构为 **DSH 风格专业桌面应用外壳**：
- 自定义无边框顶部标题栏（Windows 原生窗口控制 + 居中工作区/会话标题 + 右侧面板开关）。
- **四区结构**：
  1. **最左极窄导航轨（Activity Bar，48px 固定）**：会话（Chats）、工作区文件（Files）、任务与历史（History/Tasks）、配置与运营商（Providers/Settings）。
  2. **左侧项目与会话侧栏（Sidebar，默认 260px，支持 200–420px 拖拽调宽与折叠记忆）**：按项目目录分组折叠、搜索过滤、置顶、状态圆点（运行中/思考中/等待审批/已退出/错误）、右键菜单（重命名、置顶、打开目录、停止、归档、移除）。
  3. **中央主舞台（Stage）**：顶部上下文 Header + 主体内容区（供 PLAN_02 承载富对话流与原生 PTY 双模视图）。
  4. **右侧可折叠检查器槽位（Inspector Slot，默认收起或 340px，可拖拽 260–560px）**：供 PLAN_03 挂载文件树 / Git Diff / 任务面板。

---

## 2. 具体实现清单

### 2.1 Electron 主进程与窗口控制（`src/main/index.ts`、`src/preload/index.ts`、`src/shared/ipc.ts`）
- Windows 下启用 `titleBarStyle: 'hidden'` + `titleBarOverlay`（或完全自定义 React 标题栏按钮 + IPC `window:minimize / maximize / close / isMaximized`），保证标题栏区域可拖拽（`-webkit-app-region: drag`）、交互控件不可拖拽（`no-drag`）。
- 在 `AppSettings`（`src/shared/types.ts`、`src/main/settings.ts`）中新增持久化字段：
  - `inspectorOpen: boolean`（默认 `false`）
  - `inspectorWidth: number`（默认 `340`，钳位 `260..560`）
  - `inspectorTab: 'files' | 'diff' | 'tasks' | 'terminal'`
  - `defaultViewMode: 'chat' | 'terminal' | 'split'`（默认 `'chat'`，老用户可切回 `'terminal'`）

### 2.2 DSH 风格 Design System（`src/renderer/src/styles/tokens.css` + `global.css`）
- 建立完整 CSS Variables 体系（浅色 + 深色双套高对比度调色板）：
  - 层级背景：`--bg-app`、`--bg-rail`、`--bg-sidebar`、`--bg-surface`、`--bg-elevated`、`--bg-hover`、`--bg-active`
  - 边框与分割线：`--border-subtle`、`--border-default`、`--border-strong`
  - 语义强调色：`--accent`、`--accent-soft`、`--ok`、`--warn`、`--err`、`--info`
  - 字体与排版：中文优先 `Segoe UI Variable / Microsoft YaHei UI / PingFang SC`，代码/终端等宽 `Cascadia Code / JetBrains Mono / Consolas`，字号阶梯 `--text-xs..xl`。
- 统一自定义细滚动条、微动效（120–180ms ease）、无闪烁主题切换。

### 2.3 新组件拆解（`src/renderer/src/components/layout/`）
- `TitleBar.tsx`：应用标志、当前项目与 Git 分支胶囊（占位接口待 PLAN_03 接入真实分支）、快捷新建按钮、切换视图模式（对话 / 分屏 / 终端）、右侧检查器开关、窗口控制按钮。
- `ActivityBar.tsx`：48px 竖向图标栏，支持快捷键提示（`Ctrl+1/2/3/4`、`Ctrl+B` 折叠侧栏、`Ctrl+J` 折叠右侧检查器、`Ctrl+\`` 切换终端）。
- `Sidebar.tsx`：重构原 `Rail.tsx`，按项目目录树组织会话，保留全部现有操作（新建、搜索、历史恢复、置顶、归档、停止、打开目录、任务标记）并增加“当前活跃进程计数”徽标。
- `WorkspaceHeader.tsx`：中央舞台顶部轻量条，展示当前会话标题（支持双击内联重命名）、工作目录短路径（点击在资源管理器打开）、连接状态徽章、当前模型/运营商胶囊（点击直接打开 `ProviderDialog`）。
- 保留顶部多会话标签切换能力（或整合进 TitleBar / 轻量 TabStrip），确保原 `newfeat-accept.mjs` 对 `.tab-strip-empty` 等核心交互语义兼容或同步更新验收选择器。

---

## 3. 验收标准

1. `npm run typecheck` 与 `npm run build` 零错误零警告。
2. 左右两栏均可平滑拖拽调整宽度、折叠展开，重启应用后精确恢复状态。
3. 浅色 / 深色 / 跟随系统三种主题下，文字对比度清晰、无白边闪烁、高 DPI（125%/150%）不模糊不溢出。
4. 原有常驻 PTY 切换不重启进程的特性 100% 保持（`multisession-accept.mjs` 与 `resize-accept.mjs` 全部 PASS）。
