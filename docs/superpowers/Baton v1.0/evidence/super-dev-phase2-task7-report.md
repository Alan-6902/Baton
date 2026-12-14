# super-dev Phase 2 · Task 7 交付报告

- **任务**：Task 7 — 在回执丢失、取消和重启后安全恢复
- **派发身份**：`task_3eca6ab6df8e` / `ctx_4a016cd2ca67`（终端 `term_5d0f9e04-baea-4d07-b788-bf256a075b9a`）
- **工作区与分支**：`/Users/ma/cache/AI/Baton/.worktrees/v1.0`（`feature/v1.0`）
- **结论**：`DONE`

## 提交与变更范围

- **提交范围**：`77db94e..27142b8`（完整 HEAD：`27142b859fc841f933eb9122bc34f624e4ac4b54`，保留任务 5、6 全部提交历史）
- **提交主题**：`feat: 在回执丢失、取消和重启后安全恢复`
- **工作区状态**：干净（`git status --short` 为空，`git diff --check` 退出 0）
- **变更文件（6 个）**：
  - `src/workbench/schedule/types.ts`（Modify）：定义首次消费的 `DECISION_KINDS`、`DECISION_REASON_CODES`、`OBSERVATION_EVIDENCE_KINDS`、`ExecutionInstance`、`Observation`、`Decision`、`ReconcileResult`、`CancelRequest`、`RetryRequest`；在 `SCHEDULE_ERROR_CODES` 补充受限固定错误码（`invalid-observation`、`permission-denied`、`instance-mismatch`、`process-epoch-mismatch`、`retry-not-allowed`）；在 `Claim`、`PersistedAttempt`、`RunTaskView` 新增向后兼容的可选恢复字段（`attemptState`、`lastSeq`、`executionInstanceId`、`processEpoch`、`retriedFromAttemptId`、`retiredInstances`）。
  - `src/workbench/schedule/run-store.ts`（Modify，最小兼容扩展）：在 `persistedAttemptSchema` 增加可选 `executionInstanceId`、`processEpoch`、`retriedFromAttemptId`；在 `validateSnapshotObject` 强化两项不变量（`executionInstanceId` 与 `processEpoch` 必须成对出现；`retriedFromAttemptId` 不得自指、必须指向同任务已终结为 `failed`/`cancelled` 的历史尝试且无环），不放宽任务 6 任何快照校验。
  - `src/workbench/schedule/reports.ts`（Create）：实现 `acceptResult(claim: Claim, frame: StatusFrame): Decision`，强制经任务 1 `parseFrame` 校验并输出受限四类决策（`accept` / `ignore` / `verify` / `reject`）；`unknown` 状态一律返 `verify` 且不推进可信序号、不释放写占用。
  - `src/workbench/schedule/recovery.ts`（Create）：实现 `parseObservation(raw: unknown): Observation` 与 `reconcile(claim: Claim, observation: Observation): Decision`，严格核验项目/运行/任务/尝试、来源/执行方、角色、阶段、运行代次 `ownerEpoch`、执行实例 `instanceId`、进程代次 `processEpoch`（严格区别于快照代次 `generation` 与运行代次）以及已退役旧进程和单调序号；无证据或缺乏 `stop-proven` 停止证明只转 `verify`（`unknown`、保锁、不推序号）。
  - `src/workbench/schedule/scheduler.ts`（Modify）：重构 `Scheduler.settle` 统一消费 `acceptResult`；新增 `getCurrentClaim`、`reconcile`、`cancel`、`retry` 完整调度路径，全部在 `RunStore.transact` 单一持锁边界内原子执行，无假执行器或测试专用钩子。
  - `tests/workbench/recovery.test.ts`（Create）：新增 `lostReceipt` 套件（5 项综合用例），以真实读写隔离临时目录的 `RunStore` 与测试内隔离合成派发夹具实证 RF1 四个崩溃窗口、决策矩阵、显式取消停止证明、显式重试边界、双审迟到汇合、损坏快照不覆盖与无消息/报告正文持久化。

## 测试运行与独立构建摘要

全部命令仅在进程内前置 `PATH="/usr/local/bin:$PATH"`，实测 `pnpm exec node -v` 为 `v26.5.0`，`pnpm -v` 为 `10.23.0`。所有聚焦测试均经 `test-run.py run --scope focused` 记录（未豁免基线，未运行全套 `pnpm test`）；以下均为本轮基线之后、干净提交 `27142b8`（及本轮 RED/迭代）的真实记录，不含旧计划同编号记录。

| 阶段 / 标签 | UTC 时间 | 命令 | 结果 | `dirty` | 原始日志路径 |
|---|---|---|---|---|---|
| `task7-red` | `2026-12-12T15:46:53Z` | `pnpm exec vitest run tests/workbench/recovery.test.ts` | `FAIL`（5/5 纯业务断言失败，0 error） | `true` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T154653Z-task7-red.log` |
| `task7-green`（初次） | `2026-12-12T15:50:08Z` | `pnpm exec vitest run tests/workbench/recovery.test.ts` | `PASS`（5/5） | `true` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T155008Z-task7-green.log` |
| `task7-iter`（自审加固后） | `2026-12-12T15:51:27Z` | `pnpm exec vitest run tests/workbench/recovery.test.ts` | `PASS`（5/5） | `true` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T155127Z-task7-iter.log` |
| `task7-green`（最终干净树） | `2026-12-12T15:52:47Z` | `pnpm exec vitest run tests/workbench/recovery.test.ts` | `PASS`（5/5，exit=0，1.2s） | `false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T155247Z-task7-green.log` |
| `task7-scheduler-regression` | `2026-12-12T15:52:48Z` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `PASS`（11/11，exit=0，1.4s） | `false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T155248Z-task7-scheduler-regression.log` |
| `task7-graph-regression` | `2026-12-12T15:52:49Z` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `PASS`（18/18，exit=0，0.7s） | `false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T155249Z-task7-graph-regression.log` |
| `task7-contracts-regression` | `2026-12-12T15:52:50Z` | `pnpm exec vitest run tests/workbench/contracts.test.ts` | `PASS`（37/37，exit=0，0.7s） | `false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T155250Z-task7-contracts-regression.log` |
| 独立构建 `pnpm build` | `2026-12-12T15:52:51Z` | `pnpm build`（`tsc -p tsconfig.json`） | `EXIT_CODE=0`（0 错误 0 警告） | `false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T155251Z-task7-verify-build.log` |

- **构建账本说明**：`pnpm build` 不产出测试数量，未计入 `test-run` 账本，已按约定单独记录真实命令、HEAD、Node/pnpm 版本、输出与退出码 `0`。

## RED → GREEN 对照

`20261212T154653Z-task7-red.log` 中 5/5 失败全部为明确可区分行为的业务断言 `AssertionError`（0 例模块加载错误、0 例 `ENOENT`、0 例 `TypeError`）：

| 用例 | RED 原始失败（`15:46:53Z`） | GREEN 最终结果（`15:52:47Z`，`dirty=false`） |
|---|---|---|
| 1. RF1 四个崩溃窗口（认领前、认领后、启动后丢回执、结算后） | `AssertionError: expected 'ignore' to be 'verify'`（`recovery.test.ts:333`） | `PASS`（四窗口全通过，总启动 ≤ 1，迟到结果结算一次） |
| 2. `reconcile` 与 `acceptResult` 受限决策与代次区分矩阵 | `AssertionError: expected 'ignore' to be 'accept'`（`recovery.test.ts:611`） | `PASS`（四类决策与三代次分离全部通过） |
| 3. 显式取消必须证明停止 | `AssertionError: expected 'ignore' to be 'accept'`（`recovery.test.ts:758`） | `PASS`（无停止证明保锁，受确认停止释放锁并支持后续重试） |
| 4. 显式重试边界与已替换旧尝试/旧进程隔离 | `AssertionError: expected undefined to be an instance of ScheduleError`（`recovery.test.ts:913`） | `PASS`（未结算/无权/重放旧请求/写互斥/人工门禁/旧进程全受控） |
| 5. 双审迟到汇合、损坏快照不覆盖与无正文持久化 | `AssertionError: expected 'ignore' to be 'verify'`（`recovery.test.ts:1047`） | `PASS`（单次汇合、3 类损坏快照拒收且原文件零覆盖、零正文） |

## RF1 各崩溃窗口启动与结算次数

所有计数来自 `tests/workbench/recovery.test.ts` 中 `SyntheticDispatchHarness.dispatchIfFresh(claim)` 真实消费 `claim.fresh === true` 获准派发动作后的递增统计，以及真实磁盘快照 `generation` 与终结态核对：

| 崩溃窗口 | 崩溃时机 | 同一尝试总启动次数 | 有效终结结算次数 | 核心核验事实 |
|---|---|---|---|---|
| 窗口 1（认领前） | 注册运行后、调用 `claim` 落盘前崩溃 | `1`（崩前 `0`，冷重启首次 `claim(fresh=true)` 启动 `1` 次） | `1` | 冷重启前 `getCurrentClaim === undefined`，重启后仅认领启动一次并解锁下游 |
| 窗口 2（认领后、启动前） | `claim` 落盘后、执行器启动前崩溃 | `0`（≤ 1，冷重启重放 `fresh=false` 不启动） | `0`（保持 `unknown` 待核实） | `reconcile(unverified)` 返回 `verify(evidence-missing)`、保持 `running` 写占用挡住同根运行、拒绝未结算 `retry` 与暗换 `orca` 后端、`lastSeq` 维持 `0` |
| 窗口 3（启动后回执丢失） | `claim` 落盘且真实启动实例 `inst-live-dev(processEpoch=1)` 后、回执写回前崩溃 | `1`（崩前 `1`，冷重启重放 `fresh=false` 不再启动） | `1` | 高序号无证据观察（`seq=50`）转 `verify` 且 `lastSeq` 仍为 `0`；受确认观测（`seq=1`）绑定实例并在二次冷重启后持久有效；不同实例冒充被 `reject(instance-mismatch)`；原持有者（`ownerEpoch=1`）迟到 `succeeded(seq=2)` 结算一次并释放写锁；重复成功帧与旧序号观测不增 `generation` 不倒写 |
| 窗口 3 补证（`settle` 收到高序号 `unknown`） | 启动丢回执后先经 `settle` 收到 `unknown(seq=99)` | `1` | `1` | `acceptResult` 对 `unknown` 返回 `verify(advanceSeq=false)`，`lastSeq` 维持 `0`，原持有者迟到 `succeeded(seq=1)` 正常结算一次 |
| 窗口 4（成功结算后） | `settle(succeeded, seq=1)` 落盘后立刻崩溃 | `1` | `1` | 冷重启重放 `fresh=false` 不启动；重复成功帧与成功观测返回 `ignore(duplicate-terminal)` 且 `generation` 不增；无证据观测返回 `ignore` 不倒写；改写 `failed` 被 `attempt-already-settled` 拒绝；`retry` 被 `retry-not-allowed` 拒绝 |

## Expected 对照

| 验收项 | 实现与证据 | 状态 |
|---|---|---|
| 新增 `recovery.ts#reconcile`、`reports.ts#acceptResult`，修改 `scheduler.ts#Scheduler.settle`，测试 `tests/workbench/recovery.test.ts#lostReceipt` | 已按要求落盘并接入实际调度路径，无假执行器或测试专用钩子进入生产代码 | ✅ |
| `reconcile(claim, observation)` 与 `acceptResult(claim, frame)` 返回受限四类决策（接纳/忽略/待核实/拒绝） | `DECISION_KINDS = ['accept', 'ignore', 'verify', 'reject']`，纯函数与 `Scheduler.settle`/`reconcile`/`cancel` 单一决策源一致 | ✅ |
| 核对身份、来源、角色、阶段、执行实例与代次，区分 `processEpoch`、`ownerEpoch` 与快照 `generation` | 三者独立校验；仅凭时间戳、显示名、无实例声称或已替换旧尝试/旧进程均不能改变当前任务 | ✅ |
| 无证据转未知并保留占用，禁止改派/换后端，无证据观察不推进可信序号 | `unverified` 与 `unknown` 均返回 `verify`（`releaseLease=false`、`advanceSeq=false`），保留跨运行写互斥，不阻塞合法迟到回报 | ✅ |
| 显式取消须证明停止 | `Scheduler.cancel` 要求归属匹配、`'coordinate'` 权限与 `evidence: 'stop-proven'` + 匹配执行实例与进程代次；缺乏停止证明一律 `verify(stop-unproven)` 保锁不释放 | ✅ |
| 显式重试须原尝试已结算、权限归属匹配、生成新 ID、不重放旧请求且不绕过任务 6 边界 | `Scheduler.retry` 仅放行已终结为 `failed`/`cancelled` 的当前尝试；禁重放旧 `requestId`；同重试请求支持跨实例并发去重；复核前置依赖、人工门禁与跨运行写互斥；保留历史尝试并隔离旧尝试/旧进程 | ✅ |
| 失败和未知不伪装完成、旧回报/重复回报/损坏快照受控、无消息/报告正文持久化 | 失败与未知下游 `ready === false`；双审迟到仅一次 `joinTriggers: ['test']`；3 类损坏快照（半绑定实例、非法重试链、物理坏 JSON）均抛 `invalid-run-snapshot` 且原文件字节零覆盖；非法正文字段全拒收且错误与磁盘快照零泄露 | ✅ |
| 任务 1、5、6 无回归，旧 `src/core/**` 锚点只读，严格构建通过 | `scheduler.test.ts` 11/11、`graph.test.ts` 18/18、`contracts.test.ts` 37/37 全过，`pnpm build` 退出 0，`src/workbench/contracts.ts` 与 `src/core/**` 零改动 | ✅ |

## 兼容边界与后续任务（Task 8/11/12）接口影响

- **向后兼容**：未改动任务 1 `src/workbench/contracts.ts` 公开契约；`Claim`、`PersistedAttempt`、`RunTaskView` 新增字段均为可选，任务 6 已有快照格式与 11 项测试零破坏。
- **Task 8（本机原会话与 tmux 定位）**：`Executor.observe(ref)` 与 `Executor.cancel(ref)` 可直接产出受限 `Observation`（附 `instance: { instanceId, processEpoch }` 与 `evidence: 'verified' | 'stop-proven' | 'unverified'`），由 `Scheduler.reconcile` / `Scheduler.cancel` 持久化并校验；无法证明原进程身份时必须返回 `evidence: 'unverified'`，禁止猜测最近会话。
- **Task 11（本机团队协调）**：冷重启恢复流程通过 `Scheduler.getCurrentClaim(runId, taskId)` 核对在途认领，仅在 `claim.fresh === true` 时触发真实启动；取消与重试分别经 `Scheduler.cancel` 与 `Scheduler.retry` 走单一持锁事务边界，保证原尝试对账与跨运行写互斥不被绕开。
- **Task 12（Orca 原生协调）**：Orca 回执与状态观测必须按 `source: 'orca'`、运行 `ownerEpoch`、尝试 `attemptId` 与受确认 `instance`/`processEpoch` 核对；送达（`delivered`）与未知（`unknown`）保持占用态不释放写租约。

## Ruling

- `Task 7: Ruling: 在 src/workbench/schedule/types.ts 随首次消费定义 Observation（含受确认 ExecutionInstance 的 instanceId 与 processEpoch、以及 verified/stop-proven/unverified 证据等级）、Decision（限定 accept/ignore/verify/reject 与受限固定原因码）、ReconcileResult、CancelRequest 与 RetryRequest；并在 src/workbench/schedule/run-store.ts 对 PersistedAttempt 做最小向后兼容扩展（可选持久化 executionInstanceId、processEpoch 与 retriedFromAttemptId），同时在 validateSnapshotObject 强化成对实例绑定与无环终结态重试链校验，不放宽任务 6 既有校验、不改动任务 1 StatusFrame 契约、也不把原始外部观测整体写入快照 — 对齐计划共同验收约定、Task 7 接口边界与交接说明第 13/15 行，确保冷启动后对账绑定、旧进程防冒充与同重试请求并发去重均具备持久化依据且零正文泄露 — 若后续任务（如 Task 8/12）需要关联更多执行实例元数据，只能以受限不透明标识形式追加并通过严格 schema 校验，不得放宽成对绑定或写入正文/路径。`
- `Task 7: Ruling: 将 acceptResult(claim, frame) 与 reconcile(claim, observation) 对 unknown 状态及 unverified 观测统一裁决为 verify（nextState='unknown'、releaseLease=false、advanceSeq=false），确保无证据观察或瞬时超时绝不推进尝试的 lastSeq 从而阻塞原持有者的合法迟到回报；同时显式取消（Scheduler.cancel）与显式重试（Scheduler.retry）均要求归属匹配与 'coordinate' 权限，取消必须提供带匹配执行实例与进程代次的 stop-proven 观测才释放写租约，重试仅放行已终结为 failed/cancelled 的当前尝试、禁止重放旧 requestId 并在同一持久化锁内复核前置依赖、人工门禁与跨运行写互斥（同时保持同重试 requestId 的多实例并发幂等去重） — 对齐 RF1、规格 §3 A 与交接说明第 14–15 行，且经 tests/workbench/scheduler.test.ts 11/11 与 recovery.test.ts 5/5 实证兼容任务 6 全部行为 — 若未来引入除 'coordinate' 外的细粒度取消/重试角色授权策略，应在权限模型统一扩展后同步更新 cancel/retry 校验与回归用例。`

## 限制

1. 任务 4 仍处暂缓状态，本任务仅使用隔离临时目录的真实 `RunStore` 与测试内合成派发夹具验证，未接入真实 CLI/tmux/Orca 外部会话，不替代任务 8、11、12 的真实执行方验证。
2. 进程级跨运行强互斥仍以单一持锁服务进程（任务 2 单实例私有 socket 边界）为前提。
3. 本轮未运行 `pnpm test` 整套测试；S5 共享语义验收、`task-done`、计划勾选与段释放由段协调者执行。

## 4.5 自检清单

- **📊 证据摘要**：
  - 实际命中行（去重）：`S1`、`S2`、`S4`、`G1`、`G2`（`S5` 留交段协调者执行）
  - JSONL 绝对路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task7-dev-worker.jsonl`
  - 本轮时间范围与总行数：`2026-12-12T15:39:10Z` 至 `2026-12-12T15:52:29Z`，共 `52` 行（`L1–L52`，全部为本轮 Task 7 新产生记录，已排除旧计划同编号记录）
- **✅ 铁律合规性声明**（逐行「命中行 → 日志行号」）：
  - `G1` → L8, L9, L51, L52（开发前 `graphify affected` 定范围与改后增量回图影响面复核）
  - `G2` → L4, L5, L6, L7, L49, L50（开发前 `Scheduler`/`RunStore`/`onTurnEnded`/`parseReport` 与改后 `reconcile`/`acceptResult` 节点邻域解释）
  - `S1` → L3, L10, L11, L12, L13, L14, L15, L18, L19, L39, L40, L41（P.3 语义探针、调度与只读锚点符号定义/体查询、改后新建与修改模块符号概览复核）
  - `S2` → L16, L17, L42, L43（`Scheduler/settle`、`RunStore/transact` 及改后 `reconcile`、`acceptResult` 引用核验）
  - `S4` → L20–L38（`types.ts`、`run-store.ts`、`scheduler.ts`、`recovery.ts` 全部 19 处现存符号与结构编辑均通过 Serena `replace_content` / `replace_symbol_body` 执行）
  - `NA`（P.3 活体探测与改后 5 个源码文件 0 错误/0 警告诊断核验）→ L1, L2, L44, L45, L46, L47, L48
  - `S5` → 由段协调者执行共享语义验收（本 worker 已完成全部变更与新增源码的符号、引用及 0 诊断自检）
- **⛔ 硬停标记**：无（开局自检、工具铁律、TDD 纯断言红转绿、关联回归、严格构建、干净本地提交与隔离边界全部满足）。
