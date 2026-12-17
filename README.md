# ClaudeDesk

ClaudeDesk 是把**本机已安装的 Claude Code CLI** 包装成的现代化 Windows 桌面应用。
它不是模型客户端，也不调用任何模型 API —— 它把你系统里真实的 `claude` 常驻交互会话
放进一个真正的 Windows 伪终端（ConPTY），并用一个类工作台的界面管理它。

> 一句话：图形外壳 + 真终端。所有斜杠命令、Skills、MCP、权限审批、模型配置与登录状态，
> 都还是你本机 Claude Code 那一套，ClaudeDesk 不替换、不模拟、不上传。

---

## 它不是什么（重要）

- **不是** `claude -p` 的一次性调用包装。
- **不是**把终端输出用正则拆成"消息气泡"的聊天客户端。
- **不是**把 `/` 命令硬编码成假按钮。
- **不修改**、不重置你 `~/.claude` 下任何已有配置与会话。
- **不显示**、不复制任何 API Key / Token；日志默认不记录输入正文、终端全文或环境变量。

---

## 功能

| 区域 | 能力 |
| --- | --- |
| 左侧栏（默认 260px） | 对话 / 任务 两个页签；可拖动调宽、可折叠并记住宽度；按项目分组；搜索、置顶、重命名、归档 |
| 中央交互区 | 每个会话一个原生 xterm.js 终端，绑定到独立的原生 Claude Code PTY；切换会话只改显示绑定，**不重启进程** |
| 多会话并行 | 多个 Claude Code 会话同时运行，各自独立 PTY 与独立路由，隐藏会话的输出仍被缓冲 |
| 右下角模型控件 | 显示从本机配置读取到的**真实模型标识**；读不到时显示"模型 · 打开选择器"并注明未自动同步 |
| 恢复历史 | 从 CLI 自己的磁盘历史索引（只读）恢复指定会话，使用原工作目录与 `--resume <id>` |
| 任务视图 | 会话级任务（创建、命名、标记完成、跳转），明确标注来源于 ClaudeDesk，不冒充原生任务 |
| 外观 | 浅色 / 深色 / 跟随系统；中英文对齐的等宽字体；字体缩放；高 DPI |

---

## 技术栈（版本已锁定）

- Electron 32.3.3 · TypeScript 5.6.3 · React 18.3.1 · Vite 5 (electron-vite 2.3.0)
- @xterm/xterm 5.5.0 · @xterm/addon-fit 0.10.0 · @xterm/addon-unicode11 0.9.0 · @xterm/addon-web-links 0.12.0
- node-pty 1.1.0（N-API / ABI 稳定，随包携带 win32-x64 预构建，**无需本机编译工具链**）
- Windows 使用 ConPTY（`useConpty: true`）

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

产出（**已验证的正式发行目录为 `dist/`**）：

- 免安装目录：`dist/win-unpacked/ClaudeDesk.exe`
- 安装包：`dist/ClaudeDesk-Setup-<version>-x64.exe`
- 便携包：`dist/ClaudeDesk-Portable-<version>-x64.exe`

> 直接双击 `dist/win-unpacked/ClaudeDesk.exe` 即可运行，不需要开发服务器或终端。
> 如需指定干净输出目录（规避被外部进程锁定的旧 `release*/`）：
> `npx electron-builder --win --x64 --config.directories.output=dist`

---

## 安全设计

- 渲染进程：`contextIsolation: true` + `sandbox: true` + `nodeIntegration: false`，禁用远程导航。
- preload 只暴露窄接口，对每个 IPC 入参做类型、长度与来源校验；渲染层拿不到 `require` / shell。
- 启动 CLI 使用**可执行文件 + 参数数组**（`node-pty.spawn`），从不拼接命令字符串；`.ps1` / `.bat` shim 一律拒绝。
- 只结束本应用自己创建的子进程，不按进程名批量结束。
- 日志只记结构化事件，并对疑似密钥模式做脱敏。

---

## 已知限制

见 `HANDOVER.md` 的「已知限制」与「验收表」。要点：

1. 模型控件优先读取 `~/.claude/settings.json` 的真实模型标识；**当前未实现**从原生 `/model` 选择器实时回流，因此当配置中无具体标识时显示"模型 · 打开选择器"。
2. 分发产物**本地未签名**（无代码签名证书），Windows 首次运行可能出现智能屏幕提示 —— 这是预期行为，应用不会绕过安全提示。
3. 会话级任务与原生后台任务是两回事；首版只提供会话级任务，并提供进入原生界面的入口。
4. 长输出的滚动由**原生 CLI 自身**管理（其使用 DEC alternate screen，与系统终端行为一致）。

---

## 验收

全部 8 套自动化验收（真实打包 exe、关闭开发服务器）**失败 0、未验证 0**，详见 `docs/acceptance/ACCEPTANCE.md`：

```bash
node scripts/interaction-accept.mjs "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9577
node scripts/probe-ime.mjs          "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9621
node scripts/resize-accept.mjs      "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9601
```

---

## 目录结构

```
src/
  main/        主进程：CLI 解析、会话/PTY 管理、历史索引、模型控制器、设置、日志
  preload/     窄接口桥（contextBridge）
  shared/      IPC 通道常量与领域类型
  renderer/    React 界面（Rail / TerminalStage / SessionTerminal / ModelDock / Dialogs）
scripts/       诊断与验收脚本（CLI 探测、PTY 烟雾测试、各验收套件、IME 探针）
build/         图标等打包资源
dist/          已验证的正式发行产物
```
