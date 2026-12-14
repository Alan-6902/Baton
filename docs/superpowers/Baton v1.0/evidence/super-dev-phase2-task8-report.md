# Task 8：本机原会话启动、状态回传和 tmux 定位

**结论：DONE。** 已在 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）完成本机每尝试鉴别状态通道、专属隔离 tmux 会话控制与原位定位、`LocalExecutor`（含共用 `Executor`/`CliAdapter` 契约）、`serveWorkbench` 状态通道挂载以及 `contracts.ts` 最小兼容 `Receipt` 定义。隔离探针与 `paneReuse` 等 10 项业务测试先红后绿，干净工作树 5 组聚焦验证共 88/88 通过，`pnpm build` 与严格 `tsc` 零错误，全部 6 个文件 Serena 诊断为空。本任务仅用隔离夹具与伪交互子程序证实本机机制，不代表任一种真实用户 CLI 已接入。

## 提交与边界

- **提交区间**：`2141a4c..bff46e0`（完整 HEAD：`bff46e00271a6426bbd1d61d50b1e1f0ffe887ca`，主题 `feat: 本机原会话启动、状态回传和 tmux 定位`）。
- **变更文件（共 6 个，均在交接许可范围内）**：
  - `M src/workbench/contracts.ts`（+39/−0）：按共同验收约定首次消费最小兼容新增 `RECEIPT_STATES`、`RECEIPT_REASON_CODES`、`Receipt`、`parseReceipt`，未改任何 Task 1 契约。
  - `M src/workbench/service.ts`（+69/−8）：扩展 `ServiceHandle` 与 `serveWorkbench` 可选 `ServeWorkbenchOptions`（`attachStatusChannel`、`subscriberCount`、`statusSocketPath`），不静态导入 `execution/*`，保持 `ipc.ts` 协议与 Task 3 四文件打包锁完全不变。
  - `A src/workbench/execution/status-channel.ts`（+680）：仅本机独立 `status.sock`、每尝试独立 32 字节 `0600` 凭据文件、HMAC-SHA256 挑战-应答、禁止正文污染、`attemptId + seq` 去重与单调守门、`bindAttempt`、`sendAttemptStatus` 及不自动改宿主 Hook 的持久通知计划声明。
  - `A src/workbench/execution/tmux.ts`（+762）：专属绝对 socket（`tmux -S <sock> -f /dev/null`）隔离启动、只读最小进程出生时间校验（`ps -o pid=,lstart=`，不读命令行参数）、窗格复用与服务重启识别、`focusOrigin` 四类定位区分、无 tmux 准备指引与外部终端手动入口。
  - `A src/workbench/execution/local.ts`（+1054）：共用 `Executor`/`CliAdapter`/`CliCapabilities`/`RegisteredCommand` 与 `LocalExecutor`（校验 `local` backend、`fresh` 首次派发权、并发防重、`rootSafe`、真实工作区 `workspaceKey`、防 Shell/越界 cwd/秘密入参、最小 `0600` 持久化冷恢复、`observe` 进程存活≠执行中、`cancel` 仅证实停止签发 `stop-proven`）。
  - `A tests/workbench/local.test.ts`（+1472）：覆盖隔离探针、`paneReuse`（RF2）、双候选、跨项目误绑定、未知/静默退出、通道鉴权/重放/正文污染/双通道隔离、`fresh`/防注入、对接 Task 7 调度器显式取消、四类定位与独立服务子进程退出重连。
- **边界核对**：提交后 `git status --short --branch --untracked-files=all` 仅输出 `## feature/v1.0`；`git diff --check` 零警告；未改动 `ipc.ts`、`storage.ts`、`schedule/*`、`runners/*`、`core/*`、`desktop/*`、`package.json`、计划、规格或账本；未操作用户 stash、排除规则、宿主 Hook/配置或外仓；未执行整套 `pnpm test`、`task-done`、push 或 merge；`/tmp/b8*` 零残留（所有临时沙箱与探针目录均核验属主与前缀后移入 `~/.Trash/`，全流程零 `rm`）。

## 真实隔离实验（【待验证】实证）

- **环境核验（无副作用）**：进程内前置 `/usr/local/bin`，实测 `Node v26.5.0`、`pnpm 10.23.0`、`/opt/homebrew/bin/tmux`（`tmux 3.7c`）。
- **前置隔离探针实证（实现前完成）**：
  1. 在私有 `0700` 短路径 `/tmp/b8p-*` 创建独立 `HOME` 与工作区，显式清除继承的 `TMUX`/`TMUX_PANE`/`TMUX_TMPDIR`，仅对专属绝对 socket 执行 `tmux -S <sock> -f /dev/null`，以伪交互 Node 进程验证。
  2. 探针 1（回收至 `~/.Trash/b8p-gWCm2t.*`）：实证 `new-session -d -P -F` 与 `new-window -P -F` 精确返回 `serverPid`、`sessionId`、`windowId`、`paneId`、`panePid`、`paneDead`；`select-window`/`select-pane` 成功将活跃焦点从 `@1` 切回 `@0`；并提前发现 `tmux 3.7c` 的 `respawn-pane` 不支持 `-P` 旗标。
  3. 探针 2（回收至 `~/.Trash/b8p-HJbofn.*`）：实证 `respawn-pane -k -t %0` 原位复用 `%0` 但更换 `panePid`；`set-option -p remain-on-exit on` 保留自然退出 `paneDead=1` 与退出码；`kill-server` 后同 socket 重建服务时 `serverPid` 变化而 `sessionId=$0`/`paneId=%0` 复用；`ps -o pid=,ppid=,lstart=` 仅取进程出生时间不取参数；`kill-server` 仅关闭专属 socket 服务，绝不接触默认 tmux 服务。
- **纳入自动化测试的隔离实证（`tests/workbench/local.test.ts`）**：
  - 明确区分 5 个实体：**独立测试服务进程**（`service.ts --bootstrap-fd3` 子进程）、**窗口客户端**（`workbench.sock` 订阅方）、**独立状态通道**（`status.sock` 每尝试鉴权）、**专属 tmux 服务**（`/tmp/b8t-*/t.sock`）与**受控伪交互进程**（`fake-cli.mjs`）。
  - 实证窗口断开订阅、独立服务实例关闭重启及独立服务子进程 `SIGTERM` 退出重启后，专属 tmux 原会话与受控进程均保持相同 `serverPid`/`paneId`/`panePid`/`paneStartedAt` 存活；重连新窗口继续收到后续经鉴别状态帧；新建冷恢复 `LocalExecutor` 拒绝重发且仍可精确往返聚焦原窗格。

## 测试运行与 RED → GREEN 对照

日志目录：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/`（全部经 `test-run.py run --scope focused` 记录，无 `--baseline` 豁免）。

| UTC | 标签 | 阶段与结果 | 日志 |
| --- | --- | --- | --- |
| `2026-12-12T17:20:48Z` | `task8-red` | 初次 RED：8/8 失败（其中用例 5 为空路径 `ENOENT`、用例 7 为测试夹具 `Team` 字段名不符 `invalid-team`），已即刻修正测试夹具重验，不计为纯净红灯。 | `20261212T172048Z-task8-red.log` |
| `2026-12-12T17:21:23Z` | `task8-red` | **纯净 RED**：8/8 失败（0 错误、0 跳过），`paneReuse` 全部 8 项均在具名业务断言处失败（无导入失败或夹具异常）。 | `20261212T172123Z-task8-red.log` |
| `2026-12-12T17:24:11Z` | `task8-green` | 首次实现验证：6/8 通过，2 项失败（定位到 `ACTIVE_OCCUPYING_FRAME_STATES` 对账约束与 `retryRequestSchema` 扁平字段）。 | `20261212T172411Z-task8-green.log` |
| `2026-12-12T17:25:55Z` | `task8-green` | 对齐并补独立服务子进程重启与防泄密后 GREEN：9/9 通过。 | `20261212T172555Z-task8-green.log` |
| `2026-12-12T17:26:45Z` | `task8-iter` | **加固 RED**：新增第 10 项加固用例复现适配器注入 `TMUX` 环境变量未拦截（9 通过 / 1 失败）。 | `20261212T172645Z-task8-iter.log` |
| `2026-12-12T17:27:46Z` | `task8-green` | 加固后 GREEN：10/10 通过（含并发 `start` 互斥、冷恢复取消序号单调、普通 `cancelled` 不锁死通道、`parseReceipt` 严格校验与损坏文件兜底）。 | `20261212T172746Z-task8-green.log` |
| `2026-12-12T17:28:01Z`–`06Z` | 提交前回归与构建 | `contracts` 37/37、`ipc` 15/15、`recovery` 15/15、`scheduler` 11/11 PASS；`task8-verify-build`（`pnpm build`）底层 `tsc -p tsconfig.json` 退出 0（`test-run.py` 报 exit 4 因非测试命令无计数输出）；独立 `tsc` 校验 `service.ts` 产物严格为 `contracts.js`、`ipc.js`、`service.js`、`storage.js`。 | `20261212T172801Z-task8-contracts-regression.log` 等 5 份 |
| `2026-12-12T17:29:26Z` | `task8-green` | 修复 `local.test.ts` 严格 TS 类型后提交前复验：10/10 通过。 | `20261212T172926Z-task8-green.log` |
| `2026-12-12T17:30:18Z` | `task8-green` | **干净树（`bff46e0`, `dirty=false`）** `tests/workbench/local.test.ts`：**10/10 PASS**（0 失败/错误/跳过）。 | `20261212T173018Z-task8-green.log` |
| `2026-12-12T17:30:21Z` | `task8-contracts-regression` | 干净树 `tests/workbench/contracts.test.ts`：**37/37 PASS**。 | `20261212T173021Z-task8-contracts-regression.log` |
| `2026-12-12T17:30:21Z` | `task8-ipc-regression` | 干净树 `tests/workbench/ipc.test.ts`：**15/15 PASS**。 | `20261212T173021Z-task8-ipc-regression.log` |
| `2026-12-12T17:30:22Z` | `task8-recovery-regression` | 干净树 `tests/workbench/recovery.test.ts`：**15/15 PASS**。 | `20261212T173022Z-task8-recovery-regression.log` |
| `2026-12-12T17:30:24Z` | `task8-scheduler-regression` | 干净树 `tests/workbench/scheduler.test.ts`：**11/11 PASS**。 | `20261212T173024Z-task8-scheduler-regression.log` |

- **干净树汇总**：5 组共 **88/88 通过**（0 失败 / 0 错误 / 0 跳过）。干净树单独 `pnpm build`（`tsc -p tsconfig.json`）退出 `0`；全 6 文件严格 `tsc --noEmit --strict` 输出 `TypeScript: No errors found`；6 个文件提交后 Serena `get_diagnostics_for_file(min_severity=2)` 均返回 `{}`。

## Expected 对照

| 预期要求 | 实现与实证结论 |
| --- | --- |
| RF2 `paneReuse`：窗格 ID 复用或进程更换不接收旧身份 | `inspectTmuxPane` 与 `focusOrigin` 联合校验 `serverPid + serverStartedAt + sessionId + windowId + paneId + panePid + paneStartedAt`；实测 `respawn-pane` 原位复用 `%0` 及重启 tmux 服务复用 `$0/%0` 均返回 `unlocated`（`pane-reused`/`server-replaced`），`observe` 返回 `unknown/unverified/identity-mismatch` 并立即吊销旧尝试状态通道绑定。 |
| 两个候选要求用户选择，不自动跳转或猜最近会话 | `focusOrigin` 核验出 ≥2 个匹配项目与工作区的存活候选时返回 `selection-required` / `multiple-candidates`，不切换焦点。 |
| 窗口断开与独立服务重启不停止原任务 | `serveWorkbench` 窗口断开仅移出 `clients`；`service.close()` 仅解绑订阅并按需关监听，绝不停止受控任务进程；实测窗口断连与独立服务进程重启后原 tmux 进程持续存活且重连收到后续状态帧。 |
| 仅本机、每尝试鉴别状态通道，秘密不进参数/日志，双通道隔离 | 独立 `status.sock` + 每尝试 `0600` 32 字节凭据文件 + HMAC-SHA256 挑战-应答；`AttemptBinding` 不暴露密钥原文，`validateRegisteredCommand` 拦截密钥入参/入 env 与保留变量注入；`attemptId + seq` 幂等去重、乱序忽略、冲突拒绝；正文污染拒收；尝试密钥不可握手 `workbench.sock`。 |
| 尊重 `local` backend、`fresh`、不可重发、`rootSafe`、防 Shell 注入与跨项目误绑定 | `LocalExecutor.start` 同步防并发重入，拒非 `local`、拒 `fresh=false` 新启、拒重复 `fresh=true`、拒越权 `rootSafe`、拒 Shell 可执行文件及越界 `cwd`、按真实根 `workspaceKey` 拒跨项目绑定。 |
| 进程存活≠执行中；静默退出不猜成功；显式取消缺停止证明不解锁 | 静默存活进程 `inspectProcessPresence='present'` 但 `observe` 保守报 `unknown/unverified` 触发 Task 7 `reconcile` `verify` 保锁；静默 exit 0 报 `unknown/unverified/source-unavailable`；`cancel` 仅在证实原 `pid + lstart` 退出后签发 `stop-proven` 解锁，窗格被替换绝不误杀且不解锁。 |
| 区分存活进入、按 ID 恢复、无头回协调会话、外部终端手动入口与无 tmux 指引 | `focusOrigin` 严格区分 `attach-origin`、`resume-by-id`（拒绝 `--last`）、`coordinator-session`（`interactiveTerminal: false`）、`manual-entry-required`、`tmux-unavailable` 与 `unlocated`；`describePersistentNotificationPlan` 声明确认、取消、卸载与零正文白名单，不自动修改宿主 Hook。 |

## 未获准或未证实能力

- 本任务所有运行验证仅使用合成伪交互 Node 子程序与测试专属隔离 tmux 服务（`/tmp/b8t-*/t.sock`），**未接入也未实测 Claude Code、Codex、Pi、Antigravity（`agy`）任一种真实用户 CLI**（留待 Task 9、Task 10 按各自授权与版本校验推进）。
- 未附着、探查或控制任何用户真实终端窗口或默认 tmux 服务；未读取用户凭据、配置或私密日志；未修改任何宿主 Hook 或配置文件；未执行联网、付费、安装、签名、持久化通知写入、UI 实机操作、整套 `pnpm test` 或 `task-done`。

## Ruling

- `Task 8: Ruling:` 在 `src/workbench/contracts.ts` 最小兼容新增 `RECEIPT_STATES`、`RECEIPT_REASON_CODES`、`Receipt` 与 `parseReceipt`（成对校验 `instanceId`/`processEpoch`，拒绝未知正文与多余字段） — 计划共同验收约定将 `Receipt` 归属 `contracts.ts` 且按首次实际消费创建，Task 8 为 `Executor.start(): Promise<Receipt>` 首个消费方，不改动 `StatusFrame`/`parseFrame` 且 `contracts.test.ts` 37/37 零回归 — 若后续任务（如 Task 12 `OrcaExecutor`）需扩展受限原因码，应以枚举兼容追加并同步补测，不得放宽严格对象校验。
- `Task 8: Ruling:` `src/workbench/service.ts` 以无跨目录静态导入的 `StatusChannelAdapter` 接口与 `ServeWorkbenchOptions` / `attachStatusChannel` 挂载独立每尝试状态通道 — `scripts/workbench/package.mjs` 与 `desktop/runtime.lock.json` 锁定了 `service.ts` 单独编译产物为 `contracts.js`、`ipc.js`、`service.js`、`storage.js` 四文件，直接静态 `import ./execution/*` 会破坏 Task 3 打包与 `shell.test.ts`；通过接口注入兼顾双通道隔离、窗口断线保任务与四文件锁兼容 — 后续 Task 11/14/18 在服务端组装完整运行时再由上层将 `createStatusChannel` 实例注入 `serveWorkbench`，并由对应打包任务同步更新版本锁。
- `Task 8: Ruling:` `LocalExecutor.observe` 在进程存活但缺结构化状态通道事件时返回 `state='unknown'`、`evidence='unverified'`、`seq=0`（并单拆只读 `inspectProcessPresence` 区分 `'present'` 与 `'exited'`/`'compromised'`），状态通道仅对 `succeeded`/`failed` 封口而不以普通 `cancelled` 帧锁死通道绑定，同时将最小不透明身份与 `TmuxOriginBinding` 经 `writePrivateFileAtomic`（`0600`、`z.strictObject` 校验、零密钥、零正文）落盘至 `local-execution-bindings.json` — 对齐 Task 7 `ACTIVE_OCCUPYING_FRAME_STATES` 与 Ruling 185（不放宽 Task 7 验证，进程存在触发保守 `verify` 保锁；普通 `cancelled` 留交 `cancelPending` 与进程级 `stop-proven` 裁决），并支持独立服务退出重启后的冷恢复防重发、取消序号单调与原会话定位 — 限制：冷恢复后不伪造重启前的会话状态，也不跨多服务进程并发共写同一绑定文件（仍依托 Task 2 单实例持锁服务边界）。

## 📊 证据摘要

- **开局自检与环境**：`initial_instructions` 明确返回激活项目 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（与 canonical 工作区和 Git 根一致，语言 `typescript, markdown, go`）；`get_current_config` 未暴露；补跑语义健康探针 `find_symbol(relative_path="src/workbench/contracts.ts", name_path_pattern="/parseFrame", include_info=true, max_matches=1)` 返回精确定义 `function parseFrame(raw: unknown): StatusFrame`（L41–48；TS LSP hover 未附 `file://` Source URI，项目绑定已由 `initial_instructions` 明确给出，未编造 URI）；`evidence-hook.py probe` 返回 `manual reason=unknown_host`，全部证据经 `evidence-append.py tool` 写入。
- **实际命中行（去重）**：`G1`、`G2`、`S1`、`S2`、`S4`（`S5` 留交本段协调者执行；本任务已对提交后全部 6 文件完成定义、引用与诊断复核并记入底层事实）。
- **证据 JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-dev-worker.jsonl`
- **总行数与时间范围**：共 **89 行**（物理行号 `1–89`，UTC `2026-12-12T17:12:04Z` 至 `2026-12-12T17:31:56Z`，均为本次派发 `ctx_6d9a0130a1b7` 之后写入的新证据，旧证据 0 行；graphify 图查询 13 条，Serena 符号与诊断调用 74 次）。

## ✅ 铁律合规性声明

| 命中行 | 证据 JSONL 物理行号（`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-dev-worker.jsonl`） |
| --- | --- |
| `G1` | 5、7、9、72、73、74、75（共 7 行） |
| `G2` | 4、6、8、10、11、71（共 6 行） |
| `S1` | 12–19、23–52、56–59、61–62、76–78（共 47 行） |
| `S2` | 20–22、79–83（共 8 行） |
| `S4` | 53–55、60（共 4 行：`contracts.ts` `insert_after_symbol`，`service.ts` `replace_symbol_body`） |
| `NA`（P.3 探针与诊断） | 1–3（P.3 `graphify query --help`、`initial_instructions`、`/parseFrame` 探针）、63–70（提交前诊断）、84–89（提交后 6 文件干净树零诊断复核；共 17 行） |
| `S5` | 本段协调者接手后独立执行并单独落盘；提交后 6 文件定义/引用/零诊断底层事实见 71–89 |

## ⛔ 硬停标记

无未解决的硬停。
