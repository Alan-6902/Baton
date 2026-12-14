# Task 8 D3 返工报告：接收时实时身份核验、保守停止证明与独立服务重启续接

**结论：DONE。** 已在 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）修复 D3 验收指出的全部三项缺口，初次报告 [super-dev-phase2-task8-report.md](super-dev-phase2-task8-report.md) 与初次证据（第 1–89 行）均原样保留未覆盖。三项缺口及无头定位修正均先在基点 `bff46e0` 上复现真实业务断言红灯（5 项失败 / 原 9 项通过），随后仅在原任务 8 的 4 个文件内完成最小修复并提交 `bff46e0..a256d30`（任务总区间 `2141a4c..a256d30`）；干净工作树下 5 组聚焦测试共 **93/93 通过**，`pnpm build`、严格 `tsc`、四文件独立打包锁与全部 6 个文件 Serena 诊断均为零错误。

## 提交与范围

- **返工提交**：`bff46e0..a256d30`（完整 HEAD：`a256d3095e006e6e34fde95717d810372d5c21b2`，主题 `fix: 补齐接收时实时身份核验、保守停止证明与独立服务重启续接`）。
- **任务总区间**：`2141a4c..a256d30`（总基点 `2141a4c46f572e7bce77e1d9945b5eeed4cba7c2`）。
- **本轮变更文件（仅原任务 8 许可范围内 4 文件，未动 `contracts.ts` 与 `service.ts`）**：
  - `M src/workbench/execution/status-channel.ts`（+357/−145）
  - `M src/workbench/execution/tmux.ts`（+150/−31）
  - `M src/workbench/execution/local.ts`（+550/−135）
  - `M tests/workbench/local.test.ts`（+786/−2）
- **边界核对**：提交后 `git status --short --branch --untracked-files=all` 仅输出 `## feature/v1.0`；`git diff --check` 零警告；`service.ts` 独立编译产物仍严格为 `contracts.js`、`ipc.js`、`service.js`、`storage.js` 四文件（Task 3 打包锁零变化）；`/tmp/b8*` 零残留（测试与校验临时目录均核验属主与前缀后移入 `~/.Trash/`，全流程零 `rm`）；未改动计划、规格、账本、宿主配置、stash，未运行整套 `pnpm test` 或 `task-done`，未推送或合并。

## 三项缺口前后对照、修复方案与代价

| 缺口 | 修复前缺陷与红灯原始断言（基点 `bff46e0`） | 修复实现与绿灯验证（提交 `a256d30`） | 权衡与代价 |
| --- | --- | --- | --- |
| **1. 接收回报时实时身份成立 & 并发 `bindAttempt` 防双赢** | `handleConnection`/`handleReport` 仅查静态 `revoked`，需等 `observe` 才查 tmux；`bindAttempt` 在首次 `await` 两侧并发双赢（红灯：`expected [fulfilled, fulfilled] to have a length of 1 but got 2`）。 | 在 `status-channel.ts` 增加 `AttemptIdentityVerifier`、`verifyRecordLive` 与每尝试串行 `reportQueue`，在 `auth` 验签后及每条 `report`（含已有持久连接）接收当下实时核验 `LocalExecutor.#verifyLiveTarget`（启动期以 `launchGate` 衔接避免启动即报告竞态）：`'replaced'` 当场吊销（`excludeSocket` 让触发连接先回写 `rejected` 再断开）、不推窗口、不推进 `lastSeq`、不锁死 `terminalState`；`'unverifiable'` 拒收但不吊销，保留后续原持有者合法迟到通道。`bindAttempt` / `restoreAttemptBinding` 在首次 `await` 前用 `pendingAttempts` 同步占坑防双赢。 | 每条上报增加一次隔离 tmux/进程核验的少量开销，换取零窗口漏传与零依赖 UI 过滤的强身份边界。 |
| **2. 保守停止证明、未知取消保迟到通道、无头定位不谎报、无头异步 spawn 防护** | ①`readProcessStartTime`/`isSameProcessAlive` 将缺失出生时间、权限/查询失败混作 `false`/已退出（红灯：`missingStartInspect.status` 得 `'alive'` 预期 `'unverifiable'`）；②`cancel` 核验前先 `revoke()` 掐断合法迟到；③无头仅协调 ID 时 `focusOrigin` 错返 `'focused'`（红灯：得 `status: 'focused'` 预期 `manual-entry-required` + `verifiedActive: false`）；④无头 `spawn` 未监听异步 `error`。 | ①`tmux.ts` 落地 4 态 `probeProcess`（`'alive'\|'exited'\|'replaced'\|'unverifiable'`），`inspectTmuxPane` 增 `'unverifiable'` 状态，出生时间缺失或查询失败绝不判 `alive`/`exited`/`server-replaced`，`startTmuxSession` 缺出生时间即回滚；②`local.ts#cancel` 与 `waitProcessExit` 严禁核验前 `revoke`，仅确证 `'replaced'` 时吊销不发信号，`'unverifiable'`/`timeout` 不吊销不发 `SIGKILL` 保留原持有者迟到通道，仅确证 `'exited'` 才吊销并签发 `'stop-proven'`；③无头无 `coordinator.tmux` 返回 `manual-entry-required`（`verifiedActive: false`, `interactiveTerminal: false`），有真实 `coordinator.tmux` 经核验切换才返回 `focused`；④无头 `spawn` 等待 `'spawn'` 并监听 `'error'`，失败即吊销返 `failed/launch-failed`。 | 需依赖本机 `/bin/ps` 与内核 `kill(pid, 0)` 反馈，测试提供可选 `probeProcess` 钩子以可控复现暂时查询失败，生产默认走真实系统探针。 |
| **3. 独立服务退出重建续接鉴权 & 冷恢复交叉校验防覆写** | `statusChannel.close()` 退出时清零全部活跃 0600 密钥且无恢复入口（红灯：独立服务子进程 #2 拒绝原进程，得 `ok: false`）；冷恢复未做外层/receipt/内层 tmux/socket/workspaceRoots 交叉校验（红灯：同项目错配记录竟返 `'focused'`），损坏文件可被后续启动覆写。 | ①`statusChannel.close()` 受控退出默认只清内存密钥、保留活跃尝试的 `0600` 磁盘凭据文件（业务 `binding.revoke()` 或显式 `close({ revokeActiveBindings: true })` 才清零），新增 `restoreAttemptBinding` 在重启后以 `readPrivateFile`（`0600`/属主/非软链/32 字节）重建通道绑定并恢复 `lastSeq`/`lastSignature`/`terminalState` 与实时 `verifyIdentity`；②`LocalExecutor` 新增 `recover()` 与 `#validatePersistedEntry`，交叉核验 `workspaceRoots`/`workspaceKey`、`socketPath`、外层 `Ref`/实例/代次/句柄与 `receipt` 及内层 `tmuxBinding`、出生时间与跨条唯一性；任一错配或损坏即置 `#persistenceCorrupted = true`，拒聚焦、拒发信号、拒启动覆写，原磁盘字节纹丝不动；③独立 OS 子进程测试（`isolated-service-host.mjs`）装配真实 `serveWorkbench` + `createStatusChannel` + `LocalExecutor`，零共享内存重启续传、同号去重/冲突/错身份拦截、聚焦与取消全通过。 | `local-execution-bindings.json` 新增非敏感 `bindingId`/`configuredModelRef`/`lastSignature`/`terminalState`/`revoked` 字段（严禁秘密与正文）；受控退出需先 `flushPersistence()` 再关闭服务以保证最后序号落盘。 |

## 覆盖范围区分（受控退出 / 窗口重连 / 异常崩溃）与未实测项

- **已实证覆盖**：
  - **受控退出与独立服务重建（`SIGTERM`）**：已通过两个独立 OS 子进程（不同 PID、零共享内存对象，在临时私有 `HOME` 内由子进程装配真实 `serveWorkbench` + `createStatusChannel` + `LocalExecutor`）实证：子进程 #1 刷盘并受控退出后，原专属 tmux 伪交互进程存活；子进程 #2 恢复通道鉴权与绑定，原进程无需重发即可重鉴别续传 `seq=2 waiting-user` 给新订阅窗口，旧序号去重/冲突及错身份均被拦截，聚焦与停止证明取消继续成立。
  - **窗口断开与重连**：已实证窗口断连仅退订，不停止原任务，新窗口重连收到后续状态帧。
  - **冷恢复不可信文件保护**：已实证同项目两尝试错配、跨 `socketPath`、缺失 `workspaceRoots`、损坏 JSON 与正文污染均拒绝恢复/聚焦/发信号且绝不覆写磁盘原文件。
- **未实测项与边界限制（不扩大声明）**：
  - **异常崩溃（`SIGKILL`）**：受 Task 2“无路径所有权证明不盲删旧 socket”硬约束限制，若服务进程被 `SIGKILL` 强杀并残留 `workbench.sock`/`status.sock`，新服务重启会按安全边界拒绝抢占旧 socket 而非静默覆盖；本轮未引入盲删旧 socket 逻辑，仅实证受控退出重建与损坏绑定文件防覆写。
  - **真实外部宿主与 CLI**：所有运行实证均使用合成伪交互 Node 子程序、隔离专属 `tmux -S <abs_sock> -f /dev/null` 与可控 `probeProcess` 注入，**未接入也未实测 Claude Code、Codex、Pi、Antigravity（`agy`）任一种真实用户 CLI**，未接触默认 tmux 服务、真实用户终端、凭据或宿主 Hook 配置。
  - 未运行整套 `pnpm test`、桌面打包或 `task-done`（按边界交本段协调者执行 D2、S5、finish 与放行）。

## 测试运行与 RED → GREEN 记录

所有测试在进程内前置 `/usr/local/bin`（`Node v26.5.0`、`pnpm 10.23.0`、`tmux 3.7c`），全部经 `test-run.py run --scope focused` 记录（日志目录：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/`，无 `--baseline` 豁免）。

| UTC | 标签 | 命令与范围 | 结果与日志 |
| --- | --- | --- | --- |
| `2026-12-12T17:41:05Z` | `task8-rework-red` | `pnpm exec vitest run tests/workbench/local.test.ts`（`bff46e0` 基点仅改测试） | **RED**：`tests=14 failures=5 errors=0 skipped=0 exit=1 dirty=true`（无头聚焦错返 `focused`、并发 `bindAttempt` 双赢、缺失出生时间误报 `alive`、独立子进程重启续传失败、冷恢复错配误返 `focused`）。日志：`20261212T174105Z-task8-rework-red.log` |
| `2026-12-12T17:45:54Z` | `task8-rework-green` | 同上（首轮修复） | `tests=14 failures=2 errors=0 skipped=0 exit=1 dirty=true`（定位到吊销时应保留当前连接写回 `rejected` 后再断开，以及独立子进程受控退出前须先 `flushPersistence`）。日志：`20261212T174554Z-task8-rework-green.log` |
| `2026-12-12T17:47:13Z` | `task8-rework-green` | 同上（补齐缺口 2b 可控 `probeProcess` 用例） | `tests=15 failures=1 errors=0 skipped=0 exit=1 dirty=true`（前 14 项全过；第 15 项定位到测试夹具 `ignore-term` 尚未安装 `SIGTERM` 处理器前即发信号，已补 `seq=1` 就绪握手）。日志：`20261212T174713Z-task8-rework-green.log` |
| `2026-12-12T17:47:37Z` | `task8-rework-green` | 同上 | **PASS**：`tests=15 failures=0 errors=0 skipped=0 exit=0 dirty=true`。日志：`20261212T174737Z-task8-rework-green.log` |
| `2026-12-12T17:48:39Z` | `task8-rework-green` | 同上（补跨 socket/缺 `workspaceRoots` 断言后提交前复验） | **PASS**：`tests=15 failures=0 errors=0 skipped=0 exit=0 dirty=true`。日志：`20261212T174839Z-task8-rework-green.log` |
| `2026-12-12T17:48:55Z` | `task8-rework-green` | **干净树（`a256d30`, `dirty=false`）** `pnpm exec vitest run tests/workbench/local.test.ts` | **PASS**：`tests=15 failures=0 errors=0 skipped=0 exit=0`。日志：`20261212T174855Z-task8-rework-green.log` |
| `2026-12-12T17:48:59Z` | `task8-rework-ipc-regression` | 干净树 `pnpm exec vitest run tests/workbench/ipc.test.ts` | **PASS**：`tests=15 failures=0 errors=0 skipped=0 exit=0`。日志：`20261212T174859Z-task8-rework-ipc-regression.log` |
| `2026-12-12T17:49:00Z` | `task8-rework-recovery-regression` | 干净树 `pnpm exec vitest run tests/workbench/recovery.test.ts` | **PASS**：`tests=15 failures=0 errors=0 skipped=0 exit=0`。日志：`20261212T174900Z-task8-rework-recovery-regression.log` |
| `2026-12-12T17:49:02Z` | `task8-rework-scheduler-regression` | 干净树 `pnpm exec vitest run tests/workbench/scheduler.test.ts` | **PASS**：`tests=11 failures=0 errors=0 skipped=0 exit=0`。日志：`20261212T174902Z-task8-rework-scheduler-regression.log` |
| `2026-12-12T17:49:03Z` | `task8-rework-contracts-regression` | 干净树 `pnpm exec vitest run tests/workbench/contracts.test.ts` | **PASS**：`tests=37 failures=0 errors=0 skipped=0 exit=0`。日志：`20261212T174903Z-task8-rework-contracts-regression.log` |

- **干净树汇总**：5 组聚焦测试共 **93/93 通过**（0 失败 / 0 错误 / 0 跳过）。干净树 `pnpm build`（`tsc -p tsconfig.json`）退出 `0`；全 6 文件 `pnpm exec tsc --noEmit --strict --target ES2023 --module NodeNext --moduleResolution NodeNext --skipLibCheck` 输出 `TypeScript: No errors found`；`service.ts` 独立编译产物严格为 `contracts.js`、`ipc.js`、`service.js`、`storage.js`；提交后全部 6 个文件 Serena `get_diagnostics_for_file(min_severity=2)` 均返回 `{}`。

## Ruling

- `Task 8: Ruling:` 在 `status-channel.ts` 为每尝试绑定引入实时身份核验回调（`AttemptIdentityVerifier`）与 `pendingAttempts` 同步占坑，并在受控关闭 `close()` 默认保留活跃尝试的 `0600` 凭据文件、提供 `restoreAttemptBinding` 供重启后按私有文件恢复鉴权 — 缺口 1 与缺口 3 要求在接收回报当下阻断已替换进程并支持独立服务退出重建后无需重发继续收状态，且不把密钥写入快照、命令行或日志 — 若上层服务发生 `SIGKILL` 异常崩溃导致旧 socket 残留，仍须遵循 Task 2 所有权边界处理旧 socket，不以本次受控退出恢复代替异常崩溃静默覆盖。
- `Task 8: Ruling:` 在 `tmux.ts` 引入 4 态 `probeProcess`（`'alive' | 'exited' | 'replaced' | 'unverifiable'`）与可注入 `ProcessProbeFn`，`LocalExecutor.cancel` / `observe` / `waitProcessExit` 严格区分确证停止与查询失败/出生时间缺失，未知取消不提前 `revoke()` 绑定以保留原持有者合法迟到路径；无头单元仅持有协调 ID 而无实际可操作 `coordinator.tmux` 句柄时，`focusOrigin` 返回 `status='manual-entry-required'`、`verifiedActive=false` 而非 `'focused'` — 避免权限或短暂查询故障误签 `stop-proven` 解锁或误杀进程，并防止无头定位谎报界面聚焦动作 — 后续 Task 11/12 消费无头协调跳转时应按 `manual-entry-required`（无终端句柄）与 `focused`（已实证切换协调 tmux）分别展示。
- `Task 8: Ruling:` `LocalExecutor.#ensureLoaded` / `recover()` 在恢复前对 `local-execution-bindings.json` 执行整份交叉一致性校验（`workspaceRoots` + `workspaceKey`、`socketPath`、外层 `Ref`/实例/代次/句柄与 `receipt` 及内层 `tmuxBinding`、出生时间非空、跨条唯一性），发现任一错配或损坏即标记 `#persistenceCorrupted=true`、拒绝聚焦/发信号/覆写磁盘文件 — 防止同项目两尝试串绑或不可信文件被当成空状态覆写 — 代价是持久化文件损坏后该 `home` 下的 `LocalExecutor.start` 会保守拒绝启动直至故障文件被外部审计处置。

## 📊 证据摘要

- **本轮独立开局自检（P.1/P.3/P.5）**：`initial_instructions` 明确返回激活项目 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（session `4105af11`，语言 `typescript, markdown, go`）；`get_current_config` 未暴露；独立复跑 `/parseFrame` 探针返回 `function parseFrame(raw: unknown): StatusFrame`（`src/workbench/contracts.ts:41-48`）；`evidence-hook.py probe` 返回 `manual reason=unknown_host`，全部新证据经 `evidence-append.py tool` 追加落盘。
- **本轮实际命中行（去重）**：`G1`、`G2`、`S1`、`S2`、`S4`（`S5` 留交本段协调者独立核验落盘；本轮已完成提交后图回查及全部 6 文件引用与零诊断底层核验）。
- **证据 JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-dev-worker.jsonl`
- **行数与范围**：文件总计 165 行；**本次返工新增证据为第 `90–165` 行（共 76 行，UTC `2026-12-12T17:37:56Z` 至 `2026-12-12T17:50:13Z`）**；原有第 `1–89` 行属于初次交付，原样保留且不用于替代本轮证据。本轮 graphify 图查询 8 条，Serena 符号与诊断调用 66 次。

## ✅ 铁律合规性声明

| 命中行 | 本次返工证据物理行号（`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-dev-worker.jsonl` 第 90–165 行） |
| --- | --- |
| `G1` | 93、94、95、97、155、156（共 6 行） |
| `G2` | 96、154（共 2 行） |
| `S1` | 98–103、106–112、120–125、135–139（共 24 行） |
| `S2` | 104–105、157–159（共 5 行） |
| `S4` | 113–119（`tmux.ts` 7 次）、126–134 & 140–143（`status-channel.ts` 13 次）、144–149（`local.ts` 6 次；共 26 行） |
| `NA`（P.3 探针与诊断） | 90–92（P.3 探测）、150–153（提交前 4 文件诊断）、160–165（提交后 `a256d30` 全 6 文件干净树诊断；共 13 行） |
| `S5` | 交本段协调者独立落盘；本轮提交后全量图回查、引用与零诊断底层事实见 154–165 |

## ⛔ 硬停标记

无未解决的硬停。
