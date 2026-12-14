# Phase 2 Task 11 D3 返工报告：打通不依赖 Orca 的团队执行与人工待办（隔离验证）

## 1. 结论

- **结论**：`DONE_WITH_CONCERNS`
- **说明**：本次 D3 返工的 5 项缺口（测试清理保护、显式协调与转派/取消/重试边界、真实载荷签名绑定与不可伪造产物能力引用、批准目录软链防扩权与冷启动持久化防覆盖/损坏拦截、并发名额唤醒与 `startRun` 并发去重）均已按「真实行为红灯 → 最小精准修复 → 同类与正常分支防回归核查 → 本地中文提交 → 同一干净提交重验」完成闭环。
- **保留关注点（与原任务隔离边界一致）**：本次按任务约束仅在私有临时目录与隔离替身中验证，未触碰真实用户会话/宿主配置/凭据、未执行真实 CLI 外部产品联调、未动暂缓的 Task 4 作者资产、未提前实现 Task 12/13，也未提前运行整套 `pnpm test`。另记录 1 次迭代过程中观察到的原仓既有用例 `tests/e2e/final-regressions.test.ts:92`（`closing during config preparation never spawns a runner`）微任务偶发抖动（未改动该文件，干净提交重验已通过）。

## 2. 提交与改动范围

- **代码工作区**：`/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`，提交后工作区干净，未 push、未 merge）
- **原任务基点**：`ba806fe2c9b3af9f93f0c51f9328cc1e08feee6d`
- **返工基点（保留初交提交）**：`83cf2e977eaa9c916fb001753154c9cae6b55894`
- **本次返工提交**：`83cf2e9..3c3f158`（完整哈希 `3c3f15804923d9847eb9aa113f38a9fb67c9c017`）
- **改动文件（4 个）**：
  - `src/workbench/execution/local.ts`
  - `src/workbench/execution/handoff.ts`
  - `src/workbench/execution/coordinator.ts`
  - `tests/workbench/no-orca.test.ts`
- **边界保持**：未修改 `src/workbench/service.ts`、`plan.md`、`spec.md`、`progress.md` 或初交报告 `super-dev-phase2-task11-report.md`；未手写 SDD 账本，未派发子代理。

## 3. 开局门禁自检（独立复验）

- `graphify=ACTIVE`：`graphify query --help` 退出 0（L152）。
- `serena=ACTIVE`：`initial_instructions` 明确绑定当前工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（L153）；受限探针 `find_symbol(relative_path="src/workbench/contracts.ts", name_path_pattern="/parseFrame")` 返回真实符号与一致工作区路径（L154）。
- `evidence_mode=manual(unknown_host)`：沿用本任务证据日志 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task11-dev-worker.jsonl` 顺序追加（返工单独行范围 `L152–L217`）。

## 4. 四类红灯阶段清晰区分与 RED → GREEN 对照

为避免把夹具调试、接口占位与真正业务行为红灯混淆，明确区分为四层：

| 阶段 | 性质 | 日志路径 | 结果与定位 |
|---|---|---|---|
| 初交前 6 次夹具预跑 | 夹具对齐（不计作业务红灯） | `20261213T010752Z` / `010813Z` / `010830Z` / `010854Z` / `010905Z` / `010928Z-task11-red.log` | 依次对齐 `ProjectRef.rootBindingId`、`workspaceRoots` 对象形态、`.git` 根标记、`lead` 写范围与 IPC 握手字段 |
| 初交接口/占位红灯 | 接口 stub 缺失红灯 | `20261213T010944Z-task11-red.log` | `tests=22 failures=8`：由未实现 stub 抛 `not-implemented` 与缺 `attachCoordinator` 触发 |
| 返工缺口 1 清理红灯 → 绿灯 | **无真实进程纯合成行为红灯 → 绿灯** | 红：`20261213T013204Z-task11-rework-cleanup-red.log`<br>初绿：`20261213T013323Z-task11-rework-cleanup-green.log`<br>干净重验：`20261213T015022Z-task11-rework-cleanup-green.log` | 红灯 `tests=12 failures=2 skipped=10`：截获 2 次对已退出/已取消裸 PID 的 `process.kill`、未出审计文件漏管与多沙箱 `PATH` 残留 → 干净重验 `tests=16 failures=0 skipped=14 dirty=false` |
| 返工缺口 2–5 业务红灯 → 绿灯 | **真实业务行为红灯 → 绿灯**（原聚焦命令） | 红：`20261213T013426Z-task11-rework-red.log`<br>迭代：`20261213T014305Z` / `014723Z` / `014748Z` / `014803Z`<br>干净重验：`20261213T015023Z-task11-rework-green.log` | 红灯 `tests=30 failures=4`：分别精准命中 `advanceRun` 绕过显式协调启动 `dev`、`signCoordinatorAction` 冒号拼接碰撞、目录软链替换未抛错、`maxConcurrency=1` 同步启动失败未唤醒 `review-quality` → 干净重验 `tests=30 failures=0 errors=0 skipped=0 dirty=false` |

> 注：中间迭代日志 `20261213T014723Z-task11-rework-green.log` 在加强缺口 2 断言后暴露出前序 `devAttempt2` 未结束导致跨运行工作区写锁阻塞 `plan2.dev` 停在 `pending`（随即先完成 `devAttempt2` 使 `plan2.dev` 真正进入 `ready` 再验 `reattachRun` 拦截）；`20261213T014748Z-task11-rework-green.log` 出现 1 次原仓既有用例 `tests/e2e/final-regressions.test.ts:92` 微任务偶发失手，随后复测 `014803Z` 与干净提交重验 `015023Z` 均 30/30 全通过。

## 5. 逐缺口修复、同类排查与防回归证据

### 缺口 1：先保护测试清理，杜绝裸 PID 盲杀与 PATH 污染
- **根因**：旧测试通过扫描审计文件收集裸 PID 并在 `afterEach` 里直接调用 `process.kill`，对已退出/已取消进程存在 PID 复用误杀风险，且进程在写出审计文件前失败会漏管；多沙箱顺序还原 `PATH` 会把环境留在已回收目录。
- **修复**：
  - `src/workbench/execution/local.ts`：`LocalExecutorOptions` 增加可选 `onChildSpawned` 回调，在 `spawn` 成功返回时同步交出真实 `ChildProcess` 句柄。
  - `tests/workbench/no-orca.test.ts`：彻底移除 `spawnedPids` 与裸 `process.kill`；新增 `SandboxCleanupController`，仅追踪当前测试创建且未退出的真实句柄，收到 `exit`/`close` 立即注销，回收时只对存活句柄发 `SIGTERM`（超时升 `SIGKILL`）并等待全部退出后再将自建 `/tmp/b11-*` 临时根 `rename` 移入 `~/.Trash/`，多沙箱 `PATH` 按 LIFO 逆序精确还原（含初始 `undefined` 场景）。
- **验证**：未跑旧集成用例前先跑纯合成无真实进程红灯（`013204Z`）→ 改造绿灯（`013323Z`）→ 干净提交重验（`015022Z`，`dirty=false`）。

### 缺口 2：补齐显式协调与转派/取消/重试边界
- **根因**：`advanceRun` 与 `reattachRun({ advanceReady: true })` 直接按 `rootOnly=false` 推进，绕过显式协调模式（`autoDispatchReady: false`）下的 `delegateTask` 原会话认证；`cancelTask` 在检查终态与身份前先调 `executor.cancel` 可能误杀仍存活的已完成主会话；`retryTask` 仅比对 `attemptId` 后静默以当前项目覆盖调用方传入的 `projectId`。
- **修复**：
  - `src/workbench/execution/coordinator.ts`：引入受限 `0600` 持久化状态 `local-coordinator-state.json` 持久化 `runDispatchModes`（`'auto' | 'explicit'`），在 `startRun`、`advanceRun`、`reattachRun`、`approveManualStage`、`cancelTask`、`#processAttemptEventLocked` 全路径统一经 `#effectiveDispatchMode(runId)` 强制执行既定策略；即使重启后新协调器默认 `autoDispatchReady: true`，原显式运行的 `reattachRun({ advanceReady: true })` 与 `advanceRun` 仍不得启动下游。
  - `cancelTask` 与 `retryTask` 在 `#withRunLock` 锁内先验证可信原会话、完整 `projectId/runId/taskId/attemptId` 与允许状态，再执行 `executor.cancel` / `scheduler.retry`；已终结尝试直接返回 `reject(attempt-already-settled)` / `ignore(duplicate-terminal)` 绝不误杀存活会话，错项目或被替换旧 `attemptId` 一律抛 `identity-mismatch` 且零停止/零启动副作用。
- **同类排查与防回归**：同步检查 `approveManualStage`、`delegateTask`、`locateTaskOrigin` 均已校验项目与运行一致性；验证自动模式、手动门禁与合法协调者在 `plan` 成功后仍可正常 `delegateTask`/`cancelTask`/`retryTask` 管理下游。

### 缺口 3：绑定真实授权内容，不以引用作身份
- **根因**：原证明载荷仅冒号拼接部分字段且未绑定相对路径、接收者集合及派发约束，既存在含冒号 ID 拼接碰撞，又允许持同一证明替换目标路径或扩大接收者；`#usedNonces` 仅驻留内存，重启后旧证明可重放；`handoff.ts` 仅凭字段相等的公开 `Ref` + 句柄即返回路径，且 `authorizeAttempt` 未阻止外部自报 `Claim` 扩权。
- **修复**：
  - `src/workbench/execution/coordinator.ts`：`buildCoordinatorActionPayload` 与真实生产签名函数 `signCoordinatorAction` 升级为带版本号的规范 JSON v2 数组编码（覆盖 `controlEpoch`、完整目标四元组与 `requestId`/`artifactHandle`/`relativePath`/`allowedConsumerTaskIds`/`expectedRoleId`/`expectedCli`/`expectedBackend`/`requestedPermissions`/`artifactHandles`）；各控制方法入口先冻结输入确保验签与消费使用同一份不可变快照；`local-coordinator-state.json` 每次启动单调递增 `controlEpoch` 并落盘，重启后旧证明一律报 `replay-detected`；新增 `authenticateArtifactRef(auth)` 经实时原会话验签、活体校验与非终态核对后签发不可伪造授权引用。
  - `src/workbench/execution/local.ts`：新增 `isAttemptLiveSync(ref)` 同步核验进程存活与未吊销/未替换。
  - `src/workbench/execution/handoff.ts`：移除全局明文 `Ref` 映射，改用私有 `authority` 令牌门禁（拦截外部直接对 `authorizeAttempt` / `issueAuthorizedRef` / `registerArtifact` 传入自报 `Claim`）+ 模块私有 `WeakMap` 绑定不可伪造 `Readonly<Ref>`（序列化仅含 4 个标准公开 `Ref` 字段，零秘密/目录/正文）；保留简报双参 `resolveArtifact(ref, handle)` 接口，解析时同步核对私有 `WeakMap` 能力与实时 `verifyAttemptActive`；失败/取消/被替换旧尝试立即撤销授权，`reattachRun` 绝不无条件复活已撤销或已退出尝试，同时保留合法下游交接与重启恢复。
- **验证**：用例直接测试生产函数 `signCoordinatorAction` 防冒号碰撞、防路径/接收者/句柄篡改、重启后旧 `controlEpoch` 拒收、复制普通 `Ref` 与外部自报 `Claim` 拒收、失败后旧授权引用立即失效以及重启不复活已失败尝试。

### 缺口 4：校验原批准范围，不随目录软链扩大；冷启动持久化不丢旧运行且不静默掩盖损坏
- **根因**：`isWithinAllowedScopes` 对 `scope` 再次 `realpathSync`，导致将整个 `artifacts` 目录替换为指向工作区内未授权 `private` 的软链后被第二条路径放行；冷启动创建新运行直接登记产物时未先加载磁盘既有授权，`persist()` 全量覆盖丢失旧运行尚未重附着的记录，文件损坏时也可能被覆盖或静默成功。
- **修复**：
  - `src/workbench/execution/handoff.ts`：删除 `isWithinAllowedScopes` 对 `scope` 的二次 `realpathSync`，只对照原批准字面规范范围；`resolveAndVerifyPath` 对任何改写路径前缀的目录软链（含中间段与目录本身）保守抛 `HandoffError('scope-denied')` 且不读正文。
  - 新增幂等 `#ensurePersistedLoaded()` 与 `registerAndPersistArtifact()`；写盘前强制先加载并合并磁盘既有记录；磁盘文件损坏时标记 `#persistenceCorrupted`、抛 `HandoffError('store-corrupted')`、回滚内存新增且绝不覆写损坏文件。
- **验证**：覆盖整目录 `artifacts -> private` 软链替换后的登记、启动列出、解析、重启重附着四路径保守拒绝且零正文泄露；验证冷启动新建运行登记产物后不丢旧运行授权；验证损坏 `local-handoff-artifacts.json` 抛 `store-corrupted` 且损坏文件内容原封保留。

### 缺口 5：并发上限下不丢失可运行分支与 `startRun` 并发去重
- **根因**：`#advanceLocked` 在同步启动失败后仍递增 `activeCount` 误占并发名额；`cancelTask` 确认取消释放名额后未唤醒同运行等候的独立分支；`startRun` 的 `requestId` 查重位于加锁与 `await registerRun` 之后，并发提交相同 `requestId` 不同 `runId` 会各自启动。
- **修复**：
  - `src/workbench/execution/coordinator.ts`：`#advanceLocked` 每次启动后依据最新 `RunView` 重算真实 `activeCount`，同步启动失败自然释放槽位、未知态保留占用；`cancelTask` 在 `accept && releaseLease` 后若运行处于 `auto` 模式则调用 `#advanceLocked` 立即唤醒等候的独立分支，不自动重试失败/取消分支且不提前放行汇合。
  - `startRun` 在首个 `await` 前同步检查并占坑 `#startRequests`（记录 `runId`、`planFp` 与共享 `pending` Promise，失败时精确回滚占位），并发提交同 `requestId` 异 `runId` 立即抛 `request-conflict` 且仅启动其一，同请求同计划仍幂等返回同一尝试。
- **验证**：`maxConcurrency=1` 下分别验证同步启动失败唤醒另一独立复核、无停止证明 `unknown` 期间保锁不超限、确认取消释放名额后立即唤醒另一独立复核（失败/取消不自动重试、汇合不放行），以及并发同 `requestId` 异 `runId` 互斥与同请求同计划幂等。

## 6. 干净提交 `3c3f158` 最终验证记录

| 检查项 | 命令 | 结果 | 证据日志 / 输出 |
|---|---|---|---|
| 清理保护纯合成用例 | `pnpm exec vitest run tests/workbench/no-orca.test.ts -t cleanupGuard` | PASS (`16 tests`, `2 passed`, `14 skipped`, `dirty=false`) | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T015022Z-task11-rework-cleanup-green.log` |
| 原聚焦命令（含 4 项新返工用例 + 原仓回归） | `pnpm exec vitest run tests/workbench/no-orca.test.ts tests/e2e/final-regressions.test.ts` | PASS (`30 tests`, `0 failures`, `0 errors`, `dirty=false`) | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T015023Z-task11-rework-green.log` |
| 9 组工作台关联回归 | `pnpm exec vitest run tests/workbench/{contracts,ipc,shell,graph,scheduler,recovery,local,claude-codex,pi-agy}.test.ts` | PASS (`151 tests`, `0 failures`, `0 errors`, `dirty=false`) | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T015030Z-task11-rework-regression.log` |
| 工程编译 | `pnpm build` (`tsc -p tsconfig.json`) | PASS (`exit=0`) | 干净提交 `3c3f158` 退出 0 |
| 测试文件严格类型检查 | `pnpm exec tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --strict --esModuleInterop --skipLibCheck tests/workbench/no-orca.test.ts` | PASS (`exit=0`) | 0 errors |
| 独立服务四文件编译锁 | 按 `scripts/workbench/package.mjs#stageService` 参数独立编译 `src/workbench/service.ts` 到 `/tmp/b11-lock-clean-*` 后移入废纸篓 | PASS (`LOCK_FILES=./contracts.js ./ipc.js ./service.js ./storage.js`) | 与 `desktop/runtime.lock.json` 四文件锁精确一致 |
| graphify 回图与影响面 | `graphify update .`、`graphify affected`、`graphify explain` | PASS (`1278 nodes, 3511 edges, 54 communities`) | JSONL `L204–L208` |
| Serena 静态诊断与引用核查 | `get_diagnostics_for_file(min_severity=2)`（4 个改动文件 + `service.ts`）与 `find_referencing_symbols` | PASS（全部返回 `{}`，0 错误） | JSONL `L190–L193, L209–L217` |

## 7. 修正后的裁决与残余限制

- `Task 11: Ruling:` 仅在隔离替身与私有临时目录中完成无 Orca 本机团队执行、显式/自动调度、规范载荷签名与跨重启防重放、不可伪造能力绑定双参产物定位、目录软链范围防扩权、冷启动持久化防覆盖及并发名额唤醒的全部隔离验证（`30/30` 聚焦用例与 `151/151` 工作台关联回归于干净提交 `3c3f158` 全绿），初交的 6 次夹具预跑与 `010944Z` 占位红灯不冒充行为红灯，真正行为红灯由 `013204Z` 与 `013426Z` 实证。
- **残余限制**：
  1. 按任务隔离边界，未对真实 `claude`/`codex`/`pi`/`agy` CLI、真实终端/焦点或宿主配置进行端到端真实产品联调；该部分留待后续获授权阶段验证。
  2. 未触碰暂缓的 Task 4 Super-X 作者资产，未提前实现 Task 12（原生工作台看板）与 Task 13（最终打包与总验收），未提前运行整套 `pnpm test`。
  3. 本机隔离测试执行中观察到原仓 `tests/e2e/final-regressions.test.ts:92` 存在 1 次微任务时序偶发抖动（未改动该文件，干净提交重验已通过），可供后续排查基线稳定性参考。
  4. `controlEpoch` 持久化于私有 `0600` 文件 `local-coordinator-state.json`，在未提供 `home` 的纯内存模式下使用进程内单调计数；跨重启防重放依赖于配置持久化 `home` 目录。

## 8. 子代理返回自检清单（四件套 4.5）

- **📊 证据摘要**：
  - 实际命中行（去重）：`G1`, `G2`, `S1`, `S2`, `S4`（另含预检/诊断/增量回图辅助记录 `NA`；`S5` 由主会话 `task-done` 执行）
  - jsonl 绝对路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task11-dev-worker.jsonl`
  - 行数：总计 `217` 行（初交 `L1–L151` 共 `151` 行；**本次返工单独行范围 `L152–L217` 共 `66` 行**，其中 `graphify` `10` 条、`serena` `56` 条）
- **✅ 铁律合规性声明**（本次返工单独行号映射 `L152–L217`）：
  - `G1` → `L155, L156, L157, L205, L206`
  - `G2` → `L158, L207, L208`
  - `S1` → `L159, L160, L161, L162, L163, L164, L213`
  - `S2` → `L165, L166, L190, L191, L192, L193, L214, L215, L216`
  - `S4` → `L167, L169, L171, L173, L175, L176, L177, L178, L179, L184, L185, L186, L187, L188, L189, L194, L195, L196, L197, L198, L199, L200, L201, L202, L203`
  - `NA`（开局复验、增量 `graphify update`、Serena 类型/导入片段与诊断验证）→ `L152, L153, L154, L168, L170, L172, L174, L180, L181, L182, L183, L204, L209, L210, L211, L212, L217`
- **⛔ 硬停标记**：无
