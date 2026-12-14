# super-dev Phase 2 Task 5 开发报告

## 结论

**`DONE`**

已在隔离工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）完成任务 5「把团队分工编译成受约束的任务依赖」，所有聚焦测试与严格 TypeScript 构建均在干净提交树（`a89e8ff`）上通过。未查看 Orca 源码，按规格与公开调研记录实现；未读取或接触任何 Super-X 作者资产，测试仅使用中性合成夹具。

## 提交

- 基准提交：`6031d80`
- 当前提交：`a89e8ff`
- 提交范围：`6031d80..a89e8ff`
- 提交列表：
  - `a89e8ff` `feat: 把团队分工编译成受约束的任务依赖`
- 改动文件（仅新增 3 个计划指定文件，旧代码零修改）：
  - `src/workbench/schedule/types.ts`（新建）
  - `src/workbench/schedule/graph.ts`（新建）
  - `tests/workbench/graph.test.ts`（新建）
- 工作区状态：干净（`git status --short` 为空，`git diff --check 6031d80..a89e8ff` 退出 0）。

## 开局自检与 P.5 状态声明

- P.1：`gates-env.sh env` 校验工作区与 `super-gates` 一致；`evidence-context.sh set super-dev 2 5` 通过；`evidence-hook.py probe` 返回 `manual reason=unknown_host`，按手写模式逐条使用 `evidence-append.py tool` 落盘证据。
- P.3：`graphify query --help` 退出 0；Serena `initial_instructions` 返回激活项目 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（语言服务 `typescript, markdown, go`，`session=64fa2878`），`find_symbol(relative_path="src/workbench/contracts.ts", name_path_pattern="/parseFrame", include_info=true, max_matches=1)` 返回精确定义与签名，语义健康核验通过。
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

## 测试运行摘要

全部测试命令均在进程内 `export PATH="/usr/local/bin:$PATH"`（`/usr/local/bin/node` v26.5.0）执行；按本段协调者边界未跑 `pnpm test` 整套（留待基线与终审回归）。以下测试运行均经 `test-run.py` 记录进账本：

| 时间（UTC） | 标签 | 命令 | 结果 | 日志路径 |
|---|---|---|---|---|
| `2026-12-12T14:39:28Z` | `task5-red` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `FAIL`（15/15 断言红灯，0 语法/模块错，`exit=1`，`head=6031d80`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T143928Z-task5-red.log` |
| `2026-12-12T14:41:13Z` | `task5-green` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `FAIL`（14/15 通过，1 项独立分支用例暴露汇合节点并行判定与顺序问题，`exit=1`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T144113Z-task5-green.log` |
| `2026-12-12T14:42:06Z` | `task5-green` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `PASS`（15/15 通过，`failures=0`，`exit=0`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T144206Z-task5-green.log` |
| `2026-12-12T14:42:41Z` | `task5-iter` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `FAIL`（14/15，新增「混用显式实例与自动分配」边界先见红，`exit=1`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T144241Z-task5-iter.log` |
| `2026-12-12T14:43:03Z` | `task5-green` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `PASS`（15/15 通过，`failures=0`，`exit=0`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T144303Z-task5-green.log` |
| `2026-12-12T14:43:31Z` | `task5-green` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `PASS`（修复 `TS2322` 后 15/15 通过，`exit=0`，`dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T144331Z-task5-green.log` |
| `2026-12-12T14:44:57Z` | `task5-green` | `pnpm exec vitest run tests/workbench/graph.test.ts` | `PASS`（提交后干净树 15/15 通过，`failures=0`，`errors=0`，`skipped=0`，`exit=0`，`head=a89e8ff`，`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T144457Z-task5-green.log` |

## 构建验证结果（失败与提交后成功分列）

1. **`2026-12-12T14:43:04Z` 构建失败（已进入 `test-run` 账本）**
   - 实际命令：
     ```bash
     export PATH="/usr/local/bin:$PATH"
     python3 "/Users/ma/.config/magpie/library/skills/super-dev/scripts/test-run.py" run \
       --root "/Users/ma/cache/AI/Baton/.worktrees/v1.0" \
       --plan-root "/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0" \
       --scope focused --label task5-verify-build -- \
       pnpm build
     ```
   - 结果：`FAIL`，`exit=2`，`tests=None`，`head=6031d80`，`dirty=true`。捕获 `src/workbench/schedule/graph.ts(903,5): error TS2322`（`versions` 对象字面量里的 `planSchemaVersion` 被拓宽推断为 `number`，不能赋给字面量类型 `1`）；同时 `test-run.py` 报告输出中无法识别测试数量。
   - 日志路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T144304Z-task5-verify-build.log`
   - 是否进入 `test-run` 账本：**是**（经 `test-run.py run` 记录，见 `test-run.py history --label task5`）。

2. **`2026-12-12T14:44:58Z` 提交后构建成功（未进入 `test-run` 账本）**
   - 实际命令：
     ```bash
     export PATH="/usr/local/bin:$PATH"
     (cd "/Users/ma/cache/AI/Baton/.worktrees/v1.0" && pnpm build 2>&1)
     ```
     （将 `pnpm build` 输出与退出码定向落盘为构建验证日志，格式对齐任务 3 的 `20261212T131546Z-task3-verify-build.log`。）
   - 结果：`PASS`，`tsc -p tsconfig.json` 严格类型编译零错误，`exit=0`，`head=a89e8ff`，工作区保持干净。
   - 日志路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T144458Z-task5-verify-build.log`
   - 是否进入 `test-run` 账本：**否**。原因：`test-run.py` 强制校验测试框架输出的用例数，对无测试计数的 `tsc` 编译命令即使退出 0 也会以「输出里无法识别测试数量」退出 4；因此提交后的 `pnpm build` 未再经 `test-run.py` 记账，而是直接执行并将完整命令、提交头、输出与 `exit=0` 落盘到上述 `task5-verify-build.log`。

## 15 项 RED → GREEN 对照

`task5-red`（`20261212T143928Z-task5-red.log`）先写入 `types.ts`、无业务逻辑的 `graph.ts` 占位骨架与完整 15 项测试 `tests/workbench/graph.test.ts`，**15/15 全部出现可判别断言失败（0 语法错、0 模块缺失错）**；实现与两次迭代修复后，在干净提交 `a89e8ff` 上运行 `task5-green`（`20261212T144457Z-task5-green.log`）**15/15 全绿**。

| # | 测试用例（`dualReview`） | RED（`14:39:28Z`） | GREEN（`14:44:57Z`，`a89e8ff`） | 过程说明 |
|---|---|---|---|---|
| 1 | 在 `local` 后端编译双审并分配两个独立上下文，非冲突双审同时就绪 | ❌ 断言失败（空 `runId` / 空 `units`） | ✅ PASS | 一次转绿 |
| 2 | 在 `orca` 后端编译双审并分配两个独立上下文，非冲突双审同时就绪 | ❌ 断言失败（空 `runId` / 空 `units`） | ✅ PASS | 一次转绿 |
| 3 | 所有必经前置成功才汇合放行；一名审查员失败或运行中不放行下游，但不阻断其他独立分支 | ❌ 断言失败 | ✅ PASS | 初次 GREEN（`14:41:13Z`）捕获 `flowAllowsParallelSteps` 对并行段汇合节点祖先相交判定缺陷与步骤序问题，修正后转绿（`14:42:06Z`） |
| 4 | 只展开内置流程允许的并行段：流程未允许或团队未允许并行时均保持串行 | ❌ 断言失败 | ✅ PASS | 一次转绿 |
| 5 | 多个单元写同一工作区时强制串行；写不同真实工作区才允许并行 | ❌ 断言失败 | ✅ PASS | 一次转绿（含软链同真实根归并与零物理路径断言） |
| 6 | 手动入口不可自动推进，前置全绿后仍停在人工门禁等待显式确认 | ❌ 断言失败 | ✅ PASS | 一次转绿 |
| 7 | 修改原模板和输入对象不影响已编译运行，且 `RunPlan` 自身深度不可变 | ❌ 断言失败 | ✅ PASS | 一次转绿 |
| 8 | 同一步骤多实例在允许并行段时展开多个独立上下文，缺人时编译失败 | ❌ 断言失败 | ✅ PASS | 一次转绿 |
| 9 | 缺人：缺失角色、人数为 0、并行段共用单人角色均失败 | ❌ 断言失败（未抛 `ScheduleCompileError`） | ✅ PASS | 一次转绿 |
| 10 | 循环依赖：自环、二元环与三元环均以 `dependency-cycle` 拒绝 | ❌ 断言失败（未抛 `ScheduleCompileError`） | ✅ PASS | 一次转绿 |
| 11 | 重复实例与重复定义：重名角色、重复实例 ID、双审绑定同实例、重名步骤均失败 | ❌ 断言失败（未抛 `ScheduleCompileError`） | ✅ PASS | 后续在 `task5-iter`（`14:42:41Z`）补充「显式绑定与自动分配混用」边界先见红，改为两趟实例分配后转绿（`14:43:03Z`） |
| 12 | 越权与权限边界：低于权限下限、超过角色上限、写范围越过只读上限、非安全根充当根角色均失败 | ❌ 断言失败（未抛 `ScheduleCompileError`） | ✅ PASS | 一次转绿 |
| 13 | 跨运行依赖与缺失前置均失败 | ❌ 断言失败（未抛 `ScheduleCompileError`） | ✅ PASS | 一次转绿 |
| 14 | 校验真实根与根内读写范围：非项目根、不存在目录、路径穿越与软链逃逸均拒绝 | ❌ 断言失败（未抛 `ScheduleCompileError`） | ✅ PASS | 一次转绿 |
| 15 | 拒收正文、未知字段、非法后端与非法调度状态，错误只含固定原因码不回显私密标记 | ❌ 断言失败（未抛 `ScheduleCompileError`） | ✅ PASS | 一次转绿 |

## Expected 对照

| 验收项 | 实现与证据 | 状态 |
|---|---|---|
| 创建 `src/workbench/schedule/types.ts#RunPlan`、`src/workbench/schedule/graph.ts#compileRun`、`tests/workbench/graph.test.ts#dualReview` | 三个文件已创建并通过 Serena `get_symbols_overview` / `get_diagnostics_for_file`（0 错/警告）与 `pnpm build`（`exit=0`） | ✅ |
| 复用 Task 1 `ProjectRef`、不修改旧代码与隔离锚点 | `types.ts`、`graph.ts` 仅 `import type { ProjectRef } from '../contracts.js'`；`contracts.ts`、`src/core/**`、`src/runners/**`、`src/cli.ts` 均 0 改动；graphify 验证 0 耦合旧代码 | ✅ |
| 最小 `Flow` / `Team` / `Backend` 定义与代码注释 | `types.ts` 定义 `Backend = 'local' | 'orca'`、最小 `Flow`（含注释说明只描述可编译步骤、依赖、允许并行段和人工入口）、最小 `Team`；未新建任务 4 文件，未接触作者资产 | ✅ |
| 双审使用两个独立上下文，非冲突双审同时就绪 | `compileRun` 为每个单元生成唯一 `contextId`（`ctx-${runId}-${unitId}`）与无冲突 `roleInstanceId`；`local` 与 `orca` 下 `dev` 完成后 `spec-review`、`quality-review` 同时就绪 | ✅ |
| 缺人、循环、重复实例、越权、跨运行依赖均失败 | `ScheduleCompileError` 封闭固定原因码，不带自由文本或输入原文：覆盖缺角色/人数 0/并行共享单人、自环/二元/三元环、重名角色/重复实例/显式绑同实例/重名步骤、低于权限下限/超出角色上限/只读写范围/非安全根、跨运行对象与前缀依赖、缺失前置、正文与未知字段注入 | ✅ |
| 只展开内置流程允许的并行段 | 非 `Flow.parallelGroups` 允许的并发对按声明序串行（`flow-parallel-not-allowed`）；团队 `parallelRoles` 未允许时串行（`team-parallel-not-allowed`）；同并行段独立分支不互相阻塞，汇合节点须所有必经前置 `succeeded` 才放行 | ✅ |
| 校验真实根与根内读写范围 | 严格校验 `ProjectRef` 与根内相对读写路径（禁绝对路径、`~`、`..`）；传入 `workspaceRoots` 时通过 `realpathSync` 校验真实目录、排除文件系统根与常用用户目录、要求含 `.git` 或 `.serena/project.yml`、阻断子路径软链逃逸，且不把物理路径写入 `RunPlan` | ✅ |
| 重复写入同一工作区串行、写不同真实工作区可并行 | 编译期按规范工作区键 `workspaceKey`（软链指向同一真实根自动归并）添加 `workspace-write-conflict` 串行依赖；`promoteReadyTasks` 同时校验活跃与跨运行写占用（`activeWriteWorkspaces`），写冲突不放行 | ✅ |
| 手动入口不可自动推进、不模拟确认 | `entry === 'manual'` 或列入 `flow.manualEntries` 的单元在前置全绿后转入 `waiting-manual`，不进 `readyUnitIds`；仅在显式提供 `manualApprovals` 且前置全绿时才放行 | ✅ |
| `RunPlan` 不可变快照、修改原模板不影响已编译运行 | `deepFreeze` 递归冻结 `RunPlan` 及全部嵌套数组与对象，只存版本引用（`flowId/flowVersion/teamId/teamVersion/rulesVersion`）与读写范围，测试验证编译后篡改原模板不影响快照且原地修改抛 `TypeError` | ✅ |
| 参考 Orca `task-store.ts#promoteReadyTasks` 语义（不联网、不导入数据库） | **未查看 Orca 源码，按规格 §3 A 与公开调研记录实现**：纯函数 `promoteReadyTasks` 要求所有必经前置 `succeeded` 才转就绪，供任务 6 在单一持久化写入边界内同事务校验认领 | ✅ |

## Ruling

- `Task 5: Ruling: 在 src/workbench/schedule/types.ts 定义供任务 4（loadFlows）与任务 15（导入团队）复用的最小 Flow、Team 与 Backend='local'|'orca'，并在 compileRun 保留四参数主签名的基础上增加可选第 5 参数 options（runId 与仅编译期校验用的 workspaceRoots），同时在 src/workbench/schedule/graph.ts 导出纯函数 promoteReadyTasks 供任务 6 在持久化事务内校验就绪与跨运行写占用；真实根归并结果以不透明哈希键 workspaceKey 存入 RunPlan，不写入本机绝对路径；未查看 Orca 源码，按规格 §3 A 与公开调研记录实现 — 账本第 18、150 行要求任务 4 暂缓时先由任务 5 定义最小编译输入且 RunPlan 不含正文或物理路径，本段协调者明确禁止联网查 Orca 源码 — 若后续任务 4 或任务 15 的实际字段超出当前最小输入，需按兼容方式扩展并在新编译测试中复验；跨运行写互斥的持久化锁仍由任务 6 RunStore.transact 落地。`

## 剩余限制

1. 任务 4 仍处暂缓状态，本任务仅使用合成夹具（`dev`、`spec-review`、`quality-review`、`test` 等中性名）验证编译与就绪边界，不代表真实作者工作流或新手发行包已验收。
2. 未查看 Orca 源码，未连接实际调度服务或执行器；`promoteReadyTasks` 是无副作用纯函数，持久认领幂等与跨运行写租约加锁将在任务 6 接入。
3. 本轮未执行 `pnpm test` 整套测试（按协调者边界留给基线和终审回归）；S5 共享语义验收、`task-done`、计划勾选与释放由段协调者负责。
4. 14:44:58 提交后的 `pnpm build` 退出 0 仅落盘独立构建日志 `20261212T144458Z-task5-verify-build.log`，未进入 `test-run` 账本（因 `test-run.py` 要求测试计数输出）。

## 4.5 自检清单

- **📊 证据摘要**：
  - 实际命中行（去重）：`S1`、`S2`、`G1`、`G2`（`S5` 归段协调者验收）
  - JSONL 绝对路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task5-dev-worker.jsonl`
  - 日志行数：`27`
- **✅ 铁律合规性声明**：
  - `S1` → L3, L8, L9, L10, L17, L18, L19, L20, L21
  - `S2` → L11, L12, L13, L22, L23
  - `G1` → L14, L15, L16, L25
  - `G2` → L4, L5, L6, L7, L24
  - `NA`（门禁探测与 LSP 诊断校验）→ L1, L2, L26, L27
  - `S5` → 由段协调者执行共享语义验收（本 worker 已通过 L20–L23、L26–L27 完成新增符号、引用与零诊断核验）
- **⛔ 硬停标记**：无（开局自检、工具铁律、TDD 红转绿、构建检查与边界约束全部满足）。
