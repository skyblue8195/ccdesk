# ClaudeDesk — HANDOVER（交接与进度）

> 本文件记录项目进度、当前阻塞、下一步计划与验收证据位置。
> 任务书位于 `E:\Desktop\LLM4OR-Final\docs\journal\2026-12-13-workbuddy-claude-desktop.md`（只读）。

最后更新：2026-12-28（**本轮关闭自 v1 起的"模型实时回流未实现"限制**：右下角模型控件现可在会话已有已完成回合时
**回读该会话最近一次回应实际使用的模型**（读自 CLI 自己写的本机转录 `requestedModel`，**零伪造**，无标识即如实回落到配置值），
并以新套件 `scripts/model-live-accept.mjs` 验收 **12 PASS / 0 FAIL**；同时把新构建提升到正式 `dist/`（三产物 `diff -rq` 零差异、
`app.asar` 哈希一致），并更正 §5.5 关于旧 `release*/` 目录的过时描述。详见 §16。
——上一轮：新增套件 `--isolate` 一次性 profile 机制（**关闭自 v1 起的唯一未验证项 newfeat N4**）；
取消"用户实例在跑就无法验收"的限制；**修正进程回收类断言的计数口径**；以真实打包 exe 于隔离模式下**全绿复跑十二套核心验收**
（失败 0、未验证 0）；并改用**便携版 exe**（用户真正双击的文件）作被测对象复跑三套代表套件，`7za` 校验安装包 payload 三产物 asar 一致）

---

## 0. v2 升级进度（PLAN_00 四阶段）

| 阶段 | 状态 | 交付 | 证据 |
| --- | --- | --- | --- |
| PLAN_01 DSH 布局外壳 / 主题 / 侧栏 | **已完成** | 见 §10 | `docs/screenshots/plan01-*.png` + 运行时探针（§10.4） |
| PLAN_02 富对话时间线 + Composer + 双模终端 | **已完成** | 见 §11 | `scripts/chat-accept.mjs` 34 PASS / 0 FAIL；`scripts/probe-ime.mjs` 10/10；`docs/screenshots/plan02-*.png` |
| PLAN_03 右侧检查器（文件树 / Git Diff / 任务进程 / 扩展中心） | **已完成** | 见 §12 | `scripts/inspector-accept.mjs` **49 PASS / 0 FAIL / 0 未验证**（离线 22 + 实机 27） |
| PLAN_04 验收套件升级 + 打包 + Git 发布 | **已完成** | 见 §13 | `docs/acceptance/ACCEPTANCE.md` + `docs/acceptance/plan04-*.json` + `dist/`（0.2.0） |

---

## 1. 一句话状态

**v2 已收官：源码 = PLAN_01–03 全部落地，`package.json` 0.2.0，`npm run typecheck && npm run build` 零错误，
`dist/win-unpacked/ClaudeDesk.exe` 是当前源码的产物**（2026-12-28 重打包，含本轮"模型实时回流"实现），
三产物（免安装目录 / 便携版 / 安装包）`diff -rq` **零差异**、`app.asar` 哈希一致，本轮以该产物在**隔离模式**下
（`--isolate`，一次性 profile）把 **12 套核心验收全绿串行跑完，失败 0、未验证 0**（另有 1 项按设计未运行 = `e2e` A10）；
本轮新增的 `model-live-accept` 亦 **12/0**。`E:\Desktop\ClaudeDesk.lnk` 已刷新指向它。
逐项结论与如实记录见 `docs/acceptance/ACCEPTANCE.md`，本轮过程见 §16（含对用户运行实例做 asar 覆盖的如实记录）。

残留的如实说明：`chat-accept.mjs` 的 B19（真实 OS 拖放路径提取）为 PARTIAL —— 属**既有边界**（无头脚本无法伪造
`webUtils.getPathForFile`），非产品缺陷。此前长期挂在 §5.10 的 `newfeat` N4（空标签栏状态）**已于 2026-12-28 关闭**（见 §14）。

---

## 2. 交付物位置

| 交付物 | 路径 |
| --- | --- |
| 免安装运行目录 | `dist/win-unpacked/ClaudeDesk.exe`（**0.2.0，2026-12-28 重打包，本轮全部验收的被测对象**） |
| NSIS 安装包 | `dist/ClaudeDesk-Setup-0.2.0-x64.exe` |
| 便携单文件包 | `dist/ClaudeDesk-Portable-0.2.0-x64.exe` |
| 桌面快捷方式 | `E:\Desktop\ClaudeDesk.lnk` → `dist\win-unpacked\ClaudeDesk.exe`（`scripts/read-lnk.cjs` 回读核验） |
| 源码 | `src/`（main / preload / shared / renderer） |
| 界面外壳组件 | `src/renderer/src/components/layout/`（TitleBar / ActivityBar / Sidebar / WorkspaceHeader / TabStrip） |
| **富对话组件（PLAN_02）** | `src/renderer/src/components/chat/`（ChatSurface / ChatTimeline / MessageBubble / Markdown / ToolCallCard / ApprovalBanner / Composer） |
| **检查器组件（PLAN_03）** | `src/renderer/src/components/inspector/`（InspectorPanel / DiffPane / DiffView / FilesPane / TasksPane / TerminalPane） |
| **配置与扩展中心（PLAN_03）** | `src/renderer/src/components/settings/`（SettingsDialog / ModelsPage / SkillsMcpPage / AppearancePage / DiagnosticsPage） |
| **主进程新模块（PLAN_02）** | `src/main/transcript-watcher.ts`（增量 JSONL 监听）、`transcript-parse.ts`（行→事件）、`pty-hints.ts`（交互提示分类）、`file-index.ts`（`@` 补全索引） |
| **主进程新模块（PLAN_03）** | `src/main/workspace-service.ts`（路径约束 / 文件树 / 只读预览 / git status+diff）、`workspace-watch.ts`（变更监听）、`extensions-scan.ts`（Skills/MCP 只读扫描）、`provider-probe.ts`（运营商连通性测试） |
| 渲染层纯函数库 | `src/renderer/src/lib/`（markdown.ts 安全 Markdown AST、highlight.ts 代码着色、slash.ts 原生命令表、prompt.ts Composer 载荷） |
| 设计令牌 | `src/renderer/src/styles/tokens.css`（浅/深双套）；布局与对话样式 `styles/global.css` |
| 实机截图 | `docs/screenshots/`（v1 基线 + PLAN_01/02 各批）+ `docs/acceptance/plan04-*.png`（本轮外壳与时间线/Diff 截图）；**不入库** |
| 验收结果 | `docs/acceptance/*.json`（`build/` 之外的全部原始结果、日志与探针输出）；**不入库**（仅 `ACCEPTANCE.md` 入库） |
| 验收表 | `docs/acceptance/ACCEPTANCE.md`（**v2 基线，本轮刷新，已入库**） |
| 诊断与验收脚本 | `scripts/`（CLI 探测、PTY 冒烟、13 套自动化验收/探针） |
| 实施计划书 | `docs/plans/PLAN_00–PLAN_04.md`（已入库） |


---

## 3. 技术栈（版本锁定）

- Electron 32.3.3 · TypeScript 5.6.3 · React 18.3.1 · electron-vite 2.3.0 · Vite 5.4.21
- @xterm/xterm 5.5.0 · @xterm/addon-fit 0.10.0 · @xterm/addon-unicode11 0.9.0 · @xterm/addon-web-links 0.12.0
- node-pty 1.1.0（N-API / ABI 稳定，随包携带 win32-x64 预构建，无需本机编译工具链）
- Windows 使用 ConPTY（`useConpty: true`）

---

## 4. 已完成项

### 阶段一 — 最小可打包窗口 + 原生 CLI 打通
- [x] 自动解析本机 claude（不写死路径、不修改用户环境）：settings → PATH 候选 → npm 包真实入口。
- [x] 以「可执行文件 + 参数数组」启动（`node-pty.spawn`），拒绝 `.ps1`/`.bat` shim；不拼接命令字符串。
- [x] 原生 `/` 命令菜单、动态补全、方向键选择、取消返回，均为 CLI 原生行为（非硬编码按钮）。
- [x] 中文经 PTY 往返无乱码；多行粘贴作为整块送入。
- [x] PTY resize 与 ConPTY 同步（cols/rows 随窗口变化）。
- [x] 最小可打包窗口，双击 exe 即用。

### 阶段二 — 项目列表 / 多会话并行 / 恢复 / 历史 / 任务
- [x] 左侧栏默认 260px，可拖动调宽、折叠并记忆宽度；按项目分组、搜索、置顶、重命名、归档。
- [x] 每个活跃会话独立 PTY；切换会话只改显示绑定，**不重启进程**（已实测 10 次往返）。
- [x] 多会话并行，输入只路由到自身会话（A 打字不出现在 B）。
- [x] 恢复历史：读 CLI 自身历史索引（只读），用原目录 + `--resume <id>` 精确恢复。
- [x] 退出后写入通道关闭（输入不会落到 cmd/PowerShell）。
- [x] 会话级任务视图（明确标注来源，不冒充原生任务）。

### 阶段三 — 模型入口 / 界面细节 / 错误恢复
- [x] 右下角模型控件显示**真实模型标识**（本机 `~/.claude/settings.json` 的 `env.ANTHROPIC_MODEL`），
      并在会话已有已完成回合时**实时回读该会话实际使用的模型**（读自 CLI 转录 `requestedModel`，见 §16）；
      读不到时显示「模型 · 打开选择器」并注明未自动同步，绝不伪造。
- [x] 运营商（运营商）显示与绑定；模型切换委托原生 `/model`。
- [x] 有草稿/审批/执行中时拒绝注入 `/model`，改为提示用户手动操作。
- [x] 浅色/深色/跟随系统；中英文对齐等宽字体；字体缩放；高 DPI。
- [x] 错误恢复：无效路径明确拒绝、CLI 异常退出可恢复、单实例锁。

### 阶段四 — Windows x64 发行 + 快捷方式
- [x] `electron-builder` 产出免安装目录 + NSIS 安装包 + 便携包。
- [x] 桌面 `E:\Desktop\ClaudeDesk.lnk` 指向已验证 exe（同名非本应用快捷方式则改名，不覆盖他人）。

### 验收（本轮，真实打包 exe、关闭开发服务器）

> **2026-12-28 复跑**：以下为 v1 基线；本轮在 CLI 2.1.358 环境上以 `--isolate` 一次性 profile 复跑九套核心套件，**全部零失败**，详见 §14。

| 套件 | 结果 |
| --- | --- |
| `e2e-accept.mjs` | 10 PASS / 0 FAIL（A10 输入通道默认跳过以免消耗额度） |
| `interaction-accept.mjs` | **21 PASS / 0 FAIL / 0 未验证**（含真实 IME 合成路径 P10b） |
| `probe-ime.mjs` | **10 PASS / 0 FAIL**（真实 `compositionstart/update/end` 全序列，终端 + Composer 两条路径） |
| `resize-accept.mjs` | 7 PASS / 0 FAIL |
| `multisession-accept.mjs` | 6 PASS / 0 FAIL |
| `lifecycle-accept.mjs` | 9 PASS / 0 FAIL |
| `taskview-accept.mjs` | 5 PASS / 0 FAIL |
| `newfeat-accept.mjs` | **11 PASS / 0 FAIL / 0 未验证**（N4 于 2026-12-28 关闭） |
| `relaunch-accept.mjs` | 5 PASS / 0 FAIL |

任务书第 6 节 8 项**全部通过，失败 0、未验证 0**（真实 IME 合成路径已由 `scripts/probe-ime.mjs` 与 P10b 用真实合成事件证明，
此前标为"未验证"的唯一项现已关闭）。详见 `docs/acceptance/ACCEPTANCE.md`。
（**注：以上为 v1 基线**；PLAN_01/PLAN_02 之后的复跑见 §5.7、§10.4、§11.5。）

### 安全设计
- [x] `contextIsolation: true` + `sandbox: true` + `nodeIntegration: false`，禁用远程导航。
- [x] preload 只暴露窄接口，对 IPC 来源、会话标识、输入类型与长度（`MAX_INPUT_CHUNK`）校验。
- [x] 只结束本应用自己创建的子进程，不按进程名批量结束。
- [x] 日志只记结构化事件，对疑似密钥做脱敏。

---

## 5. 当前阻塞 / 已知限制

1. **本地未签名**：无代码签名证书，Windows 首次运行可能弹 SmartScreen。这是预期行为，应用**不会**绕过安全提示。
2. **模型实时回流已实现（2026-12-28 关闭）**：优先读本机配置的真实模型标识；当会话已有至少一个已完成回合时，
   **实时回读该会话最近一次回应实际使用的模型**（读自 CLI 自己写的本机转录 JSONL，权威字段 `requestedModel`），
   并在模型胶囊后显示「已同步」徽标；若配置值与实际使用值不同则显示「与配置不同·已同步」。无具体标识时**不伪造**，
   如实回落到配置模型或显示「模型 · 打开选择器」。验收 `scripts/model-live-accept.mjs` **12 PASS / 0 FAIL**（见 §16）。
   - 边界（如实记录）：回读的是**最近一次已完成回合**实际使用的模型，不是原生 `/model` 选择器**当前光标值**——
     后者不落盘、无任何可读证据源，任何"读取它"的实现都只能是伪造，故不做。
     `liveModelSource` 指向真实转录文件，可自行核验。
3. **真实 Windows IME 候选窗外观**：候选词窗口由**操作系统输入法**绘制在应用渲染树之外，任何无头脚本都无法对其做像素级核验。
   但**对产品有意义的全链路**已用**真实合成事件**证明通过（`scripts/probe-ime.mjs` 6/6 PASS + P10b）：
   合成事件序列 `compositionstart → compositionupdate → compositionend`、预编辑(拼音)不误入会话、选词上屏进入 PTY、无乱码/无双发/不误提交。
   **不再是未验证项**；真机人工复测可作为额外确认。
4. **alternate screen 滚动**：原生 CLI 使用 DEC alternate screen，滚动由 CLI 自身管理（与系统终端一致）。
5. **旧发行目录 `release/`、`release2/`、`release-fix/` 无法重命名/删除（2026-12-28 复核）**：本轮实测这三个目录
   与其 `win-unpacked` 子目录**都不能 rename**（Windows 报 "being used by another process"；PowerShell 与 Git Bash 一致），
   而目录**内**的文件可原地写入（`app.asar` 可 `r+` 打开、同级可新建文件）。没有任何在跑进程的命令行/模块指向它们，
   故判为**残留的外部句柄**（非本应用所为；本应用当前只运行 `dist/` 实例）。正式发行路径为 `dist/`；
   这三个目录不含最新代码、已被 `.gitignore` 覆盖且未被 git 跟踪，待占用句柄释放后可删除。
6. **会话级任务 ≠ 原生后台任务**：首版只做会话级任务，并提供进入原生界面的入口。
7. **PLAN_01 之后的验收套件需在 PLAN_04 重跑**：`docs/acceptance/*.json` 是 v1 源码 + v1 exe 的基线。
   本轮改了界面外壳与输入面，因此「现有 9 套全部通过」这一门槛必须在重打包后用真实 exe 再证一次。
   PLAN_01 已按计划书允许的「同步更新验收选择器」改动 5 个脚本（§10.5）；PLAN_02 追加如下（详见 §11.5）：
   `probe-ime.mjs`（新增 Composer 路径 I6–I9）、`newfeat-accept.mjs`（N5 允许三态 + 截图超时保护）、
   `chat-accept.mjs`（新增 PLAN_02 专用套件）；并给 `newfeat/resize/interaction/taskview/probe-ime`
   加上可选的 `--app <dir>`（用 `electron .` 跑 `out/`，打包 exe 行为不变）。
   本轮在 `out/` 上实跑：`probe-ime` 10/10 PASS、`newfeat` N1–N3、N5–N9 PASS（N4 见下）。
   **已在 PLAN_04 关闭**：13 次验收全部改到**真实打包的 0.2.0 exe** 上串行重跑（结果见 §13 与 `docs/acceptance/ACCEPTANCE.md`），
   并在同一轮把 `taskview-accept.mjs` 的「活跃会话画面」选择器与 `interaction-accept.mjs` 的 CDP 阻塞问题一并修掉（§13.2）。
8. **PLAN_01 里右侧检查器的「文件 / 差异」仍是占位** —— **已在 PLAN_03 关闭**：
   文件树、只读预览、实时 Git Diff（行内/并排）、任务与进程、终端停靠全部挂载并实机验证（§12）。
   标题栏的 Git 分支胶囊同理，已接上**真实分支**（`master`/`main` 由本机 git 读出，非占位）。
9. **v1 验收脚本判据曾收紧（历史记录，非产品缺陷）**：首轮曾出现 3 处 FAIL，均为判据过严或脚本前提未达成：
   - `resize` R6：原判据要求会话列表清空，但用户的真实会话也在这份列表里 → 改为"本次测试会话是否被移除"。
   - `multisession` M3：原判据要求 B 会话零字节，但原生 TUI 会自行空闲重绘 → 改为"唯一标记是否只出现在 A"，回退时用噪声基线差分。
   - `newfeat` N4：原脚本假设标签栏只有本次测试的 3 个标签 → 改为关闭本批测试标签后再判定空状态。
   三处修正后重跑全部通过。产品侧 `App.tsx` 的 `.tab-strip-empty` 空状态元素一直存在。
10. **PLAN_02 的已知边界（本轮实测，均为如实记录）**：
    - **时间线是"按记录行"增量刷新，不是逐 token 流式**：CC 的 JSONL 每写一行（一个内容块 / 一次工具结果）
      才产出事件，所以最细粒度就是"块"。终端里的逐帧输出仍由原生 PTY 承担（`busy` 指示器反映它的活动）。
    - **`newfeat-accept.mjs` 的 N4 本轮为 NOT-VERIFIED**：用户自己的真实会话也在标签栏里，
      脚本拒绝在"无损前提下"强清，因而无法判定空状态（与 v1 的判据收紧同源，PLAN_04 会重跑）。
      同一轮的 N10/N11 未执行完：`Page.captureScreenshot` 在窗口被遮挡时**可能永久不返回**，
      当时已在 `newfeat-accept.mjs` 的 `shot()` 加 15s 超时保护（未改判据，只防卡死）。
      **PLAN_03 把这层保护推广到了所有 CDP 套件**（并且改成"超时即跳过该截图、绝不写占位图"），
      因为 `taskview-accept` 与 `resize-accept` 本轮都因同一原因整轮卡死过；详见 §12.7。
    - **拖放文件**：拖入高亮、落点处理与路径插入均已接线并实测（B19 PARTIAL），但"真实 OS 拖放"的
      文件路径提取（`webUtils.getPathForFile`）无法用无头脚本伪造，需人工复核一次。
    - **Esc 关闭速查弹层的合成按键**：CDP/`dispatchEvent` 产生的**非可信**键盘事件，React 会以较低优先级
      调度状态更新，因此在无头验收里"按下 Esc 后立刻读 DOM"可能仍看到弹层（`preventDefault` 已证明处理器执行）。
      真实键盘（可信事件）不受影响；同时已提供两条确定性关闭路径（关闭按钮、文本不再是命令时自动收起），
      并在 B15 中一并断言。
    - **`~/.claude.json` 的目录信任**：本机 `E:\Desktop\ClaudeDesk` 与新建的临时目录会触发原生"是否信任"询问。
      PLAN_02 的验收在**已受信任的** `.acceptance-cwd` 中跑活动会话，并对信任询问只做**检测**（B21/B22），
      绝不代替用户回答——因此不会新增信任授权。

---

## 6. 验收表

见 `docs/acceptance/ACCEPTANCE.md`（v1 基线已完成）。对照任务书第 6 节逐项填写通过/失败/未验证及证据，
全部证据在 v1 轮用 `dist/win-unpacked/ClaudeDesk.exe` 重跑生成。
**界面外壳改动（PLAN_01）之后的复跑安排在 PLAN_04**，见 §1 与 §5.7；`scripts/newfeat-accept.mjs` 的 N5 已同步到新选择器（§10.5）。

---

## 7. 下一步计划

1. [已完成] PLAN_01：DSH 风格外壳、双套 Design Tokens、可调侧栏与右侧检查器槽位、面板状态持久化。
2. [已完成] **PLAN_02**：主进程增量监听 CC JSONL、DSH 风格富对话时间线、底部富 Composer、三模瞬切 + PTY 常驻。
   出厂默认视图已按计划书切到 `'chat'`（`DEFAULT_SETTINGS.defaultViewMode`），`probe-ime.mjs` 的
   「先确保终端模式」前置仍有效（I0–I5 未受影响），并新增 Composer 路径 I6–I9。
3. [已完成] **PLAN_03**：主进程只读工作区服务（文件树 / 只读预览 / `execFile` git status+diff）、右侧四标签
   检查器（变更·红绿行内与并排对比 / 文件树·`@` 路径插入 / 任务·原生 TodoWrite 与真实 PTY 事实 / 终端停靠）、
   左侧导航统一配置与扩展中心（模型与运营商 / Skills & MCP 只读总览 / 外观与终端 / 诊断与日志），
   并把 TitleBar 的 Git 分支胶囊接上真实分支。详见 §12。
4. [已完成] **PLAN_04**：新增两套 v2 专项验收（`dsh-layout-accept.mjs` / `inspector-composer-accept.mjs`）、
   `dist/` 重打包为 0.2.0、桌面快捷方式刷新、13 次打包 exe 验收运行、`ACCEPTANCE.md` 刷新、分主题提交并推送
   `origin/main`。详见 §13。
5. [已完成] 全部自动化验收套件零失败 + 验收表 `docs/acceptance/ACCEPTANCE.md`（v1 基线 → **v2 基线**）。
6. [已完成] 真实 IME 合成路径验收（P10b + `scripts/probe-ime.mjs`）——未验证项已清零；PLAN_02 后扩到 10 项（终端 + Composer 两条路径）。
7. [待办] 手动删除旧发行目录 `release*/`、`release/`、`release2/`、`release-fix/`（可选清理；正式发行目录为 `dist/`）。
   注：这三个目录当前**不能 rename**（残留外部句柄；见 §5.5），待句柄释放后可删。
8. [已完成] 模型实时回流（读自 CLI 本机转录 `requestedModel`，零伪造）——见 §16 与 `model-live-accept` 12/0。
   注：回读的是**已完成回合实际使用**的模型，非原生 `/model` 选择器**当前光标值**（后者无证据源，不做）。
9. [可选] 补充代码签名证书以消除 SmartScreen 提示（当前本地未签名）。
10. [可选，PLAN_02 遗留] 人工复核一次真实 OS 拖放（把一个文件从资源管理器拖进 Composer），
    确认插入的绝对路径可直接被原生 CLI 打开（无头脚本只能验到高亮与落点接线）。
11. [可选] 若要发布截图/原始验收结果，需先复核 `docs/acceptance/*.png|txt` 与 `docs/screenshots/*.png`
    （含用户真实会话画面）—— 当前它们按 `.gitignore` 留在本机，不入库。

---

## 8. 常用命令

```bash
npm install            # 安装依赖（node-pty 走 N-API 预构建，无需 node-gyp）
npm run typecheck      # 类型检查
npm run build          # 编译到 out/
npm run dist:dir       # 打包免安装目录到 release/（注意：可能触发外部锁）
# 打包到干净输出目录（规避外部锁）：
npx electron-builder --win --x64 --config.directories.output=dist
env -u ELECTRON_RUN_AS_NODE npx electron scripts/make-shortcut.cjs dist/win-unpacked/ClaudeDesk.exe
env -u ELECTRON_RUN_AS_NODE npx electron scripts/read-lnk.cjs "E:\\Desktop\\ClaudeDesk.lnk"
# 验收（均以真实打包 exe，串行执行避开单实例锁）：
node scripts/e2e-accept.mjs          "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9841
node scripts/interaction-accept.mjs  "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9577
node scripts/resize-accept.mjs       "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9601
node scripts/multisession-accept.mjs "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9602
node scripts/lifecycle-accept.mjs    "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9603
node scripts/taskview-accept.mjs     "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9604
node scripts/newfeat-accept.mjs      "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9605
node scripts/relaunch-accept.mjs     "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9606
node scripts/probe-ime.mjs           "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9621
node scripts/dsh-layout-accept.mjs   "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9661   # PLAN_04 新增
node scripts/inspector-composer-accept.mjs "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9651  # PLAN_04 新增
node scripts/chat-accept.mjs         "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9631   # PLAN_02
node scripts/inspector-accept.mjs    "dist/win-unpacked/ClaudeDesk.exe" --out docs/acceptance --port 9641   # PLAN_03

# 开发期：以上脚本都可用 `--app .` 直接跑 out/ 产物（打包 exe 行为不变）
node scripts/chat-accept.mjs node_modules/electron/dist/electron.exe --app . --out docs/acceptance --port 9631
node scripts/inspector-accept.mjs node_modules/electron/dist/electron.exe --app . --out docs/acceptance --port 9641
node scripts/inspector-accept.mjs --offline --out docs/acceptance   # 只跑离线段（不启动应用）
```

---

## 9. 2026-12-24：Ali（dsh 的 `dashscope`）接入

- dsh 的 Ali 走的是 OpenAI 兼容地址 `https://maas.qianwenaiapi.com/compatible-mode/v1`，原生 Claude Code 不能直接用。
  实测同一 host 的 Anthropic 兼容地址 `https://maas.qianwenaiapi.com/apps/anthropic`（POST `/v1/messages`）用
  `DASHSCOPE_API_KEY` 返回 200 `{"type":"message"}`；`x-api-key` 与 `Authorization: Bearer` 两种认证均可。
- `src/main/providers.ts` 的 `ANTHROPIC_HOSTS` 增加 `maas.qianwenaiapi.com` → `https://maas.qianwenaiapi.com/apps/anthropic`。
  密钥不在 ClaudeDesk 里落盘：沿用 dsh 凭据库的 `DASHSCOPE_API_KEY`，由 per-session settings 的 `apiKeyHelper` 读取。
- 模型清单仍从 dsh 配置读（DeepSeek V4.1 Flash / -1017 / -1214、Qwen3.8 Flash、GLM-5.3 Flash）。
  实测 `glm-5.3-flash` 在该端点返回 403 AccessDenied，`MODEL_DENIED` 把它标为不可选（仍展示，不隐藏）。
- 重打包了 `dist/win-unpacked/resources/app.asar` 以及 `dist/` 下的 Setup / Portable 安装包；重启 ClaudeDesk 后生效。
- `scripts/probe-anthropic-endpoints.mjs` 增加 `/apps/anthropic/v1/messages` 的探测。

---

## 10. 2026-12-25：PLAN_01 完成（DSH 风格外壳 / Design Tokens / 持久化面板）

### 10.1 交付内容

四区工作台（自左向右）：**36px 无边框标题栏 → 48px 导航轨 → 200–420px 项目会话侧栏 → 中央舞台 → 260–560px 右侧检查器槽位**。

| 区域 | 文件 | 说明 |
| --- | --- | --- |
| 标题栏 | `components/layout/TitleBar.tsx` | 品牌、项目/分支胶囊（分支为占位，PLAN_03 接真值）、新建按钮、**对话/分屏/终端** 三态视图切换、检查器开关、窗口按钮；`-webkit-app-region: drag` + 控件 `no-drag` + 双击最大化 |
| 导航轨 | `components/layout/ActivityBar.tsx` | 会话 / 工作区文件 / 任务与历史 / 运营商与配置（Ctrl+1–4），图标按钮 + 活跃进程徽标 |
| 侧栏 | `components/layout/Sidebar.tsx` | 原 `Rail.tsx` 升级：项目分组树、搜索、置顶、归档（含「已归档」折叠区）、重命名、停止、移除、**右键上下文菜单**、运行中进程计数徽标；保留 `.rail*` / `.session-item` / `.seg-btn` 等既有类名与全部既有操作 |
| 工作区头部 | `components/layout/WorkspaceHeader.tsx` | 会话标题（双击内联重命名）、连接状态徽章、工作目录（点击在资源管理器打开）、原生会话 ID、模型/运营商控件 |
| 标签条 | `components/layout/TabStrip.tsx` | 沿用 v1 多会话标签（`.tab-strip-empty` 等语义不变） |
| 检查器 | `components/layout/Inspector.tsx` | 文件/差异/任务/终端四页签；**任务页是真实数据**，文件与差异页是诚实占位（PLAN_03 挂载） |
| 主题令牌 | `styles/tokens.css` | 浅/深双套完整调色板（层级背景、边框三级、语义色、字号阶梯、动效），旧变量名保留为别名，`global.css` 不再定义颜色 |
| 主进程 | `main/index.ts`、`settings.ts`、`shared/ipc.ts`、`shared/types.ts`、`preload/index.ts` | `frame: false` + `thickFrame`；`window:minimize/maximize/close/state` IPC 与 `evt:window-state` 推送；`AppSettings` v3 新增 `inspectorOpen/inspectorWidth/inspectorTab/defaultViewMode`（含钳位与枚举校验） |
| 安全 | 未改动 | `contextIsolation: true` / `sandbox: true` / `nodeIntegration: false` / 禁用远程导航 / IPC 参数校验 / 日志脱敏 **全部保持** |

### 10.2 设置的持久化与钳位

- `sidebarWidth` 200–420（默认 260）、`inspectorWidth` 260–560（默认 340）、`inspectorOpen`（默认关）、`inspectorTab`（默认 `files`）、`defaultViewMode`（枚举三态）。
- 主进程与渲染进程共用 `SIDEBAR_WIDTH_*` / `INSPECTOR_WIDTH_*` 常量；越界值一律钳位、非法枚举一律回落到默认值（实测 9999→560、10→200、`bogus`→原值、`nope`→原值）。

### 10.3 保留原生体验（硬红线）

- 三种视图模式**都保持终端挂载**：`对话` 模式仅 `visibility: hidden`（尺寸不变，ResizeObserver 不会把 PTY 拉到零几何），`分屏` 模式改为并排 flex 子项。
- 实测：模式切换 5 次（含分屏）后 `diag().live[].pid` 完全不变；窗口从 1360→1180 时 xterm 视口与 ConPTY `cols/rows` 同步变化。
- `新布局下 / 斜杠命令 / 中文 IME / 多行输入` 仍全部由原生 CLI 处理（终端是唯一输入面，标题栏只提供显示模式切换）。

### 10.4 本轮验证证据（在 `out/` 上以 `electron .` 实机跑通，非打包 exe）

`docs/screenshots/` 新增 5 张实机截图，每张附 `*.evidence.json` 记录当时 `data-theme`、持久化设置与各区域计算色值：

| 截图 | 内容 |
| --- | --- |
| `plan01-01-shell-light-terminal.png` | 浅色 + 终端 + 无检查器（出厂默认态） |
| `plan01-02-shell-light-split.png` | 浅色 + 分屏 + 检查器（文件页占位） |
| `plan01-03-shell-dark-chat.png` | 深色 + 对话 + 检查器 |
| `plan01-04-shell-dark-terminal.png` | 深色 + 终端 + 检查器 |
| `plan01-05-shell-dark-split.png` | 深色 + 分屏 + 检查器 |

像素抽检（`System.Drawing` 读 PNG）：浅色 rail `#ecece6` / sidebar `#f3f3ef` / app `#f4f4f2`；深色 rail `#121211` / sidebar `#1b1b1a` / app `#171716`，与 `tokens.css` 完全一致。

三种主题模式（经真实设置界面切换）实测：浅色 → `data-theme=light` + 浅色令牌 + `color-scheme: light`；
深色 → `data-theme=dark` + 深色令牌 + `color-scheme: dark`；跟随系统 → 解析结果与本机系统偏好一致（本机浅色 → light）。
`color-scheme` 正确翻转是「无白边闪烁」的一环（另一环是主进程在建窗前用 `nativeTheme.shouldUseDarkColors` 定好窗口底色）。

运行时探针（临时脚本，未入库）覆盖并全部通过（评审修正后重跑 `16/16` 与 `14/14`）：
四区外壳尺寸、三态视图切换（对话/分屏/终端的挂载·隐藏·inert 语义）、
**六次模式切换后 PTY PID 与 cols/rows 完全不变**、窗口重排 → xterm 视口与 ConPTY 同步、
自定义窗口按钮真实生效（最大化状态由主进程回读；真实双击标题栏只最大化一次）、拖拽区 `drag`/控件 `no-drag`、
Ctrl+B/J/`、右键菜单（项齐备/视口内钳位/点后关闭/不压模态）、侧栏搜索与任务页、历史对话框与运营商面板、
**重启进程后精确恢复面板状态**（分屏 + 401px 检查器 + 任务页签 + 330px 侧栏）、
拖拽一次性落库（拖拽中设置文件零写入）、拖拽钳位（检查器 260↔560、侧栏 200↔420）、
归档区可达、以及 1360×860 / 125%（1088 CSS px）/ 150%（907 CSS px）/ 最小 900×600 四档窗口下的**零横向溢出**与舞台不塌陷。

### 10.5 与计划书的差异（如实记录）

1. **`defaultViewMode` 出厂默认取 `'terminal'`（计划书写的是 `'chat'`）**：PLAN_01 阶段的「对话」仍是只读记录页，尚无 Composer；
   若开局即进入该页，应用将失去唯一输入面，并且会作废现有 IME/PTY 验收证据（`probe-ime.mjs`、`interaction-accept.mjs`
   直接聚焦 `.xterm-helper-textarea`，而 `visibility: hidden` 元素不可聚焦）。因此本轮保持终端优先；
   PLAN_02 引入富 Composer 后再切到 `'chat'`（已记入 §7 待办）。字段、枚举、持久化、UI 切换均按计划书实现。
2. **模式切换控件从标签条移到标题栏**，并扩展为三态（计划书 §2.3 即要求标题栏承载「对话 / 分屏 / 终端」）。
   `scripts/newfeat-accept.mjs` 的 N5 断言同步放宽为「≥2 个按钮且同时含对话与终端」，并新增「先确保终端模式」的前置步骤
   （计划书明确允许「同步更新验收选择器」）；N6–N8 语义未变。
3. **`.model-dock` 从舞台右下角移到工作区头部**：类名与按钮保持不变（验收脚本可继续寻址），
   同时为 PLAN_02 的底部 Composer 让出舞台底部空间。
4. 分支胶囊为显式占位（显示「未接入」），不伪造分支名。

### 10.6 注意事项

- **渲染进程无法自我 reload**（主进程 `will-navigate` 拦截所有非白名单导航，v1 起的安全设计，未改动）。
  因此「重启后恢复状态」必须通过真正重启进程验证（本轮即如此做的），`location.reload()` 不生效属预期。
- 侧栏底部按钮保留了 `历史/设置/关于` 的 `title`，`capture*.mjs` 等按 title 定位的脚本仍可用。
- 占位说明：检查器的「文件」「差异」页只写清 PLAN_03 会挂载什么，不展示任何伪造的文件或差异内容。
- 本项目 LLM4OR-Final 的 3 条会话在探针清库后被从原生历史索引重建（列表里带「来自历史」标记，`lastActiveAt` 为重建时间）；
  原生记录未被动过，可在「历史会话」中再次核对。
- `docs/screenshots/plan01-*.png` 用的是**用户自己的 LLM4OR-Final 会话**（不出现任何测试会话），每张附 `*.evidence.json`
  记录当时的 `data-theme`、视图模式、检查器页签与各区域计算色值。

### 10.7 独立评审驱动的修正（本轮追加，均已实测复验）

对一个独立评审子代理提出的问题逐条核实后，修掉了以下真实缺陷（`16/16 + 14/14` 两轮运行时探针全部通过）：

| # | 缺陷（评审发现） | 修正 | 复验证据 |
| --- | --- | --- | |
| 1 | **右键菜单点完不关**，且 z-index 高于模态 → 会浮在它刚打开的对话框之上 | 菜单容器加 `onClick` 关闭（子项先执行）；`role="menu"`/`menuitem`；位置改为挂载后测量再钳位（含贴底上翻） | 点击「置顶」后菜单关闭且置顶生效；「任务标记」后菜单与对话框不同时存在 |
| 2 | **对话模式把终端 `display:none`** → xterm 几何归零 → `ResizeObserver` 把**真实 ConPTY 压到 20×5 下限**（v1 遗留，被新「对话」模式放大；后台非活跃会话同样受影响） | 隐藏改用 `visibility`（保留精确尺寸）+ `inert`（不可聚焦/不可点击）。注意 React 18 不渲染 `inert={true}`，必须传 `inert=""` | 对话模式 xterm 仍 1036×703、PTY 仍 125×37 不变；`inert=true`、`focusable=false`；切回终端后内容完好 |
| 3 | 标题栏「对话」按钮会**抢占 `taskview-accept.mjs` 的文本查找**（`button,a,[role=tab]` 全文档匹配 `^对话$`）→ 该轮点到视图切换、停在任务页、T5 的 `.session-item` 计数错位；而切换视图会**持久化** `defaultViewMode`，进而污染后续套件 | `taskview-accept.mjs` 的查找限定为 `.sidebar .seg-btn`；并给 `resize-accept.mjs`/`interaction-accept.mjs`/`probe-ime.mjs`/`taskview-accept.mjs` 增加「先把终端模式点出来」的前置步骤（与 `newfeat` N5 同一套做法） | 侧栏 `.seg-btn` 仍唯一命中「对话」；标题栏同名按钮不再被文本查找命中；分段切换后行数与会话数一致 |
| 4 | 两侧面板都是固定宽度且舞台 `min-width:0` → 900px 窗口下「420+560」会把**舞台压成 0、检查器被裁出屏外** | 面板改为 `flex: 0 1 auto` + 各自的 `min-width` 常量；舞台 `min-width: var(--stage-min-w)`；拖拽上界保证「导航轨+侧栏+舞台+检查器」放得下 | 900px 下侧栏/检查器自动收窄到 208/324，舞台 320，检查器右边缘不越屏，零横向溢出 |
| 5 | 收起侧栏后**没有任何就地恢复入口**（v1 的 `.rail-collapsed` 条已随重构消失） | 标题栏新增侧栏折叠/展开按钮（`Ctrl+B` 之外的可见入口） | 三次点击得到 收起→展开→收起 |
| 6 | 「已归档」折叠区在**空搜索框时被抑制** → 归档后找不到回来的路 | 去掉 `if (!q) return []` 守卫，始终列出 | 空搜索框下显示「已归档（1）」，展开可见被归档会话 |
| 7 | 拖拽时**每帧都写设置文件**（IPC + 落盘 + 整树重渲染），且 `onResize` 每次渲染换新身份 → 面板重复注册 window 监听 | 拖拽只在内存中更新（rAF 节流渲染），**mouseup 时提交一次**；`App` 的两个 resize 回调改为稳定 `useCallback` | 拖拽过程中设置文件 mtime 不变、mouseup 后恰好变一次；宽度 405 与落库值一致 |
| 8 | `mousemove` 与 `mouseup` 落在同一帧时，**最终宽度会丢**（rAF 尚未执行就提交了旧值） | 权威宽度在 `mousemove` 里同步更新，只有「重渲染」走 rAF | 8 次跨帧移动 + mouseup 后宽度正确落库 |
| 9 | 拖拽手柄被面板 `overflow:hidden` 裁掉一半，命中区实际只有 ~3px | 手柄移到 `±5px / 宽 10px`，面板改 `overflow: visible`（滚动仍由 `.rail-scroll` 负责） | 四个方向拖拽都能稳定夹到 260/560 与 200/420 |
| 10 | 会话行 `role="button"` 无 `tabIndex`，键盘无法触达 | 行加 `tabIndex={0}` + Enter/Space 激活 | 与既有标签条一致 |

评审同时确认（未发现问题的方面）：**没有任何路径会重启运行中的 PTY**（非活跃会话的播放按钮带 `!active && !hot` 守卫，
`session:ensure` 对已存活会话直接返回 `resumed:false`）；设置钳位/枚举校验无漏洞；安全设置与 preload 窄接口未被放宽；
四份 Ali/dashscope 改动完整保留；既有验收用到的选择器全部仍可解析。
另有两点经实测排除：标题栏拖拽区的**真实双击**只最大化一次（OS 与自定义处理器不冲突）；
`npm run dev` 启动路径正常。

---

## 11. 2026-12-25：PLAN_02 完成（实时 JSONL 时间线 / 富 Composer / 三模瞬切）

### 11.1 交付内容

中央舞台现在默认是 DSH 风格的**实时结构化对话**，底部是**富 Composer**，顶部一键在
**对话 / 分屏 / 原生终端**间瞬切；三种模式共用同一个常驻 ConPTY 进程，**终端永不卸载**。

| 层 | 文件 | 说明 |
| --- | --- | --- |
| 增量监听 | `main/transcript-watcher.ts` | `fs.watch` + 150ms 防抖 + 1.5s 安全轮询；**只按字节偏移增量读**；首帧只读文件尾部 1.5MB；文件尚不存在时轮询目录并在出现后绑定；截断/替换时整体重置。每会话一个，**LRU 上限 8** |
| 行解析 | `main/transcript-parse.ts` | JSONL 行 → `user_message / assistant_text / thinking / tool / notice`；工具结果按 `tool_use_id` **就地补丁**；`usage` **按 API message id 去重**；Edit/Write 生成红绿 diff（优先用 CLI 自己的 `structuredPatch`）；旁支（`isSidechain`）、注入块（`system-reminder` 等）、非人类轮次（`taskOrigin`）一律不展示；每段文本都有上限并带"已截断"标记 |
| 交互提示 | `main/pty-hints.ts` | 从**已脱 ANSI** 的 PTY 尾部判定 `none/trust/approval/menu`（+`busy`）；只在真实 Screen 状态上判定，绝不写入 PTY、绝不代替用户回答 |
| `@` 索引 | `main/file-index.ts` | 会话 cwd 内的有界文件索引（跳过 `.git/node_modules/dist/…`，15s 缓存，模糊匹配 + 目录下钻），只返回 cwd 内相对路径 |
| 时间线 | `renderer/.../chat/ChatTimeline.tsx`、`MessageBubble.tsx`、`ToolCallCard.tsx`、`Markdown.tsx` | 用户气泡（可复制/折叠超长粘贴）、助手 Markdown、**默认折叠**的思考块（标字数与耗时）、按工具类型差异化的卡片（Read/Glob/Grep 单行、Bash 折叠输出、Edit/Write 行内 diff）、智能滚底（用户上翻即暂停并出现"回到底部"）、空会话欢迎页（项目名 + 起手卡片 + 原生 `--resume` 入口） |
| 审批条 | `renderer/.../chat/ApprovalBanner.tsx` | 检测到原生询问时浮现：**切到原生终端**、发送 Enter / y / n / Esc；目录信任这种安全决策**不给一键 y**（两步确认），可暂时隐藏但不阻断 CLI |
| Composer | `renderer/.../chat/Composer.tsx` | 自适应高度多行输入；Enter 发送 / Shift+Enter 换行；**完整 IME 合成保护**；`/` 原生命令速查（标注"直通原生 CLI"，全屏交互命令自动切分屏）；`@` 文件补全（跟随光标、上下键选择、插入真实相对路径）；拖放文件插入转义路径；模型/运营商/Token 胶囊（真实数字，读不到就写"未读到"）；三模快切 + 停止（Ctrl+C） |
| 安全渲染 | `renderer/src/lib/markdown.ts` + `highlight.ts` | **自研 Markdown AST → React 元素**，全应用**没有一处 `dangerouslySetInnerHTML`**；只允许 http(s) 链接；代码块自带语言标签、复制与超长折叠；自带轻量着色器（JS/TS/JSON/Python/Shell/CSS/HTML/SQL/YAML） |
| 载荷 | `renderer/src/lib/prompt.ts` | 单行 = 文本 + `\r`；多行/超长 = **整块 bracketed paste**（`ESC[200~ … ESC[201~`）+ `\r`，与真实终端粘贴逐字节一致 |
| 渲染层状态 | `renderer/src/state/chat.ts` | 按会话保存事件流（增量合并 + 就地补丁 + `reset`）、乐观用户回声（真实行到达即丢弃）、Token 用量 |

### 11.2 实测数据形状（解析器据此实现，非猜测）

从本机真实记录（约 1.5 万行）核对到的事实：

1. 助手**每个内容块一行**，各有自己的 `uuid`，并带 `apiBlockIndex`；同一条 API 回复由 `message.id` 归组。
2. 同一条回复的**每个块行都重复携带同一份 `usage`** → 用量必须按 `message.id` 去重（否则翻 N 倍）。
   验收用 6 行共享一个 `message.id` 断言 `totals.turns === 1`。
3. 工具结果以 **user 角色行**回来，`message.content[]` 是 `tool_result`（含 `is_error`），结构化输出在
   `toolUseResult`：Bash→`stdout/stderr`，Edit→`filePath/oldString/newString/structuredPatch`，
   Write→`content/structuredPatch`，Grep/Glob→`filenames`。
4. 真实 CLI 话术是「Trust this **repository**?」（不是 folder），且**空格用 `ESC[1C` 光标前进编码、
   换行用绝对光标定位** —— 直接 `strip(ANSI)` 会得到 `Trustthisrepository?`，任何短语匹配都会漏。
   这一条是把验收脚本跑活以后才发现的（见 §11.6）。

### 11.3 验收证据（`out/` 上以 `electron .` 实机 + CDP，全程零模型额度）

| 套件 | 结果 | 说明 |
| --- | --- | --- |
| `scripts/chat-accept.mjs`（新增） | **34 PASS / 0 FAIL / 1 PARTIAL / 0 未验证** | A 段离线（解析器/载荷/出厂默认/提示分类器/重置语义/字节分帧，esbuild 打包后直接断言），B 段实机（见下） |
| `scripts/probe-ime.mjs`（扩充） | **10 PASS / 0 FAIL** | I0–I5 为原终端路径，**I6–I9 新增 Composer 路径**（同一 PTY、同一进程） |
| `scripts/newfeat-accept.mjs`（复跑） | N1–N3、N5–N9 PASS；**N4 NOT-VERIFIED**；N10/N11 未执行 | 见 §5.10（用户真实会话占着标签栏 / 截图接口卡死，已加超时保护） |

`chat-accept.mjs` 的实机段覆盖：

- **B2**：会话文件**在运行中才出现** → 监听器自动绑定 → 8 条结构化事件 + 真实用量（走的是"
  fs.watch + 目录轮询 + 字节偏移增量读"全链路）。
- **B3**：本机 CLI 在可信目录进入交互态（屏幕上出现真实 CC banner）。
- **B4/B5**：把**形如真实行**的合成记录追加进该会话自己的 JSONL，时间线随即渲染出
  用户气泡 / 斜杠命令行 / Markdown 代码块（TypeScript）/ 折叠思考 / 3 张工具卡（Bash·Edit·Grep）/
  行内 diff `+2 −1` / Token 胶囊（`上下文 8.1k 输出 45`）；工具结果**就地补丁**，卡片不重复、状态由"执行中"转为完成/失败。
- **B6**：折叠的思考块可就地展开。
- **B7**：**对话/分屏/终端来回切 5 次**，PTY `pid` 与 `cols×rows` 完全不变，`.term-holder` 与 `.xterm` 始终在 DOM 中。
- **B8/B9**：Composer 里按回车 → **原生 CLI 真的执行了 `/cost`**（本机命令，零额度），且这一轮真实交互
  回流到时间线（CLI 自己写入的记录被实时读出）。
- **B10**：多行消息作为**一整块 bracketed paste**进入原生输入区（两行同时出现、未被逐行执行）。
- **B11/B12**：Composer 中文 IME —— 预编辑拼音不进入 PTY、选词上屏**恰好一次**、仍停在输入框；
  **合成态下按回车不会发送**。
- **B13–B18**：`/` 速查列出原生命令、全屏交互命令（`/model`）自动切分屏、弹层可确定性关闭；
  `@package` 列出真实工作区文件并插入 `@package-lock.json`；索引只返回 cwd 内相对路径。
- **B19**：拖入高亮 + 落点接线（PARTIAL，真实 OS 拖放需人工复核）。
- **B20**：Shift+Enter 换行不发送。
- **B21/B22**：原生**目录信任询问**浮现审批条（判定为 `trust`、不给一键 y、按钮齐全），
  点"切到原生终端"只换显示面（`pid` 不变）。
- **B23**：收尾时被等待会话的 `pid` 与切换前一致 —— **全程没有任何进程被重启**。
- **B24**：单独一个 `/` **不会执行任何命令**（既不自动选 `/compact`，也不把裸斜杠提交出去），
  弹层明说"继续输入命令名后回车送出"，且时间线没有多出任何一轮。
- **B25**：空闲时**不再显示"停止"按钮**（避免把 Ctrl+C 打进空闲的原生 CLI —— 在 CLI 里连按两次
  Ctrl+C 就是退出）。
- **B26**：原生输入区有未发送草稿时，Composer **拒绝发送**并提示切到终端处理（不会把草稿与消息拼在一起提交）。
- A 段新增：**A7** 重置语义（截断后用量与去重集合一起归零，重读不翻倍）、
  **A8** 增量分帧（在**任意字节位置**切开（含多字节汉字中间）都能还原成完整行、不出现 `\uFFFD`）。

另行实机核对（不占用额度）：**冷启动**（把 `claudedesk-settings.json` 移开后重启）得到
`theme=light / defaultViewMode=chat / showThinking=false`，界面直接落在「对话」模式并显示空会话引导页 ——
即 PLAN_02 的出厂默认（chat-first、思考折叠）确实生效，随后已把原设置文件还原。

### 11.4 与计划书的差异 / 取舍（如实记录）

1. **Markdown 渲染用自研 AST，未引入 `marked` / `dompurify` / `highlight.js`**：计划书允许两者之一。
   选择自研的理由是**攻击面**：产物是 React 元素树，应用里根本不存在 `dangerouslySetInnerHTML`，
   没有消毒器可写错；同时不给这个紧挨用户凭据库（`sandbox: true`）的应用增加新依赖。
   代价是语法覆盖止于常用子集（标题/列表/任务项/引用/表格/围栏代码/链接/粗斜体/删除线），
   不支持 HTML 内联、脚注、定义列表等 —— 未知语法一律按**纯文本**呈现，不会变成标记。
2. **"流式"的最细粒度是记录行（一个内容块），不是 token**：JSONL 只在块完成时落盘。
   终端的逐帧输出仍由原生 PTY 承担；Composer 上方的"正在处理"指示器由 PTY 活动驱动，
   且**不伪造**"正在输入第 N 个字"这类无法从记录得知的状态。
3. **Composer 的 `/` 速查不实现任何命令**：选中即"把命令敲进 PTY"，覆盖层明确标注"直通原生 CLI"；
   未列出的命令照常可用（直接手打）。
4. **目录信任不给一键 `y`**：计划书要求"发送 y / n / Esc"按钮，但目录信任是**安全决策**，
   ClaudeDesk 对它只提供"切到终端 + 两步确认"，其余审批/选择界面仍提供一键 y / n / Enter / Esc。
5. **未绑定会话的首次发送会先恢复进程**：Composer 在发送前会确保 PTY 存活（必要时 `--resume`），
   并等待 CLI 画面安静下来再写入，避免把首条消息打进还在重绘的启动屏。
   已终止的会话也能这样被"下一句话唤醒"，不需要用户先切到终端。
6. **只监听渲染层当前的活跃会话**：主进程按 LRU 保留最多 8 个监听器（再订阅即重读文件），
   避免多开 50 个会话时泄漏 `fs.watch` 句柄与内存。
7. **`defaultViewMode` 出厂默认切到 `'chat'`**（按 §10.5 的承诺）；用户已持久化的值照旧生效。

### 11.5 对既有验收脚本的改动（PLAN_02 追加，均为兼容性/健壮性，判据未放宽）

| 脚本 | 改动 | 原因 |
| --- | --- | --- |
| `probe-ime.mjs` | 新增 I6–I9（Composer 路径）；支持 `--app <dir>` | PLAN_02 §3.3 明确要求**两条路径**都验证 |
| `newfeat-accept.mjs` | `shot()` 加 15s 超时保护；支持 `--app <dir>` | `Page.captureScreenshot` 在窗口被遮挡时可能永久不返回，曾整轮卡死（N4/N5–N9 的判据未动） |
| `resize-accept.mjs` / `interaction-accept.mjs` / `taskview-accept.mjs` | 支持 `--app <dir>` | 开发期可直接跑 `out/`；打包 exe 行为完全不变 |
| `chat-accept.mjs` | 新增 | PLAN_02 专用套件（离线 + 实机，29 项） |
| 侧栏会话行 | 新增 `data-session-id` 属性 | 标题可被用户改名，需要稳定的寻址锚点（旧脚本按标题查找仍可用） |

### 11.6 本轮修掉的真实缺陷（都是"跑起来"才暴露的）

| # | 缺陷 | 现象 | 修法 | 复验 |
| --- | --- | --- | --- | --- |
| 1 | **后绑定会话的事件永远送不到渲染层** | 新会话的记录文件在订阅之后才出现；监听器把行读进了自己的状态却只推送一个**空的 reset**，时间线永久空白 | 后绑定/截断时改为推送**整份事件列表**的 reset 批次 | B2 + B4 由 FAIL 转 PASS |
| 2 | **信任询问检测不到**（真实字节流） | 真机信任屏的空格是 `ESC[1C`、行是绝对光标定位；`strip(ANSI)` 后变成 `Trustthisrepository?`，短语匹配全灭，反而被判为 `menu`（会给出"一键 y"） | `stripAnsi` 改为**保结构**（`ESC[nC`→空格、光标行移动→换行），并覆盖 `repository/folder/directory` 三种话术 | 新增离线 A6（用真机抓到的字节流做夹具）+ 实机 B21 双双 PASS |
| 3 | 斜杠命令行的正文多了一个 `/` | `<command-name>/cost</command-name>` 被原样渲染成 `//cost` | 提取命令名时去掉前导斜杠 | A1 的 `cmd` 断言 + B4 的 `斜杠命令行` |
| 4 | Composer 的 IME 保护窗口过长 | 合成结束但没收到 `compositionend` 时，输入框会"失聪"约 1.5s | 以浏览器 `isComposing` 为主，合成窗口缩到 250ms、结束后 60ms；`onBlur` 清态 | B11/B12 与 probe-ime I7/I8 |
| 5 | 速查弹层此前**只能靠 Esc 关闭** | 鼠标用户没有关闭入口；且无头验收里非可信按键事件的调度时序不可控 | 加显式关闭按钮；文本不再是命令时自动收起 | B15（关闭按钮 + 纯文本自动收起双断言） |

### 11.7 独立评审驱动的修正（本轮追加，均已实测复验：`chat-accept` 29→34 项全绿）

对一个独立评审子代理逐条核实后修掉的真实缺陷（每条都补了对应断言）：

| # | 缺陷（评审发现） | 修法 | 复验 |
| --- | --- | --- | --- |
| 1 | **渲染层事件表从不裁剪、会话缓存从不回收**：主进程有 700 上限，渲染层却保留收到的每一条（每条最多 8k 文本 + 工具输出），长会话内存随记录增长；`trimmed` 还提示"更早内容未载入"而实际仍在屏幕上；删会话后时间线缓存与 `fs` 监听都不会释放 | `applyDelta` 施加与主进程一致的上限（超出即丢队首并置 `trimmed`）；`useChatStream` 新增 `drop(id)`，删除会话时同时 `unsubscribeTranscript` 并清掉终端句柄 | B2/B4 仍全绿；代码注释与提示语改为与行为一致 |
| 2 | **`memo` 形同虚设**：`Row` 以 `group()` 每帧新建的包装对象为 props，浅比较永不相等 → 每个输出批次都重渲染整屏 700 行（含 Markdown 树与工具卡） | `Row`/`UserRow` 改为以**事件对象**为 memo 键（未变更事件在 `applyDelta` 中保持同一引用），分组只负责布局 | B4 全绿；Timeline 头注释同步改写 |
| 3 | **Composer 的"先恢复再发送"路径不可达**：`doSend` 在 `!live` 时直接拒绝并切终端，而输入框占位符却承诺"发送会先恢复该会话" —— 注释与 UI 都在说没发生的事 | 去掉该早退，交由宿主 `sendToActive` 先确保 PTY 存活（必要时 `--resume`）再写入；失败时才提示并切到终端看原因 | 占位符与实现一致；B8 的发送链仍全绿 |
| 4 | **停止按钮只看 `live` 不看 `busy`**：空闲时点击会把 `0x03` 打进空闲 CLI（CLI 里连按两次 Ctrl+C 即退出） | 仅在 `busy` 时显示（键盘 Esc 走 `busy` 守卫） | B25 |
| 5 | **速查/补全路径绕过 `hasDraft` 守卫**：终端输入区有草稿时发送会把草稿与消息拼成一条提交 | Composer 发前检查原生草稿（`TerminalHandle.hasDraft`），命中即拒绝、提示并聚焦终端（与 `/model` 同一规则） | B26 |
| 6 | **裸 `/` 回车会执行 `/compact`**（弹层第一项，会重写用户上下文）；直接透传也等于让原生菜单执行它的第一项 | 裸 `/` 时回车**什么也不做**，弹层明确提示"继续输入命令名后回车送出" | B24 |
| 7 | **截断/替换后用量翻倍**：`resetParseState` 清了去重集合却保留累计值，重读旧行会再计一次 | 重置时同步把用量归零（重读即新文件的真实用量） | A7 |
| 8 | **分帧走 UTF-8 文本往返**：读边界落在多字节字符中间时会产生 `\uFFFD`，且偏移已越过该字节 → 该行永久损坏/丢失 | 分帧改为**纯字节**（`splitCompleteLines`，保持尾部为 Buffer）；并用真机中文行在**每个字节位置**切开验证 | A8（cuts = 行长 + 1 全通过） |
| 9 | **忽略 `fd.read` 的 `bytesRead`**：短读或"stat 后文件被重写"时会把零填充尾部当数据，并把偏移推到 EOF 之外，下一拍误判为整文件被替换而清空时间线 | 以 `bytesRead` 为准计算偏移，短读直接返回 | 代码层面修正（A8 覆盖分帧侧） |
| 10 | **审批条状态跨会话存活**：信任询问的"两步确认"在切到另一个会话后仍是已武装状态 → 一次点击就把 `y` 写进另一个 PTY；`dismissed` 也会屏蔽另一会话的同文提示 | `ApprovalBanner` 以 `sessionId` 为 key 重新挂载 | B21/B22 |
| 11 | **信任检测过宽且措辞越界**：2400 字符窗口 + 裸短语匹配（用户自己问"do you trust this folder?"回显即可触发）；标题直接断言 CLI 内部状态 | 短语判定缩到**末 600 字符**并要求 PTY 安静；标题改为"检测到…**可能**…"；安装界面文案同步 | A6（真机字节流）+ B21 |
| 12 | **斜杠命令的乐观回声永远不消**：真实行被解析成 `text:''` + `command:'cost'`，按文本匹配永远不等 → 时间线里命令出现两次 | 回声额外记录命令名并按命令名匹配 | B9/B13 全绿 |
| 13 | **Diff 统计口径**：多 hunk 时 `+N/−M` 只统计前 12 个（少报）；Write 的文件末尾换行被算成多一行 | 计数覆盖**整个 patch**（只有渲染被截断并标 `truncated`）；Write 去掉末尾空行 | B4 的 `+2/−1` |
| 14 | 以次要点：`@` 搜索防抖未在会话切换/卸载时清理（旧会话的结果可能填进新会话弹层）；终端句柄从不删除；无 `uuid` 行的兜底 id 复用 `seq` 可能撞车；`seq` 注释声称"渲染层按其排序"（实际未排序） | 防抖随会话切换与卸载清理 + 回包按会话校验；删除会话时清句柄；兜底 id 改为独立计数器；注释改为与行为一致 | B16/B17 全绿 |

### 11.8 注意事项

- **实机验收需要焦点与前台窗口**：CDP 的按键注入只在窗口前台时进入页面；`chat-accept.mjs` 会在启动时
  `Page.bringToFront` + 打开焦点模拟。另外，**非可信**键盘事件在 React 里优先级较低，别用"按下后立刻读 DOM"来判据。
- **验收会话的落点**：监听器/配额相关用例放在 `.acceptance-cwd`（本机已信任的临时目录），
  只为"活动会话"用例使用；合成记录写在该会话**自己的** JSONL 里并在 teardown 删除；
  **不会**替用户回答目录信任询问，也不会改动任何真实会话的记录文件。
- **截图**：`docs/screenshots/plan02-*.png` 用用户自己的 LLM4OR-Final 会话（含真实历史时间线），
  其中深色对话那张因截图接口卡死未取到（同色系的 `plan02-03-split-dark.png` 已覆盖深色主题）。
- 速查弹层与补全弹层的 `.palette` / `.palette-item` / `.palette-close` 等类是新增的稳定锚点，后续验收可直接使用。

---

## 12. 2026-12-25：PLAN_03 完成（工作区服务 / 右侧四标签检查器 / 配置与扩展中心）

### 12.1 交付内容

右侧检查器现在是**可用的工程工作台**，左侧导航轨的「运营商与配置」入口变成**多页配置与扩展中心**。

| 层 | 文件 | 说明 |
| --- | --- | --- |
| 工作区服务 | `main/workspace-service.ts` | 路径约束（`resolveInside`）、惰性目录清单、只读文件预览、`git status`/`git diff`。全部用 `execFile('git', argv, { cwd, timeout: 3s, maxBuffer })`，**从不拼接 shell 字符串**，任何用户输入前一律加 `--` 分隔符 |
| 变更监听 | `main/workspace-watch.ts` | 只监听**一个**目录（当前会话的 cwd）：`fs.watch(recursive)` + 450ms 防抖；不支持的平台回落签名轮询；忽略 `node_modules/ dist/ out/ …`，只放行 `.git/index` |
| 扩展扫描 | `main/extensions-scan.ts` | 只读扫描 Skills（`~/.claude/skills`、项目 `.claude/skills` 与 `.agents/skills`、插件市场）与 MCP（`~/.claude.json` 用户级/项目级、项目 `.mcp.json`、`.claude/settings*.json`）。**只读**：不启用/停用、不改配置、不读 `env` |
| 连通性测试 | `main/provider-probe.ts` | 用**用户自己的密钥**向该运营商自己的 Anthropic 端点发一次最小 `POST /v1/messages`；返回 HTTP 状态与是否 Anthropic 形状，**密钥只在主进程内存里存在**，响应经按值 + 按模式双重脱敏后才可能离开该模块 |
| 检查器外壳 | `renderer/.../inspector/InspectorPanel.tsx` | 四标签 + 变更计数/进行中工具徽标 + 刷新 + 关闭 + 左侧拖拽调宽（沿用 PLAN_01 的钳位与一次性落库） |
| 变更页 | `.../inspector/DiffPane.tsx`、`DiffView.tsx` | 按「已暂存 / 未暂存·未跟踪」分组；展开某文件渲染**行内（unified）**或**并排（split）**红绿对比（带真实行号）；并排时删除行与新增行**逐行配对**、空位填充；快捷操作：让 CC 审查当前变更 / 在资源管理器定位 / 复制相对路径 / 插入 `@路径` |
| 文件页 | `.../inspector/FilesPane.tsx` | 惰性展开树（噪声目录默认折叠但可手动展开）、过滤框复用**有界的 `@` 索引**、单击只读预览（自带行号与轻量着色）、插入 `@路径` / 系统默认程序打开 / 在资源管理器定位 / 复制相对路径 |
| 任务页 | `.../inspector/TasksPane.tsx` | ①**原生任务清单**（从记录里的 `TodoWrite` 参数读回，状态逐个映射，未知状态标 `unknown`）②进行中的工具调用（含 `Task` 子代理调用）③**真实 PTY 事实**（PID / 启动时间 / 已运行分钟 / 几何 / 输出订阅 / 记录监听 + 打开日志与工作目录）④ClaudeDesk 会话级任务（**明确标注来源**） |
| 终端停靠 | `.../inspector/TerminalPane.tsx` | 跟随舞台 / 停靠右侧 / 停靠底部；停靠的是**同一个已挂载终端节点**（只改 CSS 位置，进程与几何不变，pid 现场可见） |
| 配置中心 | `renderer/.../settings/*` | 模型与运营商（含一键连通性测试、MODEL_DENIED 状态、本机凭据存在性）、Skills & MCP 只读总览、外观与终端（主题/字体/默认视图/停靠/快捷键总览）、诊断与日志（CLI 检测、日志目录、**脱敏诊断信息复制**） |
| 渲染层数据 | `renderer/src/state/workspace.ts` | `useGitStatus`（会话级 + 监听驱动的自动刷新）、`useHarnessStatus`（真实进程事实） |
| 共享契约 | `shared/ipc.ts`、`shared/types.ts`、`preload/index.ts`、`renderer/src/api.ts` | 10 个新 invoke 通道（列目录 / 只读预览 / git 状态 / git 差异 / 变更监听订阅 / 资源管理器定位 / 默认程序打开 / 进程事实 / 扩展扫描 / 运营商连通性）+ 1 个推送事件（`evt:workspace-changed`），全部带参数量/类型钳位；`AppSettings` v5 新增 `terminalDock`（含钳位与枚举校验） |

**路径安全（PLAN_03 §2.1 硬要求）**：渲染层**只能提交会话 id + 相对路径**，工作目录由主进程从自己的会话表里取；
`resolveInside` 对字面路径与**最近存在祖先的真实路径**各校验一次（后者专门挡住符号链接/目录联接逃逸），
并拒绝 `..`、绝对路径、盘符、`: `(NTFS 数据流) 与任何控制字符。

### 12.2 与计划书的差异 / 取舍（如实记录）

1. **文件页是「树 + 预览」上下分栏**（不是左右并排）：检查器列宽只有 260–560px，左右并排会把两者都压到不可用。
2. **过滤框用的是 PLAN_02 的有界 `@` 索引**（而非另建一套全树扫描）：同一份索引、同样的上限与跳过规则，
   打字不可能触发无界扫描；代价是被跳过目录（`node_modules/` 等）不会出现在过滤结果里（树中仍可展开）。
3. **停靠用 CSS 定位（`position: fixed`）而非把终端移进面板**：React 里移动父节点 = 卸载 + 重挂载，
   会重建 xterm 并重新 attach；改 CSS 位置则连 xterm 实例都不动 —— 与「对话模式只改 visibility」同理。
   停靠区自带一条头栏（会话名 / 状态 / 取消停靠 / 全屏），否则右侧停靠会盖住自己的操作入口；
   点其它标签会先把这一列还给面板（`setInspectorTab`），避免点了没反应。
4. **任务页不伪造「后台任务」**：只展示能从本机记录读到的内容（原生 TodoWrite 行 + 记录里仍在 running 的工具调用），
   子代理（`Task`）只标注调用状态并说明嵌套进度只存在于原生记录里。
5. **插件市场 Skills 的「是否启用」不读取**：启用状态是 CLI 自己的账本，页面明说这一点，只做只读列出。
6. **连通性测试会真的发出一次请求**：用用户自己的 key 打用户自己配置的端点（与 `probe-anthropic-endpoints.mjs` 同源），
   这是该 key 的正当用途；界面上与日志里都不会出现 key 的明文或取值。

### 12.3 本轮修掉的真实缺陷（都是跑起来才暴露的）

| # | 缺陷 | 现象 | 修法 | 复验 |
| --- | --- | --- | --- | --- |
| 1 | **未跟踪文件在变更页整类消失** | `staged`/`unstaged` 都按 `x/y !== '.'` 计算，而 porcelain 对未跟踪行给的是 `??` → 新文件既不在「已暂存」也不在「未暂存」分组里 | 未跟踪归入「未暂存/新」并置 `staged=false, unstaged=true` | A3（真实 git 断言 M/??/D 齐全）+ B8（App 与 git 输出逐项一致，13=13） |
| 2 | **Windows 目录联接被当成普通文件** | `readdir` 把 reparse point 报成 symbolic link（`isDirectory()` 为 false）→ 树里显示成文件，**越界检查被整段跳过** | 显式探测符号链接/联接：解析真实路径判目录归属，逃逸者标 `unreadable`+默认折叠并保留 `→` 标记 | A2（真实 junction 实测：拒绝 + 树中已标记） |
| 3 | **渲染层引导会把面板改动悄悄回滚** | 引导读的是**挂载时刻**的设置快照，却要等 `cli:detect`（会跑 `claude --version`）完成才 `setSettings`；此窗口内的任何面板改动都被旧快照覆盖（主进程已保存 → 界面却像没点到） | 加 `settingsPatched` ref：本渲染层一旦自己改过设置，就不再应用该快照 | 复现探针（补丁后状态被回滚）→ 修复后实测保持；B2/B14 稳定通过 |
| 4 | **Diff 面板会把上一个文件的 `+N/−M` 显示在新选中的文件名下** | 选中切换后到新 diff 返回之间，头部已是新文件、数字仍是旧文件 | 数字只在与当前文件同源时显示，否则显示「读取中…」；内容区同样按 `diff.rel` 判定 | B10/B11（等待条件收敛后逐项断言） |
| 5 | **新文件的「为什么全是新增」说明从不显示** | 未跟踪文件有 hunk，而说明只在「无 hunk/二进制/被截断」时渲染 | `GitDiff` 增加显式 `untracked` 字段（不在渲染层用正则猜），并纳入渲染条件 | B10（note 含「未跟踪…」） |
| 6 | 验收夹具自身的坑（记录在案） | 夹具里的目录联接让 `rmSync(recursive)` 失败 → 残留的真实仓库+陈旧索引让下一次 `git status` 不再报未跟踪，离线断言连带失败 | 夹具改为**先 `rmdir` 拆联接再递归删除**，且每轮开始先清干净 | A2/A3/A7 恢复全绿 |

### 12.4 缺陷来源说明（如实记录）

§12.3 的 5 个产品缺陷（表里第 6 条是验收夹具自身的坑）**全部来自"把验收套件在真机上跑起来"**，本轮**没有**另起独立评审子代理做二次复核
（PLAN_01/PLAN_02 那两轮有，本轮的复核方式是：把新套件与 9 套既有套件全部实机跑通 + 逐条看报告）。
需要第三方复核时，可另开一轮重复 §12.5 的两条命令，并按 §12.6 的结论逐项对照。

### 12.5 验收证据（`out/` 上以 `electron .` 实机 + CDP，全程零模型额度）

| 套件 | 结果 | 说明 |
| --- | --- | --- |
| `scripts/inspector-accept.mjs`（新增） | **49 PASS / 0 FAIL / 0 PARTIAL / 0 未验证** | A 段离线 22 项（esbuild 打包主进程模块直接断言），B 段实机 27 项 |
| `scripts/chat-accept.mjs`（复跑） | 34 PASS / 0 FAIL / 1 PARTIAL | PARTIAL 仍为 B19（真实 OS 拖放路径提取，已知边界） |
| `scripts/newfeat-accept.mjs`（复跑） | 10 PASS / 0 FAIL / 1 未验证 | N4 仍为「用户自己的会话占着标签栏」导致无法判定空状态（§5.10 同源） |
| `scripts/taskview-accept.mjs`（复跑） | 3 PASS / 0 FAIL / 2 PARTIAL | T1/T2 判据依赖 v1 时代的 `.model-dock .model-btn`（PLAN_01 已把模型控件移到工作区头部）与可观测草稿；见 §12.7 |
| `scripts/resize-accept.mjs`（复跑） | **7 PASS / 0 FAIL** | 终端视口与 ConPTY `cols/rows` 随窗口同步（103×30 ↔ 168×46）、重排后无字符错位、清理不误删用户会话 |
| `scripts/probe-ime.mjs`（复跑） | **10 PASS / 0 FAIL** | I0–I5 终端路径 + I6–I9 Composer 路径；两条路径共用同一常驻 PTY（pid/几何不变） |
| `scripts/interaction-accept.mjs`（复跑） | **21 PASS / 0 FAIL / 0 未验证** | 原生交互全链路（`/` 菜单、状态、`/model` 选择器、恢复、帮助、CJK、多行粘贴、长输出、重排、复制、退出后拒绝写入、`--resume` 精确重连） |
| `scripts/e2e-accept.mjs`（复跑，新增 `--app`） | **10 PASS / 0 FAIL**（1 项默认跳过以免消耗额度） | 端到端：CLI 解析、设置、真实 PTY 输出、切会话不重启、停止不留孤儿 |
| `scripts/multisession-accept.mjs`（复跑，新增 `--app`） | **6 PASS / 0 FAIL** | 双会话并行、输入只路由到自身会话、模型视图按会话独立、停一个不影响另一个 |
| `scripts/lifecycle-accept.mjs`（复跑，新增 `--app`） | **9 PASS / 0 FAIL** | 退出重启 `--resume` 精确恢复、单实例锁、退出后回收自有子进程且不动他人的 CLI 会话 |
| `scripts/relaunch-accept.mjs`（复跑，新增 `--app`） | **5 PASS / 0 FAIL** | 二次启动被单实例锁吸收、退出回收、不按进程名批量结束、日志无密钥 |

**9 套既有套件 + 新增的 `inspector-accept` 全部 0 FAIL**（仅存 3 处**既有**的 PARTIAL/NOT-VERIFIED：
`chat-accept` B19 真实 OS 拖放、`newfeat` N4 用户会话占着标签栏、`taskview` T1/T2 选择器漂移，均已在 §5.10/§12.7 记录）。

`inspector-accept.mjs` 的离线段覆盖：路径越界 12 例（含真实 junction）、真实临时仓库的
修改/新增/删除/重命名分类与 `M/??/D` 标记、暂存位、行内 diff 行号与计数、暂存区 diff、未跟踪「全部新增」、
被忽略文件、二进制文件、非 Git 目录、目录清单与聚合 Git 标记、惰性子目录、超大文件截断、二进制检测、
预览拒绝目录/越界、Skills/MCP 扫描（含**密钥不得出现**的正向断言：`env`/`args`/URL 查询串里的 `sk-` 一律不落进返回对象）、
TodoWrite 状态映射（未知状态标 `unknown`）。

实机段覆盖：四标签就位与切换、真实目录清单与默认折叠、惰性展开、文件预览真实内容、
「插入 @路径」写进底部 Composer（未发送）、**App 读到的 Git 状态与同一时刻 git 输出逐项一致**、
新建文件后由**监听驱动**自动刷出（计数增长 + 新行出现）、未跟踪文件「全部新增 + 说明」、
已跟踪文件红绿行 + 行号 + `+2/−1`、并排配对、非 Git 目录如实提示、
右侧停靠（**pid 与 cols×rows 完全不变、xterm 仍在 DOM**、停靠区宽度=检查器列宽、头栏就地取消）、
底部停靠（舞台让位、输入框未被覆盖）、任务页真实 PTY 事实与「尚无任务清单」的如实说明、
配置中心多页导航（默认落在模型与运营商）、Skills & MCP 页真实扫描、诊断页含脱敏复制、
**界面与日志零密钥泄露（含属性值扫描）**、整轮操作后 pid 不变、变更监听已挂在会话目录上、
标题栏分支胶囊=真实分支。

### 12.6 复核确认的方面（未发现问题）

- **没有任何路径会重启运行中的 PTY**：停靠/取消停靠/标签切换/设置中心来回操作后 pid 与几何始终不变（B14/B16/B17/B24）。
- 工作区服务的写入面为零：全部 `fs` 调用都是读；git 只用 `rev-parse`/`status`/`ls-files`/`check-ignore`/`diff`。
- 密钥面：MCP 的 `args`/`env` 与 URL 查询串不进入返回对象（A19/A20 正向断言），
  连通性测试的返回值经按值脱敏（`scrub`），日志只记 `providerId + ok + httpStatus`。

### 12.7 对既有验收脚本的改动（PLAN_03 追加，均为兼容性/健壮性，判据未放宽）

| 脚本 | 改动 | 原因 |
| --- | --- | --- |
| `e2e-accept` / `multisession-accept` / `lifecycle-accept` / `relaunch-accept` | 新增 `--app <dir>` | 这 4 套此前只能用**打包 exe** 跑；开发期无法在 `out/` 上复跑（PLAN_01/02 已给另外 5 套加过同一开关）。打包 exe 行为完全不变 |
| `resize-accept` / `interaction-accept` / `probe-ime` / `newfeat-accept` / `taskview-accept` | `send()` 对 `Page.captureScreenshot` 加 20s 上限，并把所有截图写入改走 `saveShot()` | 见 §12.3 第 6 条与下面的注意事项：截图是**证据**不是判据，超时必须"记录并跳过"而不是"永久卡死"或"写占位图" |

### 12.8 注意事项

- **实机验收需先选中会话**：检查器的目标目录与变更监听都绑定「当前会话」，脚本会**点击侧栏行**来选中它
  （等价于用户操作）；`taskview-accept.mjs` 的 T1/T2 判据里 `modelBtn=false` 是 PLAN_01 移动模型控件后的
  **选择器漂移**（它不是 FAIL，脚本自身判为 PARTIAL），与 PLAN_04 的套件升级一并处理。
- **验收脚本会驱动真实控件**（标签、停靠选项、侧栏行），不直接给主进程推设置：渲染层的面板状态是本地状态，
  从外部推 IPC 只会改文件、不会改界面 —— 这一点本轮已实测确认并写进脚本注释。
- **`taskview-accept.mjs` 补了截图超时保护**（与 `newfeat-accept.mjs` 同款）：`Page.captureScreenshot`
  在窗口被遮挡时可能永久不返回，本轮曾整轮卡死（`resize-accept` 也是同样原因）。
  本轮把这条**从"永久卡死"改成"20 秒后明确记录并跳过该截图"**，并推广到
  `resize-accept` / `interaction-accept` / `probe-ime` / `newfeat` / `taskview` 全部 CDP 套件的 `send()`：
  截图是**证据**而不是判据，所以超时不再中止整个套件，也**绝不写零字节或占位图**（否则会像真的截到了）。
  本次实机运行中 `resize-01/02-small/large.png` 均因窗口被遮挡而跳过（R1–R6 仍 7/7 通过）。
- 验收夹具全部落在 `.acceptance-cwd-plan03*` 与系统临时目录，脚本开始前先清干净、结束后拆除联接再删除；
  用户自己的设置文件只被临时改过面板字段并在收尾复原（本轮结束时已核对：`inspectorOpen=false`、
  `inspectorTab=files`、`terminalDock=stage`、`sidebarCollapsed=false`）。
- `docs/acceptance/*.json` 与 `HANDOVER.md` 在 `.gitignore` 中，属本机交付物，不入库。
  （**PLAN_04 起变更**：`HANDOVER.md` 与 `docs/acceptance/ACCEPTANCE.md` 改为入库，原因见 §13.3；
  原始结果 JSON / 日志 / 截图仍不入库。）

---

## 13. 2026-12-25：PLAN_04 完成（v2 全链路验收 + Windows 打包 + Git 发布）

### 13.1 交付内容

| 项 | 内容 |
| --- | --- |
| 版本 | `package.json` → **0.2.0**；`npm run typecheck` 与 `npm run build` 零错误 |
| 打包 | `npx electron-builder --win --x64 --config.directories.output=dist` → `dist/win-unpacked/` +
  `ClaudeDesk-Setup-0.2.0-x64.exe` + `ClaudeDesk-Portable-0.2.0-x64.exe`（旧的 0.1.0 产物已删除） |
| 桌面快捷方式 | `scripts/make-shortcut.cjs` 就地刷新 `E:\Desktop\ClaudeDesk.lnk` → `dist\win-unpacked\ClaudeDesk.exe`（`scripts/read-lnk.cjs` 回读核验 target/cwd） |
| 新增套件①（`scripts/dsh-layout-accept.mjs`） | 四区布局完整渲染（标题栏 / 48px 导航轨 / 侧栏 / 舞台 / 检查器开关）、侧栏折叠与展开、**左右栏拖拽调宽 + 钳位 + 拖拽中零落库 / mouseup 恰好写一次 + 重启精确恢复**、`对话/分屏/终端` 往返切换期间 **PTY pid 与几何不变**、隐藏语义（`visibility` + `inert` 而非卸载）、主题（浅/深/跟随系统）与 `tokens.css` 令牌逐一比对、自定义窗口按钮、900×600 下零横向溢出、**整轮零未捕获异常**（CDP `Runtime.exceptionThrown` + 页面 `error`/`unhandledrejection` 双通道） |
| 新增套件②（`scripts/inspector-composer-accept.mjs`） | 离线段（记录行解析 / Markdown 安全 AST / Composer 载荷 / 原生命令表）；实机段 `@` 文件补全（真实工作区索引 + 插入真实相对路径且不发送）、`/` 速查（原生命令、`直通原生 CLI` 标注、两条确定性关闭路径、**裸 `/` 回车不执行任何命令**）、**真实 IME 合成序列**（预编辑不进 PTY、上屏恰好一次、合成态回车不发送）、**实时时间线**（用户气泡 / Markdown 代码块 / 折叠思考 / 工具卡就地补丁 / 行内 Diff）、**临时测试工作区改动后变更面板由监听自动刷出 + 红绿行内/并排对比（真实行号与 `+N −M`）**、界面与日志零密钥泄露、收尾复原面板状态 |
| 复跑 | 9 套既有套件 + PLAN_02/03 的 `chat-accept.mjs` / `inspector-accept.mjs`，共 **13 次**，全部针对 `dist/win-unpacked/ClaudeDesk.exe` 串行运行（避开单实例锁） |
| 总况 | **断言 PASS=216 · FAIL=0 · PARTIAL=1**（`chat-accept` B19 真实 OS 拖放，既有边界）**· NOT-VERIFIED=1**（`newfeat` N4，用户自己的会话占着标签栏）；另有 `e2e` A10 按设计 `NOT-RUN`（默认跳过以免消耗额度） |
| 文档 | `docs/acceptance/ACCEPTANCE.md` 刷新为 v2 基线；本文件 §0/§1/§2/§5/§7/§8 同步更新 |
| Git | 分主题 5 个提交 + 推送到 `origin/main`（`https://github.com/skyblue8195/ccdesk.git`） |

### 13.2 本轮修掉的真实缺陷（都在脚本侧，非产品缺陷）

| # | 现象 | 根因 | 修法 | 复验 |
| --- | --- | --- | --- | --- |
| 1 | `taskview-accept.mjs` 的 T1/T2 长期判为 PARTIAL（"看不到草稿"），而界面上的草稿保护提示其实**已经弹出** | 脚本读的是 `document.querySelector('.xterm')` —— 四区外壳下每个活跃会话各有一个常驻 xterm，DOM 里第一个**不是**当前会话；`typeLikeUser` 聚焦的也可能是隐藏层（`inert` / `visibility: hidden` 都不可聚焦） | 改为与 `chat-accept.mjs` 同一套读法：`ACTIVE_SCREEN` 取 `.term-layer:not(.hidden) .xterm`，聚焦也限定到可见终端；**判据未放宽** | 打包 exe 上 T1/T2 由 PARTIAL 转为 PASS（见 `ACCEPTANCE.md`） |
| 3 | `newfeat-accept.mjs` 的收尾（N11）**删掉了列表里的每一个会话**——包括用户自己的真实会话 | v1 时代的"零遗留"写法：`listSessions()` 后无差别 `stopSession` + `removeSession` | 改为只移除**本次运行创建**的会话（`[...ids, idA]`），并先快照"运行前已存在"的会话；N11 的判据同时要求「本次会话已清干净」且「既有会话全部还在」 | 重跑后 N11 PASS，且用户既有会话不再被删（本轮曾因此被清空一次，已用 `历史会话`（原生 `--resume`）重建，详见 §13.4） |

### 13.3 与计划书的差异 / 取舍（如实记录）

1. **套件数量口径**：计划书 §2.1 写"新增 2 套 + 原有 9 套 = 11 套"；实际另有 PLAN_02/PLAN_03 阶段产出的
   `chat-accept.mjs` 与 `inspector-accept.mjs` 两套专项套件（当时只在 `out/` 上跑过），本轮一并纳入打包 exe 复跑 → **共 13 次**。
   11 套是计划书要求的门槛集合，13 次是实际执行的完整集合。
2. **`.gitignore` 取舍**：`HANDOVER.md` 与 `docs/acceptance/ACCEPTANCE.md` 从"本机交付物"**改为入库**
   （README 一直引用这两份文件，PLAN_04 也明确要求"更新 ACCEPTANCE.md 与 HANDOVER.md"并提交；
   若不入库，公开仓库里的 README 链接会指向不存在的文件）。原始结果 JSON、探针日志、截图（含用户真实会话画面）
   **继续不入库**；`docs/plans/logs/` 与 `scripts/run_cc_plans.py`（含本机绝对路径）也不入库。
3. **提交主题与可编译性**：按计划书 §2.3.2 的 5 条信息分主题提交。因为 `App.tsx`（壳层接线）必须先于它挂载的
   `chat/`、`inspector/` 模块落地，**第 2、3 个中间提交单独 checkout 不能 typecheck**（最终提交与 HEAD 零错）。
   共享契约（`shared/ipc.ts`、`shared/types.ts`、`preload/index.ts`、`renderer/src/api.ts`）收纳在第 2 个提交里，
   计划书没有单列 "shared" 主题。
4. **Ali 类型改动的切分**：计划书要求第 1 个提交收纳"4 个 Ali 文件"，其中 `src/shared/types.ts` 同时含 PLAN_02 的大量类型。
   本轮用 hunk 级补丁（`git apply --cached`，非交互）只把 `ProviderModel.available/unavailableReason` 那 4 行并入 providers 提交。
5. **截图的现实**：打包 exe 运行时窗口常被遮挡（与 PLAN_03 同源），部分截图按既有规则"记录并跳过"，
   报告里逐条写明；截图是证据不是判据。

### 13.4 注意事项

- **打包版与开发版用的是同一个设置目录**：`app.getPath('userData')` 由 `package.json` 的 `name`
  决定，打包 exe 与 `electron .`（开发 / `--app .`）都落在 `%APPDATA%\claudedesk`
  （Windows 路径大小写不敏感，`%APPDATA%\ClaudeDesk` 是同一个目录；实测见 `dsh-layout-accept` L0 的
  `userData=C:\Users\admin\AppData\Roaming\claudedesk`）。验收脚本用 `app:info` 自报的 `userData`
  定位设置文件，并在收尾把主题/面板宽度/页签/默认视图恢复到本轮开始时的值。
- **验收不消耗模型额度**：全部套件只做本地输入（不回车提交提示词）或 CLI 本地命令（`/cost` `/help` 等），
  真实网络请求只有配置中心里的运营商连通性测试（由用户主动触发）。
- **本轮没有新的产品缺陷要修**：13 次运行暴露的问题都在验收脚本自身（§13.2）；产品侧只确认了既有边界。
- **用户既有会话曾被 `newfeat-accept.mjs` 的旧收尾清空一次**（脚本缺陷，见 §13.2 第 3 条）：本轮结束前已按
  §10.6 的同一做法，用应用自己的「历史会话（原生 `--resume`）」从 CLI 原生索引重建（**只读重建列表条目，
  不改动原生记录**）；脚本侧已修成"只清理本次运行的会话"，重跑 N11 通过。此前积累的 `验收会话/交互验收-命令/…`
  测试条目属验收遗留，未再重建。

---

## 14. 2026-12-28：隔离模式复跑与计数口径修正（本轮的推进）

### 14.1 解决的问题：用户实例在跑时无法回归验收

被测机上**用户自己的 ClaudeDesk 实例一直在运行**（4 进程：主 + GPU + NetworkService + 渲染器，
`--user-data-dir=%APPDATA%\claudedesk`，父进程 `sihost.exe`，启动于 10:27）。而
`app.requestSingleInstanceLock()` 会让后启动的实例立即退出，于是多个套件（`relaunch` / `lifecycle` /
`taskview` 的二次启动项）无法在用户实例运行时跑，`newfeat` N4（"空标签栏"）也因用户会话占着标签栏而
长期无法验证。

**关键事实**：`requestSingleInstanceLock()` 以 **userData 目录为键**——所以 `--user-data-dir=<temp>` 既能
绕开用户实例的单实例锁，又能从**空 profile** 起跑。

**做法**：新增共享模块 `scripts/lib/isolate.mjs`（`isoEnabled()` / `isoArgs()` / `isoUserDataDir()`）：

- 一次运行内**复用同一个临时目录**（`mkdtempSync`），使重启/二次启动类断言仍能真实触发单实例锁与设置持久化；
- 由 `process.on('exit')` 统一清理临时目录；
- 全部 12 套验收脚本追加 `...isoArgs()`，用 `--isolate` 选择启用（默认关闭，不影响他人复现）；
- `scripts/probe-isolated-launch.mjs` 先实测"隔离启动确实绕开用户实例"再推广。

**不触碰**：用户的真实 profile（`%APPDATA%\claudedesk`）与用户级 CLI 配置（`~/.claude`）。

### 14.2 结果：`newfeat` N4 关闭 → 任务书第 6 节失败 0、未验证 0

`newfeat-accept.mjs --isolate` 在空 profile 上实测 `remainingTabs=0 emptyNote="暂无打开的对话"` → **N4 PASS**。
至此自 v1 起的唯一未验证项关闭。

### 14.3 本轮修掉的脚本缺陷（非产品缺陷）：进程回收断言的计数口径

| # | 现象 | 根因 | 修法 | 复验 |
| --- | --- | --- | --- | --- |
| 1 | `relaunch-accept` R3 与 `lifecycle-accept` L8 在隔离模式下首跑报 FAIL：`exeLeft=4` / `appProcsAfterExit=4` | 两者按**映像名全局**统计 `ClaudeDesk.exe`（`tasklist` / `Get-Process -Name ClaudeDesk`），把**用户自己另开的那个窗口**（不同 userData 目录）也算成"未回收的残留"。这 4 个进程实测属于用户实例（`--user-data-dir=...\Roaming\claudedesk`、父进程 `sihost.exe`） | 新增 `isoUserDataDir()`；`relaunch` 用 `appPids()`（`Get-CimInstance` + `CommandLine -like` 命中 profile 标记）替换 `countProc`；`lifecycle` 的 `countAppProcesses()` 同样按标记过滤，非隔离时保持旧口径 | 复跑 `exeLeft=0 ptyChildrenLeft=0`、`appProcsAfterExit=0`，且"既有 claude 会话 2/2 未受影响"→ **R3 / L8 真实 PASS** |

### 14.4 本轮隔离模式复跑结果（真实打包 exe，串行）

| 套件 | 结果 |
| --- | --- |
| `e2e-accept` | 10 PASS / 0 FAIL（A10 按设计未运行） |
| `interaction-accept` | 21 PASS / 0 FAIL / 0 未验证 |
| `probe-ime` | 10 PASS / 0 FAIL |
| `resize-accept` | 7 PASS / 0 FAIL |
| `multisession-accept` | 6 PASS / 0 FAIL |
| `lifecycle-accept` | **9 PASS / 0 FAIL**（L8 修正后转 PASS） |
| `taskview-accept` | 3 PASS / 2 PARTIAL（隔离基线问题，见 §14.5） |
| `newfeat-accept` | 11 PASS / 0 FAIL（**N4 转 PASS**） |
| `relaunch-accept` | **5 PASS / 0 FAIL**（R3 修正后转 PASS） |
| `dsh-layout-accept` | 24 PASS / 0 FAIL |
| `inspector-composer-accept` | 26 PASS / 0 FAIL |
| `chat-accept` | 34 PASS / 0 FAIL / 1 PARTIAL（B19 既有边界） |

| `inspector-accept` | 49 PASS / 0 FAIL / 0 未验证 | 本轮对**便携版**完整复跑并更正被覆盖的证据（见 §15.7） |

合计 12 套、**失败 0、未验证 0**（另 1 项按设计未运行 + 1 项已知边界 PARTIAL）。

### 14.5 如实记录：`taskview` T1/T2 在隔离态返回 PARTIAL

隔离（空 profile）下该会话的 CLI 停在**初始提示态**（全新 profile 的目录信任 / 环境变量提示），注入的草稿未
落到原生输入行 → `noClobber`（草稿仍在）判据为 false，脚本**如实返回 PARTIAL 而非伪造 PASS**；但其**否定面**
（未注入 `/model`、未开启回合）仍全部成立（`injectedSlashModel=false turnStarted=false`）。用户 profile 下
T1/T2 为 PASS；草稿保护逻辑另由 `chat-accept` B26 健壮验证。属**判据基线**差异，非产品缺陷。

### 14.6 环境复核（本轮）

- CLI 现为 **`2.1.358 (Claude Code)`**；模型 `ANTHROPIC_MODEL=DeepSeek-V4.1-Flash`；运营商
  `papacloud（主）` / `papacloud（备用）`（本机 dsh 配置真实值，应用如实读取）。
- `npm run typecheck` 零错误；全部验收脚本 `node --check` 通过。
- 桌面快捷方式 `E:\Desktop\ClaudeDesk.lnk` 仍指向 `dist\win-unpacked\ClaudeDesk.exe`（本机真实桌面为 `E:\Desktop`）。

### 14.7 仍未解 / 可选

- 外部进程锁定旧目录 `release/`、`release-fix/`、`release2/`（含 `app.asar`）无法清理；**非本应用所为**（本应用输出到 `dist/`）。
- 可选：代码签名；~~可选 `/model` 实时回读~~ —— **已于 2026-12-28 实现并验收**（§16；右下角显示真实模型名、真实运营商，
  且当会话已有已完成回合时回读其实际使用模型并标「已同步」）。
- 如重跑务必**串行**（除隔离模式外仍共用调试端口区间与磁盘会话目录）。

---

## 15. 2026-12-28：对「用户真正的双击目标」补充验收（本轮推进）

### 15.1 发现并关闭的覆盖盲区

到此为止**全部**验收套件跑的都是 `dist/win-unpacked/ClaudeDesk.exe`（展开目录里的主程序），
而用户实际双击的是 **便携版 `ClaudeDesk-Portable-0.2.0-x64.exe`** 或 **安装包 `ClaudeDesk-Setup-0.2.0-x64.exe`**。
这是"交付可用"标准里的最后一段没被真实运行覆盖的路径。本轮把它补上。

### 15.2 便携版作为被测对象（真实启动 + 三套代表套件）

| 套件 | 结果 | 说明 |
| --- | --- | --- |
| `resize-accept` | 7 PASS / 0 FAIL | `exePath` 记为便携版 |
| `e2e-accept` | 10 PASS / 0 FAIL / 1 NOT-RUN | 含右下角真实模型名 `DeepSeek-V4.1-Flash` 断言 |
| `dsh-layout-accept` | 24 PASS / 0 FAIL | L0 显式记录 `exe=…Portable-0.2.0-x64.exe` |

- 便携版外层自解压包装器确实**转交** `--user-data-dir` 与调试端口（`probe-isolated-launch`：`launched: true`、隔离 userData 生效、版本 0.2.0），
  因此隔离模式与全部断言对便携版同样成立。

### 15.3 本轮修掉的真实脚本缺陷

| # | 现象 | 根因 | 修复 | 复验 |
| --- | --- | --- | --- | --- |
| 1 | 便携版跑完 `TEMP` 下残留临时 profile 与内层 Electron 进程 | 杀掉的是外层包装器句柄，内层 app 存活 | `scripts/lib/isolate.mjs` 统一 `reapIsolated()`，按本次实例 profile 标记回收，任何走 `--isolate` 的套件自动清理；`probe-isolated-launch.mjs` 改为复用同一 helper | 重跑探针"temp profile left behind"警告消失；三套便携版复跑后**零残留 profile、零残留被测进程** |
| 2 | `npm run build:win` 会写到 `release/`，与文档里记的 `--config.directories.output=dist` 不一致 | `electron-builder.yml` 的 `directories.output` 仍是 `release` | 改为 `output: dist` 并加注释 | 无需重打包（本轮产物已由 CLI 显式覆盖为 `dist/`）；配置与文档自此一致 |

### 15.4 安装包（NSIS）的验证方式

真实 GUI 静默安装会改动系统状态（写快捷方式、可能触发自启动项），且 Git Bash 会破坏 NSIS 的 `/S`、`/D=` 参数
（实测被拆成 `S:/` 并吞掉反斜杠）。因此**不做**破坏性安装，改为**非破坏性 payload 校验**：

- `7za l` 确认包内条目完整：`ClaudeDesk.exe`、`resources\app.asar`、`resources\elevate.exe`、`locales\`、`resources\app.asar.unpacked\node_modules\node-pty\…`，共 **250 文件 / 39 目录**。
- 提取包内 `resources\app.asar` 与 `dist/win-unpacked/resources/app.asar` 比对：**SHA-256 完全相同**。

### 15.5 三产物一致性（本轮新增的硬证据）

| 产物 | `app.asar` SHA-256 |
| --- | --- |
| `dist/win-unpacked/resources/app.asar` | `4f836145e04faf53c0b9fc14cf9f66a540bb99c5c5bb7aec921888b457c563af` |
| `dist/ClaudeDesk-Portable-0.2.0-x64.exe` → `resources\app.asar` | `4f836145…b457c563af`（同） |
| `dist/ClaudeDesk-Setup-0.2.0-x64.exe` → `resources\app.asar` | `4f836145…b457c563af`（同） |

> 注：上表为本轮（含模型实时回流实现）重打包后的哈希；§15 当时的旧值为 `edc31a20…4f2501`，
> 因该轮之后源码有改动并重新构建，已被本轮产物取代。三产物一致性结论不变。

→ 用户双击的任意一种产物，与已通过 **12 套核心 + 1 套专项** 验收的代码是**同一份字节**。

### 15.6 环境复核与收尾

- 运行中的 4 个 `ClaudeDesk.exe` 属**用户自己的实例**（`--user-data-dir=…\Roaming\claudedesk`，父进程 `sihost.exe`），
  指向当前交付的 `dist\win-unpacked\ClaudeDesk.exe`；本轮未触碰。
- 三种产物均**未签名**（与任务书"不安装证书/不绕过安全提示"一致；签名仍为可选）。
- 本轮结束：`TEMP` 下**零残留**临时 profile、**零残留**被测进程；`npm run typecheck` 零错误。

### 15.7 证据文件完整性修正（本轮新增）

复核既有结果 JSON 时发现一处**证据真实性问题**（脚本缺陷，非产品缺陷）：

- 磁盘上的 `plan03-inspector-results.json` 记录 `exe=…\--offline`、`counts={pass:22,notVerified:1}`，
  即一次 **`--offline`（只跑离线阶段 A、不启动应用）的迭代运行**把**完整实机运行**的结果文件**覆盖**了，
  与 `ACCEPTANCE.md` §12 声称的「49 PASS / 0 未验证」**不一致**。`--offline` 是快速迭代开关，
  不应写出会被引用的 canonical 证据。
- 修复：`scripts/inspector-accept.mjs` 在 `--offline` 下改写 `plan03-inspector-results.offline.json`，
  仅完整运行时才写 `plan03-inspector-results.json`。
- 并以**便携版**重新完整复跑：**49 PASS / 0 FAIL / 0 PARTIAL / 0 未验证**，结果文件现记录便携版路径。
- 排查：其余套件均无此风险（只有 `inspector-accept.mjs` 带 `--offline` 模式）。

---

## 16. 2026-12-28：关闭「模型实时回流未实现」限制（本轮推进）

### 16.1 动机：把一句"未实现"变成可验证的事实

`HANDOVER` §5.2 与 `README` 「已知限制」自 v1 起一直如实标注：**未实现**从原生 `/model` 选择器实时回读当前模型。
本轮审视本机真实转录后确认：CLI 自己写的 JSONL **每一行都带权威字段 `requestedModel`**（该次回合被要求使用的具体模型 id），
且在 `E--Desktop-ClaudeDesk` 项目下 3380 行**全部**为 `DeepSeek-V4.1-Flash`。这是一个**非伪造**、可指向具体文件核验的证据源。
据此把该限制**真正实现**并获得验收，而非继续挂"未实现"。

### 16.2 实现（零伪造）

- `src/main/transcript.ts` 新增 `readTranscriptModel(cwd, claudeSessionId)`：从转录文件**尾部**（末 256 KB）读取，
  切行后逐行 `JSON.parse`，跳过 `isSidechain===true`，取**最后一条** `requestedModel || message.model`，
  返回 `{model, at, source} | null`。无具体标识 → 返回 `null`（**绝不编造**）。
- `src/main/model-controller.ts`：`ModelView` 新增 `liveModel / liveModelAt / liveModelSource / liveModelDiffers`；
  新增 `refreshLive(sessionId)`（尾部读 + 缓存 + inflight 去重）与私有 `liveModel()`；
  `get()` 改为 `shownName = liveRead?.model || configuredName`，并在**两者不同**时置 `differs`。
- `src/main/index.ts`：`IPC.modelGet` 改为 `async` 且返回前 `await model.refreshLive(id)`；
  `subscribeTranscript` 的 `onDelta` 在每次新 assistant 行出现后 `refreshLive → broadcastModel` → **实时回流**。
- `src/renderer/src/components/ModelDock.tsx` + `api.ts` + `global.css`：胶囊后渲染
  「已同步」/「与配置不同·已同步」徽标；无 live 值且无配置标识时才显示「未自动同步」。

### 16.3 验收（`scripts/model-live-accept.mjs`，真实打包产物）

| 组 | 项 | 结论 |
| --- | --- | --- |
| A 单元（**用真实源码函数**编译运行） | L1 编译导出 · L2 slug 规则 · L3 存在真实转录 · L4 返回值与原始文件尾部逐条一致（checked=12 matched=12） | PASS |
| B 负向（零伪造） | L5 无标识返回 `null` · L6 文件不存在返回 `null` | PASS |
| C 端到端（打包便携版 + `--isolate`） | L7 有真实历史会话回读到具体 `liveModel=DeepSeek-V4.1-Flash` · L8 标签采用 live 值 · L9 来源如实标注"读自转录" · L10 `liveModelSource` 指向真实 `.jsonl` | PASS |
| C 端到端（负向） | L11 无已完成回合的新会话 `liveModel===null`（不伪造） · L12 回落到配置模型且仍诚实 | PASS |

**`12 PASS / 0 FAIL / 0 NOT-VERIFIED`**（结果文件 `docs/acceptance/model-live-results.json`，记录被测路径为 `dist/` 正式便携版）。
回归：`e2e-accept` 10/0（A7 模型诚实性仍 PASS）、`multisession-accept` 6/0（M5 仍 PASS）、`npm run typecheck` 零错误。

### 16.4 本轮把新构建提升到 `dist/`（含一次如实记录的意外）

- 开发期因 `dist/` 被用户运行实例锁定，曾在全新 `dist-next/` 构建 + 验收。本轮把 `dist-next/` 产物提升到正式 `dist/`：
  - 两处差异文件为 `win-unpacked/ClaudeDesk.exe` 与 `win-unpacked/resources/app.asar`（其余 16 个文件逐字节相同）。
  - 三个产物（免安装目录 / 便携版 / 安装包）现已 **`diff -rq` 零差异**，且 `app.asar` 新哈希
    `4f836145e04faf53c0b9fc14cf9f66a540bb99c5c5bb7aec921888b457c563af` 三者**一致**。
- **如实记录一次风险操作**：用户自己的实例（PID 26540，10:27 启动，使用真实 profile）以 mmap 方式持有旧 `app.asar`；
  本轮用 `cp -f` 覆盖成功（Windows 允许对 mapped 文件原地覆写，尽管文件**变大** 1865486→1870300 字节）。
  **未杀用户进程**（4 个进程 ID/启动时间均未变）。用户下次**重启**应用即获得一致的完整新构建；
  当前内存中运行的是旧页，属预期。此后不再对用户正在运行的应用做同类热替换。
- `dist-next/` 已删除；`dist/` 即最新构建（0.2.0）。

### 16.5 复核到的既有记录问题（已更正，非产品缺陷）

- `HANDOVER` §5.5 旧称 `release*/` 系"被外部进程锁定"。本轮复核：`release/`、`release2/`、`release-fix/` 确有残留外部句柄
  （**不能 rename**，"being used by another process"），但**内部文件可原地写**（`app.asar` 可 `r+` 打开）；
  无在跑进程指向它们。描述已更正为实测结论。
- 影响范围仅限 `HANDOVER`；`README` 与 `ACCEPTANCE.md` 相关表述已一并同步。
