# super-dev Phase 2 Task 6 开发报告

## 结论

**`DONE`**

已在隔离工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）接续 `6843458` 完成任务 6「持久化任务认领、并行派发和汇合」。在干净提交树 `b477261` 上，任务 6 聚焦测试（8/8）、任务 2 关联回归 `ipc.test.ts`（15/15）、任务 5 关联回归 `graph.test.ts`（18/18）以及严格 TypeScript 构建 `pnpm build`（`exit=0`）均全部通过。未查看外部源码或接入实际调度服务，未接触 Super-X 作者资产，测试全部在隔离临时目录与合成夹具中完成。

## 提交

- 基准提交：`6843458`
- 当前提交：`b477261`
- 提交范围：`6843458..b477261`
- 提交记录：
  - `b477261` `feat: 持久化任务认领、并行派发和汇合`
- 变更文件（仅任务 6 范围内 5 个文件，`src/core/**`、`src/runners/**`、`src/cli.ts` 零修改）：
  - `src/workbench/schedule/run-store.ts`（新建：`RunStore`、`RunStore.transact`、版本化原子快照与严格 schema/校验和验证）
  - `src/workbench/schedule/scheduler.ts`（新建：`Scheduler`、`Scheduler.claim`、`Scheduler.settle`、`registerRun`、`approveManual`、`getRunView`）
  - `tests/workbench/scheduler.test.ts`（新建：`oneClaim` 完整并发、幂等、落盘、跨运行写互斥、人工门禁、可信状态鉴别与损坏快照测试）
  - `src/workbench/schedule/types.ts`（修改：新增任务 6 首次使用的 `Claim`、`RunView`、`RunTaskView`、`PersistedRunSnapshot`、`PersistedAttempt`、`ScheduleError` 等最小类型）
  - `src/workbench/storage.ts`（最小修改：导出 `checkPrivateDirectory` 并从 `commitSnapshot` 提取共用原子写原语 `writePrivateFileAtomic`，原帧快照契约与错误语义零改动）
- 运行环境：进程内 `export PATH="/usr/local/bin:$PATH"`，实测 `pnpm exec node -v` 为 `v26.5.0`，`pnpm -v` 为 `10.23.0`。
- 工作区状态：干净（`git status --short` 为空，`git diff --check` 退出 0）。

## 开局自检与 P.5 状态声明

- P.1：`gates-env.sh env` 核验工作区一致，`evidence-context.sh set super-dev 2 6` 完成；`evidence-hook.py probe` 返回 `manual reason=unknown_host`，本轮全部工具事实由 `evidence-append.py tool` 逐条写入独立日志。
- P.3：`graphify query --help` 退出 0；Serena `initial_instructions` 返回激活项目 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（语言服务 `typescript, markdown, go`，`session=0eebddda`），`find_symbol(relative_path="src/workbench/contracts.ts", name_path_pattern="/parseFrame", include_info=true, max_matches=1)` 语义健康验证通过。
- P.5 状态声明原文：

```text
📋 [Phase 2] 证据工具状态声明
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

## 测试与构建运行摘要

本轮全部记录均在 `2026-12-12T15:17:07Z` 之后生成（不复用 `2026-11-10` 旧编号记录）；按边界未跑 `pnpm test` 整套。

| 时间（UTC） | 标签 | 命令 | 结果 | 日志路径 |
|---|---|---|---|---|
| `2026-12-12T15:17:07Z` | `task6-red` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `FAIL`（7/7 全部断言红灯，`errors=0`，`exit=1`，`head=6843458`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T151707Z-task6-red.log` |
| `2026-12-12T15:18:52Z` | `task6-green` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `PASS`（7/7，`failures=0`，`exit=0`，`head=6843458`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T151852Z-task6-green.log` |
| `2026-12-12T15:18:53Z` | `task6-ipc-regression` | `pnpm exec vitest run tests/workbench/ipc.test.ts` | `PASS`（15/15，`failures=0`，`exit=0`，`head=6843458`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T151853Z-task6-ipc-regression.log` |
| `2026-12-12T15:18:54Z` | `task6-graph-regression` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `PASS`（18/18，`failures=0`，`exit=0`，`head=6843458`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T151854Z-task6-graph-regression.log` |
| `2026-12-12T15:19:55Z` | `task6-iter` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `FAIL`（8 测 1 败，新增边界用例捕获 `unknown(timeout)` 恢复 `running` 后残留旧 `reasonCode` 缺陷，`exit=1`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T151955Z-task6-iter.log` |
| `2026-12-12T15:21:16Z` | `task6-green` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `PASS`（8/8，`failures=0`，`exit=0`，`head=6843458`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T152116Z-task6-green.log` |
| `2026-12-12T15:21:42Z` | `task6-green` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `PASS`（提交后干净树 8/8，`failures=0`，`errors=0`，`skipped=0`，`exit=0`，`head=b477261`，`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T152142Z-task6-green.log` |
| `2026-12-12T15:21:44Z` | `task6-ipc-regression` | `pnpm exec vitest run tests/workbench/ipc.test.ts` | `PASS`（提交后干净树 15/15，`failures=0`，`exit=0`，`head=b477261`，`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T152144Z-task6-ipc-regression.log` |
| `2026-12-12T15:21:45Z` | `task6-graph-regression` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `PASS`（提交后干净树 18/18，`failures=0`，`exit=0`，`head=b477261`，`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T152145Z-task6-graph-regression.log` |
| `2026-12-12T15:21:45Z` | `task6-verify-build`（独立构建日志，未入 `test-run` 账本） | `export PATH="/usr/local/bin:$PATH" && pnpm build`（`tsc -p tsconfig.json`） | `PASS`（零类型错误，`exit=0`，`head=b477261`，工作区干净） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T152145Z-task6-verify-build.log` |

## RED → GREEN 对照

1. **初始 RED（`20261212T151707Z-task6-red.log`）**：先向 `types.ts` 补齐最小契约类型，创建无业务逻辑的 `run-store.ts` 与 `scheduler.ts` 占位骨架及 7 项核心测试 `tests/workbench/scheduler.test.ts`；7/7 全部出现可判别断言失败（0 模块缺失、0 语法错误）。
2. **首次 GREEN 与关联回归（`15:18:52Z`–`15:18:54Z`）**：提取 `storage.ts` 底层原语并实现 `RunStore` 与 `Scheduler`，`scheduler.test.ts` 7/7 转绿，关联回归 `ipc.test.ts` 15/15 与 `graph.test.ts` 18/18 全绿。
3. **边界自查迭代红转绿（`15:19:55Z` → `15:21:16Z`）**：补充第 8 项综合边界测试（只读不建目录、并发跨运行同物理根争抢、并发双审结算线性可序列化、状态从 `unknown(timeout)` 恢复 `running` 清除旧 `reasonCode`、未提交 `.tmp` 不影响读回与跨实例旧代次 `snapshot-conflict`）。`task6-iter` 精准捕获 `reasonCode` 残留缺陷（`expected 'timeout' to be undefined`）；同步消除 `registerRun`/`approveManual`/`settle` 释放锁后再二次读取 `RunView` 的竞态窗口，改为单次 `RunStore.transact` 锁内原子返回线性化 `RunView` 并清除旧 `reasonCode`，`task6-green` 8/8 全绿。
4. **干净提交复验（`15:21:42Z`–`15:21:45Z`）**：提交 `b477261` 后在干净树重跑 `task6-green`（8/8）、`task6-ipc-regression`（15/15）、`task6-graph-regression`（18/18）及 `pnpm build`（`exit=0`），四项源码文件的 Serena LSP 诊断均返回 `{}`（0 错/0 警告）。

## Expected 对照

| 验收项 | 实现与证据 | 状态 |
|---|---|---|
| 新建 `scheduler.ts#Scheduler.claim` / `settle`、`run-store.ts#RunStore.transact`、`scheduler.test.ts#oneClaim`，`types.ts` 定义 `Claim`/`RunView` | 符号经 Serena `get_symbols_overview` / `find_referencing_symbols` / 0 诊断核验，graphify 确认零耦合 `src/core/**` 与 `src/runners/**` | ✅ |
| 同一请求并发点击和重放复用同一次尝试且仅一次可触发派发 | 5 路并发同 `requestId` 返回同一 `attemptId` 且恰好 1 次 `fresh === true`、4 次 `fresh === false`；结算后重放仍 `fresh === false` | ✅ |
| 不同请求并发争抢不能双领，同一请求不得认到别的运行或任务 | 4 路不同 `requestId` 并发争抢恰好 1 胜 3 拒（`task-already-claimed`）；跨任务或跨运行复用 `requestId` 抛 `request-conflict` | ✅ |
| 认领返回前真实落盘，写失败不得交出派发权 | 真实 `chmod 0o500` 制造落盘失败，断言抛 `store-write-failed`/`unsafe-store`、内存无脏认领与脏去重绑定；成功认领后文件权限 `0o600`、目录 `0o700`、含 `version`/`generation`/`checksum`，冷启动 `new RunStore` 读回一致 | ✅ |
| 单一持锁服务边界跨运行串行、同物理根别名互斥 | `RunStore.transact` 使用跨运行全局串行锁；`run-x-1`（`repoA`）与 `run-x-2`（软链别名 `repoA-alias`）按同一 `workspaceKey` 互斥，顺序与并发争抢均以 `workspace-write-conflict` 阻断；写不同物理根不互阻；冷启动重启从未终结快照自动重建写占用 | ✅ |
| 双审并行、失败/待答不误放行（`next.ready === false`）、独立分支可推进、双成功只触发一次汇合 | 并发认领 `spec-review`/`quality-review` 独立推进；一名完成另一名 `waiting-user` 或 `failed` 时 `test.ready === false` 且 `spec-followup` 可正常推进；双成功仅记录一次 `joinTriggers: ['test']`，重复成功帧与并发双审结算均不二次触发 | ✅ |
| 人工门禁与不轻信旧 `ready` 标记 | 每次 `claim` 与 `getRunView` 在锁内重跑任务 5 `promoteReadyTasks`；即便磁盘快照被写入旧 `state: 'ready'`，未确认手动入口仍报 `manual-gate-blocked` 且 `ready === false` | ✅ |
| 仅接收鉴别后的可信状态，送达/等待/未知不释放写占用，不含正文/`subject`/`reports` | `settle` 入口强制走任务 1 `parseFrame` 拒收 `subject`/`reports`/`diagnostic`；校验 `projectId`/`source === backend`/`roleId`/`phase`/`attemptId`/`ownerEpoch`；`delivered`/`waiting-user`/`waiting-upstream`/`unknown` 均保持 `running` 占用态不释放写租约；损坏快照拒绝读取且不覆盖 | ✅ |

## Ruling

- `Task 6: Ruling: 最小提取 src/workbench/storage.ts 的 checkPrivateDirectory（新增导出）与 writePrivateFileAtomic（从 commitSnapshot 抽出），供 src/workbench/schedule/run-store.ts 复用受限权限（0700/0600）与 fsync+rename+parent-fsync 原子写入能力，原 readSnapshot / replaceSnapshot 签名、帧格式、SHA-256 校验和与错误语义均零变化，并经 task6-ipc-regression（tests/workbench/ipc.test.ts 15/15 PASS）验证无回归 — 任务 2 帧快照与任务 6 运行快照共享同一私有目录安全与原子写语义，抽出共用原语避免重复维护系统级 fsync 逻辑且不放宽状态帧契约 — 若未来需要变更底层原子写行为，须同时回归 ipc.test.ts 与 scheduler.test.ts。`
- `Task 6: Ruling: 在 src/workbench/schedule/types.ts 新增任务 6 首次消费的 Claim、RunView、RunTaskView、PersistedRunSnapshot、PersistedAttempt、ScheduleError 等最小类型，其中 Claim 以 fresh: boolean 区分首次持久化获批派发权（true）与同 requestId 并发/重放复用同尝试（false）；RunStore 按运行落盘版本化原子快照 <storeDir>/runs/<runId>.json，以全局单锁 RunStore.transact 串行全部运行更新，重启时从未终结快照保守重建跨运行活跃写租约与全局请求去重表；Scheduler.settle 要求 frame.source === plan.backend 且仅明确终结态（succeeded/failed/cancelled）释放写占用，送达/等待/未知均保持 running 占用态 — 对齐计划第 23 行、规格 §3 A 及 Pre-flight T2→T6 / T5→T6 / T6→T7，未查看 Orca 源码，未接入外部执行器或真实审批流程 — 后续任务 7（恢复/重试/迟到回报）须复用 RunStore.transact、Claim、RunView 与 PersistedAttempt，显式重试新建尝试时应保留历史尝试记录并切换 currentAttemptId。`

## 后续任务 7 可复用契约

- **`Claim`（`src/workbench/schedule/types.ts`）**：承载不可变 `ref (projectId/runId/taskId/attemptId)`、`backend`、`versions`、`roleId`/`roleInstanceId`/`contextId`/`phase`、`ownerEpoch`、`requestId`、`workspaceKey`、`claimedAt` 与 `fresh`；作为任务 7 `reconcile(claim, observation)` 与 `acceptResult(claim, frame)` 的当前尝试权威输入。
- **`RunView` / `RunTaskView`（`src/workbench/schedule/types.ts`）**：按单元暴露实时复核后的 `state`/`ready`/`waitingManual` 及最新尝试元数据 `currentAttemptId`/`currentAttemptState`/`ownerEpoch`/`lastSeq`/`lastSource`/`lastObservedAt`/`reasonCode`/`configuredModelRef`/`actualModelRef`/`jumpRef`。
- **`PersistedRunSnapshot` / `PersistedAttempt` 与 `RunStore.transact`（`src/workbench/schedule/run-store.ts`）**：提供单一持锁串行边界、写前磁盘代次与校验和守卫、跨运行未终结写租约冷重启重建能力；任务 7 只需在 `transact` 边界内接入 `reconcile`/`acceptResult` 决策与显式重试（保留旧 `attempts[oldId]`、分配新 `attemptId` 并切换 `tasks[taskId].currentAttemptId`），无需改动存储格式或破坏既有快照兼容性。
- **代次与占用边界**：`Scheduler` 构造支持传入递进 `ownerEpoch`（新认领自动取 `Math.max(run.ownerEpoch, this.#ownerEpoch)`）；`unknown`、`waiting-user`、`waiting-upstream`、`delivered` 均严格保留写占用，为任务 7 崩溃后未知状态保守保锁与合法迟到回报接纳提供直接基础。

## 限制

1. 任务 4 仍处暂缓状态，本任务全部测试基于隔离临时真根与合成中性夹具，不接入外部执行器或真实批准流程，不以合成调度结果冒充外部执行。
2. 崩溃后进一步对账恢复（`reconcile`）、细粒度结果接纳决策（`acceptResult`）及失败/取消后的显式重试生成新尝试 ID 留待任务 7 实现。
3. 本轮未运行 `pnpm test` 整套测试；S5 共享语义验收、`task-done`、计划勾选与释放由段协调者负责。

## 4.5 自检清单

- **📊 证据摘要**：
  - 实际命中行（去重）：`S1`、`S2`、`S4`、`G1`、`G2`（`S5` 留交段协调者执行）
  - JSONL 绝对路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task6-dev-worker.jsonl`
  - 时间范围与行数：`2026-12-12T15:12:44Z` 至 `2026-12-12T15:21:42Z`，共 `34` 行（`L1–L34`）
- **✅ 铁律合规性声明**（逐行「命中行 → 日志行号」）：
  - `G1` → L5, L7, L9, L33, L34
  - `G2` → L4, L6, L8, L31, L32
  - `S1` → L3, L10, L11, L12, L13, L16, L17, L18, L23, L24
  - `S2` → L14, L15, L25, L26
  - `S4` → L19, L20, L21, L22（现存符号修改全部通过 Serena `replace_content` / `insert_after_symbol` / `replace_symbol_body` 完成）
  - `NA`（门禁探测与改后零诊断核验）→ L1, L2, L27, L28, L29, L30
  - `S5` → 由段协调者执行共享语义验收（本 worker 已完成新增与变更源码的符号、引用及 0 诊断自检）
- **⛔ 硬停标记**：无（开局自检、工具铁律、TDD 红转绿、关联回归、严格构建与边界约束全部满足）。
