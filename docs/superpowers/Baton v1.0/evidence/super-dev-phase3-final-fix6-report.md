# Phase 3 终审追加修复 F6 报告：Serena 管理界面并发竞态与测试稳定性

- **结论**：`DONE`
- **任务标识**：`task_29dc485b72af` / `ctx_da0e042f239c`（角色 `dev-worker`）
- **分支与工作区**：`feature/v1.0` @ `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（工作树干净，`dirty=false`）
- **提交**：`c8e7ded..c7a20be`
  - `a922830`：`fix: 修复桌面状态刷新冲掉在途同项目预览及过期预览未重绘卡死按钮的竞态`（仅 `desktop/ui/app.js`，+31/-6）
  - `c7a20be`：`test: 修复 Serena 与桌面界面测试单 waiter 并发覆写并将固定盲等改为条件等待`（`tests/workbench/serena-manager.test.ts`、`tests/workbench/takeover.test.ts`、`tests/workbench/private-setup.test.ts`，+705/-101）

---

## 一、开局门禁与状态声明

```text
📋 [Phase 3] 证据工具状态声明
- MAIN_REPO_ROOT = /Users/ma/cache/AI/Baton
- WORKSPACE      = /Users/ma/cache/AI/Baton/.worktrees/v1.0
- CURRENT_BRANCH = feature/v1.0
- serena   = ACTIVE
- graphify = ACTIVE
- evidence = manual(hook_absent)
- iron-law：命中行摘录 ✅
- 活体探测：serena ✅ / graphify ✅
本 Phase 将按 super-init/iron-law-graphify.md + super-init/iron-law-serena.md 执行。
```

- Serena `initial_instructions` 实测绑定：`/Users/ma/cache/AI/Baton/.worktrees/v1.0`（`session=c4b2785e`，语言服务 `typescript, markdown, go`），与 canonical 工作区根精确一致。
- 受限语义健康探针：`find_symbol(relative_path="src/workbench/contracts.ts", name_path_pattern="/parseFrame", include_info=true, max_matches=1)` 成功返回 `function parseFrame(raw: unknown): StatusFrame`（行 41–48）。
- 本会话 `evidence-hook.py probe` 返回 `manual reason=unknown_host`，所有 Serena / graphify 工具事实均经 `evidence-append.py tool` 逐条写入集中证据 JSONL。

---

## 二、根因调查（同时存在类别 (b) 产品真实竞态与类别 (a) 测试等待/桥接缺陷）

结合 `20261214T082304Z-final-suite.log` 与 `20261214T083609Z-final-suite-recheck.log` 的失败现场，排查出**三层叠加根因**（排除任务 26 视图挂载干扰：`mount()` 仅发 `health`，`refreshSyncState()` 仅在切入 `knowledge`/`sync`/`devices` 时触发，未向 Serena 视图引入额外请求）：

1. **根因 1（类别 b · 产品界面真实竞态，`desktop/ui/app.js`）**：
   - **子缺陷 B1（过期预览丢弃后未重绘，按钮永久卡死）**：`previewSerena`（原 L1012）与 `previewTakeover`（原 L1140）在 `state.serenaPreviewToken !== previewToken` / `state.takeoverPreviewToken !== previewToken` 时直接 `return`，未像 `previewTeam`（L737–740）那样调用 `renderApp()`。尽管 `dispatchAction` 的 `finally` 已清除 `state.inflight` 锁，但界面永远停留在「正在生成预览…」且按钮维持 `disabled=true`。
   - **子缺陷 B2（更早发起的同项目 `workbench.state` 冲掉在途期间新发起的同项目预览）**：`setView('serena')` 同步渲染出可点击预览按钮，同时后台发起 `ensureSyncedForCurrentProject() -> refreshState()`。若后台 `workbench.state` 较慢，用户在此期间点击「登记预览」将 `serenaPreviewToken` 递增为 `1`；随后更早发出的 `workbench.state` 返回并无条件执行 `state.serenaPreview = null; state.serenaPreviewToken += 1;`（变成 `2`）且输出横幅「已同步当前受控项目的最新状态投影。」。紧接着 `serena.preview` 返回，因 `2 !== 1` 命中 B1 直接 `return` 且不重绘——**在真实 Go Bridge（`b.mu.Lock()` 串行）下同样 100% 复现**，与 `20261214T083609Z-final-suite-recheck.log` 第 732 行完整 DOM 文本（`已同步当前受控项目的最新状态投影。…当前状态：unverified 正在生成预览…`）逐字吻合。
2. **根因 2（类别 a · 测试替身并发覆写，`createSocketBridge`）**：
   - `tests/workbench/serena-manager.test.ts`（原 L295–335）与 `tests/workbench/takeover.test.ts`（原 L324–364）的 `createSocketBridge` 复用单条 Unix socket，既未像真实 `desktop/bridge.go`（`b.mu.Lock()`）串行化，又仅保留单个 `let waiter` 变量而非队列。一旦高负载下 `workbench.state` 尚未返回就发起 `serena.preview`（或如慢回包用例挂起 Alpha 请求期间发起 Beta 的 `workbench.state`），第二个 `call()` 直接覆写第一个 `call()` 的 `waiter`，导致前者永久挂死、后者串收错误 `requestId`。
3. **根因 3（类别 a · 固定 60ms 盲等窗口，`flushUi`）**：
   - `tests/workbench/serena-manager.test.ts`（原 L291–293）的 `flushUi()` 固定等待 `6 × 10ms = 60ms`。每次点击 Serena 预览需经过真实 Unix socket IPC + `SerenaManager.#evaluateState` 多次磁盘 `readFile`/`realpath`/`lstat`；整套 45 个测试并发运行（含多个 `go test`、`tsc`、打包子进程）时极易超过 60ms，直接解释 `20261214T082304Z-final-suite.log` 第 1404 行（2b 循环、`refreshState` 早已完成后）`[data-serena-confirmable="..."]` 仍为 `null` 的失败。

---

## 三、修复方案与举一反三范围

### 3.1 产品代码最小修复（`desktop/ui/app.js`，提交 `a922830`）
- `mount/refreshState`：发起 `workbench.state` 前记录 `teamTokenAtStart`、`serenaTokenAtStart`、`takeoverTokenAtStart`；成功返回时仅对早于本次刷新的旧预览与勾选（token 未递增者）清空失效，保留同项目在刷新在途期间新发起的预览与确认；失败分支仍全部清空并递增三类 previewToken，切项目（`selectProject`）与手动刷新已有旧预览的安全语义完全不变。
- `mount/handlers/previewSerena` 与 `mount/handlers/previewTakeover`：对齐 `previewTeam`（L736–740），拆分 `stillCurrent` 与 `previewToken` 检查，同项目内 token 过期丢弃旧回包前调用 `renderApp()` 解除按钮「正在生成预览…」禁用态。

### 3.2 测试修复与举一反三清单（提交 `c7a20be`）

| 文件 | 同类问题排查结果 | 处置与风险说明 |
|---|---|---|
| `tests/workbench/serena-manager.test.ts` | 固定 60ms `flushUi()`（22 处）+ 单 `waiter` `createSocketBridge`（7 处） | **已修复**：`createSocketBridge` 改为与 `desktop.test.ts`/`private-setup.test.ts` 同口径的每请求独立连接（含异常关闭拒收与 `close()` 全量清理）；全部 `flushUi()` 替换为带 5000ms 上限与视图/同步态/文本片段诊断的 `waitForUi()`；慢回包切换 Beta 用例改为事件驱动等待（挂起就位 → Beta 同步完成 → 放行并等待 Alpha 回包送达前端 → 断言未污染）；新增 5 条 F6 回归与兼容用例。保留全部原断言。 |
| `tests/workbench/takeover.test.ts` | 同根因：复制了相同 60ms `flushUi()`（6 处）与单 `waiter` `createSocketBridge`（3 处）；L1286 复用重绘前按钮引用 | **已一并修复**：同步升级 `createSocketBridge` 为独立并发连接，6 处 `flushUi()` 改为 `waitForUi()`，L1286 改为重查活 DOM 按钮，保留全部原断言。 |
| `tests/workbench/private-setup.test.ts` | 同根因：固定 60ms `flushUi()`（9 处，其中 L1065/L1072 需完成两次串行真实 socket 往返）；`createSocketBridge` 本已为每请求独立连接 | **已一并修复**：9 处 `flushUi()` 改为 `waitForUi()`，消除高负载下双往返超过 60ms 的不稳定风险，保留全部原断言。 |
| `tests/workbench/desktop.test.ts` | 全部正例异步等待均已使用 `vi.waitFor()`，`stack.bridge` 本已每请求独立连接；共 11 处 `flushMicrotasks` | **未改动，列出位置与风险**：8 处（L1065/1070/1098/1104/1108/1117/1282/1542）为同步 DOM 操作或零请求校验，无风险；3 处（L1355、L1519、L1743）位于放行慢响应后的负面断言，用 `flushMicrotasks(20)` 冲刷真实 Unix socket 回包，高负载下存在极低概率在回包送达前就执行负面断言（假阴性风险，不引起误失败），留待后续如需收紧负面断言证明力时改用回包完成信号。 |
| `tests/workbench/shell.test.ts` | 无 `flushUi` / `createSocketBridge` 同类写法 | 无同类问题。 |

---

## 四、RED → GREEN 对照与测试运行摘要

### 4.1 RED → GREEN 对照表

| 用例 | RED 阶段（`final-fix6-red`） | 仅修 `app.js` 后（`iter-1`） | 再修 `createSocketBridge` 后（`iter-2`） | 改条件等待 `waitForUi` 后（`final-fix6-green`） |
|---|---|---|---|---|
| **RED①**（产品竞态：慢 `workbench.state` 在途期间点击 `previewSerena`） | FAIL（500ms 超时，预览被冲掉且按钮卡死在「正在生成预览…」） | **PASS**（64ms，测试代码零修改） | PASS（30ms） | PASS |
| **RED②**（产品竞态：慢 `register` + 快 `exempt-add`，丢弃旧预览后解除禁用） | FAIL（500ms 超时，`register` 按钮永久卡在 `disabled=true`） | **PASS**（42ms，测试代码零修改） | PASS（37ms） | PASS |
| **RED③**（桥接并发：`createSocketBridge` 双请求并发不覆写 `waiter`） | FAIL（1500ms 挂死超时） | FAIL（1533ms） | **PASS**（21ms，测试代码零修改） | PASS |
| **RED④**（固定盲等：120ms 可控延迟下点击预览与逐项确认 + 超时诊断校验） | FAIL（`expected null not to be null`） | FAIL（`expected null not to be null`） | FAIL（`expected null not to be null`） | **PASS** |
| **兼容边界**（已有预览与勾选后手动刷新 `workbench.state` 仍必须清空） | **PASS**（36ms，修复前后均通过） | PASS（53ms） | PASS（37ms） | **PASS** |

### 4.2 全部测试与构建日志清单

1. **聚焦 RED**：`PASS/FAIL` = `FAIL focused tests=25 failures=4 errors=0 skipped=20 exit=1 3.9s dirty=true`
   - 日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T090004Z-final-fix6-red.log`
2. **迭代验证 1（仅修 `desktop/ui/app.js`）**：`FAIL focused tests=25 failures=2 errors=0 skipped=20 exit=1 2.9s dirty=true`（RED①② 直接转绿）
   - 日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T090142Z-final-fix6-iter.log`
3. **迭代验证 2（再修 `createSocketBridge`）**：`FAIL focused tests=25 failures=1 errors=0 skipped=20 exit=1 1.9s dirty=true`（RED③ 直接转绿）
   - 日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T090320Z-final-fix6-iter.log`
4. **聚焦 GREEN（`serena-manager.test.ts` 全文件）**：`PASS focused tests=25 failures=0 errors=0 skipped=0 exit=0 5.1s dirty=true`
   - 日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T090631Z-final-fix6-green.log`
5. **兼容回归（4 个桌面界面测试文件全量）**：`PASS focused tests=72 failures=0 errors=0 skipped=0 exit=0 8.2s dirty=true`
   - 命令：`pnpm exec vitest run tests/workbench/serena-manager.test.ts tests/workbench/takeover.test.ts tests/workbench/desktop.test.ts tests/workbench/private-setup.test.ts`
   - 日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T090846Z-final-fix6-compat.log`
6. **干净提交 `c7a20be` 离线构建与离线 Go 测试**：
   - `pnpm build`：exit 0，日志 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T091154Z-final-fix6-build.log`
   - `go -C desktop test -count=1 -v ./...`（全离线环境变量，嵌入更新后的 `desktop/ui/app.js`）：exit 0，`43 PASS / 0 FAIL / 0 SKIP`，日志 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T091154Z-final-fix6-go.log`
7. **干净提交 `c7a20be` 连续 3 次整套回归（对齐 `Baseline scope: pnpm test` + `--baseline baseline`）**：
   - 第 1 次：`PASS full tests=535 failures=0 errors=0 skipped=0 exit=0 19.4s dirty=false baseline=baseline known=0 new=0`
     - 日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T091200Z-final-suite-stability-1.log`
   - 第 2 次：`PASS full tests=535 failures=0 errors=0 skipped=0 exit=0 17.1s dirty=false baseline=baseline known=0 new=0`
     - 日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T091220Z-final-suite-stability-2.log`
   - 第 3 次：`PASS full tests=535 failures=0 errors=0 skipped=0 exit=0 17.1s dirty=false baseline=baseline known=0 new=0`
     - 日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T091237Z-final-suite-stability-3.log`
8. **Serena 静态诊断**：修改的 4 个文件 `get_diagnostics_for_file` 均为 0 Error / 0 Warning（`serena-manager.test.ts` 仅保留既有第 15 行未使用 type import 提示，未触碰无关代码）。

---

## 五、Expected 与 Phase 3 兼容边界逐条对照

| 检查项 | 状态 | 实证说明 |
|---|---|---|
| 先判清属于 (a) 还是 (b) | ✅ | 证实为 (b) 产品真实竞态 + (a) 桥接单 `waiter` 与固定 60ms 盲等三层叠加 |
| 可控延迟复现 RED → GREEN | ✅ | RED①②③ 均测试零修改由修复转绿，RED④ 120ms 延迟复现盲等失败并在条件等待下转绿 |
| 举一反三检查同类界面测试 | ✅ | 同根因的 `takeover.test.ts` 与 `private-setup.test.ts` 已同步修复；`desktop.test.ts` 与 `shell.test.ts` 已逐项核查并记录位置与风险 |
| 不删除/放宽断言，不加 skip/todo/retry/repeats | ✅ | 全部既有断言逐字保留，零跳过、零重试配置、未改 Vitest 全局并发配置 |
| 不改变任务 20、21 产品语义 | ✅ | 白名单仅受权 UI、逐项确认、同事实对照、真实管理默认禁用与手动刷新清空旧预览全部保持原语义并经兼容用例覆盖 |
| 离线构建与连续 3 次整套全绿 | ✅ | `c7a20be` 干净树上 `pnpm build`、`go test`（43/43）与 3 次 `pnpm test`（535/535 × 3）均 0 失败，之后未再提交 |
| 范围与禁止边界 | ✅ | 未碰任务 4/17、未改 `.go`/配置/账本/plan/spec、未联网/安装/写系统、未读 `src/tui/workspace.ts`、未动 `.git/info/exclude` 临时排除块 |

---

## 六、Ruling

`Final: Ruling: F6 修复同时落地产品竞态补丁（desktop/ui/app.js）与测试并发/条件等待加固（serena-manager.test.ts、takeover.test.ts、private-setup.test.ts），不修改 Vitest 全局并发配置 — 依据 20261214T083609Z 失败现场 DOM（“已同步当前受控项目的最新状态投影。…正在生成预览…”）与源码追踪证实：refreshState() 在后台 workbench.state 返回时无条件递增 serenaPreviewToken 冲掉在途同项目预览，且 previewSerena/previewTakeover 丢弃过期预览前漏调 renderApp() 导致按钮永久卡死；同时测试侧 createSocketBridge 单 waiter 在并发时覆写挂死、flushUi 固定 60ms 不足以覆盖高负载下真实 socket+磁盘 I/O。改为在 refreshState 启动时快照三类 previewToken（仅清空早于本次刷新的陈旧预览与勾选，失败分支仍全清），并在过期预览返回前调用 renderApp()；测试桥接改为每请求独立 socket，固定盲等改为带 5000ms 上限与状态诊断的 waitForUi — 若判断有误，refreshState 期间同项目预览可能在快照略旧时保留显示，但 Serena 预览本身实时核验磁盘/进程事实并校验指纹，且已有旧预览后手动刷新仍会全清，兼容边界用例与 3 次 535/535 整套回归已验证零退化；desktop.test.ts 中 3 处慢回包负面断言仍使用 flushMicrotasks(20)，留记为低风险非误失败项。`

---

## 七、四件套 4.5 自检清单

- **📊 证据摘要**：
  - 实际命中行（去重）：`G1`、`G2`、`S1`、`S2`、`S4`（另含 P.3 门禁探测 `NA`）
  - JSONL 绝对路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-final-fix6-dev-worker.jsonl`
  - 总行数：`56` 行（全部 `exit=0`）
- **✅ 铁律合规性声明**：
  - `NA`（P.3 门禁探测）→ L1, L2, L3
  - `G2`（节点邻域 / 架构概览）→ L4, L5
  - `G1`（影响面评估与改后回图校验）→ L6, L41, L56
  - `S1`（符号定位与改后静态诊断）→ L7–L34, L43–L46, L52–L55
  - `S2`（直接引用查询）→ L35–L40, L42
  - `S4`（符号体编辑 `replace_symbol_body`）→ L47–L51
- **⛔ 硬停标记**：无（全部门禁、工具证据、TDD 红绿、兼容边界与 3 次整套稳定性验收均已满足）。
