# Task 18：桌面首页、团队、资源与待办（隔离开发交付报告）

## 结论

**`DONE_WITH_CONCERNS`**（在用户第 7 段改定的隔离范围内全部完成并验证通过；流程入口因任务 4 与任务 17 暂缓保持明确未接入且双端不可执行；真实新机与已配机、真实桌面窗口点击、真实 CLI/Orca 联调及分发均未验收，详见「实际通过与待验范围」）。

## 提交

- 区间：`fe05779..29b36b9`（完整 SHA：`fe0577998867526065bab202a3c8dba657c909fb..29b36b94c59a64d5dac8e87faf61a4bc60e702f8`，分支 `feature/v1.0`）
- 本地中文提交（2 笔，工作区干净、`git diff --check` 零告警）：
  1. `0c1d2f9` — `feat: 接通桌面首页、团队、资源与待办隔离工作台`（16 文件，+5058/−98）
  2. `29b36b9` — `fix: 消除桌面工作台状态读取器在严格类型检查下的告警`（1 文件，+1/−1）
- 涉及文件清单（全部限定在本任务范围内，未修改计划、规格、账本、用户搁置点、排除块、宿主配置、依赖版本或旧 CLI）：
  - 新建（7）：`desktop/ui/onboarding.js`、`desktop/ui/team.js`、`desktop/ui/flow.js`、`desktop/ui/board.js`、`desktop/ui/resources.js`、`desktop/ui/commands.js`、`tests/workbench/desktop.test.ts`
  - 修改（9）：`desktop/ui/app.js`、`desktop/ui/app.css`、`desktop/ui/index.html`、`desktop/main.go`、`desktop/bridge.go`、`desktop/bridge_test.go`、`desktop/runtime.lock.json`、`src/workbench/ipc.ts`、`src/workbench/service.ts`

## 开局门禁与运行环境

- P.1：`gates-env.sh env` 核验工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`、主仓 `/Users/ma/cache/AI/Baton`、分支 `feature/v1.0`、`serena=ACTIVE`、`graphify=ACTIVE`。
- P.3：
  - `graphify query --help` 退出 0。
  - Serena `initial_instructions` 明确返回 `<active-project>`: `The project with name 'v1.0' at /Users/ma/cache/AI/Baton/.worktrees/v1.0 is activated. Active language servers: typescript, markdown, go.`（session `9ec3fc67`）；精确语义探针 `find_symbol(relative_path="src/workbench/contracts.ts", name_path_pattern="/parseFrame", include_info=true, max_matches=1)` 返回定义（L41–L48），并在业务前通过 `get_symbols_overview` 实证 Go（`desktop/bridge.go`、`desktop/main.go`）、JS（`desktop/ui/app.js`）及 TS（`src/workbench/service.ts`、`ipc.ts`）语义健康。
  - `evidence-hook.py probe` 返回 `manual reason=unknown_host`，本代理逐次使用 `evidence-append.py tool` 写入 `super-dev-phase2-task18-dev-worker.jsonl`（同时宿主自动钩子留有同会话镜像 `super-dev-phase2-task18-hook-conv-4d76f272.jsonl`）。
- P.5：`gates-env.sh declare 2 --serena ok --graphify ok --evidence 'manual(hook_absent)' --iron-law excerpt` 成功。
- 运行时核对（进程内 `export PATH="/usr/local/bin:$PATH"`，禁网、离线）：Node `v26.5.0` `arm64`、pnpm `10.23.0`、Go `go1.27.1`（`GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly`）。未提前执行整套 `pnpm test`。

## 测试运行摘要与日志路径

日志目录：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/`

| 阶段 / 项目 | 命令 | 结果 | 日志路径 |
|---|---|---|---|
| RED（真实行为红灯） | `test-run.py ... --label task18-red -- pnpm exec vitest run tests/workbench/desktop.test.ts` | `FAIL focused tests=7 failures=7 errors=0 skipped=0 exit=1` | `20261213T130101Z-task18-red.log` |
| ITER 1（首次联调） | `test-run.py ... --label task18-iter -- pnpm exec vitest run tests/workbench/desktop.test.ts` | `FAIL focused tests=7 failures=4`（定位测试轻 DOM 后代选择器与异步 socket 等待） | `20261213T131214Z-task18-iter.log` |
| ITER 2（契约对齐） | `test-run.py ... --label task18-iter -- pnpm exec vitest run tests/workbench/desktop.test.ts` | `FAIL focused tests=7 failures=2`（真实 Task 15 捕获测试桩 `SessionHost` 缺 `capabilitiesFor` 方法） | `20261213T131315Z-task18-iter.log` |
| GREEN（最终干净提交 `29b36b9`） | `test-run.py ... --label task18-green -- pnpm exec vitest run tests/workbench/desktop.test.ts` | `PASS focused tests=7 failures=0 errors=0 skipped=0 exit=0 dirty=false` | `20261213T132508Z-task18-green.log` |
| 原壳与隔离打包（干净提交 `29b36b9`） | `test-run.py ... --label task18-clean-shell -- pnpm exec vitest run tests/workbench/shell.test.ts` | `PASS focused tests=3 failures=0 errors=0 skipped=0 exit=0 dirty=false`（含 `packageLocal` 四文件锁核验、打包布局 Go 测试、原壳单次 `health`） | `20261213T132514Z-task18-clean-shell.log` |
| 关联回归 8 组（干净提交 `29b36b9`） | `test-run.py ... --label task18-clean-regression -- pnpm exec vitest run tests/workbench/{contracts,ipc,board,config,project,magpie,no-orca,orca}.test.ts` | `PASS focused tests=190 failures=0 errors=0 skipped=0 exit=0 dirty=false` | `20261213T132525Z-task18-clean-regression.log` |
| Go 无缓存具名全量（干净提交 `29b36b9`） | `MACOSX_DEPLOYMENT_TARGET=13.5 ... go -C desktop test -count=1 -v ./...` | `PASS`（`TestDetached` 4/4、`TestWindowBoundary` 5/5、`TestActionScope` 4/4，共 13/13 子测试 PASS，零链接警告） | `20261213T132500Z-task18-final-gotest-nocache.log` |
| Go 原样命令（干净提交 `29b36b9`） | `go -C desktop test ./...` | `ok baton.local/desktop 1.754s`（同 Task 3 已知 19 条 SDK 27.2/11.0 链接提示，退出 0） | `20261213T132500Z-task18-final-gotest-literal.log` |
| TypeScript 构建（干净提交 `29b36b9`） | `pnpm build` | exit 0 | `20261213T132500Z-task18-final-build.log` |
| 严格 JS/TS 联合检查（干净提交 `29b36b9`） | `pnpm exec tsc --noEmit --allowJs --checkJs --strict ... desktop/ui/*.js tests/workbench/desktop.test.ts` + `node --check` | exit 0（0 error 0 warning） | `20261213T132500Z-task18-final-typecheck.log` |

> 说明：最终提交 `29b36b9` 上直接执行了 200 项 Vitest 用例（7 + 3 + 190）及 13 项 Go 子测试，互不重复累加冒充全套 `pnpm test`；所有临时测试目录均已自动移入 `~/.Trash/`。

## RED → GREEN 对照

1. **`20261213T130101Z-task18-red.log`（7/7 真实行为断言红灯，0 模块缺失/语法错误）**：
   - Go 子进程运行 `TestWindowBoundary`（5/5 原有保持 PASS）与 `TestActionScope`（3/3 子测试全部按预期失败：白名单动作被 `bridge-rejected`、跨项目响应测试未放行受控请求、6 个新静态模块返回 404）。
   - 无 GUI 交互测试 6 项全部在真实行为断言处红灯：首屏未渲染 `[data-step="1"]`、未渲染 `project.check` 按钮、团队页未呈现「实际模型：未确认」、流程页未呈现「未接入」、切工作区后 `dataset.projectId` 为 `undefined`、`app.css` 缺少 `:focus-visible`。
2. **迭代发现与修复**：
   - `20261213T131214Z-task18-iter.log`（4 败 3 过）：暴露测试轻 DOM 需支持后代选择器与真实 Unix socket 异步 I/O 确定性等待（改用 `vi.waitFor`），以及 Task 16 `probeProject` 二次 `validate()` 要求合成仓库 `headTime` 恒定（实证 Task 16 漂移保护生效）。
   - `20261213T131315Z-task18-iter.log`（2 败 5 过）：暴露真实 Task 15 `previewConfig` 通过 Task 10 `capabilitiesFor` 严格核验 `SessionHost.capabilitiesFor()` 方法与规范 `executable`，将缺少该方法的旧测试桩判定为 `unsupported` 并阻止保存；按真实契约补齐隔离 `SessionHost` 后全部转绿。
   - 补强 `desktop/bridge.go` 与 `src/workbench/service.ts` 对 `run`、`board` 响应字段的跨项目校验，并为 `TestActionScope` 增加第 4 个子测试（Go Bridge 直连真实编译后的独立 Node 服务）。
   - 清理全部 13 个 Go/TS/JS 文件至 Serena `get_diagnostics_for_file(min_severity=2)` 全 `{}` 且 `tsc --strict --allowJs --checkJs` 零错误。
3. **`20261213T132508Z-task18-green.log`（干净提交 `29b36b9`，7/7 全绿，`dirty=false`）**。

## Expected 对照（原简报 + 限定简报）

| 检查项 | 实际结果 | 证据 / 说明 |
|---|---|---|
| 首页引导、前进/返回、焦点与键盘、首屏突出下一步 | ✅ 隔离通过 | `desktop/ui/onboarding.js#renderSetup`、`app.js#mount`；3 步可往返、方向键切换主导航并移动焦点、无对话/日志/自由输入；`desktop.test.ts` 用例 2 |
| 离线预览可用、真实连接 ≠ 配置就绪、演练与真实隔离 | ✅ 隔离通过 | 服务未连接时仍可预览引导/指引/流程说明并阻止写入；连接成功但未配置标 `data-configured="false"`；演练模式独立命名空间 + 斜纹警示条，零调用真实服务 |
| 项目环境检查、可选项不锁全局、图谱准备确认（Task 16 契约） | ✅ 隔离通过 | 真实消费 `probeProject`/`approveGraph`/`prepareGraph`/`planInstall`；`serena` 未核验与可选 `pi` 缺失不锁死其他页；勾选确认建图进入 `queryable`，过期指纹返 `stale-preview` |
| 团队双入口预览、归属差异、逐项确认、模板版本固定（Task 15 契约） | ✅ 隔离通过 | 真实消费 `previewConfig`/`approveTeam`/`saveTeam`；独立「配置包导入」「本机整理」入口，显示 `baton`/`magpie`/`host` 与「实际模型：未确认」，缺模型阻止保存，已在途运行 `0.9.0` 不变，重放指纹被拒 |
| 资源中心归属、Serena 排除、Magpie 断连保护（Task 13 契约） | ✅ 隔离通过 | 真实消费 `readInventory`/`requestApproval`/`applyResource`；Serena 单列独立排除；确认分发升级为 `verified`；Magpie 断连示「未连接」非空库且不清空模板 |
| 流程入口明确未接入且 UI/Go/Node 全链路不可执行 | ✅ 隔离通过 | `desktop/ui/flow.js#renderFlow` 标明任务 4/17 暂缓、无虚拟流程或 StageView、无作者资产、按钮全禁用；`commands.js` 拦截返 `workflow-not-connected`，Go `Bridge.Call` 与 `ipc.ts` 拒绝 `flow.*`/`stage.*` |
| 隔离独立评审、双击防重、切换工作区防错序与跨项目越权 | ✅ 隔离通过 | `board.js` 隔离发起受控评审并显式标注非真实派发；在途锁+禁用按钮防双击（服务端实测仅 1 次）；`viewToken` 丢弃旧项目慢响应；Go/Node/UI 三端校验跨项目返 `project-mismatch` |
| 待办看板状态分层、等人精确跳转、找不到会话、RF3 零正文（Task 14 契约） | ✅ 隔离通过 | 真实消费 `readBoard` 的 `BoardRow[]`；非颜色 SVG+中文标签；有效条目按完整 `Ref+ownerEpoch+jumpRef` 定位；消失会话返 `session-not-found` 并示项目绑定不猜最近窗口；夹带私密标记被拒且 DOM 零泄露 |
| 视觉设计、非颜色状态、CSP、缩放与无障碍（`frontend-design` + `ui-ux-pro-max`） | ✅ 隔离通过 | 零 `innerHTML`、零 emoji（纯矢量 SVG 形状）、双主题高对比度、3px `:focus-visible`、`prefers-reduced-motion`、流式 `rem` 缩放、零外部字体/网络 URL、`index.html` 最严 CSP 未放宽 |
| Go 边界、显式白名单嵌入、服务四文件编译锁与原壳打包 | ✅ 隔离通过 | `main.go` 显式列出 9 个静态文件（零通配）；`service.ts` 零跨目录静态导入；`shell.test.ts` 3/3 与 `packageLocal` 实证四文件锁、`runtime.lock.json` 与 `TestDetached`/`TestWindowBoundary` 全过 |
| **待验范围（明确未验收）** | 🟠 未验收 | ① 任务 4 作者发行资产与任务 17 真实流程编排未接入；② 全新未配机与已配实机未验；③ 真实 macOS GUI 窗口可见性、缩放渲染与人工点击未验；④ 真实 Claude/Codex/Pi/agy/Orca 会话启动与原生原位跳转未验；⑤ 签名、公证与分发未验 |

## 最小兼容调整与 Ruling

- **Task 18: Ruling:** `desktop/main.go` 需将新增 6 个 UI 模块（`onboarding.js`、`team.js`、`flow.js`、`board.js`、`resources.js`、`commands.js`）纳入内嵌与白名单，且 `desktop/ui/index.html` 需由单行 `<p id="app">` 改为语义挂载容器 `<div id="app">` — 决定在 `main.go` 的 `//go:embed` 与 `windowAssets` 逐条显式增列 6 个文件（禁用通配符），并在 `index.html` 保留完全不变的最严 CSP 与初始 `data-state="connecting"` 可读状态；经 `TestWindowBoundary`「内嵌资源与固定清单一致」与 `TestActionScope` 实证非清单路径仍全部 404 — 若误判，通配放行会扩大 WebView 资源暴露面，而漏列会导致打包窗口加载模块 404。
- **Task 18: Ruling:** 原 Task 3 将 `desktop/bridge.go`、`desktop/runtime.lock.json` 与 `desktop/bridge_test.go:634` 的协议动作锁定为仅 `["health"]`，同时 `bridge_test.go:491` 明确断言 Bridge 拒绝 `subscribe` — 决定扩展 8 个严格白名单桌面动作（`workbench.state`、`project.check`、`project.prepare-graph`、`team.preview`、`team.apply`、`resource.apply`、`review.start`、`board.focus`，总计 9 个，不含 `subscribe` 也不含任何 `flow.*`/`stage.*`），同步更新 `runtime.lock.json#protocol.actions` 与 `bridge_test.go:634` 常量引用，将 `maxReplyBytes` 提至 65536 字节（保持 `maxRequestBytes=4096`），并在 Go `parseWindowRequest`/`exchange` 增加严格参数重编码、跨项目响应拦截和安全原因码白名单；原有 `TestDetached` 与 `TestWindowBoundary` 全部行为断言原样保留有效 — 若误判，任何新增动作若放宽键名或原因码校验，可能让窗口借 Bridge 探测路径或透传服务错误原文。
- **Task 18: Ruling:** `scripts/workbench/package.mjs` 与 `tests/workbench/shell.test.ts` 锁定 `src/workbench/service.ts` 独立编译产物恰好为 `contracts.js`、`ipc.js`、`service.js`、`storage.js` 四文件与 `zod` 3.25.76 — 决定沿用 Task 8（账本 200 行）与 Task 14（账本 250 行）已确立的接口注入模式，在 `ServeWorkbenchOptions` 增加可选 `desktop?: DesktopActionHandlers`，并在 `ipc.ts`/`service.ts` 内用 `zod` `z.strictObject` 完成入参、投影与安全原因码校验，不增加任何跨目录静态导入；默认独立运行 `service.js` 时 `workbench.state` 返回未就绪的最小安全投影，其余写/外部动作一律返回 `action-unavailable`；经 `shell.test.ts` 完整本地打包测试实证四文件锁零漂移 — 若误判，未来真正接入全量桌面运行时（完整装配 Task 13–16/17/19 真实适配器进独立服务包）时，需同步更新打包入口与 `runtime.lock.json` 服务文件锁，不能假定当前独立测试包已内置全部真实适配器。
- **Task 18: Ruling:** `tests/workbench/shell.test.ts:136–159` 向 `mount(root, bridge)` 传入极简 `{ textContent, dataset }` 对象并断言首次挂载严格只发送 1 次 `health` 请求 — 决定让 `mount` 识别纯对象桩与完整 DOM 容器两种形态，且在两种形态下初始挂载均严格仅发 1 次 `health` 请求，完整工作台的状态拉取由用户切页、切换项目或显式点击受控按钮按需触发；离线或未连接时仍保持首页引导与只读说明可交互 — 若误判，若真实窗口期望打开瞬间自动拉取项目快照，后续需在不破坏首次健康握手与错误隔离的前提下由明确的已选项目状态驱动。
- **Task 18: Ruling:** 用户在第 7 段改定范围「隔离做 18、19」，暂缓任务 4 与任务 17，且禁止读取已搁置的 `src/tui/workspace.ts` — 决定仅按隔离范围交付首页、团队、资源、待办看板及受控隔离评审，流程页明确标注未接入且双端禁止执行；所有测试均在隔离临时目录、合成项目与受控服务替身下运行（未触碰真实账户、日志、宿主配置或真实 CLI/Orca） — 若误判，隔离通过绝不能代替真实新机、真实窗口交互、真实 CLI/Orca 会话及作者流程验收，任务 4/17 获准补齐后须重新联调与实机验收。

## Phase 3 兼容边界 / 兼容用例 / final-suite

不适用（本次为 Phase 2 Task 18，未提前执行整套 `pnpm test`）。

## 📊 证据摘要

- 实际命中行（去重）：`G1`、`G2`、`G6`、`S1`、`S2`、`S4`（`S5` 由段协调者独做，本代理未执行）。
- 主手记日志（manual 模式实时追加）：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-dev-worker.jsonl` — **99 行**。
- 同会话宿主自动钩子镜像（仅供参考，未重复叠加计数）：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-hook-conv-4d76f272.jsonl` — 133 行。

## ✅ 铁律合规性声明

以下行号均对应 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-dev-worker.jsonl`（共 99 行）：

- `P.3 门禁 (NA)` → 1（`graphify query --help`）、2（Serena `initial_instructions` 明确激活工作区与 ts/md/go 语言服务）、3（`find_symbol /parseFrame` 语义健康探针）
- `G1` → 9（`affected serveWorkbench --depth 2`）、11（`affected packageLocal --depth 2`）、25（`affected mount --depth 2`）、26（`affected boardSnapshot --depth 2`）、96（提交后 `affected dispatchAction --depth 2`）、97（提交后 `affected serveWorkbench --depth 2`）、98（提交后 `affected mount --depth 2`）
- `G2` → 10（`explain Bridge`）、27（`explain createDispatcher`）、99（提交后 `explain Bridge`）
- `G6` → 95（提交后本地代码增量更新 `graphify update .`，不走 LLM）
- `S1` → 4–8（Go/JS/TS 概览自验）、12–21（Task 13–16 与 contracts 概览）、28–36（锚点 `App`、coordinator、bridge/ipc/service/bridge_test 定义）、45–49（Task 9/10 `capabilitiesFor`/`SessionHost`/`NativeSession` 定义）、53–58（新增 6 个 UI JS 模块概览）、67–79 & 81（全部 13 个 Go/TS/JS 文件提交前 `get_diagnostics_for_file(min_severity=2)` 全 `{}`）、82–90（提交后新增/变更关键符号 `find_symbol` 核验）
- `S2` → 22–24（修改前 `serveWorkbench`、`Call`、`mount` 引用查询）、91–94（提交后 `dispatchAction`、`verifyResponseScope`、`buildDesktopActionMap`、`mount` 引用核验）
- `S4` → 37–44、50–52、59–66、80（对已有符号文件 `desktop/bridge_test.go`、`desktop/main.go`、`desktop/bridge.go`、`src/workbench/ipc.ts`、`src/workbench/service.ts`、`desktop/ui/app.js` 及新增模块修改全部经 Serena `insert_after_symbol` / `replace_symbol_body` / `replace_content` 完成）
- 未使用 Grep、`rg` 或文本搜索冒充符号、引用或影响面结论；未读取或触碰搁置的 `src/tui/workspace.ts`。

## ⛔ 硬停标记

无硬停。
