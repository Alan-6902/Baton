# 任务 7 返工报告 · 第 3 段自行接手

**结论：DONE。** 开发执行者的返工派发未送达，失败状态保留。按用户决定由原段接手，修复已在 `feature/v1.0` 提交，三个缺口都先以测试复现，再在干净树核对，未重复派发。本文仅证明任务 7 代码和隔离验证，不替代后续真实执行器验收。

## 归属与提交

- 本段 `task_24a26b10c1ff` / `ctx_684d20ed2661`，租约范围 `TASKS 5 6 7`。段启动 `claude/group/x[1m]`，用户切换后的实际接手模型 `claude/codex/gpt-6.3-astra[1m]`，与本轮运行时、worker-list 一致。没有替换 Route，也未用开发执行者的模型记录充当接手证据。
- 初次任务 7：`task_3eca6ab6df8e` / `ctx_4a016cd2ca67`，`77db94ed51387a86250b7a22e58ba408d06a47a1..27142b859fc841f933eb9122bc34f624e4ac4b54`，初次 `task-step.py check` 确认同段原开发会话 `INHERITED`。初次报告 [原文](super-dev-phase2-task7-report.md) 保留，不以其 5 项绿灯替代本轮验证。
- 返工派发 `task_73b843235d1a` / `ctx_de8a4ff3e06d` 先为 UNCONFIRMED，2026-12-12 16:07:03Z 在 `agent_readiness` 失败，Orca 确认没有投递说明。`msg_ed107541827f` 转达用户选择「已退出，原段接手」「该标签已关闭」。原终端 `term_5d0f9e04-baea-4d07-b788-bf256a075b9a` 和窗格已从未截断的本工作区终端及布局清单消失，未转交，完整运行清单该返工只有一次尝试。`worker-read` 的 terminal/liveness、`worker-show` 的 exactWorker 实际观察均为 exited；原 projection 仍为 unverifiable/missing_status，绝未据此假记释放。
- 16:46:21Z 起官方释放：`wtr_59095000d5dc` 回执 `7b3b3ded-0f14-461e-8035-c18cc600bbb1` 为 `released/closed_exited_terminal`，worker-show 复核 projection `exited/resource_release` 和资源 `released`。随后 `task-step.py release --allow-pending` 回执 `3baa3e88-518f-4fab-94fe-817e69505b8a` 为 `already_released/none`。原始回执见 [收据](super-dev-orca-receipts.jsonl)，活账本第 181–182 行，原段 `inflight=[]` 才接手。未执行 retry、发键、关闭其他终端或修改既有记录。
- 内联修复：`27142b859fc841f933eb9122bc34f624e4ac4b54..2141a4c46f572e7bce77e1d9945b5eeed4cba7c2`，`fix: 保护待核实的会话引用，阻止过期取消倒写与无证明解锁`。变更 `src/workbench/schedule/{scheduler,reports,run-store,types}.ts` 和 `tests/workbench/recovery.test.ts`，5 文件 +180/−65。原 `recovery.ts` 的判定已正确返回 ignore，问题位于消费方，故不改它。工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，未触碰任务 4、8、旧代码、恢复点或宿主配置。

## RED → GREEN 与 Expected 对照

全部时间为 2026-12-12 UTC。环境 `Node v26.5.0 arm64` 和 `pnpm 10.23.0`，仅进程内前置 `/usr/local/bin`。测试通过 `test-run.py run --scope focused` 记录，聚焦命令为 `pnpm exec vitest run tests/workbench/recovery.test.ts`。原始日志均在 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/`，测试账本见 [super-dev-test-runs.jsonl](super-dev-test-runs.jsonl)。

| 项目 | 原提交上的真实失败 | 修复与验证 |
|---|---|---|
| 待核实信息污染可信引用 | 两入口都出现 `expected 'untrusted-jump' to be undefined` | `settle` 与 `reconcile` 的 verify 分支在更新引用前返回，保留最后可信实例、时间、序号和三种引用，仅反映未知状态与受限原因码。验证无既有引用、已有引用、磁盘无伪造值、冷读与低序号合法迟到成功。 |
| 重复消息和取消倒写 | 三个入口重复相同无证据消息后 generation 从 4 到 5；过期及同序号观测均把 `ignore` 错转 `verify` | 共同的 `markUnverified` 按状态、原因码和取消标志判断是否需提交；`cancel` 对 ignore/reject 不写盘。验证原始字节、状态、占用与代次不变。 |
| 显式取消被普通状态帧提前解锁 | 丢失停止证明后，冷启动仍得到 `accept/releaseLease=true`，另两条带中间进度路径的写占用数由预期 1 变 0 | 按尝试持久化可选 `cancelPending: true`，受信普通取消帧不可替代匹配实例的停止证明。中间进度和冷启动后保锁、不推序号、挡住同根认领和重试；匹配停止证明仅结算一次，新尝试不继承标志；合法迟到成功或失败仍可结算。 |

| UTC | 结果 | 日志 |
|---|---|---|
| 16:51:24 | RED，仅改测试，10 个新增用例全为断言失败，原 5 项通过，错误/跳过 0 | [task7-rework-red](test-runs/20261212T165124Z-task7-rework-red.log) |
| 16:52:13、16:52:42 | 分步验证引用与过期消息，各选中 4 项通过，另 11 项被过滤；不作完整通过证明 | [引用](test-runs/20261212T165213Z-task7-rework-iter-refs.log)、[取消](test-runs/20261212T165242Z-task7-rework-iter-stale.log) |
| 16:54:12、16:54:51 | 提交前恢复测试两次 15/15，通过后再提交 | [首次绿灯](test-runs/20261212T165412Z-task7-rework-green.log)、[提交前](test-runs/20261212T165451Z-task7-rework-green.log) |
| 16:56:00 | `2141a4c` 干净树恢复 15/15 | [恢复](test-runs/20261212T165600Z-task7-rework-green.log) |
| 16:56:02 | `scheduler.test.ts` 11/11，含未显式取消时的受信终态兼容 | [调度](test-runs/20261212T165602Z-task7-rework-scheduler-regression.log) |
| 16:56:03 | `graph.test.ts` 18/18 | [编译](test-runs/20261212T165603Z-task7-rework-graph-regression.log) |
| 16:56:04 | `contracts.test.ts` 37/37 | [帧契约](test-runs/20261212T165604Z-task7-rework-contracts-regression.log) |
| 16:56:05 | 独立 `pnpm build`，`tsc -p tsconfig.json`，exit=0，非测试计数 | [构建](test-runs/20261212T165605Z-task7-rework-verify-build.log) |

以上干净树四组 81 项无失败、错误或跳过。原 RF1 四个崩溃窗口继续通过：认领前、认领后启动前、已启动且丢回执、结算后分别启动 1/0/1/1 次，有效终结 1/0/1/1 次。认领后启动前缺证据保留为未知，未重发。仅合成执行观察与真实临时文件，不声称真实 CLI、tmux、Orca 或用户权限已经验证。

## Ruling 与兼容边界

Task 7: Ruling: 受信状态帧入口沿用任务 6 的终态约定，但显式取消尚待停止证明时，以尝试级可选 cancelPending 标记限制普通 cancelled 帧；只有对账入口匹配实例和进程代次的 stop-proven，或原持有者合法成功/失败，才结束该尝试。verify 不更新跳转、配置或实际模型引用、可信时间和序号，重复且语义相同不写盘，ignore 原样返回 — 无需更改 StatusFrame，旧快照没有标志仍可读，新尝试不继承标志；10 项新增测试先红后绿 — 未来外部接入仍须由受信适配层鉴别状态帧、权限及停止证据，不能把未验证的外部数据直接当成这些内部输入；未接入多服务进程共写。

## 📊 证据摘要

接手的实际命中行：G1、G2、S1、S2、S4；S5 在后续 `finish` 时单独落盘。原 `super-dev-phase2-task7-dev-worker.jsonl` 的 52 行只证明初次交付，不属于内联返工。接手的工具事实位于 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task7-hook-main.jsonl` 第 52–143 行，共 92 行（16:47:43Z–16:57:25Z）。本次图查询 9 条，两个复合命令分别记录在 53、72 行；Serena 85 次。S5 已对 `77db94e..2141a4c` 六个 TS 文件逐一核对概览、定义及诊断，零错误和警告，原始引用核验见下。

## ✅ 铁律合规性声明

| 命中行 | 上述钩子文件行号 |
|---|---|
| G1 | 52、53、72、109、116–117 |
| G2 | 118 |
| S1 | 54–64、66、68、71、73–76、81、97、110–115、119–132 |
| S2 | 65、67、69–70、77–79、89、107–108、133、135–136、139、141；钩子同时标 S3，实际为直接引用查询 |
| S4 | 80、83、98；其余局部替换 `replace_content` 由钩子标 NA，84–87、90–96、99–102 |
| 诊断 NA | 82、88、103–106、134、137–138、140、142–143 |
| S5 底层事实 | 109–143；最终 S5 行以任务 7 的 `finish` 实际输出和段报告为准 |

## ⛔ 硬停标记

当前无未解决的硬停。原返工派发明确失败；原段接手后亲自执行修复与验证，非原开发执行者回报，不把接手冒充新模型 MATCH 或 INHERITED。原始报告、失败回执与用户决定同时保留。
