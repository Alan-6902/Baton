# super-dev Phase 2 Task 11 开发报告

## 结论

**DONE_WITH_CONCERNS**（隔离开发与测试验证范围 100% 达成；真实无 Orca 本地 CLI 协作联调与暂缓的 Task 4 上游 Super-X 资产接入不在本次授权内，单独列为未验证限制，不以隔离替身冒充真实端到端验证。）

## 门禁与工具状态声明

```text
📋 [Phase 2] 证据工具状态声明
- MAIN_REPO_ROOT = /Users/ma/cache/AI/Baton
- WORKSPACE      = /Users/ma/cache/AI/Baton/.worktrees/v1.0
- CURRENT_BRANCH = feature/v1.0
- serena   = ACTIVE
- graphify = ACTIVE
- evidence = manual(unknown_host)
- iron-law：命中行摘录 ✅
- 活体探测：serena ✅ / graphify ✅
本 Phase 将按 super-init/iron-law-graphify.md + super-init/iron-law-serena.md 执行。
```

- 诊断证据：`Serena initial_instructions` 明示激活项目 `v1.0` 于 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（`typescript, markdown, go`，session `2cd77c28`），与 canonical Git 根一致；`get_current_config` 未暴露；`find_symbol(relative_path="src/workbench/contracts.ts", name_path_pattern="/parseFrame", include_info=true, max_matches=1)` 返回精确定义 `function parseFrame(raw: unknown): StatusFrame`（L41–48，未附可选 Source URI，不编造 URI）。`graphify query --help` 退出 0。本宿主 `evidence-hook.py probe` 返回 `manual reason=unknown_host`，全部工具证据已逐次经 `evidence-append.py tool` 落盘。

## 提交与改动范围

- **提交范围**：`ba806fe..83cf2e9`
  - 基准：`ba806fe2c9b3af9f93f0c51f9328cc1e08feee6d`（`feature/v1.0`）
  - 最新：`83cf2e977eaa9c916fb001753154c9cae6b55894` — `feat: 打通不依赖 Orca 的本机团队执行、授权产物交接与人工待办`
- **仅改动原简报点名的 5 个文件**（`git status` 干净，`git diff --check` 零告警）：
  - Create: `src/workbench/execution/handoff.ts`（`resolveArtifact`、`ArtifactRegistry`、`HandoffError`、`isOpaqueHandle`）
  - Create: `src/workbench/execution/coordinator.ts`（`startRun`、`LocalCoordinator`、`createLocalCoordinator`、`signCoordinatorAction`、`CoordinatorError`）
  - Modify: `src/workbench/execution/local.ts`（`LocalExecutor.start` 增强能力与禁 Orca 校验、不透明引用环境与 `prepareLaunch`、`registerArtifactHandleProvider`、`getAdapterCapabilities`、`getAttemptBindingInfo`、`verifyAttemptProof`）
  - Modify: `src/workbench/service.ts`（`serveWorkbench` 无跨目录静态导入扩展 `CoordinatorFrameSink` 与 `ServiceHandle.attachCoordinator`）
  - Test: `tests/workbench/no-orca.test.ts`（`localTeam` 10 项全链路与对抗边界测试）
- 未改动 `src/core/protocol.ts`、`src/runners/registry.ts`、`src/workbench/ipc.ts`、计划、规格、账本、用户搁置点、排除规则或宿主配置；未碰暂缓的 Task 4 Super-X 资产。

## 测试运行摘要与日志

均使用进程内 `PATH="/usr/local/bin:$PATH"`（Node 26.5.0 arm64 / pnpm 10.23.0，离线）经 `test-run.py` 记录，未提前跑整套 `pnpm test`。

| 标签 | 命令 | 结果 | 工作树 | 日志路径 |
|---|---|---|---|---|
| `task11-red`（有效行为红灯） | `pnpm exec vitest run tests/workbench/no-orca.test.ts tests/e2e/final-regressions.test.ts` | FAIL 22 tests（8 failed / 14 passed / 0 errors） | `dirty=true` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T010944Z-task11-red.log` |
| `task11-green`（最终干净树） | `pnpm exec vitest run tests/workbench/no-orca.test.ts tests/e2e/final-regressions.test.ts` | **PASS 24/24**（0 failed / 0 errors / 0 skipped，4.6s） | `dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T012142Z-task11-green.log` |
| `task11-regression`（最终干净树） | `pnpm exec vitest run tests/workbench/{contracts,ipc,shell,graph,scheduler,recovery,local,claude-codex,pi-agy}.test.ts` | **PASS 151/151**（0 failed / 0 errors / 0 skipped，11.7s） | `dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T012201Z-task11-regression.log` |

补充独立校验（均在最终干净提交 `83cf2e9` 上通过，退出码 0）：
- `pnpm build`（`tsc -p tsconfig.json`）：退出 0；
- 严格类型检查 `pnpm exec tsc --noEmit ... tests/workbench/no-orca.test.ts`：退出 0；
- `src/workbench/service.ts` 独立四文件编译锁验证（模拟 `scripts/workbench/package.mjs#stageService`）：精确产出 `contracts.js`、`ipc.js`、`service.js`、`storage.js`，与 `desktop/runtime.lock.json` 一致（临时输出目录已移入 `~/.Trash/`）；
- Serena `get_diagnostics_for_file(min_severity=2)` 对全部 5 个新增/改动文件均返回 `{}`（零错误、零警告）。

## RED → GREEN 对照

1. **RED 阶段校正说明**：前三次预跑（`010752Z` / `010813Z` / `010830Z` / `010905Z` / `010928Z`）依次发现并修正测试夹具字段（`ProjectRef.rootBindingId`、`compileRun` 的 `workspaceRoots` 为记录对象、测试工作区 `.git` 根标记、`lead` 根角色 `writeScopes: []`、`ipc` 握手 `action: 'hello'` 及 UUID `requestId`），不将其计为业务红灯。最终干净红灯为 `20261213T010944Z-task11-red.log`：14 项既有 `final-regressions.test.ts` 全部通过，8 项 `localTeam` 全部在业务断言（`typeof service?.attachCoordinator === 'function'`、`CoordinatorError` 匹配、未实现 `startRun`）处明确红灯，零加载错误。
2. **GREEN 首轮调试**：`20261213T011442Z-task11-green.log` 暴露 3 项根因：① 生产代码 `LocalCoordinator.#withRunLock` 中 `tracked = next.finally(...)` 产生未捕获 rejection（修复为 `next.catch(() => {}).finally(...)`）；② 测试伪进程 `worker.mjs` 漏写 `StatusChannel` 协议 `action: 'auth'` 与 `version: 1, action: 'report'`；③ 两处测试在同 `sandbox.home` 重复起 `StatusChannel` 触发单实例防抢占 `EEXIST`（拆独立沙箱）。修复后 `20261213T011555Z-task11-green.log` 22/22 PASS。
3. **加固自审与复现修复**：补写 2 项对抗测试（`waiting-user` 防协调提前放行/替换进程伪造答复/非法产物句柄/原型保留字，以及服务重启 `reattachRun` 保留产物句柄与实时软链防逃逸）。`20261213T011905Z-task11-green.log` 复现 1 项真实产品缺陷：`#advanceLocked` 过滤 `task.entry !== 'auto'` 导致已获 `approveManualStage` 批准变成 `ready` 的手动单元被跳过未启动。修正 `#advanceLocked` 以 `task.state === 'ready'` 为准（未批准的 `manual` 单元在 `Scheduler` 内仍处 `waiting-manual`），`20261213T011930Z`（脏树）及 `20261213T012142Z`（干净提交 `83cf2e9`）均 **24/24 PASS**。

## Expected 对照

| 简报与交接要求 | 实现与验证证据 | 状态 |
|---|---|---|
| 创建 `coordinator.ts#startRun`、`handoff.ts#resolveArtifact`，修改 `service.ts#serveWorkbench`、`local.ts#LocalExecutor.start`，测试 `no-orca.test.ts#localTeam` | 5 文件精确就位，旧 CLI 锚点未动，`final-regressions.test.ts` 14/14 PASS | ✅ 达成 |
| 无 Orca、PATH 无 Orca、禁止调用其进程并证明不调用 | 隔离 PATH 无 Orca、诱饵 `orca` 哨兵零调用；`LocalExecutor` 剥离 PATH 中含 `orca` 段、拦截 `orca` 可执行文件（含软链解引用）及 `ORCA_*` 变量；`startRun` 拒绝 `backend: 'orca'` 且不暗换 `local` | ✅ 达成（隔离） |
| 模拟主会话、开发、两个独立复核和唯一一次汇合 | `claude`（`rootSafe` 主会话与汇合）→ `codex`（开发）→ `pi` + `agy`（双审独立 `contextId`/`attemptId`/`sessionId`/`bindingId`）→ 仅触发 1 次 `joinTriggers` 并启动 1 次汇合 | ✅ 达成（隔离） |
| 一项等人（`waiting-user`）时下游不启动；只有原会话完成答复才继续 | `dev` 或任一复核进入 `waiting-user` 时下游与汇合保持 `ready === false`；拒绝 `approveManualStage` 跳过、提前 `delegateTask`、`retryTask` 抛弃及进程替换后用原私钥伪造完成；仅原进程经鉴别状态通道答复并 `succeeded` 后推进 | ✅ 达成（隔离） |
| 绑定每运行唯一执行方；复用调度/认领、四种适配能力与已鉴别状态通道 | `startRun` 固定 `backend='local'` 并预检 `launch`/`statusChannel`/`rootSafe`（拒 `codex` 任根、拒无状态源 `pi`）；认领走 `Scheduler.claim`（仅 `fresh=true` 启动）；状态回传经 `StatusChannel` 实时核验来源与实例 | ✅ 达成（隔离） |
| 请求、任务引用、会话 ID、权限自报不等于已认证原会话；拒绝非法转派 | 所有控制动作要求存活原尝试的 `0600` 私钥 HMAC 签名 + 实时活体核验 + 防重放 `nonce`；权限仅取自持久化不可变 `RunPlan`，忽略自报；拒非协调角色、错角色/CLI/后端/越权/未登记或越界句柄、原型保留字及已退出会话 | ✅ 达成（隔离） |
| 产物定位只对已授权根和句柄有效，拒绝跨界及软链逃逸，不读正文 | `LocalExecutor` 仅传不透明句柄 `BATON_ARTIFACT_HANDLES`；`resolveArtifact` 不读任何文件字节，登记与解析双阶段实时核验真实根、逐段软链、悬空外链、TOCTOU 后置替换及 `readScopes`；验证快照、绑定文件、IPC 帧及错误均零正文泄露 | ✅ 达成（隔离） |
| 并发上限、取消确认、失败后显式重试、重新附着 | `maxConcurrency=1` 串行分批启动双审；无停止证明时 `cancelTask` 报 `verify(stop-unproven)` 保锁并拒普通 `cancelled` 帧与重试，有 `stop-proven` 才解锁；失败不自动重试，显式重试生成新尝试并拦截旧尝试迟到回报；窗口断线与独立服务重建后 `reattachRun` 恢复对账与产物授权、零重复启动并接收原会话后续回报 | ✅ 达成（隔离） |
| 保留独立服务运行时锁与旧 CLI 边界，不给界面任意命令或路径能力 | `service.ts` 零跨目录静态导入，四文件编译锁与 `desktop/runtime.lock.json` 一致；`ipc.ts` 动作白名单保持 `health`/`subscribe`；`ipc.test.ts` 15/15、`shell.test.ts` 3/3、`final-regressions.test.ts` 14/14 全部通过 | ✅ 达成 |
| 授权后验证无 Orca 真实本地协作 & 核实上游 Super-X 资产契约 | **未授权、未验证**：本次未启动真实 AI 会话/终端/宿主写入，未读取或假定暂缓的 Task 4 Super-X 资产可用；需另行授权后实测 | 🟠 未验证（受限） |

## Ruling

- `Task 11: Ruling:` 在 `src/workbench/execution/handoff.ts` 与 `src/workbench/execution/coordinator.ts` 落地无 Orca 本机团队协调与授权产物交接，并按四文件编译锁约束仅以无跨目录静态导入接口 `CoordinatorFrameSink` / `ServiceHandle.attachCoordinator` 扩展 `src/workbench/service.ts#serveWorkbench`，同时扩展 `src/workbench/execution/local.ts#LocalExecutor.start` 与服务端内部 HMAC/活体核验 `verifyAttemptProof` — 遵循计划 Task 11 契约、账本第 200 行四文件锁与第 5 段交接安全边界，确保密钥不出 `LocalExecutor`、控制权完全锚定在存活且经 `RunPlan` 授予 `'coordinate'` 权限的真实尝试、且 `service.ts` 独立编译仍精确保持四文件 — 风险与限制：控制动作防重放 `nonce` 集合目前为进程内记忆，重启前已签发且原协调进程仍存活的旧证明在重启后尚未持久化去重；若未来需要跨重启防控制动作重放或接入 `OrcaExecutor`（Task 12），需在 `coordinator.ts` 按后端路由表扩展并持久化 `nonce` 状态，不得放宽唯一执行方绑定。
- `Task 11: Ruling:` 全部测试仅基于合成流程、无 Orca 隔离 PATH、诱饵 `orca` 哨兵及遵循 `NativeSession`/`SessionHost` 契约的隔离伪进程完成；未启动真实 Claude/Codex/Pi/agy 会话、未操控真实终端、未接触暂缓的 Task 4 Super-X 作者资产 — 依据账本第 219–220 行及第 5 段交接约束 — 风险与限制：真实无 Orca 本地多 CLI 协作、真实窗口交互定位与上游 Super-X 可分发接入契约仍待单独授权后实机验证，不能以本次隔离测试通过宣告真实端到端已验证。

## 📊 证据摘要

- 实际命中行（去重）：`G1、G2、S1、S2、S4`（`S5` 留交主会话在 Task 收尾时对 `ba806fe..83cf2e9` 执行）
- JSONL 绝对路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task11-dev-worker.jsonl`
- 总行数：`151`（`graphify`: 12 条，含 P.3 探针 1 条 + G1 8 条 + G2 3 条；`serena`: 139 条，含 P.3 探针 2 条 + S1 91 条 + S2 6 条 + S4 26 条 + 局部 `replace_content`/诊断 NA 14 条）

## ✅ 铁律合规性声明

以下行号均为 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task11-dev-worker.jsonl` 的实际物理行号：

- `G1` → 4-6、9-10、139-141（8 条）
- `G2` → 7-8、142（3 条）
- `S1` → 11-18、21-95、100-101、112-115、117-118（91 条）
- `S2` → 19-20、148-151（6 条）
- `S4` → 96-99、104-107、109-111、116、120-121、124、126-127、129-137（26 条）
- `NA` → 1-3（P.3 探针）、102-103、108、119、122-123、125、128、138（导入/私有字段 `replace_content`）、143-147（5 文件 `get_diagnostics_for_file` 诊断）（17 条）
- `S5` → 归主会话于 Task 11 验收阶段执行（dev-worker 未代跑）

## ⛔ 硬停标记

无未解决硬停。真实无 Orca 本地 CLI 联调与暂缓的 Task 4 Super-X 资产接入不在本次授权范围内，已如实单独列出为未验证项。
