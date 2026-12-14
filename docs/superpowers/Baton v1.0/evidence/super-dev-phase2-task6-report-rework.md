# super-dev Phase 2 Task 6 D3 返工报告

## 结论

**`DONE`**

已在隔离工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）接续 `b477261` 完成任务 6 全部三项 D3 返工缺口修复：同一进程内同实际存储目录的多个 `RunStore` 共享串行锁并在锁内直读磁盘最新全量快照、建立存储与调度双层活动尝试一致性不变量、全部动态键索引改用自有属性读取以消除与 `Object.prototype` 继承属性的重名冲突。原提交 `b477261` 与原报告均完整保留，新增中文修复提交 `77db94e` 仅修改本任务五文件边界内的 3 个文件，干净树上聚焦测试（11/11）、关联回归 `ipc.test.ts`（15/15）与 `graph.test.ts`（18/18）及 `pnpm build`（`exit=0`）全部通过。

## 对初次报告红灯描述的更正

原报告 `super-dev-phase2-task6-report.md` 曾将 `20261212T151707Z-task6-red.log` 笼统概括为「7/7 全部断言红灯」，经复核原日志（原日志未篡改），特此更正如下：

- 第 10 行（第 3 项测试「认领返回前已原子落盘且权限受限」）因占位骨架尚未创建 `runs` 目录而触发 `ENOENT: no such file or directory, chmod '.../state/runs'`；
- 第 16 行（第 6 项测试「人工门禁在持久化认领边界内拦截」）因占位骨架返回空 `tasks: {}` 而触发 `TypeError: Cannot read properties of undefined (reading 'ready')`；
- 上述 2 项属于环境/空视图异常，不能算作单独的业务断言红灯；其余 5 项（含核心 `oneClaim` 第 1、2、4、5、7 项）均为直接业务断言失败，`oneClaim` 的原始直接断言红灯有效。

## 提交

- 原任务提交（历史完整保留）：`6843458..b477261`（`b477261` `feat: 持久化任务认领、并行派发和汇合`）
- 本轮返工提交：`b477261..77db94e`
  - `77db94e` `fix: 同目录多实例共享串行锁并校验活动尝试一致性与自有请求键`
- 任务 6 总提交范围：`6843458..77db94e`
- 本轮改动文件（严格在任务 6 五文件边界内，`storage.ts`、`schedule/types.ts` 及旧代码未改）：
  - `src/workbench/schedule/run-store.ts`（进程内按规范实际目录共享锁 `storeLocks`/`resolveCanonicalStoreKey`、每次锁内直读磁盘最新全量快照、`tx.assertFresh(runId)`、部分落盘失败不留虚假无占用观测、`validateSnapshotObject` 活动尝试一致性与孤儿活动尝试校验、`ownGet` 自有键读取）
  - `src/workbench/schedule/scheduler.ts`（`ownGet` 全量替换普通对象动态键读取、`hasActiveAttempt` 保守占用兜底、`extractUnitStates` 使用无原型对象、`approveManual`/`claim`/`settle` 接入 `tx.assertFresh(runId)`）
  - `tests/workbench/scheduler.test.ts`（新增 3 项覆盖三项缺口与兼容回归的测试用例，总用例由 8 增至 11）
- 工作区状态：干净（`git status --short` 为空，`git diff --check` 退出 0）。

## 精确 RED → GREEN 与关联回归记录

全部测试均在进程内 `export PATH="/usr/local/bin:$PATH"`（Node v26.5.0 / pnpm 10.23.0）经 `test-run.py` 执行，不跑 `pnpm test` 整套、不联网、不接入真实调度服务。

| 时间（UTC） | 标签 | 命令 | 结果 | 日志路径 |
|---|---|---|---|---|
| `2026-12-12T15:28:41Z` | `task6-rework-red` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `FAIL`（11 测 3 败：`failures=3`，`errors=0`，`head=b477261`，`dirty=true`；既有 8/8 PASS，新增 3/3 全部精准断言红灯） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T152841Z-task6-rework-red.log` |
| `2026-12-12T15:30:34Z` | `task6-rework-green` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `FAIL`（11 测 1 败：暴露测试误把末端软链目录预期设为 `workspace-write-conflict`，实则被 Task 2 `lstat` 正确拦为 `unsafe-store`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T153034Z-task6-rework-green.log` |
| `2026-12-12T15:30:36Z` | `task6-rework-ipc-regression` | `pnpm exec vitest run tests/workbench/ipc.test.ts` | `PASS`（15/15，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T153036Z-task6-rework-ipc-regression.log` |
| `2026-12-12T15:30:37Z` | `task6-rework-graph-regression` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `PASS`（18/18，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T153037Z-task6-rework-graph-regression.log` |
| `2026-12-12T15:31:45Z` | `task6-rework-green` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `PASS`（11/11，`failures=0`，`exit=0`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T153145Z-task6-rework-green.log` |
| `2026-12-12T15:32:05Z` | `task6-rework-green` | `pnpm exec vitest run tests/workbench/scheduler.test.ts` | `PASS`（提交后干净树 11/11，`failures=0`，`errors=0`，`skipped=0`，`exit=0`，`head=77db94e`，`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T153205Z-task6-rework-green.log` |
| `2026-12-12T15:32:06Z` | `task6-rework-ipc-regression` | `pnpm exec vitest run tests/workbench/ipc.test.ts` | `PASS`（提交后干净树 15/15，`exit=0`，`head=77db94e`，`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T153206Z-task6-rework-ipc-regression.log` |
| `2026-12-12T15:32:07Z` | `task6-rework-graph-regression` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `PASS`（提交后干净树 18/18，`exit=0`，`head=77db94e`，`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T153207Z-task6-rework-graph-regression.log` |

### 逐项缺口 RED → GREEN 与兼容用例说明

1. **缺口 1：同进程同目录双 `RunStore` 实例共享跨运行写互斥与全局请求去重**
   - **RED（`15:28:41Z`）**：预读 `run-di-a`/`run-di-b`（同物理根含软链别名）后，第一实例认领 A 成功，第二实例认领 B 未抛 `ScheduleError('workspace-write-conflict')`（断言失败：`expected undefined to be an instance of ScheduleError`）。
   - **修复**：引入模块级 `storeLocks` 与纯只读 `resolveCanonicalStoreKey`（绝不建目录），同一进程指向同一实际存储目录的全部 `RunStore` 共享串行锁；每次进锁直读磁盘最新全量事实（彻底取消以陈旧实例缓存判断跨运行占用的路径），并以 `#observedGenerations` + `tx.assertFresh(runId)` 保持原有旧代次 `snapshot-conflict` 保护；部分落盘后事务抛错时同步已落盘代次且不保留虚假无占用缓存。
   - **GREEN 与兼容（`15:32:05Z`）**：
     - 预读后非并发双实例认领同物理根 A/B → 第二实例报 `workspace-write-conflict`；
     - 写不同物理根 C → 正常拿到 `fresh: true`（不退化）；
     - 末端软链目录被安全拦截为 `unsafe-store`（保持 Task 2 防软链目录契约），经父目录软链指向同一真实 0700 存储目录的实例共享锁并命中 `workspace-write-conflict`；
     - 双实例并发竞争同一任务（不同 `requestId` 恰好 1 胜 1 拒；相同 `requestId` 复用同一 `attemptId` 且恰好 1 次 `fresh: true`）与并发跨运行相同 `requestId`（1 胜 1 报 `request-conflict`）全通过；
     - 同事务先落盘 `run-p-1`（`generation=2`）后写 `run-p-2` 失败（`unsafe-store`）时，恢复权限后原实例与新实例认领同物理根 `run-p-3` 均被 `workspace-write-conflict` 拦截，无虚假无占用结论；
     - 原第 8 项测试的跨实例同运行旧代次 `snapshot-conflict` 与只读不建目录断言均原样保留通过。

2. **缺口 2：活动尝试与任务状态矛盾防二次认领及同根因校验**
   - **RED（`15:28:41Z`）**：通过 `store.transact` 把已有活动尝试的写单元 `dev` 标为 `{ state: 'ready', currentAttemptId }` 时未被拒绝（断言失败：`expected undefined to be an instance of ScheduleError`）。
   - **修复**：双层纵深防线。第一层在 `validateSnapshotObject` 强制校验：①`attempt.state` 必须为有效活动态或终结态；②`taskState.currentAttemptId` 必须指向自有存在且 `attempt.ref.taskId === taskId` 的尝试；③活动尝试要求任务 `state === 'running'`，终结尝试要求 `taskState.state === attempt.state`，无尝试仅允许 `pending|waiting-manual|ready`；④禁止存在任何未被所属任务 `currentAttemptId` 持有的孤儿活动尝试。第二层在 `scheduler.ts` 的 `collectActiveWriteWorkspaces`、`extractUnitStates`、`claim` 均通过 `hasActiveAttempt` 以受信活动尝试保守占用。
   - **GREEN 与兼容（`15:32:05Z`）**：
     - `transact` 试图写入「活动尝试 + `state: 'ready'`」、删 `currentAttemptId` 遗留活动 `attempt`、以及 `currentAttemptId` 跨任务指向别的尝试均以 `invalid-run-snapshot` 拒绝；随后原活动认领仍生效（再认领报 `task-already-claimed`，跨运行写同根报 `workspace-write-conflict`）；
     - 磁盘上伪造带合法 SHA-256 校验和的矛盾快照在冷启动加载时同样以 `invalid-run-snapshot` 拒绝；
     - 既有第 6 项「无活动尝试的旧 `ready` 人工门禁」用例完整保留通过。

3. **缺口 3：请求 ID 与 `Object.prototype` 继承属性重名（及同类动态键核对）**
   - **RED（`15:28:41Z`）**：首次认领使用合法请求 ID `'constructor'` 时，因 `existingRun.requests['constructor']` 命中 `Object.prototype.constructor` 而直接抛出 `ScheduleError: request-conflict`（`scheduler.ts:307`）。
   - **修复**：在 `run-store.ts` 与 `scheduler.ts` 引入 `ownGet`（`Object.prototype.hasOwnProperty.call`）全量替换所有普通对象动态键索引（`requests`、`attempts`、`tasks`、`states`），且 `extractUnitStates` 使用 `Object.create(null)` 传无原型对象。同类排查确认 `graph.ts` 中 `promoteReadyTasks` 亦存在 `states[unitId]` 普通对象动态键读取，但严格遵守「仅限任务 6 五文件边界」未修改 `graph.ts`，已在 `scheduler.ts` 调用侧传全量自有键无原型对象防护。
   - **GREEN（`15:32:05Z`）**：`'constructor'`、`'toString'`、`'valueOf'` 首次认领均成功且 `fresh === true`，同目标重放（含冷重启后）均复用同一 `attemptId` 且 `fresh === false`，跨任务/跨运行复用精确抛 `request-conflict`。

## 构建验证结果

- 时间（UTC）：`2026-12-12T15:32:08Z`
- 实际命令：
  ```bash
  export PATH="/usr/local/bin:$PATH"
  (cd "/Users/ma/cache/AI/Baton/.worktrees/v1.0" && pnpm build 2>&1)
  ```
- 真实结果：`tsc -p tsconfig.json` 严格编译零错误，`exit=0`（`head=77db94e`，工作区干净）。
- 日志路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T153208Z-task6-rework-verify-build.log`
- 是否进入 `test-run` 账本：**否**（构建不产出测试数量，按约定单独落盘独立构建日志）。

## Expected 对照

| 验收项 | 返工后实现与证据 | 状态 |
|---|---|---|
| 同进程同实际存储目录双 `RunStore` 串行并基于锁内最新事实判跨运行写互斥与全局请求去重 | `runWithStoreLock` + 每次锁内 `#loadAllFromDisk()`，覆盖非并发预读同根互斥、并发同任务、并发跨运行同 `requestId`、父目录软链别名、写不同根不退化、部分落盘失败防虚假无占用与只读不建目录 | ✅ |
| 保持原有旧代次冲突保护，不删弱原用例 | `#observedGenerations` + `tx.assertFresh(runId)` + 写前磁盘代次复核，原第 8 项 `snapshot-conflict` 原样通过 | ✅ |
| 活动尝试与任务状态矛盾不得二次认领或释放写占用，保留无活动尝试旧 `ready` 人工门禁 | `validateSnapshotObject` 全量一致性校验 + `scheduler.ts` `hasActiveAttempt` 双保险，覆盖保留/删除 `currentAttemptId`、跨任务指向与合法校验和磁盘矛盾快照，既有人工门禁旧 `ready` 用例仍通过 | ✅ |
| 继承属性重名请求 ID（`constructor`/`toString`/`valueOf`）正常认领、重放与跨目标拒收 | 全量自有键查询 `ownGet`，不放宽 ID 格式，首次 `fresh=true`、重放/重启复用 `fresh=false`、跨目标 `request-conflict` | ✅ |
| 仅改任务 6 五文件边界内必要文件，保留 `b477261` 历史，测试与构建通过且树干净 | 提交 `b477261..77db94e` 仅改 3 文件，11/11 + 15/15 + 18/18 + `pnpm build` 退出 0，工作区干净 | ✅ |

## Ruling

- `Task 6: Ruling: 同一服务进程内按规范实际存储目录（纯只读解析最近已存在祖先真实路径，不建目录）共享 RunStore 串行锁，并在每次锁内直读磁盘最新全量快照，同时以实例级 #observedGenerations 与 tx.assertFresh(runId) 保持同运行旧代次 snapshot-conflict 保护；validateSnapshotObject 强校验活动尝试与任务状态归属一致性并禁止孤儿活动尝试（无活动尝试的 pending/waiting-manual/ready 仍合法以保留人工门禁旧 ready 复核）；全部动态键索引改用自有属性查询 — 修复同进程多实例漏看跨运行写占用与请求去重、活动尝试与任务态矛盾可能二次认领、以及 constructor/toString 等继承属性名请求误报冲突三项缺口；未引入新外部依赖、真实跨进程锁或放宽防软链目录检查 — 限制：跨不同 OS 进程的强互斥仍依赖单实例持锁服务（任务 2 私有 socket 单实例边界）；此外 graph.ts#promoteReadyTasks 内部对 states[unitId] 仍使用普通对象下标，因遵守本轮五文件边界未改动 graph.ts，已由 scheduler.ts#extractUnitStates 传入无原型对象防护，后续若外部直接以普通对象传入保留字 unitId 应一并核对。`

## 任务 7 接口影响与剩余限制

- **任务 7 接口影响**：
  - `RunStoreTransactionContext` 新增 `assertFresh(runId: string): void`（已有 `runs`、`putRun` 签名保持向后兼容，任务 7 自定义事务可直接利用 `assertFresh` 守卫旧代次）；
  - `validateSnapshotObject` 的活动尝试不变量要求任务 7 实现显式重试时必须先确认原尝试已处于终结态（`failed`/`cancelled`/`succeeded`），才能将新尝试挂为 `currentAttemptId` 并将任务置回 `running`（同时保留已终结的历史尝试在 `attempts` 中，与规格 §3 A「重试必须原尝试已结算且生成新 ID」完全一致！）；
  - `RunStore` 锁内直读磁盘最新真相使任务 7 崩溃重启恢复与迟到回报核验天然无实例陈旧缓存风险。
- **剩余限制**：
  - 任务 4 仍暂缓，未接入真实外部执行器与真实批准流，恢复/显式重试/迟到回报细粒度策略留待任务 7；
  - 本轮未跑 `pnpm test` 整套；S5 共享语义验收、`task-done`、计划勾选与释放由段协调者负责。

## 4.5 自检清单

- **📊 证据摘要**：
  - 本轮新增命中行（去重）：`S1`、`S2`、`S4`、`G1`、`G2`（`S5` 留交段协调者）
  - JSONL 绝对路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task6-dev-worker.jsonl`
  - 本轮新增行号与时间范围：`L35–L66`（`2026-12-12T15:28:33Z` 至 `2026-12-12T15:32:04Z`，完整保留原 `L1–L34`，总行数 `66`）
- **✅ 铁律合规性声明**（本轮新增 `L35–L66` 逐行映射；原 `L1–L34` 完整保留）：
  - `G1` → L35, L36, L65, L66（`graphify affected` 返工前定范围与改后回图验证）
  - `G2` → L37（`graphify explain validateSnapshotObject`）
  - `S1` → L38–L43, L45–L48, L62, L63（Serena `find_symbol` 含 `include_body=true` 取体与改后 `get_symbols_overview` 复核）
  - `S2` → L44, L64（Serena `find_referencing_symbols` 核验 `validateSnapshotObject` 与 `RunStoreTransactionContext/assertFresh`）
  - `S4` → L49–L59（全部 11 处现存符号修改均通过 Serena `replace_content` / `replace_symbol_body` 完成）
  - `NA`（改后零诊断核验）→ L60, L61
  - 既有首轮记录（`L1–L34`，完整保留）：`G1` → L5, L7, L9, L33, L34；`G2` → L4, L6, L8, L31, L32；`S1` → L3, L10–L13, L16–L18, L23, L24；`S2` → L14, L15, L25, L26；`S4` → L19–L22；`NA` → L1, L2, L27–L30；`S5` 留交段协调者执行共享语义验收。
- **⛔ 硬停标记**：无（全部返工缺口、S4 符号编辑、RED→GREEN、关联回归、严格构建与边界约束均已满足）。
