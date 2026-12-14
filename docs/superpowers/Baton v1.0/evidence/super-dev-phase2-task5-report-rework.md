# super-dev Phase 2 Task 5 D3 返工报告

## 结论

**`DONE`**

已在隔离工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）完成任务 5 D3 两项返工缺口修复：强制要求编译期提供全部引用绑定的真实根证据，并在 `promoteReadyTasks` 中对状态表已有 `ready` 的单元统一复核必经前置、人工入口与活动写冲突。原有提交 `a89e8ff` 完整保留，新增修复提交 `6843458` 仅改动任务 5 的三个文件，干净提交树上 18 项聚焦测试与 `pnpm build` 均通过；保留原报告未覆盖。

## 提交

- 原任务提交（历史完整保留）：`6031d80..a89e8ff`（`a89e8ff` `feat: 把团队分工编译成受约束的任务依赖`）
- 本轮返工提交：`a89e8ff..6843458`
  - `6843458` `fix: 强制校验编译真实根并复核已就绪单元前置与人工门禁`
- 任务 5 总提交范围：`6031d80..6843458`
- 本轮改动文件（严格限定在任务 5 三个文件内，未触及任何旧模块）：
  - `src/workbench/schedule/types.ts`（`CompileRunOptions.workspaceRoots` 改为必填并写明编译前提注释）
  - `src/workbench/schedule/graph.ts`（`compileRun` 去除未校验绑定回退、缺根统一报 `invalid-root`；`promoteReadyTasks` 移除 `ready` 跳过捷径并收紧写锁预扫描）
  - `tests/workbench/graph.test.ts`（既有 15 个用例接入隔离临时真根夹具 + 新增 3 个返工复现与兼容用例）
- 工作区状态：干净（`git status --short` 为空，`git diff --check` 退出 0）。

## 两个返工问题的 RED → GREEN 原始记录

全部测试均在进程内 `export PATH="/usr/local/bin:$PATH"`（`/usr/local/bin/node` v26.5.0）经 `test-run.py` 执行，命令均为 `pnpm exec vitest run tests/workbench/graph.test.ts`；未跑整套、未连真实调度服务、未联网、未安装。

| 时间（UTC） | 标签 | 提交 / 状态 | 结果摘要 | 日志路径 |
|---|---|---|---|---|
| `2026-12-12T15:04:16Z` | `task5-rework-red` | `head=a89e8ff`，`dirty=true` | `FAIL focused tests=18 failures=3 errors=0 skipped=0 exit=1 1.0s`（既有 15/15 PASS，新增 3/3 全部精准断言红灯） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T150416Z-task5-rework-red.log` |
| `2026-12-12T15:05:37Z` | `task5-rework-green` | `head=a89e8ff`，`dirty=true` | `PASS focused tests=18 failures=0 errors=0 skipped=0 exit=0 1.1s`（修复后 18/18 全绿） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T150537Z-task5-rework-green.log` |
| `2026-12-12T15:06:18Z` | `task5-rework-green` | `head=6843458`，`dirty=false` | `PASS focused tests=18 failures=0 errors=0 skipped=0 exit=0 0.9s`（提交后干净树 18/18 全绿） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T150618Z-task5-rework-green.log` |

### 逐项缺口 RED → GREEN 对照

1. **缺口 1：没有真实根证据时仍产出可认领计划**
   - **根因**：`src/workbench/schedule/graph.ts:548` 原代码将 `options.workspaceRoots` 设为可选，省略时回退为 `workspaceKeyByBinding.set(bindingId, bindingId)`，跳过 `resolveVerifiedRealRoot` 与 `verifyScopeWithinRealRoot`，仍返回 `RunPlan`。
   - **RED（`15:04:16Z`）**：新增用例「缺少真实根映射或缺少任一引用绑定时以 invalid-root 拒收，不产出可认领计划」在省略 `options` 时抛出 `AssertionError: expected undefined to be an instance of ScheduleCompileError`（未抛出 `invalid-root` 而产出了 `RunPlan`）。同用例同时覆盖省略 `workspaceRoots`、空映射 `{}` 与仅含主根而缺少步骤引用绑定 `root-wt-b` 四种缺证据路径。
   - **修复（Serena S4 `replace_symbol_body`）**：将 `CompileRunOptions.workspaceRoots` 与 `compileRun` 第 5 参数 `options` 改为必填，删除未校验回退分支；运行时缺失 `options`、缺失 `workspaceRoots`、缺少 `project.rootBindingId` 或缺少任一步骤引用的 `workspaceBindingId`（含原型安全 `hasOwnProperty` 校验与空路径）均抛出既有固定原因码 `ScheduleCompileError('invalid-root')`；保留原有真实根校验、软链别名归并到不透明 `ws-<sha256前16位>` 键及零绝对路径输出。
   - **GREEN（`15:05:37Z` / `15:06:18Z`）**：全部 4 种缺证据分支精确抛 `invalid-root`，补齐隔离临时真根与软链别名后正常归并且 `RunPlan` 序列化不含绝对路径。

2. **缺口 2：已标记 `ready` 的单元直接放行，未核对必经前置与人工入口（含同类写锁排查）**
   - **根因**：`src/workbench/schedule/graph.ts:917` 原 `promoteReadyTasks` 对 `current === 'ready'` 走了提前返回捷径，跳过了 `allDepsSucceeded` 与 `manualApprovals` 校验；同步排查发现同类隐患：原预扫描循环把未经复核的 `current === 'ready'` 写单元提前加入 `busyWriteWorkspaces`，同时捷径分支未核对同工作区 `running` 写单元冲突。
   - **RED（`15:04:16Z`）**：
     - 缺口 2a 用例（合成手动下游 `test` 在状态表中已有 `ready`，但必经前置 `quality-review` 处于 `running` 或 `failed`）：断言失败 `expected [ 'spec-followup', 'test' ] to strictly equal [ 'spec-followup' ]`，`test` 被错误列入 `readyUnitIds`。
     - 缺口 2b 用例（合成手动下游 `test` 在状态表中已有 `ready`，全部必经前置已 `succeeded`，但未提供人工确认）：断言失败 `expected [ 'test' ] to strictly equal []`，`test` 被错误列入 `readyUnitIds`。
   - **修复（Serena S4 `replace_symbol_body`）**：`busyWriteWorkspaces` 预扫描仅收集跨运行 `activeWriteWorkspaces` 与本运行 `current === 'running'` 的写单元；主循环移除 `if (current === 'ready')` 跳过分支，令 `pending`、`waiting-manual`、`ready` 统一经过 `allDepsSucceeded` → `manualApprovals` → `busyWriteWorkspaces` 三道校验，不满足前置撤回为 `pending`，手动缺确认转为 `waiting-manual` 并记入 `blockedManualUnitIds`。
   - **GREEN（`15:05:37Z` / `15:06:18Z`）**：缺口 2a 与 2b 全部通过，非法 `ready` 均未列入 `readyUnitIds`。

## 兼容用例与回归验证

1. **既有 15 项用例无退化、未失区分力**：统一通过测试辅助 `createCompileOptions` 传入由 `makeProjectRepo` 现建、随 `afterEach` 清理的隔离临时真根；15/15 在 `task5-rework-red` 与 `task5-rework-green` 全通过，且各自原本的缺人、循环、重复实例、越权、跨运行依赖、路径穿越、软链逃逸、正文拒收断言均原样保留；并在不可变性用例中新增篡改 `workspaceRoots` 不影响已编译快照及不含物理路径的核验。
2. **已有合法 `ready` 与独立并行分支兼容**：
   - `spec-followup`（合法已有 `ready`，前置 `spec-review` 已 `succeeded`）在兄弟分支 `quality-review` 处于 `running` 或 `failed` 且下游 `test` 被撤回时，仍保持在 `readyUnitIds` 中不受误阻；
   - 并行双审中 `spec-review` 已有合法 `ready`、`quality-review` 处于 `pending` 且 `dev` 已 `succeeded` 时，两者同时出现在 `readyUnitIds`；
   - 合成手动下游 `test` 已有 `ready`、前置全成功且传入合成确认输入 `manualApprovals: new Set(['test'])` 时，正常保持在 `readyUnitIds`（仅验证接口边界，不新增真实批准流程、不将合成夹具称为批准凭据）。
3. **活动写冲突与同类防污染验证**：
   - 同工作区写单元 `dev-a` 处于 `running` 时，状态表误标 `ready` 的 `dev-b` 被撤回为 `pending`，不进 `readyUnitIds`；
   - 误标 `ready` 的非法写单元 `dev-b` 被撤回后，不会污染 `busyWriteWorkspaces` 或误阻同工作区合法可就绪的 `dev-a`。

## 构建验证结果

- 时间（UTC）：`2026-12-12T15:06:19Z`
- 实际命令：
  ```bash
  export PATH="/usr/local/bin:$PATH"
  (cd "/Users/ma/cache/AI/Baton/.worktrees/v1.0" && pnpm build 2>&1)
  ```
- 真实结果：`tsc -p tsconfig.json` 严格类型编译零错误，真实退出码 `exit=0`（`head=6843458`，工作区干净）。
- 日志路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261212T150619Z-task5-rework-verify-build.log`
- 是否进入 `test-run` 账本：**否**（`pnpm build` 本身不产出测试数量，故单独验证并落盘构建日志，未写入 `test-run` 账本）。

## Expected 对照

| 验收项 | 返工后实现与证据 | 状态 |
|---|---|---|
| 缺真实根映射或缺少任一引用绑定时不产出可认领计划 | `compileRun` 强要求 `options.workspaceRoots` 覆盖 `project.rootBindingId` 与所有步骤 `workspaceBindingId`，缺失一律抛既有固定原因码 `invalid-root` | ✅ |
| 有映射时保留真实根校验、别名归并且计划不含绝对路径 | `resolveVerifiedRealRoot` + `verifyScopeWithinRealRoot` + `workspaceKeyForRealRoot` 保持不变，软链别名仍归并串行，断言验证 `JSON.stringify(plan)` 不含物理路径 | ✅ |
| 仅用隔离临时根与合成输入，不接新登记来源、不扫描用户项目、不读宿主配置 | 全部根证据由测试调用方用 `mkdtempSync` 创建并显式传入，`graph.ts` 零宿主配置读取、零项目扫描、零新登记源 | ✅ |
| 状态表已有 `ready` 但前置未成功或手动缺确认均不得列入 `readyUnitIds` | `promoteReadyTasks` 取消 `ready` 绕过捷径，统一复核 `allDepsSucceeded`、`manualApprovals` 与 `busyWriteWorkspaces` | ✅ |
| 合法已有 `ready`、未受影响并行分支与活动写冲突均保持正确 | 新增与既有 18 项用例全部通过，且验证非法 `ready` 写单元不反向误阻合法写单元 | ✅ |
| 保留 `a89e8ff` 历史、仅改任务 5 三个文件、本地中文提交且工作区干净 | 新增修复提交 `6843458` 位于 `a89e8ff` 之上，3 文件 diff，`git status --short` 为空 | ✅ |

## Ruling

- `Task 5: Ruling: 为满足真实根核验与同工作区写互斥硬约束，将 compileRun(flow, team, project, backend, options) 的第 5 参数 options 及其 workspaceRoots 映射改为必填调用前提，彻底移除缺映射时以绑定字符串充当 workspaceKey 的未核验回退；缺失映射、空映射或缺少任一引用绑定一律抛出既有固定原因码 invalid-root，物理路径仅用于编译期 realpathSync/软链归并与范围防逃逸校验，绝不写入不可变 RunPlan 快照。此前提不引入新登记来源、不扫描用户项目、不读宿主配置；后续调用者（任务 6 调度测试夹具、任务 11 本机协调、任务 16 项目探针、任务 17 阶段入口）调用 compileRun 前必须显式传入由各自隔离夹具或已核验项目根绑定提供的 workspaceRoots 映射 — 计划任务 5 要求校验真实根并串行同工作区写入，允许无根证据产出同类型 RunPlan 会使指向同一物理根的两个绑定 ID 绕过互斥 — 若未来需要与尚未解析本地根的只读预览共用结构检查，应单拆无认领能力的预览校验函数，不得放宽 compileRun 的真实根前提。`

## 4.5 自检清单

- **📊 证据摘要**：
  - 本轮新增命中行（去重）：`S1`、`S2`、`S4`、`G1`、`G2`（`S5` 由段协调者负责）
  - JSONL 绝对路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task5-dev-worker.jsonl`
  - 本轮新增行号范围：`L28–L47`（时间 `2026-12-12T15:02:39Z` 至 `2026-12-12T15:06:18Z`，保留原 `L1–L27` 未覆盖；总行数 `47`）
- **✅ 铁律合规性声明**（本轮新增 `L28–L47` 逐行映射；原 `L1–L27` 保持不变）：
  - `G1` → L28, L30, L46, L47（`graphify affected` 返工前定范围与改后回图验证）
  - `G2` → L29（`graphify explain promoteReadyTasks`）
  - `S1` → L31, L32, L33, L34, L43, L44, L45（Serena `find_symbol` 含 `include_body=true` 取体与改后 `get_symbols_overview` / `find_symbol` 核验）
  - `S2` → L35, L36（Serena `find_referencing_symbols` 核验 `promoteReadyTasks` 与 `CompileRunOptions` 引用）
  - `S4` → L37, L38, L39, L40（已完整查阅 `iron-law-serena.md`，全部现存符号修改均通过 Serena `replace_symbol_body` 完成）
  - `NA` → L41, L42（改后 Serena `get_diagnostics_for_file` 零错误/零警告）
  - 既有首轮记录（`L1–L27`，保留）：`S1` → L3, L8–L10, L17–L21；`S2` → L11–L13, L22–L23；`G1` → L14–L16, L25；`G2` → L4–L7, L24；`NA` → L1, L2, L26, L27；`S5` 留交段协调者执行共享语义验收。
- **⛔ 硬停标记**：无（全部返工缺口、S4 符号编辑、RED→GREEN、兼容验证、构建检查与提交约束均已满足）。
