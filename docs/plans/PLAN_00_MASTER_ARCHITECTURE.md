# ClaudeDesk v2 — DSH 风格桌面应用重构总计划书（Master Plan）

> 仓库：`E:\Desktop\ClaudeDesk`（远端 `https://github.com/skyblue8195/ccdesk.git`）
> 目标：将 ClaudeDesk 从“终端壳小程序”升级为**完全仿照 DSH 桌面端布局、底层 100% 保留原生 Claude Code CLI 能力与体验**的专业级 Windows 桌面 Agent Harness 应用，并完成打包验收与 Git 发布。

---

## 1. 产品定位与核心原则

1. **视觉与布局完全对齐 DSH 桌面端**：
   - 四区工作台架构：**极简左侧主导航轨（48px） + 可调项目/会话侧栏（260px） + 中央富对话/双模工作区 + 右侧可折叠检查器面板（340px）**。
   - 专业桌面应用质感：自定义 Windows 无边框标题栏（含窗口最小化/最大化/关闭、当前工作区路径与分支徽章、全局命令面板触发器）、统一 Design Token（浅色/深色/跟随系统）、精致圆角卡片、清晰的视觉层级与留白。
2. **原生 Claude Code 体验零妥协（硬红线）**：
   - 每个会话仍由真实的常驻 `node-pty`（Windows ConPTY）进程驱动，切换会话绝不重启进程。
   - 绝不伪造或阉割原生 CC 功能：`/` 斜杠命令、权限审批、Skills、MCP、多模型/多运营商（含已接入的 dsh 凭据库与 Ali/DeepSeek Anthropic 网关）、`--resume` 历史恢复、中文 IME 合成输入必须 100% 原生可用。
   - **双引擎无感融合**：默认呈现 DSH 风格的流式结构化对话界面 + 底部富 Composer，同时一键切换或底部/右侧停靠原生 ConPTY 终端（Terminal 永不卸载，保持活连接），任何需要原生 TUI 交互（如 `/model`、复杂审批、交互式菜单）均可无缝切入。
3. **安全与工程底线**：
   - 保持 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`。
   - 密钥绝不落盘到仓库或日志，继续沿用 `apiKeyHelper` 与日志脱敏。
   - 只清理本应用创建的子进程，不按进程名误杀外部进程。

---

## 2. 四阶段执行路线与依赖关系

```text
PLAN_01 (DSH 布局外壳 + 主题系统 + 项目/会话侧栏)
   │
   ├──► PLAN_02 (富对话时间线 + 实时 Transcript 流 + 底部 Composer + 双模终端)
   │
   ├──► PLAN_03 (右侧检查器: 文件树 / 实时 Git Diff / 任务与后台进程 / Skills & MCP)
   │
   └──► PLAN_04 (全链路验收脚本升级 + Windows 打包 + 快捷方式 + Git 规范提交推送)
```

| 计划书 | 核心交付 | 可并行性 | 验收门槛 |
| --- | --- | --- | --- |
| `PLAN_01_DSH_LAYOUT_SHELL_AND_SIDEBAR.md` | 无边框标题栏、四区布局、Design Tokens、左侧导航轨与项目会话树 | 必须先执行 | `npm run typecheck && npm run build` 0 错 + 现有 9 套验收通过 |
| `PLAN_02_CHAT_TIMELINE_AND_COMPOSER.md` | 实时 JSONL 文件监听、Markdown/Code/ToolCard/Diff 渲染、富 Composer（IME/`@`/`/`/拖拽）与原生 PTY 联动 | 依赖 PLAN_01 | 发送消息→实时渲染卡片→切终端一致 + `probe-ime.mjs` 6/6 PASS |
| `PLAN_03_RIGHT_INSPECTOR_AND_HARNESS_PANELS.md` | 右侧三栏检查器（文件树、Git Diff 审阅器、任务/进程）、Skills/MCP/运营商中心 | 依赖 PLAN_01（可与 PLAN_02 并行） | 修改文件实时刷出 Diff、可一键查看行内对比、不卡 UI |
| `PLAN_04_QA_PACKAGING_AND_GIT_RELEASE.md` | 新增 UI/布局/Diff 验收套件、`dist/` 重打包、`ClaudeDesk.lnk` 更新、清理并 push `origin/main` | 依赖 PLAN_01–03 | 全验收 0 FAIL + 干净 `git status` + 远端同步成功 |

---

## 3. 给 CC 的通用执行纪律

- 每阶段开始前先运行 `git status -sb` 与 `npm run typecheck` 确认基线干净（注意当前工作区已有 4 个关于 Ali 接入的已修改文件，须保留并纳入最终规范提交）。
- 严格遵循 `src/shared/ipc.ts`、`src/preload/index.ts`、`src/main/`、`src/renderer/src/` 分层架构，所有新 IPC 通道必须做参数校验与类型声明。
- 每完成一个阶段，更新 `HANDOVER.md` 进度并运行 `npm run typecheck && npm run build` 留证。
