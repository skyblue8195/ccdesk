# PLAN 04 — 全链路自动化验收、Windows 打包发行与 Git 规范推送

> 前置依赖：`PLAN_01`、`PLAN_02`、`PLAN_03` 全部完成。
> 前置阅读：`HANDOVER.md`、`electron-builder.yml`、`scripts/` 现有验收脚本、`git status`

---

## 1. 目标

确保重构后的 ClaudeDesk v2 不是“开发模式能跑的 Demo”，而是**经过真机打包 exe 全套自动化验收、可直接双击使用的桌面应用**，并干净规范地提交推送到 `https://github.com/skyblue8195/ccdesk.git`。

---

## 2. 具体实现清单

### 2.1 升级与补齐自动化验收套件（`scripts/`）
在保留并跑通原有 9 套验收脚本的基础上，新增 2 套 v2 专项验收脚本（均针对真实打包的 `dist/win-unpacked/ClaudeDesk.exe` 运行，串行执行避开单实例锁）：
1. `scripts/dsh-layout-accept.mjs`：
   - 验证四区布局完整渲染（TitleBar、ActivityBar、Sidebar、Stage、Inspector 开关）。
   - 验证左右栏拖拽调宽与重启持久化。
   - 验证 `对话 / 分屏 / 终端` 三种视图切换期间 PTY 进程 PID 不变、不重启。
   - 验证主题切换（浅色/深色）与无控制台未捕获异常。
2. `scripts/inspector-composer-accept.mjs`：
   - 验证底部 Composer 中文 IME 合成输入（`compositionstart/update/end`）不误发、`@` 文件搜索下拉、`/` 命令提示弹层。
   - 验证在临时测试工作区修改文件后，右侧 Git Diff 面板正确显示变更文件与红绿 diff 行。
   - 验证实时 Transcript 渲染器能正确解析用户消息、Markdown、代码块与折叠 Tool Call 卡片。

### 2.2 干净打包与桌面快捷方式更新
1. 升级 `package.json` 版本号至 `0.2.0`（或与 CHANGELOG 一致）。
2. 执行完整类型检查、生产构建与 Windows x64 打包（输出到 `dist/`，避开旧锁目录）：
   ```bash
   npm run typecheck
   npm run build
   npx electron-builder --win --x64 --config.directories.output=dist
   ```
3. 更新桌面快捷方式并核验指向最新已验收 exe：
   ```bash
   env -u ELECTRON_RUN_AS_NODE npx electron scripts/make-shortcut.cjs dist/win-unpacked/ClaudeDesk.exe
   env -u ELECTRON_RUN_AS_NODE npx electron scripts/read-lnk.cjs "E:\\Desktop\\ClaudeDesk.lnk"
   ```
4. 逐一串行运行全部 11 套验收脚本，输出结构化报告到 `docs/acceptance/`，更新 `docs/acceptance/ACCEPTANCE.md` 与 `HANDOVER.md`（附实机界面截图到 `docs/screenshots/`）。

### 2.3 安全审查与 Git 提交推送（`origin/main` = `skyblue8195/ccdesk`）
1. **推送前强制敏感信息与垃圾文件扫描**：
   - 检查 `.gitignore` 确保排除 `node_modules/`、`dist/`、`out/`、`release*/`、`.acceptance-cwd*/`、`.smoke/`、`*.tsbuildinfo`、日志文件与任何密钥文件。
   - 全量检索 `git diff --cached`：严禁出现任何 API key（`sk-`、`DASHSCOPE_API_KEY` 实值、token、个人绝对路径密钥或隐私聊天记录）。
2. **分主题规范提交**（清晰可追溯的 commit history）：
   - `feat(providers): add dashscope anthropic-compatible endpoint and model denylist`（收纳此前已改好的 4 个 Ali 接入文件）
   - `feat(ui): redesign shell with DSH-style four-pane layout and theme tokens`
   - `feat(chat): add live JSONL transcript timeline, rich composer and split terminal`
   - `feat(inspector): add workspace file tree, live git diff, tasks and extensions view`
   - `chore(release): add v2 acceptance suite, update README/HANDOVER and bump v0.2.0`
3. 核对远端仓库为 `origin https://github.com/skyblue8195/ccdesk.git` 后执行 `git push origin main`，确认推送成功且工作区 `git status` 干净。

---

## 3. 最终交付检查表

- [ ] `npm run typecheck` 0 错
- [ ] 全部 11 套自动化验收（针对 `dist/win-unpacked/ClaudeDesk.exe`）0 FAIL
- [ ] `E:\Desktop\ClaudeDesk.lnk` 可双击直接启动全新 DSH 布局版应用
- [ ] 敏感信息扫描 0 命中
- [ ] `git push origin main` 成功，远端 `skyblue8195/ccdesk` 与本地一致
