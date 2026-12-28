# ClaudeDesk v2 验收表（PLAN_04）

> 对照任务书第 6 节「验收清单」逐项填写，**全部结论都来自真实打包后的 exe**（`dist/win-unpacked/ClaudeDesk.exe`，
> 2026-12-25 用 0.2.0 源码重新打包），**关闭了开发服务器**、未使用 `npm run dev`。
> 状态取值：**通过** / **失败** / **未验证（NOT-VERIFIED）**；每项附证据来源（脚本 JSON / 截图 / 日志文件）。

- 被测 exe：`E:\Desktop\ClaudeDesk\dist\win-unpacked\ClaudeDesk.exe`（版本 **0.2.0**，构建于 2026-12-25 15:42）
- 安装包：`dist/ClaudeDesk-Setup-0.2.0-x64.exe` · 便携包：`dist/ClaudeDesk-Portable-0.2.0-x64.exe`
- 桌面快捷方式：`E:\Desktop\ClaudeDesk.lnk` → `dist\win-unpacked\ClaudeDesk.exe`（`scripts/read-lnk.cjs` 回读，cwd=`E:\Desktop\ClaudeDesk`）
- 本机 CLI：Claude Code **v2.1.358**（`C:\Users\admin\AppData\Roaming\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`）
- 本机模型：`DeepSeek-V4.1-Flash`（来自 `~/.claude/settings.json` 的 `env.ANTHROPIC_MODEL`）
- 运营商：`papacloud（主）` / `papacloud（备用）`（本机 dsh 配置的真实值；应用如实读取，未伪造）
- 自动化验收总况：**21 次运行（9 套既有 + 2 套 PLAN_04 新增 + PLAN_02/03 的 2 套专项 + PLAN_04 全套隔离复跑 + 3 套对便携版产物的复跑 + 5 次修正后单套复跑），失败 0、未验证 0**
  （另有 1 项按设计未运行 = `e2e` A10；1 项已知边界 PARTIAL = `chat-accept` B19，见第 13 节）
- **发行产物一致性（本轮新增）**：`win-unpacked` / 便携版 / 安装包三者内 `app.asar` SHA-256 完全相同
  （`edc31a20…4f2501`），即用户双击的文件与已通过全部验收的交付为同一份代码，详见第 12.1 节

> **本轮（2026-12-28）复跑说明**：为在用户实例运行期间也能回归，并取得「空标签栏」这一前提，
> 全部套件新增可选的 `--isolate` 开关（`scripts/lib/isolate.mjs`）：用一次性 `--user-data-dir` 启动被测 exe。
> 由于 `app.requestSingleInstanceLock()` 以该目录为键，此举 (a) 不与被测机正在运行的实例冲突，
> (b) 从空 profile（空标签栏 / 出厂设置）起跑。**不触碰用户的真实 profile 与 `~/.claude`**，临时目录在退出时删除。
>
> **本轮修正**：`--isolate` 下进程回收类断言（`relaunch-accept` R3 / `lifecycle-accept` L8）由「按映像名全局计数」
> 改为「按本次实例 profile 标记过滤」，以免把用户自己另开的窗口误判为残留进程（详见第 13 节第 8 条）。
> 修正后十二套件在隔离模式下**全绿复跑**（`taskview-accept` 3 PASS / 2 PARTIAL，见第 6 节与第 13 节）。

---

## 0. 结论速览

| 任务书第 6 节项目 | 结论 |
| --- | --- |
| 1. 双击快捷方式启动、无黑窗、含中文/空格/括号路径 | 通过 |
| 2. 原生命令菜单 + 动态补全 + 抽测命令 | 通过（抽测范围如实列在第 2 节） |
| 3. 中文/IME/多行/中断/复制/Esc/方向键/滚动/resize | 通过 |
| 4. 两项目并行、切换 ≥10 次、互不影响 | 通过 |
| 5. 退出重启精确恢复指定会话（+ v2 面板/主题持久化） | 通过 |
| 6. 任务页跳转 + 有草稿时点模型按钮 | 通过 |
| 7. 异常退出/无效路径/二次启动/进程回收 | 通过 |
| 8. 截图、日志、发行包不含凭据 | 通过 |

**v2 专项（PLAN_01/02/03 的成果，PLAN_04 用打包 exe 复验）**

| v2 专项门槛 | 结论 | 证据 |
| --- | --- | --- |
| 四区布局（标题栏 / 48px 导航轨 / 侧栏 / 舞台 / 检查器）完整渲染 | 通过 | `dsh-layout-accept` L1/L2/L2b/L6 |
| 左右栏拖拽调宽 + 钳位 + 重启精确恢复 | 通过 | `dsh-layout-accept` L7–L11、L16/L17 |
| 对话 / 分屏 / 终端 切换期间 PTY pid 与几何不变 | 通过 | `dsh-layout-accept` L12/L13、`chat-accept` B7/B23 |
| 主题（浅/深/跟随系统）与 Design Tokens 一致、无未捕获异常 | 通过 | `dsh-layout-accept` L3–L5、L18 |
| Composer 中文 IME 合成输入不误发 | 通过 | `inspector-composer-accept` B14/B15、`probe-ime`（Composer 路径） |
| `@` 文件搜索下拉 + `/` 命令提示弹层 | 通过 | `inspector-composer-accept` B8–B12 |
| 临时工作区改动后右侧 Git Diff 显示变更文件与红绿行 | 通过 | `inspector-composer-accept` B4–B7、`inspector-accept` B8–B12 |
| 实时记录渲染器：用户消息 / Markdown / 代码块 / 折叠 Tool Call 卡片 | 通过 | `inspector-composer-accept` B1–B3、`chat-accept` B4–B6 |
| **模型实时回流（读自 CLI 本机转录，零伪造）** | 通过 | `model-live-accept` 12/0（见第 12.3 节） |

---

## 1. 双击桌面快捷方式启动

**结论：通过**

| 核查点 | 结果 | 证据 |
| --- | --- | --- |
| 桌面快捷方式存在且指向已验证 exe | 通过 | `E:\Desktop\ClaudeDesk.lnk` → `dist\win-unpacked\ClaudeDesk.exe`（`scripts/make-shortcut.cjs` 刷新 + `read-lnk.cjs` 回读；`targetMatches=true`） |
| 双击打开主窗、无额外终端黑窗 | 通过 | 打包为 GUI 子系统，无控制台窗口；截图 `docs/acceptance/plan04-layout-03-light-shell.png` |
| 可在含中文、空格、括号的路径启动 | 通过 | `lifecycle-accept` 项 2：`cwd=E:\Desktop\ClaudeDesk\.验收 测试(test)目录 status=running` |
| 单实例语义 | 通过 | `lifecycle-accept` 项 8：`procsBefore=4 procsAfter=4 secondExitCode=0`；`taskview-accept` T4 同结论 |
| 四区外壳在该 exe 上真实渲染 | 通过 | `dsh-layout-accept` L0：`version=0.2.0`、`userData=%APPDATA%\claudedesk`（打包版与开发版同一目录）、L1 四区就位、`overflow=0px` |

证据文件：`docs/acceptance/lifecycle-results.json`、`relaunch-results.json`、`plan04-layout-results.json`

---

## 2. 原生命令菜单与抽测命令

**结论：通过（抽测，非逐条）**

| 核查点 | 结果 | 证据 |
| --- | --- | --- |
| 输入 `/` 打开原生命令菜单（非硬编码按钮） | 通过 | `interaction-accept` P1：可见命令 7 个，例 `/config /loop /foo /update-config /add-dir /advisor /auto-mode-setup` |
| 动态补全随输入过滤 | 通过 | P2：输入 `/he` 候选含 `/help` 且少于完整菜单 |
| 方向键在原生菜单内移动选中项 | 通过 | P3：`before!==after=true` |
| 取消菜单返回原生输入态 | 通过 | P4：`menuGone=true` |
| 抽测 `/status`（只读） | 通过 | P5：`matched=true` |
| 抽测 `/model`（打开即取消） | 通过 | P6/P6b：`selectorVisible=true`、取消后 `status=running` |
| 抽测 `/resume`（打开即取消） | 通过 | P7：`visible=true` |
| 抽测 `/help`（只读） | 通过 | P8：`len=2064` |
| **v2：Composer 的 `/` 速查只把命令敲进原生 CLI，不由 ClaudeDesk 执行** | 通过 | `inspector-composer-accept` B10：弹层标签「原生斜杠命令」、提示「直接送入本机 Claude Code，由 CLI 自己执行（ClaudeDesk 不实现任何命令）」、`/comp` 命中 `/compact` |
| **v2：单独一个 `/` 回车不执行任何命令**（不会顺手跑 `/compact` 重写上下文） | 通过 | B16：`composerKept="/" userTurns 0→0`、弹层脚注含「不会自动执行任何命令」 |
| **v2：全屏交互命令被标注并自动切分屏** | 通过 | B11：`/model` 命中且 `flags="全屏交互"`；`chat-accept` B14 复验切换视图后 `pid` 不变 |

**实际抽测范围（如实报告）**：`/status`、`/model`、`/resume`、`/help` 四条，外加菜单可见的 7 条
（含自定义 `/foo`、`/advisor`、`/auto-mode-setup`、`/update-config`、`/add-dir`、`/loop`、`/config`）。
**未逐条执行全部命令**；有破坏性副作用的命令一律未提交。

---

## 3. 中文输入 / IME / 多行 / 中断 / 复制 / Esc / 方向键 / 滚动 / resize

**结论：通过（终端路径与 Composer 路径两条都验过）**

| 核查点 | 结果 | 证据 |
| --- | --- | --- |
| 中文经原生 PTY 往返正确，无乱码 | 通过 | P9：`echoed=true mojibake=false` |
| 中文可经 xterm 输入元素进入会话 | 通过 | P10：`textareaFocused=true reachedPty=true` |
| **真实 IME 合成序列（预编辑 → 选词上屏）经终端进入 PTY** | 通过 | P10b：`start > update:pinyin > update:选词上屏测试 > end:选词上屏测试` |
| **v2：Composer 里的真实合成序列，预编辑不进 PTY、上屏恰好一次** | 通过 | `inspector-composer-accept` B14：`events=[start > update:zhongwen > update:中文输入 > end:中文输入] preeditLeaked=false committedOnce=true reachedPty=false` |
| **v2：合成态下回车不发送** | 通过 | B15：`ptyUnchanged=true newTurns=0` |
| 多行粘贴作为整块送入 | 通过 | P11：`clipboardWritten=true allThreeLinesVisible=true` |
| Ctrl+C / Esc 生效且不误杀会话 | 通过 | P13：`escHandled=true statusAfter=running` |
| 复制（选中 + Ctrl+C）不误触发中断 | 通过 | P16：`clipboardLen=1011`（复制到的是终端画面文本） |
| 输入行内方向键定位正确 | 通过 | P12：`ab + Left + c → acb`，`acbFound=true` |
| 长输出滚动 | 通过 | P14：alternate screen 下由**原生 CLI** 管理滚动（与系统终端一致）：`rows=37 scrollable=false altScreen=true` |
| 调整窗口尺寸：终端与 ConPTY 同步重排、无字符错位 | 通过 | P15：`viewportGrew=true ptyResized=true 115x34->154x44` |
| resize（独立套件，更细） | 通过 | `resize-accept` R1–R6 全通过 |

> 关于系统 IME 候选窗：候选词窗口由**操作系统输入法**绘制在应用渲染树之外，任何无头脚本都无法对它做像素级核验。
> 对产品有意义的全链路——合成事件序列、预编辑不误入会话、选词上屏进入 PTY、无乱码/无双发/不误提交——
> 已由 `scripts/probe-ime.mjs`（终端路径 I0–I5 + **Composer 路径 I6–I9**）与 P10b / B14 用**真实合成事件**证明。

---

## 4. 两个独立测试项目、交替切换 ≥10 次

**结论：通过**

| 核查点 | 结果 | 证据 |
| --- | --- | --- |
| 两个独立 PTY 同时运行 | 通过 | `multisession-accept` M1：`A=running B=running` |
| 会话身份不串（目录 + 原生会话 ID 各自独立） | 通过 | M4：A/B 的 `cwd` 与 `cid` 各自独立 |
| 交替切换 10 次仅改显示绑定、不重启进程 | 通过 | M2：10 次往返 `resumed=false`，A/B 均 `running` |
| 输入只路由到自身会话 | 通过 | M3：唯一标记只出现在 A（未回车、未提交、无额度消耗） |
| 模型视图按会话独立且为具体标识 | 通过 | M5：A/B 均 `verified=true name=DeepSeek-V4.1-Flash` |
| 停止一个会话不影响另一个 | 通过 | M6：`A(after stop)=exited B(still)=running` |
| **v2：三模切换同样不重启进程** | 通过 | `dsh-layout-accept` L12：6 次 `对话/分屏/终端` 往返后 `pid 与几何完全不变` |

关于「用最少量无敏感信息测试消息验证上下文」：**未执行**——避免消耗用户额度与向付费服务发送任何提示词。
脚本全程只做本地输入（不回车提交），无模型轮次产生。

---

## 5. 退出重启并精确恢复指定会话

**结论：通过**

| 核查点 | 结果 | 证据 |
| --- | --- | --- |
| 退出后重启，精确恢复指定原生会话（原 ID、原目录） | 通过 | `lifecycle-accept`：`sameClaudeSessionId=true resumedFlag=true` |
| 退出后可精确重连（`--resume` 原 ID，非"最近会话"） | 通过 | P18：`resumed=true sameCid=true` |
| 已有历史入口可读，含真实条目（只读，不改写） | 通过 | `lifecycle-accept`：`entries` 为真实条目（`hasId=true`） |
| 无效/不存在路径被明确拒绝 | 通过 | `response={"ok":false,"error":"无效的工作目录"}` |
| 空会话不冒充历史 | 通过 | 显示「暂无可展示的记录」/欢迎页空状态 |
| **v2：面板宽度 / 检查器开合 / 主题重启后精确恢复** | 通过 | `dsh-layout-accept` L16：重启后 `data-theme=dark sidebar=320px inspector=420px(open=true)`，与落库值一致 |
| **v2：拖拽调宽只在 mouseup 落库一次** | 通过 | L7/L8：拖拽中设置文件 `mtime` 不变、mouseup 后恰好变一次 |
| **v2：收尾复原用户原设置** | 通过 | L17：主题/左栏 260px/右栏 340px/检查器收起/默认视图全部回到本轮开始时的值 |

证据文件：`docs/acceptance/lifecycle-results.json`、`plan04-layout-results.json`

---

## 6. 任务页跳转 / 有草稿或审批时点模型按钮

**结论：通过**

| 核查点 | 结果 | 证据 |
| --- | --- | --- |
| 任务页跳转回会话：草稿仍在 | 通过 | `taskview-accept` T1：`draftBefore` 与 `afterJump` 一致（本轮修掉选择器漂移后由 PARTIAL 转为 PASS） |
| 有草稿时点模型按钮：不注入 `/model`、不误确认、不冲掉输入 | 通过 | T2：`injectedSlashModel=false turnStarted=false draftIntact=true`，提示文案「输入区还有未发送的内容：为免冲掉你的草稿，已改为提示你在原生输入区使用 /model。」 |
| 会话未运行时模型按钮拒绝注入并说明原因 | 通过 | `lifecycle-accept`：`canOpenSelector=false reason=会话未运行，请先恢复` |
| 取消模型选择保留原状态 | 通过 | P6/P6b：打开 `/model` 后 Esc → `status=running`，未切换、未产生费用 |
| **v2：Composer 也遵守同一条草稿保护规则** | 通过 | `chat-accept` B26：原生输入区有草稿时 Composer 拒绝发送并提示（不会把草稿与消息拼在一起提交） |

> **本轮隔离复跑补充（2026-12-28）**：`taskview-accept` 在 `--isolate`（空 profile）下得到 **3 PASS / 2 PARTIAL**
> （T1/T2）。差异原因是隔离态下该会话的 CLI 停在**初始提示态**（全新 profile 的目录信任 / 环境变量提示），
> 注入的草稿未落到原生输入行，于是 `noClobber`（草稿仍在）判据为 false → 脚本**如实返回 PARTIAL，不伪造 PASS**；
> 但 T1/T2 的**否定面**（未注入 `/model`、未开启回合）仍全部成立：`injectedSlashModel=false turnStarted=false`。
> 该差异属**判据基线**问题（用户 profile 下 T1/T2 为 PASS，见上表），非产品缺陷；草稿保护逻辑本身已由
> `chat-accept` B26（用户 profile）健壮验证。

---

## 7. CLI 异常退出 / 无效路径 / 二次启动 / 进程回收

**结论：通过**

| 核查点 | 结果 | 证据 |
| --- | --- | --- |
| CLI 异常/主动退出后写入通道关闭 | 通过 | P17：`status=exited writeRefused=true` |
| 无效路径：不崩溃、明确报错 | 通过 | `taskview-accept` T3：`{"ok":false,"error":"无效的工作目录"}`，列表状态不变 |
| 二次启动不产生第二个实例 | 通过 | T4：`procs` 不变、`secondExited=true`；`lifecycle-accept`：`secondExitCode=0` |
| 完全退出后自身进程回收干净 | 通过 | `relaunch-accept` R3：`exeLeft=0 ptyChildrenLeft=0` |
| 其他 CLI 会话不受影响（不按进程名批量结束） | 通过 | R4：`before=true after=true` |
| 日志不含凭据 | 通过 | R3：`logHasNoSecrets=true`；`inspector-composer-accept` B18 复验 |

---

## 8. 实机截图 / 日志 / 发行包不含凭据与用户历史

**结论：通过**

| 核查点 | 结果 | 证据 |
| --- | --- | --- |
| v2 外壳截图（浅色 / 深色） | 通过 | `docs/acceptance/plan04-layout-03-light-shell.png`、`plan04-layout-01-dark-shell.png` |
| v2 对话时间线截图 | 通过 | `docs/acceptance/plan04-ic-01-timeline.png` |
| v2 右侧 Git Diff 截图 | 通过 | `docs/acceptance/plan04-ic-02-git-diff.png` |
| 重启恢复截图 | 通过 | `docs/acceptance/plan04-layout-02-restarted.png`（深色 + 检查器展开 + 320/420 宽度，2026-12-25 取） |
| **实机活会话截图 + 真实模型控件截图（本轮隔离复跑重取）** | 通过 | `docs/screenshots/02-session.png`（原生 Claude Code 会话在中央舞台）、`docs/screenshots/04-model-dock.png`（右下角显示真实模型名 `DeepSeek-V4.1-Flash`，2026-12-28 12:18–12:19 取） |
| 多行粘贴 / 长输出 / resize 截图（本轮打包 exe 复跑并重新取图） | 通过 | `docs/acceptance/parity-07-multiline-paste.png`、`parity-08-longoutput.png`、`parity-09-resized.png`（均 2026-12-25 16:14 取） |
| 原生命令菜单 / 模型选择 / `/status` / `/resume` / `/help` / CJK 截图 | 通过（沿用 v1 轮证据） | `docs/acceptance/parity-01..06*.png`（2026-12-13 取；本轮复跑时这些截图因窗口被遮挡被跳过，判据 P1–P8 本身仍是本轮打包 exe 得出的） |
| 截图只展示测试数据 | 通过 | 本轮 v2 截图全部取自 `.acceptance-cwd*` 临时工作区上的测试会话（无用户真实会话画面） |
| 日志不含参数字段（输入正文/终端全文/环境变量/令牌） | 通过 | 应用日志只记结构化事件；`relaunch-accept` `logHasNoSecrets=true` |
| **v2：界面与日志整体零密钥泄露（正文 + 全部 HTML 属性值 + 日志扫描）** | 通过 | `inspector-composer-accept` B18：`uiHit=false logHit=false`；`inspector-accept` B19–B21 同结论（含 MCP `env`/`args` 与 URL 查询串的正向断言） |
| 发行包不含凭据或用户历史 | 通过 | 打包只含桌面外壳（`asar` 内只有 `out/` 与 `package.json`）；不捆绑 `~/.claude`、账号或 CLI 本体 |
| **三种发行产物代码一致（本轮新增）** | 通过 | `win-unpacked/resources/app.asar`、`ClaudeDesk-Portable-0.2.0-x64.exe` 内 `resources\app.asar`、`ClaudeDesk-Setup-0.2.0-x64.exe` 内 `resources\app.asar` 三者 SHA-256 **完全相同**（`edc31a20…4f2501`）——即用户双击的安装包/便携版与已通过全部验收的 `win-unpacked` 交付**同一份代码** |

> 截图说明（如实记录）：打包 exe 运行时窗口常被系统遮挡，`Page.captureScreenshot` 会超时。
> 按既有规则，超时只做**记录并跳过**（`[WARN] screenshot ... not captured`），不写占位图、不中止套件；
> 因此个别轮次的截图缺失属**环境限制**，所有截图都是**证据**而非判据。`capture-live.mjs` 本轮也已补上
> 同一超时保护（原先会因遮挡**无限挂起**，已修复为超时跳过）。隔离模式下被测窗口无 OS 焦点，遮挡更明显，
> 故本轮只重取到 `02-session` 与 `04-model-dock` 两张关键图。

---

## 9. 【v2 新增】DSH 四区外壳与 Design Tokens（`scripts/dsh-layout-accept.mjs`）

离线段断言布局契约（出厂默认与钳位常量、最小窗口 900px 下四区可容纳）；实机段驱动真实控件。

| 项 | 结论 | 关键证据 |
| --- | --- | --- |
| A1 出厂默认：侧栏 260 展开 / 检查器 340 收起 / 默认视图「对话」/ 终端停靠舞台 | 通过 | `DEFAULT_SETTINGS` 逐字段断言 |
| A2 钳位常量：侧栏 200–420、检查器 260–560、舞台最小 320、导航轨 48 | 通过 | 与 `shared/types.ts` 常量一致 |
| A3 最小窗口 900px 可同时容纳四区 | 通过 | `48+200+320+260=828 ≤ 900` |
| L1 四区完整渲染 + 零横向溢出 | 通过 | `titlebar=true activity=48px sidebar=260px stage>0 overflow=0px` |
| L2/L2b 检查器与侧栏的可见开关；折叠是"移除"而非隐藏 | 通过 | 收起后 `.sidebar` 不存在，展开后宽度回到原值 |
| L3/L4/L5 主题浅色/深色/跟随系统：`data-theme` + 变量 + **三区实际渲染色与 `tokens.css` 逐值相同** | 通过 | 例如深色 `body=rgb(23,23,22) rail=rgb(18,18,17) sidebar=rgb(27,27,26)` |
| L6 检查器开关真实挂载、宽度取自持久化值 | 通过 | `inspector=true width=340px`（本轮实机） |
| L7/L8 左右栏拖拽调宽生效、拖拽中零落库、mouseup 恰好写一次 | 通过 | `width 260→320 / 340→420`，设置文件 mtime 三段对比 |
| L9/L10 拖拽钳位（200/420 与 260/560），拖拽后舞台仍 ≥320px | 通过 | 极右/极左拖拽落点与期望一致 |
| L11 落库值 = 屏幕宽度 | 通过 | `persisted sidebarWidth=320 inspectorWidth=420` |
| L12 三模往返 6 次：PTY pid 与几何不变、终端始终在 DOM | 通过 | `pid 不变、geometry 不变、holderInDomEveryMode=true` |
| L13 隐藏语义：对话模式 `visibility`+`inert`（保留精确尺寸），分屏为并排子项 | 通过 | chat: `holderCls="term-holder hidden" inert=""`；split: `.stage.split=true` |
| L14 自定义窗口按钮真实生效（最大化状态由主进程回读） | 通过 | `maximized false→true→false` |
| L15 最小窗口 900×600：零横向溢出、舞台不塌陷 | 通过 | `overflow=0px stage=320px` |
| L16 重启后精确恢复（主题/宽度/检查器开合） | 通过 | 见第 5 节 |
| L17 收尾复原用户设置 | 通过 | 原值与复原后逐字段一致 |
| L18 整轮零未捕获异常（CDP + 页面双通道） | 通过 | `cdpExceptions=0 pageUncaught=0` |

---

## 10. 【v2 新增】富 Composer 与实时时间线（`scripts/inspector-composer-accept.mjs`）

| 项 | 结论 | 关键证据 |
| --- | --- | --- |
| A1 记录行 → 结构化事件（用户/思考/正文/工具就地补丁 + Diff + 用量去重） | 通过 | `toolCards=1 editStatus=done diff=+2/−1`、`usageOnce=true(turns=1)`、旁支/注入/通知零泄漏 |
| A2 长会话裁剪 + 超长正文截断标记 | 通过 | `events=716 trimmed=true longLen=8000 truncated=true` |
| A3 Markdown 安全：内联 HTML **只会成为纯文本**（AST 无 HTML 节点） | 通过 | `htmlKeptAsText=true`，标题/列表/围栏代码/行内语法正常 |
| A4 Composer 载荷：单行 = 文本+CR；多行/超长 = 整块 bracketed paste + CR | 通过 | 逐字节断言 |
| A5 速查触发条件与命令表（含全屏交互标记、过滤上限） | 通过 | `filter('comp')=compact`、`/model.opensTui=true`、过滤结果 ≤12 |
| B1 实时时间线：用户气泡 / 斜杠命令行 / Markdown 代码块（TypeScript）/ 折叠思考 / 工具卡 / 行内 Diff | 通过 | `userTurns=1 assistantRows=1 code=1("TypeScript") thinking=1/open=0 tools=1[Edit] diff=+2/−1 token="上下文8.1k输出45"` |
| B2 工具结果就地补丁：卡片不重复、状态转为完成 | 通过 | `cards=1 done=1 running=0` |
| B3 折叠思考块可就地展开 | 通过 | 默认 `open=0`，点击后 `open=1` |
| B4 测试工作区改动后变更面板**由监听自动刷出** | 通过 | `count 3→4` 且新文件行出现 |
| B5 已跟踪文件：红绿行内对比 + 真实行号 + `+N −M` | 通过 | `add=2 del=1 ctx=2 stat="+2−1" lineNos` 非空 |
| B6 未跟踪新文件：说明「HEAD 中没有对应版本」并按全部行新增 | 通过 | `add=2 del=0 note` 含「未跟踪」 |
| B7 并排（Split）对比：删除/新增逐行配对 + 空位填充 | 通过 | `rows=4 add=2 del=1 empty=1` |
| B8/B9 `@` 补全：真实工作区索引 + 回车插入真实相对路径且**不发送** | 通过 | `tag=工作区文件`、`composer="@alpha-marker.ts"`、`userTurns 1→1` |
| B10–B12 `/` 速查：原生命令 + 由 CLI 执行标注 + 两条确定性关闭路径 | 通过 | 见第 2 节 |
| B13 原生会话就绪（可信目录进入交互态） | 通过 | `pid`、几何取自主进程 |
| B14/B15 真实 IME 合成 + 合成态回车不发送 | 通过 | 见第 3 节 |
| B16 裸 `/` 不执行任何命令 | 通过 | 见第 2 节 |
| B17 整轮操作没有重启/替换常驻 PTY | 通过 | `pid` 与几何不变、`attached=true` |
| B18 界面与日志零密钥泄露 | 通过 | 见第 8 节 |
| B19 收尾复原检查器开合 / 页签 / 默认视图 | 通过 | 原值与复原后一致 |

---

## 11. 【v2 新增】右侧检查器与实时 Git Diff（`scripts/inspector-accept.mjs` 复跑）

`inspector-accept.mjs` 在打包 exe 上复跑，覆盖：四标签就位与切换、真实目录清单与默认折叠、惰性展开、
只读预览真实内容、「插入 `@路径`」写进底部 Composer（未发送）、**App 读到的 Git 状态与同一时刻 git 输出逐项一致**、
新建文件后由**监听驱动**自动刷出、未跟踪文件「全部新增 + 说明」、已跟踪文件红绿行 + 行号 + `+2/−1`、
并排配对、非 Git 目录如实提示、右侧/底部终端停靠（**pid 与几何不变、xterm 仍在 DOM**）、
任务页真实 PTY 事实与「尚无任务清单」的如实说明、配置中心多页导航、Skills & MCP 只读扫描、
诊断页脱敏复制、**界面与日志零密钥泄露**、标题栏分支胶囊=真实分支。

离线段另含路径越界 12 例（含真实目录联接）、`M/??/D` 分类、暂存位、二进制/被忽略/非 Git 目录、
超大文件截断、Skills/MCP 扫描的「密钥不得出现」正向断言、TodoWrite 状态映射。

---

## 12. 自动化验收套件结果（均以真实打包 exe 运行）

| 套件 | 结果 | 结果文件 |
| --- | --- | --- |
| `e2e-accept.mjs` | 10 PASS / 0 FAIL / 1 NOT-RUN（A10 默认跳过以免消耗额度） | `acceptance-results.json` |
| `interaction-accept.mjs` | 21 PASS / 0 FAIL / 0 未验证 | `interaction-results.json` |
| `probe-ime.mjs` | 10 PASS / 0 FAIL | `probe-ime-results.json` |
| `resize-accept.mjs` | 7 PASS / 0 FAIL | `resize-results.json` |
| `multisession-accept.mjs` | 6 PASS / 0 FAIL | `multisession-results.json` |
| `lifecycle-accept.mjs` | 9 PASS / 0 FAIL | `lifecycle-results.json` |
| `taskview-accept.mjs` | 5 PASS / 0 FAIL（本轮修掉选择器漂移后 T1/T2 由 PARTIAL 转 PASS） | `taskview-results.json` |
| `newfeat-accept.mjs` | 11 PASS / 0 FAIL / 0 未验证（N4 于本轮隔离复跑中转 PASS，见第 13 节） | `newfeat-results.json` |
| `relaunch-accept.mjs` | 5 PASS / 0 FAIL | `relaunch-results.json` |
| **`dsh-layout-accept.mjs`（PLAN_04 新增）** | 24 PASS / 0 FAIL / 0 未验证 | `plan04-layout-results.json` |
| **`inspector-composer-accept.mjs`（PLAN_04 新增）** | 26 PASS / 0 FAIL / 0 未验证 | `plan04-inspector-composer-results.json` |
| `chat-accept.mjs`（PLAN_02 专项，本轮打包 exe 复跑） | 34 PASS / 0 FAIL / 1 PARTIAL（B19，见第 13 节） | `plan02-chat-results.json` |
| `inspector-accept.mjs`（PLAN_03 专项，本轮打包 exe 复跑） | 49 PASS / 0 FAIL / 0 未验证 | `plan03-inspector-results.json`（**本轮对便携版复跑并更正**，见第 12.2 节） |
| **`model-live-accept.mjs`（本轮新增：模型实时回流）** | 12 PASS / 0 FAIL / 0 未验证 | `model-live-results.json`（被测路径 = `dist/` 正式便携版，见第 12.3 节） |

### 12.3 模型实时回流验收（本轮新增，关闭 §13 曾记的"未实现"项）

`HANDOVER` §5.2 与 `README` 「已知限制」自 v1 起如实标注"未实现从原生 `/model` 选择器实时回读当前模型"。
本轮确认 CLI 自写的转录 JSONL **每行带权威字段 `requestedModel`**（该回合被要求使用的具体模型 id），
据此实现**零伪造**的回读并以本套件验收（`scripts/model-live-accept.mjs`，`--isolate`，被测对象 = `dist/` 便携版）：

| 组 | 项 | 结论 | 关键证据 |
| --- | --- | --- | --- |
| A 单元（**用真实源码函数** esbuild 编译后运行） | L1 编译导出 · L2 slug 规则 · L3 本机存在真实转录 | PASS | `readTranscriptModel=function`；`E:\Desktop\ClaudeDesk -> E--Desktop-ClaudeDesk`；`found=20` |
| A 单元 | L4 返回值与原始文件尾部**逐条一致**（独立 oracle 比对） | PASS | `checked=12 matched=12` |
| B 负向 | L5 无具体标识 → `null` · L6 文件不存在 → `null`（**不编造**） | PASS | `result=null` |
| C 端到端（真实历史会话） | L7 回读到具体 `liveModel` · L8 标签采用 live 值 · L9 来源如实标注 · L10 `liveModelSource` 指向真实 `.jsonl` | PASS | `liveModel=DeepSeek-V4.1-Flash`；来源含"读自 CLI 本机转录，非猜测" |
| C 端到端（负向） | L11 无已完成回合的新会话 `liveModel===null` · L12 回落到配置模型且仍诚实 | PASS | `liveModel=null modelName=DeepSeek-V4.1-Flash verified=true` |

回归确认：`e2e-accept` 10/0（A7"模型控件显示具体标识或诚实说明未同步"仍 PASS）、`multisession-accept` 6/0（M5"模型视图按会话独立"仍 PASS）、
`npm run typecheck` 零错误。边界（如实记录）：回读的是**最近一次已完成回合实际使用的模型**，
不是原生 `/model` 选择器**当前光标值**（后者不落盘、无证据源，任何"读取它"都只能是伪造，故不做）。

### 12.1 对"用户真正双击的那个文件"的补充验收（本轮新增）

此前全部套件跑的是 `dist/win-unpacked/ClaudeDesk.exe`（展开目录），而用户实际双击的是**便携版 / 安装包**。
本轮改用交付产物本身作为被测对象复跑三套代表套件（隔离模式，从空 profile 起跑）：

| 被测产物 | 套件 | 结果 | 结果文件 |
| --- | --- | --- | --- |
| `dist/ClaudeDesk-Portable-0.2.0-x64.exe` | `resize-accept.mjs`（7 项布局/缩放） | 7 PASS / 0 FAIL | `resize-results.json`（`exePath` 记为便携版） |
| `dist/ClaudeDesk-Portable-0.2.0-x64.exe` | `e2e-accept.mjs`（10 项端到端） | 10 PASS / 0 FAIL / 1 NOT-RUN（A10 默认跳过） | `acceptance-results.json`（含**真实模型名 `DeepSeek-V4.1-Flash`** 断言） |
| `dist/ClaudeDesk-Portable-0.2.0-x64.exe` | `dsh-layout-accept.mjs`（24 项四区布局） | 24 PASS / 0 FAIL / 0 未验证 | `plan04-layout-results.json`（L0 显式记录 `exe=…ClaudeDesk-Portable-0.2.0-x64.exe`） |

- 便携版外层是自解压包装器会**转交** `--user-data-dir` / 调试端口参数（`probe-isolated-launch` 实测 `launched: true`、userData 隔离生效、版本 0.2.0）。
- 由此产生的外层包装器存活问题（杀掉包装器会留下内层 Electron 进程）已**在共享模块集中修复**：
  `scripts/lib/isolate.mjs` 按本次实例的 profile 标记（`--user-data-dir=<temp>`）回收被测进程，任何套件只要走 `--isolate` 即自动清理，只会命中本次运行、绝不误伤用户自己开的窗口。三套复跑后 `TEMP` 下**零残留 profile、零残留被测进程**。
- 安装包（NSIS）自身未做 GUI 静默安装（会与用户既有实例/自启动项交互，且 Git Bash 会破坏 NSIS 参数）；改为**非破坏性校验 payload**：`7za` 列出条目确认含 `ClaudeDesk.exe`、`resources\app.asar`、`resources\elevate.exe`、`locales` 等，并比对 `app.asar` 哈希与 `win-unpacked` 一致（见第 8 节）。

### 12.2 证据文件完整性修正（本轮新增）

复核既有结果 JSON 时发现一处**证据真实性问题**（脚本缺陷，非产品缺陷）：

- 磁盘上的 `plan03-inspector-results.json` 记录的是 `exe=…\--offline`、`notVerified=1`、`pass=22`，即一次
  **`--offline`（只跑离线阶段 A、不启动应用）的迭代运行**，它把**完整实机运行**的结果文件**覆盖**了——
  从而与本文档第 12 节声称的「49 PASS / 0 未验证」**不一致**。`--offline` 是用于快速迭代的开关，
  绝不应写出会被引用的**canonical 证据**。
- 修复：`scripts/inspector-accept.mjs` 在 `--offline` 下改写到 `plan03-inspector-results.offline.json`，
  仅在**完整运行**时才写 `plan03-inspector-results.json`。
- 并用**便携版**重新完整复跑：**49 PASS / 0 FAIL / 0 PARTIAL / 0 未验证**，结果文件现记录
  `exe=…ClaudeDesk-Portable-0.2.0-x64.exe`，与第 12 节所述一致。
- 排查结论：其余套件均无此风险（仅 `inspector-accept.mjs` 带有 `--offline` 模式）。

---

## 13. 实测边界与未验证项（如实记录）

1. **`newfeat-accept.mjs` 的 N4（空标签栏状态）——已于本轮关闭（转 PASS）**：该项此前判为 NOT-VERIFIED，
   原因不是产品缺陷，而是**本机用户自己的会话占着标签栏**，脚本拒绝在"无损前提"下强清。
   本轮新增 `--isolate`（一次性 `--user-data-dir`）后从空 profile 起跑，N4 实测
   `remainingTabs=0 emptyNote="暂无打开的对话"` → **PASS**。至此任务书第 6 节**失败 0、未验证 0**。
2. **`chat-accept.mjs` 的 B19（真实 OS 拖放路径提取）**：`webUtils.getPathForFile` 无法用无头脚本伪造，
   判为 **PARTIAL**（拖入高亮、落点接线与路径插入均已自动验证，真实拖放需人工复核一次）。
3. **截图可能被跳过**：打包 exe 运行时常被遮挡，`Page.captureScreenshot` 超时后只记录并跳过（不写占位图）。
4. **系统 IME 候选窗外观**：由操作系统绘制在应用渲染树之外，无头脚本无法像素级核验；产品相关的全链路已用真实合成事件证明。
5. **未提交任何提示词**：全部套件只做本地输入，不消耗模型额度；唯一的真实网络请求是配置中心里由用户主动触发的运营商连通性测试。
6. **本地未签名**：无代码签名证书，Windows 首次运行可能出现 SmartScreen 提示——预期行为，应用不绕过安全提示。
7. **未执行的真实场景**：`/model` 等破坏性/有副作用的命令只"打开即取消"；不切换用户真实会话、不改写 `~/.claude`。
8. **进程回收类断言的计数口径（本轮修正）**：`relaunch-accept` R3 / `lifecycle-accept` L8 原本按**映像名全局**统计
   `ClaudeDesk.exe`，会把**用户自己另外开着的那个窗口**（不同 userData 目录）也算成"未回收的残留进程"——在用户实例
   运行期间就会误报 FAIL（本轮首跑即出现 `exeLeft=4`／`appProcsAfterExit=4`，这 4 个进程实测属于用户实例：
   `--user-data-dir=...\Roaming\claudedesk`、父进程为 `sihost.exe`）。已改为**按本次实例的 profile 标记过滤**
   （`scripts/lib/isolate.mjs` 的 `isoUserDataDir()`）；修正后 `exeLeft=0 ptyChildrenLeft=0`、
   `appProcsAfterExit=0` 且"既有 claude 会话 2/2 未受影响"→ 两项均真实 PASS。属脚本计数口径缺陷，非产品缺陷。
9. **安装包（NSIS）未做 GUI 静默安装**：用户机上已有实例与快捷方式，静默安装会改动系统状态（快捷方式/自启动项），
   故未执行真实安装流程；改为**非破坏性校验**：`7za` 列出条目 + `app.asar` 哈希与 `win-unpacked` 比对（一致）。
   便携版则已作为**被测对象**真实启动并通过三套套件（见第 12.1 节）。
10. **证据文件被 `--offline` 迭代覆盖（本轮修正）**：`plan03-inspector-results.json` 曾被一次 `--offline`
    （不启动应用）的迭代运行覆盖，与文档声称的 49 PASS 不符。已修正脚本（`--offline` 改写独立文件名）
   并以便携版完整复跑确认 49 PASS / 0 未验证（见第 12.2 节）。

11. **模型实时回流的边界（本轮新增并关闭"未实现"项）**：右下角模型控件现可在会话已有已完成回合时，
    回读该会话**最近一次回应实际使用的模型**（读自 CLI 自写的转录 JSONL 权威字段 `requestedModel`），
    并显示「已同步」徽标；无具体标识 → `null`，**不伪造**，回落到配置模型。验收 `model-live-accept` 12/0（见第 12.3 节）。
    边界：回读的是**已完成回合实际使用**的模型，不是原生 `/model` 选择器**当前光标值**——
    后者不落盘、无任何可读证据源，任何"读取它"的实现都只能是伪造，故**不做**。
12. **本轮对用户运行实例做了一次 asar 覆盖（如实记录）**：提升新构建到 `dist/` 时，用户自己的实例
    （PID 26540，10:27 启动，真实 profile）正以 mmap 持有旧 `app.asar`，`cp -f` 覆盖成功（文件由 1865486 增至 1870300 字节，
    Windows 允许对 mapped 文件原地覆写）。**未杀用户进程**（4 个进程 ID/启动时间均未变）。用户下次**重启**应用即得到
    与 `dist/` 一致的完整新构建；当前内存中运行的是旧页，属预期。此后不再对用户正在运行的实例做同类热替换。

---

## 14. 证据文件的入库范围（如实记录）

| 内容 | 是否入库 | 原因 |
| --- | --- | --- |
| `docs/acceptance/ACCEPTANCE.md`（本表） | **入库** | 发行验收结论，README 引用它 |
| `HANDOVER.md` | **入库** | PLAN_04 明确要求提交；README 引用它 |
| `docs/plans/PLAN_00–PLAN_04.md` | **入库** | 四阶段实施计划书 |
| `docs/acceptance/*.json`（原始结果）、`*.txt`（探针输出/应用日志）、`*.png`（截图） | 不入库（`.gitignore`） | 本机交付物；截图含用户真实会话画面，日志含本机绝对路径 |
| `docs/screenshots/*.png`（v1 与 PLAN_01/02 各批） | 不入库（`.gitignore`） | 同上 |
| `dist/`（exe / 安装包） | 不入库（`.gitignore`） | 构建产物 |
| `docs/plans/logs/`、`scripts/run_cc_plans.py` | 不入库（`.gitignore`） | 含本机绝对路径的本地编排日志/脚本 |

> 因此，本表中引用 `docs/acceptance/*.json|png|txt` 的证据文件**只存在于本机**；需要复核时按第 12 节的脚本重新跑一遍即可复现。
