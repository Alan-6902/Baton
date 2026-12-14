# Baton 工作台 · 第 4 段交接报告

**本段 3/3 已按授权的隔离开发范围完成，计划 9/27。** 任务 8 为 D3 降级完成，任务 9、10 由用户点名原段直接完成。真实 AI CLI 启动、等待、恢复、跳转、完成及安全退出未获准、未实测，不能作为真实联调或发行验收通过。任务 4 仍暂缓 0/4；任务 11 为 0/3，未启动下一段。本报告在关段前、确认 `inflight=[]` 后写入，最终关段状态以 `relay.py status` 及账本关闭行为准。

## 范围与事实来源

- 段任务 `task_0cbc2e83ef2c`，派发 `ctx_93a01be475f8`，角色 `relay-dev`，范围 `TASKS 8 9 10`，原运行 `run_88dc288a93d7`。实际模型 `claude/codex/gpt-6.3-astra[1m]`，独立核对工作区、模型和租约后开工。主仓只使用计划、规格与授权证据目录。
- 工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`，活账本 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md`。仅一份本计划活账本，原基线 `d09ab486e7da74110366d639380c73274c6f6dec`、命令 `pnpm test` 和首次派发起点吻合，未重建或提前跑整套。
- 计划 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/plans/baton-workbench-plan.md`，规格 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md`。证据根 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence`。原始 [测试流水](super-dev-test-runs.jsonl) · [Orca 收据](super-dev-orca-receipts.jsonl)。不归档、不移动活账本；不动用户先前搁置点和排除规则，仍由原协调者负责最终恢复。

## 📊 阶段结束汇总

| 阶段 ID | 本阶段做了什么 | 关键产出 / 证据 | 结果 | 备注 |
|---|---|---|---|---|
| super-dev Phase 2 Task 8 | 每尝试状态鉴别、tmux 原会话定位及独立进程重连 | `task-8-brief.md`；`2141a4c..5da3ca8`；[19/19](test-runs/20261212T194336Z-task8.log) + [78/78](test-runs/20261212T194114Z-task8-seg4-regression.log)；账本 194–206 | 🟠 降级完成 | 指定开发者初交及一次返工后，原段按 D3 修复残余问题并验收 |
| super-dev Phase 2 Task 9 | Claude Code / Codex 精确接续、根权限、受控诊断 | `task-9-brief.md`；`5da3ca8..67c2d07`；[20/20](test-runs/20261213T002542Z-task9.log) + [19/19](test-runs/20261213T002411Z-task9-local-regression.log)；账本 207–213 | ✅ 通过 | 原派发未送达，保留 failed；已退出释放，用户点名原段完成隔离范围 |
| super-dev Phase 2 Task 10 | Pi / Antigravity、四种 CLI 能力映射及无事件降级 | `task-10-brief.md`；`67c2d07..ba806fe`；[20/20](test-runs/20261213T004433Z-task10.log) + [39/39](test-runs/20261213T004243Z-task10-regression.log)；账本 214–217 | ✅ 通过 | 同次用户点名；仅验证命令构造和隔离伪程序 |

三个简报均在活账本同目录。六条最终测试记录均 `exit=0 dirty=false failures=0 errors=0 skipped=0`。每行的两个计数属于同一提交，跨行有重复回归，不累加冒充不同测试。最终 `ba806fe` 直接验证 59 项，不意味着该提交重跑过前两项所有回归。三次 `task-step.py finish` 均 `task_done=recorded evidence=PASS plan=updated s5=recorded`，再次分别运行 `evidence-log.sh super-dev 2 8`、`... 9`、`... 10` 退出 0。计划复查分别为 4/4、3/3、3/3；脚本仍把暂缓项 4 列为首个未完成项，未手改进度。

## 本地提交与验证

`2141a4c46f572e7bce77e1d9945b5eeed4cba7c2..ba806fe2c9b3af9f93f0c51f9328cc1e08feee6d` 共 5 个中文本地提交、14 个文件（+6555/−8），`git diff --check` 通过。仅 `src/workbench/{contracts,service}.ts`、`src/workbench/execution/{local,status-channel,tmux,claude,codex,pi,agy,capabilities}.ts`、`scripts/workbench/session-check.mjs`、`tests/workbench/{local,claude-codex,pi-agy}.test.ts`。构建 `pnpm build`、本段所有 TS/MJS 的严格 `tsc --noEmit --allowJs --checkJs`、`node --check` 均通过；任务 8 独立服务的四文件编译锁仍一致。未推送或合并、未打包作者资产、未修改宿主配置，未执行真实会话、联网、付费、UI 或发布操作。

| 提交 | 执行者 | 内容 |
|---|---|---|
| `bff46e00271a6426bbd1d61d50b1e1f0ffe887ca` | 规定开发者 | 本机原会话启动、状态回传和 tmux 定位 |
| `a256d3095e006e6e34fde95717d810372d5c21b2` | 同一开发者唯一返工 | 接收时核实身份、保守停止证明、受控独立重建 |
| `5da3ca8c0d32bb940df1c799a68634a38019af34` | 原第 4 段 D3 | 不按旧 PID 补杀，服务代次判重，无头启动身份待核实保护 |
| `67c2d075904898b285c68d4103c8280db988841a` | 用户点名原第 4 段 | Claude Code 与 Codex 精确会话及根限制 |
| `ba806fe2c9b3af9f93f0c51f9328cc1e08feee6d` | 用户点名原第 4 段 | Pi 与 Antigravity 会话适配和统一能力边界 |

## 派发、接手和资源释放

1. Route 保持 `--agent antigravity --model gemini-4-neon-xhigh`。任务 8 初交 `task_237acb713283 / ctx_6d9a0130a1b7` 由 task-step 首发并保留，实核 MATCH；一次返工 `task_afeecf8fe9db / ctx_8d08c7552ed1` 同进程 follow_up，实核 INHERITED。二者业务验收仍有缺口。原协调者 `msg_2c51c9ea41ee`、`msg_2c7416d02902`、`msg_1f320a470e7e` 批准本次 D3 由原段接手；原返工已完成并撤销派发权，最后 done 投影过期，按决定通过同一 pane、进程、已结算记录、原始清单和干净树交叉确认，保留原会话，不将旧状态当作退出证据。详 [任务 8 接手报告](super-dev-phase2-task8-report-takeover.md) 和 [裁决明细](super-dev-phase2-task8-rulings-seg4.md)。
2. 任务 8 验收后原脚本续派任务 9 `task_11ff23f79a8e / ctx_015f878f3f2e`，首次 UNCONFIRMED；10 分钟后 `agent_readiness` 失败，升级通知 `msg_stop_36a532be95df09d87bcf79d3` 明示未投递，无本任务原开发源码、测试或报告。不猜屏幕、不重派。用户选择「已关闭，原段接手」及「已按标签名关闭」，由 `msg_3afb2d80264b` 转达。任务 9、10 的直接执行仅适用于本段两任务，不改派发表，不虚构开发者 accepted。
3. 原句柄 `term_c5bf53db-4319-4767-af5d-fbb8514d6e65`、标签号及标签名在完整清单与布局均消失，worker-show `exactWorker=true / observation=exited`、worker-read 状态 `terminal=exited / liveness=exited`，无转交。原投影仍 retained/unverifiable，不当作释放。仅清理原资源 `wtr_2e8d02e71511`，官方回执 `35308c12-88e7-42c3-81ff-7369961b6cca` 为 `released/closed_exited_terminal`，命令与 tee 退出 0；复查 failed/exited/released 后 `task-step.py release --allow-pending` 幂等回执 `fb1d0b14-7a4e-4b39-8803-3fb0149f16be` 为 `already_released/none`，账本 209 行。按 `msg_fdee2c10f124` 从原暂存内容复核续做。详 [任务 9 报告](super-dev-phase2-task9-report.md)、[任务 9 裁决](super-dev-phase2-task9-rulings-seg4.md)。
4. 段报告前最终复核：当前活动租约归本段，`inflight=[]`，最新完成 `ba806fe`。完整 18 跳及 18 项任务中只有本段在执行。任务 8 两跳均 succeeded/exited，任务 9 原派发仍 failed/exited，projection 资源和终端均 released，无转交。未重复释放，未派下一段。用户决定后的任务 10 直接执行，详 [任务 10 报告](super-dev-phase2-task10-report.md) 及 [任务 10 裁决](super-dev-phase2-task10-rulings-seg4.md)。

## 交给后续执行者的约束

- RF2：接收每条回报前核实原实例；冷读按照专用 socket、服务 PID 和出生时间、会话/窗口/窗格判重。已启动但出生时间不可核实的无头进程不重发、不签发停止证明，只有现存原句柄可以补证；冷启动仅恢复防重发记录。受控退出重建已验证，不对异常强杀后的无主 socket 宣称已自动恢复。原段同时实施和验收，终审须独立复验 RF2。
- 四种适配器统一通过 `adapterFor` 选择。`capabilitiesFor(id, version)` 仅识别版本，操作权限和事件来自受信服务端的逐运行证据。内部 `sess-*`、tmux 位置和 CLI 原生 UUID 三者不同。直接回到已存活窗格走原定位入口，显式按原生 ID 接续须从实际绑定重新生成 `resumeOrigin`，不可拿内部标识代替。缺可信状态源时禁用相应能力，静默退出不判成功，不从聊天记录、旧全文事件或最近窗口猜测。
- 版本/参数检查限本机禁网探针：Claude Code 2.1.346、Codex 0.174.0、Pi 1.7.0、agy 1.5.30。访问与回收事实见两份报告。四种真实事件、安全退出、等待及定位均未获批或验证；真实原生会话 ID 来源、目标版本行为、根角色权限、独立服务运行时装配和真实端到端需依赖前单独核实。诊断脚本只跑伪程序、拒绝真实模式。合成证据不代表实际授权、终审或整套交付回归。

## 📊 证据摘要

实际命中 G1、G2、G6、S1、S2、S4、S5。共享 Serena 的 `initial_instructions` 明确激活当前工作区，精确 `/parseFrame` 探针正常，无管理工具时不伪造可选 Source URI。`graphify-ready` 增量更新不走 LLM。以下按本计划明确归属列出，避免把旧计划同编号日志、其他会话证据或开发者镜像重复相加。

| JSONL 绝对路径 | 文件总行数 | 本段取用物理行 | 本段条数 |
|---|---:|---|---:|
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-hook-main.jsonl` | 379 | 29–176、204–379 | 324 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-dev-worker.jsonl` | 165 | 1–89 初交，90–165 返工 | 165 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task9-hook-main.jsonl` | 205 | 16–205 | 190 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task10-hook-main.jsonl` | 144 | 17–144 | 128 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-s5.jsonl` | 1 | 1 | 1 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task9-s5.jsonl` | 1 | 1 | 1 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task10-s5.jsonl` | 1 | 1 | 1 |

共取 810 条：段钩子 642、开发者手记 165、正式 S5 共 3。`evidence-log.sh` 的原始前缀总数分别为 697、207、146，包含历史和镜像，故不作为本次计数。

## ✅ 铁律合规性声明

- 任务 8 段钩子，接手前：G1 → 32、43、51、60–61、132–133、140、170；G2 → 42、61（复合命令）、141；S1 → 31、33–34、36–41、45、52–55、62–103、107、116–117、120、122、124–127、134–139、142–152、154–157、164、167；S2 → 35、44、46–50、56–59、104–106、108–115、118–119、121、123、128–131、153、158–163、165–166、168–169；NA → 29–30、171–176。开发者 G1/G2/S1/S2/S4 逐行见 [初交报告](super-dev-phase2-task8-report.md) 及 [返工报告](super-dev-phase2-task8-report-rework.md)，S4 → 53–55、60、113–119、126–134、140–149。接手阶段 204–379 逐行见 [接手证据映射](super-dev-phase2-task8-report-takeover.md)，G6 → 344，S5 → [1](super-dev-phase2-task8-s5.jsonl)，底层 344–379。
- 任务 9 段钩子 16–205 按 [任务 9 证据映射](super-dev-phase2-task9-report.md)；G1 → 16、38、40、46、111、131、184、205；G2 → 17、40、47、205；G6 → 184；S4 → 129–130、137–139、141–144、157–158、174–175；S5 → [1](super-dev-phase2-task9-s5.jsonl)，底层 184–205。
- 任务 10 段钩子 17–144 按 [任务 10 证据映射](super-dev-phase2-task10-report.md)；G1 → 18、19、72、112、115、120、126；G2 → 19、126；G6 → 120；S4 → 82–84、90、92、113–114；S5 → [1](super-dev-phase2-task10-s5.jsonl)，底层 120–144。各报告的 S2 行被钩子同时标 S3，不单独重复计数。

## 自测问题表

| 序号 | 问题现象 | 根因/类型 | 解决办法 | 复验方式/结果 |
|---|---|---|---|---|
| 1 | hook-seen 初次未取得 PLAN_ROOT | 工具调用间不保留导出变量 | 同一命令加载 gates-env 再检查 | hook-seen 和声明通过 |
| 2 | 窗格替换回报、未知停止及重启证明不足 | 鉴别过晚、退出判断错误、复用旧内存 | 原开发者一次返工，接收时核验，独立服务重建 | 初始 5 处失败，返工本机 15 项通过；另有残余问题，转 D3 |
| 3 | 旧 PID 补杀、跨代碰撞、启动后缺出生时间 | 数字编号失效、判重遗漏服务身份、混淆未知与失败 | 只跟踪活跃子进程句柄，按服务代次判重，保留未知记录 | 合成截获三次信号；tmux 验证先纠正 socket 文件存留的夹具前提；4 个新增用例先红后绿，最终本机 19/19 |
| 4 | 任务 9 派发未送达 | agent_readiness 超时 | 用户关闭后按确切证据释放，指定原段继续 | 原跳仍 failed/exited/released，零在途 |
| 5 | 本机版本探针受阻 | 自设隔离层拒绝根目录条目及 Pi 精确依赖 | 每次停下 ask，按明确决定白名单式单次读取，不改宿主 | 参数形式已核；没有真实会话证据，探针临时根已移入废纸篓 |
| 6 | 诊断 JS 类型及 Vitest 加载器、恢复权限冲突 | 缺注解、import.meta.resolve 不兼容、未对照显式角色 | 明确 JS 类型，固定项目加载器，启动及接续共用原绑定 | 任务 9 20/20，类型与构建通过 |
| 7 | 新 CLI 诊断缺项、agy 无参数路径未拒绝 | 脚本旧映射与单参数解释边界 | 统一四类注册表，拒绝需解释的 agy 路径 | 任务 10 20/20，关联 39/39 |

## ⛔ 硬停标记

本段授权的隔离工作无未解决硬停。所有真实操作仍须单独批准。任务 4 继续暂缓，不读或打包作者资产；无下一段派发、无主干合入或远程写入。