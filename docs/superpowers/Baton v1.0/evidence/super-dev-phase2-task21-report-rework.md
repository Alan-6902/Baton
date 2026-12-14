# Task 21 D3 返工报告（仅隔离演练）

## 结论

- **结论**：`DONE_WITH_CONCERNS`
- **摘要**：针对第 8 段 D2 复核（`evidence/test-runs/20261213T191909Z-task21-seg8-owner-guards.log` L2–23）检出的全部 3 组阻断问题与 7 项诊断失败，已完成严格先红后绿修复并在干净提交工作树（`dirty=false`）上通过全部聚焦、前序 Task 20、8 组关联回归、壳离线打包、原生无缓存 Go 全量（5 顶层 / 28 子测试）、离线构建与严格 TS/JS 类型检查。因本机仍无获准独立管理核心与旧管理方真实停写证明，本次交付仍严格限定在合成夹具与隔离演练范围，绝不替代真实交接或旧管理方退役（详见「未验真实范围」）。

## 提交与改动边界

- **工作区与分支**：`/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`，工作树干净，未 `git push`，未合并主干）
- **本次 D3 返工提交区间**：`fbc12b7..2f38ec6`（HEAD：`2f38ec6277bfe77cc20eb78b27e5ca77229a8e6b`）
- **Task 21 总提交区间**：`9adaddf..2f38ec6`（总计严格限定在原 16 文件，受保护文件改动 0）
- **本次返工修改文件（11 个，全部位于原 16 文件内）**：
  - `src/workbench/serena/takeover.ts`
  - `src/workbench/serena/resume.ts`
  - `src/workbench/serena/cli.ts`
  - `src/workbench/service.ts`
  - `desktop/confirm.go`
  - `desktop/bridge.go`
  - `desktop/confirm_test.go`
  - `desktop/ui/commands.js`
  - `desktop/ui/takeover.js`
  - `docs/workbench/serena-handoff.md`
  - `tests/workbench/takeover.test.ts`
- **受保护与禁止改动核验（0 改动）**：`resources/workbench/serena/runtime.lock.json`（仍为 `guidance-only`）、`scripts/workbench/package.mjs`、`desktop/bridge_test.go`、`src/cli.ts`、`src/core/paths.ts`、`src/workbench/contracts.ts`、原首交报告 `super-dev-phase2-task21-report.md` 及原证据记录均原样保留。

## 首交红灯与本跳返工红灯如实区分

1. **首交红灯（`20261213T190255Z-task21-red.log`）说明**：首交红灯共 7 项失败中，第 6 项因交付文档 `docs/workbench/serena-handoff.md` 尚未创建导致 `ENOENT`，第 7 项因 Go 侧新增子测试 `TestTakeoverBridgeConfirm` 尚未存在导致断言失败，**并非 7 个独立业务行为断言失败**，特此如实更正说明。
2. **本跳返工真实业务红灯（`20261213T192313Z-task21-rework-red.log`）**：在未修改任何生产代码之前，先将 D2 诊断的 7 项失败及 Go Bridge 非标准步骤/必选项校验写成独立可判别业务断言（`desktop/confirm_test.go` 新增 1 个 D3 子测试，`tests/workbench/takeover.test.ts` 新增 3 组 D3 业务测试），运行 `task21-rework-red` 得到 `FAIL focused tests=10 failures=4 errors=0 skipped=0 exit=1`：原有 6 项保持 PASS，新增 3 组 TS D3 业务测试 + Go D3 子测试全部在真实业务断言精确失败（0 编译错误、0 文件缺失 `ENOENT`）。

## D2 三组阻断问题逐项红绿与修复对照

### 1. 受控来源、身份与批准有效期

| 场景 / D2 诊断项 | 红灯实证（`task21-rework-red`） | 修复实现 | 绿灯实证（`task21-rework-green`） |
|---|---|---|---|
| 桌面 A 的 `inspectFacts` 返回同根项目 B（D2 日志 L3） | 返回 `confirmable=true` 且错标为项目 A | `takeover.ts#createTakeoverDesktopHandlers` 增加 `factsMatchBinding` 与 `ownerMatchesBinding`，严格核验 `projectId`、`rootBindingId` 与同根 `projectServiceLabels` 归属 | `D3返工组1`（1a）确认返 `{ ok: false, code: 'project-mismatch' }` |
| 预览后 `inspectOwner` 撤回停写证明（D2 日志 L2） | 桌面与 CLI 复用旧快照仍返回 `drill-validated` | `createTakeoverDesktopHandlers#confirmTakeover` 在确认前实时重拉 `inspectFacts`/`inspectOwner` 并核验 `evaluateTakeoverBlockReasons` 与指纹；`cli.ts` `takeover` 与桌面均向 `applyTakeover` 注入 `inspectCurrent` 每步复核 | `D3返工组1`（1b、1h）确认桌面拒为 `stale-preview`、CLI 退出码 3 且报 `missing-stop-write-proof` |
| `takeover-rollback --root` 指向错项目仍返回 0（D2 日志 L4） | CLI 回退未校验 `--root` 与实时项目事实 | `cli.ts` `takeover-rollback` 强制要求规范绝对路径 `--root`，在确认回调前先校验 `receipt.project.rootBindingId` 与实时 `inspectFacts()`，错配立即退出码 3 且不调用确认回调 | `D3返工组1`（1c）确认返回非 0 且 `rbConfirmCalled === false` |
| 阻断/失败的新预览淘汰旧批准、篡改 plan/receipt 防护 | 阻断新预览不淘汰旧未消费 `planId`/Bridge 记录；篡改字段未被校验 | `planTakeover` 与 `createTakeoverDesktopHandlers` 无论通过或阻断均先淘汰同作用域旧未消费 ID；新增 `isPlanUnmodified`/`isReceiptUnmodified` 拒 `forged-plan`/`forged-receipt`；Go `ConfirmGate` 新增 `EvictBridgePreviews` 并在 `Bridge.Call` 所有预览后调用 | `D3返工组1`（1d、1g）与 Go `TestTakeoverBridgeConfirm/D3返工` 全部通过 |
| 三端校验非标准 `steps` 与任意伪造 `requiredChecks` | `service.ts`、`bridge.go`、`commands.js` 仅查非空唯一集合 | 三端同步落地动作专属标准 `steps`、`rollbackOrder` 与精确 `requiredChecks` 白名单集合校验（`apply-takeover` 4/5 项、`rollback-takeover` 3 项、`plan-takeover`/`resume-desired` 仅只读零勾选项） | `D3返工组1`（1e）与 Go `TestTakeoverBridgeConfirm/D3返工` 全拦截 |
| demo 不得用布尔开关自证通过 | `takeover.js` 接受 `takeoverProofReady: true` | `desktop/ui/takeover.js` 删除 `takeoverProofReady`/`takeoverDualResume`/`takeoverRollbackReady` 开关，改为结构化 `takeoverFacts`/`resumeInput`/`takeoverRollbackReceipt` 逐项核验 | `D3返工组1`（1f）确认布尔开关拒为 `missing-stop-write-proof`，既有 UI 正例改用结构化 `takeoverFacts` 通过 |

### 2. 内存真实逐步模拟与逆序补偿

| 场景 / D2 诊断项 | 红灯实证（`task21-rework-red`） | 修复实现 | 绿灯实证（`task21-rework-green`） |
|---|---|---|---|
| `applyTakeover` 第 4 次 `inspectCurrent` 抛错（D2 日志 L11） | Promise 直接 reject，无暂停结果与可恢复候选 | `applyTakeover` 与 `rollbackTakeover` 用 `try/catch` 捕获探针异常，安全返回 `paused-for-rollback` / `probe-interrupted` 并保留可恢复快照与实际进度逆序步骤 | `D3返工组2`（2a）确认安全 resolve、不变量保持且可经 `rollbackTakeover` 按实际进度还原 `cliOwner='proxy-rs'` |
| 已切 `baton` 后观测 `proxy-rs` 反扑（D2 日志 L5） | 原枚举白名单放行并报告回退成功 | `rollbackTakeover` 严格比对 `live.activeOwner === simState.activeOwner` 与 `ownerEpoch`，已切 `baton` 或冻结旧写后观测到 `proxy-rs` 直接拒为 `legacy-reassert-risk` | `D3返工组2`（2b）确认 `ok === false` 且阻断回退 |
| 逐步模拟与逆序还原、首步撤权失败不虚报、断点续跑合入合法停用 | 原 `restore-previous-login-resume`/`restore-previous-cli` 仅注释+break，`singleOwnerInvariantHeld` 为常量，后续停用仅附 `summary` 未改 `preservedState` | 维护真实内存 `SimulatedOwnershipState` 与两阶段归零切换，所有不变量由 `computeOwnershipMetrics` 动态计算；首步 `revoke-baton-owner` 失败保留 `restoredOwner='baton'`、`newOwnerRevoked=false` 且不虚报已撤权；`applyPostHandoffChangesToState` 将结构化合法停用真正合入 `preservedState` 与 `projectServiceLabels` 并在中断续跑中持续保留 | `D3返工组2`（2c）验证首步失败、中段中断续跑、`preservedState.desiredStates[projA] === 'stopped'` 及 `stepTrace`/`rollbackStepTrace` 真实前后态演进 |
| 跨项目并发争用全局唯一 CLI / 恢复项 | 原单项目锁允许 A/B 跨项目并发交接 | 升级为全局互斥锁 `globalHandoffLockHolder`，覆盖全部 `applyTakeover` 与 `rollbackTakeover` | `D3返工组2`（2d）确认跨项目 B 被拒为 `concurrent-takeover` |
| 文档与模型真实能力对齐 | 文档未明确区分内存受控状态机与实机行为 | 更新 `docs/workbench/serena-handoff.md`，准确描述纯内存状态机逐步模拟、全局互斥、中断续跑与多源交叉核验，清晰标注未执行实机范围 | 既有文档断言与人工核对一致 |

### 3. RF4 多源登录恢复核验与只读 `resume-preview`

| 场景 / D2 诊断项 | 红灯实证（`task21-rework-red`） | 修复实现 | 绿灯实证（`task21-rework-green`） |
|---|---|---|---|
| 受信 `owner` 与 `preservedState` 已 `stopped` 但 `projects` 过期 `running`（D2 日志 L6） | 误返回 1 个拟唤醒项目 | `resume.ts#classifyProject` 执行 `projects` × `owner.projectServiceLabels` × `owner.preservedState` 三源交叉核验，三源任一 `stopped` 最高优先判 `skipped-stopped`；任一字段错配、旧 CLI 仍在（`legacy-cli-still-active`）、重复身份/端口一律不唤醒、不注销不清理 | `D3返工组3`（3a、3b、3e）与第 5 用例一致前态正例 + `proj-res-run/39301` 不一致拒绝对照全绿 |
| `resume-preview` 误消费登录幂等记录导致同会话 `resume` 返 3（D2 日志 L7） | `[0, 3]` | `resumeDesired` 新增 `ResumeDesiredOptions { previewOnly?: boolean }`，`previewOnly: true` 纯只读不写 `seenLoginSessionSet`；`cli.ts` `resume-preview` 传入 `{ previewOnly: true }` | `D3返工组3`（3c）确认 `[previewCode, firstRunCode, secondRunCode] === [0, 0, 3]` |
| 桌面 `resume-desired` 误用旧方 `planTakeover` 条件 | 缺输入报 `missing-stop-write-proof` 而非登录恢复语义 | `createTakeoverDesktopHandlers` 对 `resume-desired` 独立走 3 步 `RESUME_PREVIEW_STEP_ORDER` 并复用 `resumeDesired(input, { previewOnly: true })`；缺 `inspectResume` 如实报 `no-trusted-source`；`desktop/ui/takeover.js` 同步 3 步独立核验 | `D3返工组3`（3d、3f）证实 CLI `resume-preview`、桌面 `resume-desired`、demo `resume-desired` 三端同前态结论一致且均不消费幂等 |

## 测试运行与干净树终验记录

> 说明：严格遵守离线环境与「不将直接 Go 包装 `exit=4`（无计数）记作通过」约束；所有 Go 校验均以 Vitest 无缓存真实子进程断言 + 原生 `go -C desktop test -count=1 -v ./...` 具名全量日志双重留证；未提前执行整仓 `pnpm test`。

| 标签 / 检查项 | 命令摘要 | 结果与计数 | 工作树 | 原始日志路径 |
|---|---|---|---|---|
| `task21-rework-red` | `pnpm exec vitest run tests/workbench/takeover.test.ts` | `FAIL tests=10 failures=4 exit=1`（3 组 TS D3 + Go D3 子测试真实业务红灯） | `dirty=true` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T192313Z-task21-rework-red.log` |
| `task21-rework-iter` | `pnpm exec vitest run tests/workbench/takeover.test.ts` | `FAIL tests=10 failures=2 exit=1`（定位测试 fixture 字段名） | `dirty=true` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T193258Z-task21-rework-iter.log` |
| `task21-rework-iter2` | `pnpm exec vitest run tests/workbench/takeover.test.ts` | `PASS tests=10 failures=0 exit=0` | `dirty=true` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T193338Z-task21-rework-iter2.log` |
| `task21-rework-green` | `pnpm exec vitest run tests/workbench/takeover.test.ts` | `PASS tests=10 failures=0 errors=0 skipped=0 exit=0 (4.4s)` | `dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T193539Z-task21-rework-green.log` |
| `task21-rework-task20` | `pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `PASS tests=20 failures=0 errors=0 skipped=0 exit=0 (4.3s)` | `dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T193544Z-task21-rework-task20.log` |
| `task21-rework-regression` | `pnpm exec vitest run tests/workbench/{serena-inventory,project,desktop,ipc,contracts,config,magpie,board}.test.ts` | `PASS tests=159 failures=0 errors=0 skipped=0 exit=0 (6.3s)` | `dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T193548Z-task21-rework-regression.log` |
| `task21-rework-shell` | `pnpm exec vitest run tests/workbench/shell.test.ts` | `PASS tests=3 failures=0 errors=0 skipped=0 exit=0 (12.0s)`（开发与离线包双轮 Go 实测 + 四文件锁） | `dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T193555Z-task21-rework-shell.log` |
| 原生构建/严格类型/无缓存 Go 全量/gofmt/diff | `pnpm build`、`tsc --noEmit --strict`、JS `--allowJs --checkJs --strict`、`node --check`、`gofmt -l`、`git diff --check 9adaddf..HEAD`、`go -C desktop test -count=1 -v ./...` | `exit=0`；Go 顶层 `5/5`、子测试 `28/28`（含 `TestTakeoverBridgeConfirm/D3返工`）0 FAIL；受保护文件改动 0；`git status --short` 空 | `dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T193610Z-task21-rework-static-go.log` |

## Ruling

- **Task 21: Ruling: 桌面 `resume-desired` 通过按需动态导入 `./resume.js` 复用 `resumeDesired(input, { previewOnly: true })` 与独立 3 步预览协议**
  - **决定**：`createTakeoverDesktopHandlers` 处理 `resume-desired` 时不走 `planTakeover`，改以 `RESUME_PREVIEW_STEP_ORDER`（3 步）调用 `resumeDesired(input, { previewOnly: true })`，并在 `service.ts`/`desktop/bridge.go`/`desktop/ui/commands.js`/`desktop/ui/takeover.js` 四层同步对齐动作专属步骤与必选核对集。
  - **依据**：`resume.ts` 顶层导入了 `takeover.ts` 的 `ownerFactsSchema`，按需动态导入彻底消除 ESM 循环依赖 TDZ；同时消除 D2 检出的「桌面 `resume-desired` 误借旧方交接前置条件」矛盾。
  - **错判代价**：若仅在 UI 硬编码步骤或在 `takeover.ts` 复制一套恢复校验，会导致 CLI 与桌面策略分叉；采用同一 `resumeDesired` 单一事实源可保证三端同前态结论一致。
- **Task 21: Ruling: 废除 `desktop/ui/takeover.js` 布尔自证开关并要求 Go Bridge 对阻断/失败新预览立即淘汰旧未消费 ID**
  - **决定**：删除 `takeoverProofReady`/`takeoverDualResume`/`takeoverRollbackReady` 开关，demo 改按结构化 `takeoverFacts`/`resumeInput`/`takeoverRollbackReceipt` 逐项核验；Go `ConfirmGate` 新增 `EvictBridgePreviews` 并在 `Bridge.Call` 每次预览响应后立即调用。
  - **依据**：D2 核查明确要求 demo 不可用开关自证通过，且失败或被阻断的新预览不得复活旧批准。
  - **错判代价**：若放任任何测试开关残留在交付模块或 Bridge 仅在 `confirmable:true` 时覆盖记录，都会在局部绕过逐项确认与状态新鲜度门禁。
- **Task 21: Ruling: `applyTakeover` / `rollbackTakeover` 使用全局单锁 `globalHandoffLockHolder` 并保留结构化后续合法改动合并模型**
  - **决定**：将单项目并发锁升级为全局唯一 CLI/登录恢复项互斥锁，并在内存中真实演进 `SimulatedOwnershipState` 与 `mergedPostChanges` 断点续跑状态。
  - **依据**：CLI 与 macOS 登录恢复项属于本机全局唯一资源，跨项目并发交接必然制造双写或竞争条件；后续合法停用等更改若只记在摘要文本里会在回退后被过期 `running` 覆写。
  - **错判代价**：该互斥锁与状态机均仅存在于当前隔离进程内存，不能替代跨进程真实文件锁或 launchd 原子交接。

## 未验真实范围（不可代替真实交接与退役）

1. 未迁入或安装任何独立 Serena 管理核心与 Python/Serena 运行时，`resources/workbench/serena/runtime.lock.json` 仍保持 `guidance-only`。
2. 未接触、启停、重启、注销本机任何真实 Serena HTTP/launchd 服务、真实 CLI 入口或 macOS 登录恢复项。
3. 未读写 `~/.local/share/serena-native/registry.json`、`exemptions.json`、任何真实项目目录、宿主配置或用户凭据。
4. 未访问、修改或验证 Proxy RS 仓库，未产出旧管理方真实停写审计证明，未拆出 `isSerenaSender`，未执行旧管理方退役。
5. 未执行真实重登、旧版真实重启/升级防覆写、真实桌面 GUI 窗口交互、应用签名公证或新机实机发行验收。
6. 未执行 Task 4、17、20、22 或后续任务，未执行 S5 / `task-done` / `finish` / `release`。

## 四件套 4.5 返回自检清单

### 📊 证据摘要

- **证据 JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task21-dev-worker.jsonl`
- **总行数**：`151` 行（首交 L1–L93 完整保留；本跳 D3 返工追加 L94–L151 共 58 行）
- **本跳实际命中铁律行（去重）**：`NA`（P.1/P.3/P.5）、`G1`、`G2`、`G6`、`S1`、`S2`、`S4`（未命中/未执行 `S5`）

### ✅ 铁律合规性声明

- `NA`（P.1/P.3/P.5 开头自检探针，含 `/parseFrame` 独立 Source URI 验证）→ L94–L96（首交 L1–L3）
- `G1`（graphify `affected` 返工前与提交后影响面核查）→ L97–L98、L145–L146（首交 L4–L7、L79–L80）
- `G2`（graphify `explain` 返工前与提交后节点结构核查）→ L99、L147（首交 L8–L9、L81）
- `G6`（提交 `2f38ec6` 后 `graphify update .` 增量更新）→ L144（首交 L78）
- `S1`（Serena `get_diagnostics_for_file` 全量 10 文件 `{}` 复核与提交后 `find_symbol` 定位）→ L141、L143、L148、L151（首交 L10–L19、L57–L72、L76–L77、L82–L88）
- `S2`（Serena `find_referencing_symbols` 提交后复核 `resumeDesired` 与 `EvictBridgePreviews` 调用方）→ L149–L150（首交 L20–L21、L89–L93）
- `S4`（Serena `replace_content` / `replace_symbol_body` 全部返工符号与测试编辑）→ L100–L140、L142（首交 L22–L56、L73–L75）

### ⛔ 硬停标记

- 无（所有开头自检、工具门禁、文件范围、测试红绿与干净提交要求均已满足，未触发硬停）。
