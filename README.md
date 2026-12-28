# ClaudeDesk

ClaudeDesk 是把**本机已安装的 Claude Code CLI** 包装成的现代化 Windows 桌面工作台。
它不是模型客户端，也不调用任何模型 API —— 它把你系统里真实的 `claude` 常驻交互会话
放进一个真正的 Windows 伪终端（ConPTY），再用 DSH 风格的四区界面把它管理起来。

> 一句话：图形外壳 + 真终端 + 结构化对话视图。所有斜杠命令、Skills、MCP、权限审批、
> 模型配置与登录状态，都还是你本机 Claude Code 那一套，ClaudeDesk 不替换、不模拟、不上传。

---

## 它不是什么（重要）

- **不是** `claude -p` 的一次性调用包装。
- **不是**把终端输出用正则拆成"消息气泡"的聊天客户端（结构化视图读的是 CLI 自己写的 JSONL 记录）。
- **不是**把 `/` 命令硬编码成假按钮（Composer 的命令速查只把命令敲进原生 CLI，由 CLI 自己执行）。
- **不修改**、不重置你 `~/.claude` 下任何已有配置与会话；对 `~/.claude` 只有只读访问。
- **不显示**、不复制任何 API Key / Token；日志默认不记录输入正文、终端全文或环境变量。

---

## 四区工作台

| 区域 | 能力 |
| --- | --- |
| 标题栏（无边框自定义） | 项目 / Git 分支胶囊、新建对话、**对话 / 分屏 / 终端** 三模切换、侧栏与检查器开关、窗口最小化 / 最大化 / 关闭 |
| 导航轨（48px 固定） | 会话 / 工作区文件 / 任务与历史 / 运营商与配置（`Ctrl+1..4`），带活跃进程徽标 |
| 项目会话侧栏（默认 260px，200–420 可拖） | 按项目分组的会话树、搜索、置顶、归档、重命名、停止、移除、右键菜单；原生 PTY 状态圆点 |
| 中央舞台 | **对话**（结构化时间线）/ **分屏**（左对话右终端）/ **终端**（原生 xterm）；三种模式共用同一个常驻 ConPTY 进程，切换**不重启** |
| 右侧检查器（默认收起，340px，260–560 可拖） | 变更（实时 Git Diff，行内 / 并排红绿对比）、文件（惰性树 + 只读预览 + 插入 `@路径`）、任务与运行状态（原生任务清单 / 进行中工具调用 / 真实 PTY 事实）、终端停靠（右侧或底部） |
| 配置与扩展中心 | 模型与运营商（含一键连通性测试）、Skills & MCP 只读总览、外观与终端、诊断与日志（脱敏复制） |

---

## 功能

| 能力 | 说明 |
| --- | --- |
| 常驻原生 PTY | 每个会话一个独立 `node-pty`（ConPTY）进程；切换会话/视图只改显示绑定，**永不重启** |
| 结构化对话时间线 | 主进程增量监听 CLI 自己的 JSONL 记录（按字节偏移），渲染用户气泡、Markdown、代码块、折叠思考、工具调用卡片与行内 Diff |
| 富 Composer | 多行自适应输入框；Enter 发送 / Shift+Enter 换行；**完整中文 IME 保护**；`@` 文件补全；`/` 原生命令速查；拖入文件插入路径；模型 / 运营商 / Token 胶囊 |
| 实时 Git 检查器 | `execFile('git')` 只读调用（无 shell 拼接），变更列表按暂存位分组，行内 / 并排红绿对比带真实行号 |
| 工作区文件树 | 惰性展开 + 只读预览（大小与二进制保护），可插入 `@路径`、系统默认程序打开、资源管理器定位 |
| 多会话并行 | 多个会话同时运行，各自独立 PTY 与独立路由，隐藏会话的输出仍被缓冲 |
| 恢复历史 | 从 CLI 自己的磁盘历史索引（只读）恢复指定会话，使用原工作目录与 `--resume <id>` |
| 外观 | 浅色 / 深色 / 跟随系统（Design Tokens 双套）；中英文对齐等宽字体；字体缩放；高 DPI |

安全边界（未放宽）：渲染进程 `contextIsolation: true` + `sandbox: true` + `nodeIntegration: false`，
禁用远程导航，preload 只暴露窄接口并对每个入参做类型 / 长度 / 来源校验。

---

## 技术栈（版本已锁定）

- Electron 32.3.3 · TypeScript 5.6.3 · React 18.3.1 · Vite 5 (electron-vite 2.3.0)
- @xterm/xterm 5.5.0 · @xterm/addon-fit 0.10.0 · @xterm/addon-unicode11 0.9.0 · @xterm/addon-web-links 0.12.0
- node-pty 1.1.0（N-API / ABI 稳定，随包携带 win32-x64 预构建，**无需本机编译工具链**）
- Windows 使用 ConPTY（`useConpty: true`）
- Markdown 为自研 AST → React 元素渲染，全应用**没有一处 `dangerouslySetInnerHTML`**（不引入 marked / dompurify）

---

## 开发与构建

```bash
npm install            # 安装依赖（node-pty 走 N-API，无需 node-gyp 编译）
npm run typecheck      # 主进程 + 渲染层类型检查
npm run dev            # 开发模式（热更新）
npm run build          # 仅编译（out/）
npm run dist:dir       # 打包为免安装目录
npm run build:win      # 打包 NSIS 安装包 + 免安装 portable 包
```

产出（**已验证的正式发行目录为 `dist/`**，当前版本 0.2.0）：

- 免安装目录：`dist/win-unpacked/ClaudeDesk.exe`
- 安装包：`dist/ClaudeDesk-Setup-0.2.0-x64.exe`
- 便携包：`dist/ClaudeDesk-Portable-0.2.0-x64.exe`

> 直接双击 `dist/win-unpacked/ClaudeDesk.exe` 即可运行，不需要开发服务器或终端。
> 如需指定干净输出目录：
> `npx electron-builder --win --x64 --config.directories.output=dist`

---

## 验收

自动化验收套件**全部针对真实打包的 `dist/win-unpacked/ClaudeDesk.exe` 串行运行**（避开单实例锁），
结果、证据与如实记录的边界详见 `docs/acceptance/ACCEPTANCE.md`；逐轮过程与已知限制见 `HANDOVER.md`。

```bash
# 计划书要求的 11 套：9 套既有 + 2 套 v2 专项（PLAN_04）
node scripts/e2e-accept.mjs               "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9841
node scripts/interaction-accept.mjs       "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9577
node scripts/probe-ime.mjs                "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9621
node scripts/resize-accept.mjs            "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9601
node scripts/multisession-accept.mjs      "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9602
node scripts/lifecycle-accept.mjs         "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9603
node scripts/taskview-accept.mjs          "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9604
node scripts/newfeat-accept.mjs           "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9605
node scripts/relaunch-accept.mjs          "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9606
node scripts/dsh-layout-accept.mjs        "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9661
node scripts/inspector-composer-accept.mjs "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9651

# 另有 PLAN_02 / PLAN_03 阶段的两套专项套件（同一 exe 上复跑）
node scripts/chat-accept.mjs              "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9631
node scripts/inspector-accept.mjs         "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9641

# 本轮新增：模型实时回流验收（读自 CLI 本机转录，零伪造；12 项）
node scripts/model-live-accept.mjs        "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9644 --isolate

# 开发期可直接跑 out/ 产物：把 exe 换成 node_modules/electron/dist/electron.exe 并加 --app .
```

---

## 目录结构

```
src/
  main/        主进程：CLI 解析、会话/PTY 管理、JSONL 记录监听与解析、工作区服务（只读文件树/git）、
               扩展扫描、运营商连通性测试、历史索引、模型控制器、设置、日志
  preload/     窄接口桥（contextBridge）
  shared/      IPC 通道常量与领域类型（含各类上限/钳位常量）
  renderer/    React 界面
    components/layout/     标题栏 / 导航轨 / 侧栏 / 工作区头部 / 标签条
    components/chat/       对话时间线 / 消息气泡 / Markdown / 工具卡 / 审批条 / Composer
    components/inspector/  检查器外壳 / 变更 Diff / 文件树 / 任务与状态 / 终端停靠
    components/settings/   配置与扩展中心多页
    lib/                   Markdown AST、代码着色、原生命令表、Composer 载荷（纯函数）
    state/                 渲染层状态（store / chat / workspace）
    styles/tokens.css      Design Tokens（浅/深双套）
scripts/       诊断与验收脚本（CLI 探测、PTY 烟雾测试、13 套自动化验收/探针）
docs/plans/    四个阶段的实施计划书（PLAN_00–PLAN_04）
build/         图标等打包资源
dist/          已验证的正式发行产物（本地构建，不入库）
```

---

## 已知限制

见 `HANDOVER.md` 的「已知限制」与「验收表」。要点：

1. 模型控件优先读取 `~/.claude/settings.json` 的真实模型标识；当会话已有至少一个已完成回合时，
   **实时回读该会话最近一次回应实际使用的模型**（读自 CLI 自己写的本机转录 JSONL 字段 `requestedModel`），
   并显示「已同步」徽标（与配置值不同时显示「与配置不同·已同步」）。**读不到时不伪造**：
   如实回落到配置模型，仍无具体标识则显示「模型 · 打开选择器」。边界：回读的是**已完成回合实际使用**的模型，
   不是原生 `/model` 选择器**当前光标值**（后者不落盘、无证据源，任何"读取它"都只能是伪造，故不做）。
2. 结构化时间线**按记录行**增量刷新（CLI 每写一行记录才产生一个事件），不是逐 token 流式；终端里的逐帧输出仍由原生 PTY 承担。
3. 分发产物**本地未签名**（无代码签名证书），Windows 首次运行可能出现智能屏幕提示 —— 这是预期行为，应用不会绕过安全提示。
4. 会话级任务与原生后台任务是两回事；只提供会话级任务，并提供进入原生界面的入口。
5. 长输出的滚动由**原生 CLI 自身**管理（其使用 DEC alternate screen，与系统终端行为一致）。
6. 真实 OS 拖放的文件路径提取（`webUtils.getPathForFile`）无法用无头脚本伪造，需人工复核一次（接线与高亮已自动验证）。
</content>
