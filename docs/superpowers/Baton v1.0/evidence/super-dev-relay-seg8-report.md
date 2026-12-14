# Baton 工作台 · 第 8 段交接报告

**任务 20、21 在用户选定的「先做隔离演练」范围内均已验收，2/2，计划 19/27。** 两项均由原开发者初交、各返工一次后，按 D3 由本段接手剩余缺口并验收，属于降级完成，终审须独立复核。只做本段，不执行 22 或下一段；4（0/4）、17（0/3）仍暂缓。[计划](../plans/baton-workbench-plan.md) 标题描述最终目标，勾选不代表已迁入真实管理核心、完成实机切换或退役旧管理方。

用户授权的一次官方资源释放已完成。核验原进程确实退出、资源与终端均已释放、没有转交；唯一释放行在账本 315，复核 `inflight=[]`。本报告按约定在 `close` 之前落盘，最终关段以账本与 `relay.py status` 为准。

## 工作区与责任

- 工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`，活账本 `.superpowers/sdd/baton-workbench-plan/progress.md`。原 [baseline](test-runs/20261212T093423Z-baseline.log) `pnpm test`、`d09ab486e7da74110366d639380c73274c6f6dec` 与首项基点一致，未重建，未提前跑交付整套。原用户搁置点、排除块不动，不归档活账本。
- 本机 `run_88dc288a93d7`，原协调者 `term_2f2a8581-a1b5-49ae-8a2f-7711c20ecb2d`，段任务 `task_e31bd322873c`、`relay-dev` 第 8 段 `ctx_b6cd1947fe42`，本段 `claude/codex/gpt-6.3-astra[1m]`。按最新 Route 使用 `antigravity/gemini-4-neon-xhigh`。未改 Route，未再次派工，未把原执行者交回记作通过验收。
- [原始 Orca 回执](super-dev-orca-receipts.jsonl)、[测试流水](super-dev-test-runs.jsonl)、[规格 §3 B](../specs/baton-workbench-spec.md)。整段 `4fcdf3211c6fe4e5a862e461260fe135117ea417..cab250d74b1d513cb523be80af1e22530b1c9b1b`，6 个中文本地提交，19 文件（+13106/−85）。`git diff --check` 及工作树检查通过，无远程写入或合入主干。

## 📊 阶段结束汇总

| 阶段 ID | 本阶段做了什么 | 关键产出 / 证据 | 结果 | 备注 |
|---|---|---|---|---|
| super-dev Phase 2 Task 20 | 管理预览、受控 CLI/UI 与逐项拒绝 | [限定简报](super-dev-phase2-task20-brief-seg8.md)、`4fcdf32..9adaddf`、[正式 20/20](test-runs/20261213T185338Z-task20.log)、账本 291–301 | 🟠 降级完成 | 3/3，仅隔离；[完整验收](super-dev-phase2-task20-report-seg8.md) |
| super-dev Phase 2 Task 21 | 单一管理权、恢复分类与逆序回退演练 | [限定简报](super-dev-phase2-task21-brief-seg8.md)、`9adaddf..cab250d`、[正式 31/31](test-runs/20261213T222045Z-task21.log)、账本 302–314 | 🟠 降级完成 | 4/4，仅合成状态及手册；[完整验收](super-dev-phase2-task21-report-seg8.md) |

两项均由 `task-step.py finish` 返回 `task_done=recorded evidence=PASS plan=updated s5=recorded`。两次收尾验证干净树、退出 0、失败/错误/跳过均 0。释放后分别再验 `evidence-log.sh super-dev 2 20`、`… 21`，669 和 659 条通过。

### 原交付、返工与本段接手

| 工作 | 派发或授权 / 回执行号 | 提交 | 结论 |
|---|---|---|---|
| 20 [初交](super-dev-phase2-task20-report.md) | `task_f17129a92864` / `ctx_3836be2e0db9`，4356–4453，首发 `keptOpen=true`、MATCH | `c7f87ea30a1272b1e1313e825b58647ba70a3b88` | 6 项转绿仍发现演练误批、桥接核验、根与事实漂移问题。 |
| 20 [D3 要求](super-dev-phase2-task20-rework.md) / [返工](super-dev-phase2-task20-report-rework.md) | `task_39c7eafb1afe` / `ctx_e5ef8d849528`，4454–4551 | `7b0e2d0f94156d97b10f3bae3206aef0ef257419` | 9/9 后[独立诊断](test-runs/20261213T184145Z-task20-seg8-exact-acks.log) 4 组仍 2 败，重复、额外确认项误收。 |
| 20 [接手裁决](super-dev-phase2-task20-rulings-seg8.md) | `msg_13fe00b91e37`，4598–4625，本段亲修 | `9adaddff40a331bee5134f1ca3185081062c0ecf` | 新增 11 例，正式 [4 败](test-runs/20261213T184744Z-task20-seg8-red.log) → [20/20](test-runs/20261213T185002Z-task20-seg8-green.log)。仅显式批准且非空必选项各一次才通过；乱序、取消、重放、未知决策均核实。 |
| 21 [初交](super-dev-phase2-task21-report.md) | `task_334ed8b4102c` / `ctx_7e7a22e20dae`，4626–4723 | `fbc12b789b263db22f31cbd190df30dd0431ee3d` | 首红含文档 ENOENT 和缺 Go 子例，非 7 个独立行为失败。7/7 后[诊断](test-runs/20261213T191909Z-task21-seg8-owner-guards.log) 8 组 7 败。 |
| 21 [D3 要求](super-dev-phase2-task21-rework.md) / [返工](super-dev-phase2-task21-report-rework.md) | `task_8ca9eeee04a3` / `ctx_b08eb3e9a473`，4724–4821 | `2f38ec6277bfe77cc20eb78b27e5ca77229a8e6b` | 补齐交接途中核验、中断快照、逐步逆序补偿、停用意图和只读预览。10/10 后[复验](test-runs/20261213T194100Z-task21-seg8-recheck.log) 13 组 8 过 5 败。 |
| 21 [接手裁决](super-dev-phase2-task21-rulings-seg8.md) | `msg_7821539a686b`，4868–4895，本段亲修 | `cab250d74b1d513cb523be80af1e22530b1c9b1b` | 新增 21 例，先 [17/28 败](test-runs/20261213T220822Z-task21-seg8-red.log) → 28/28，再 [3/31 败](test-runs/20261213T221354Z-task21-seg8-grant-red.log) → [31/31](test-runs/20261213T221641Z-task21-seg8-green.log)。同根旧授权失效、服务根双向唯一、完整快照、受信副本与两份目录各自判重。 |

后三次开发派发全为 `follow_up / INHERITED`，均复用初交同一终端、同进程。两项接手分别经独立 ask 和正式答复，不沿用上一段或另一任务权限。全段文件：`src/workbench/{service,ipc}.ts`、`src/workbench/serena/{manager,hosts,cli,takeover,resume}.ts`、`desktop/{main,bridge,confirm,confirm_test}.go`、`desktop/runtime.lock.json`、`desktop/ui/{app,commands,serena,takeover}.js`、`docs/workbench/serena-handoff.md`、`tests/workbench/{serena-manager,takeover}.test.ts`。接手 20 只改 manager、serena.js 和对应测试；接手 21 只改 takeover、resume、兼容 CLI、测试及手册。

### 最终验证与限制

- `9adaddf`：20 聚焦、159 关联、3 壳共 182 个不同 Vitest 测试，Go 26 个具名子例。原返工两条直接包装 Go 记录 `exit=4 tests=None` 不作通过依据；以真实 Go 子进程和壳的具名计数为准。Node 诊断同样不代替正式 Vitest 绿灯。
- **终点 `cab250d`**：[31 项交接](test-runs/20261213T221641Z-task21-seg8-green.log) + [20 项确认](test-runs/20261213T221645Z-task21-seg8-task20.log) + [159 项关联](test-runs/20261213T221649Z-task21-seg8-regression.log) + [3 项壳与本地包](test-runs/20261213T221655Z-task21-seg8-shell.log) = **213 个不同 Vitest 测试通过**。开发布局与离线包内 Go 各 28 个不同子例（Detached 4、WindowBoundary 5、ActionScope 5、StalePreview 12、TakeoverBridgeConfirm 2），逐名核实各过两次，子进程均退出 0。复跑、嵌套 Go 和上项旧结果不重复累加。[离线构建与严格验证](test-runs/20261213T221709Z-task21-seg8-static.log)：Node 26.5.0 arm64、pnpm 10.23.0、Go 1.27.1，build、TS/JS strict、语法、gofmt、区间差异、保护路径均通过。
- **裁决与代价**：资源锁保持 `guidance-only / installable=false / artifacts=[]`。受限适配器使用共享管理策略，默认服务无真实后端，保留四文件编译锁和显式资源白名单。独立模拟回执区分审批与真实送达；交接使用进程内全局互斥、前态快照及按完成进度逆序补偿。失效只拦截未用授权，已持锁任务逐步复核。错误放行将导致模拟误批、停用项目被列入恢复或掩盖双管理风险。本模型不是跨进程锁或真实迁移证明。
- **独立终审重点**：RF4 旧方重启/升级防覆写、双恢复项和逐项目服务标识分离、主体/根/代次和撤证、并发与重放、撤销新权后逆序恢复、中断续跑和后续合法停用保留、离线/临时缺失/无权限不注销、冲突项不影响正常项目。复核 UI/CLI 同一拒绝条件、Go Bridge 与受限投影、静态清单及 30000/30001。两项最终修复都由本段验收者亲自提交，不替代独立终审。
- **明确未做**：真实独立管理核心和合法运行时来源仍缺，旧方真实停写证明亦缺。未接管或操作本机真实 CLI、服务、登录项、宿主、登记、白名单、索引和个人数据；未进行实际安装、真实重连或符号查询验收、重登、旧方重启/升级试验、跨仓修改、退役、GUI、签名或发行。真实切换要求两方独立授权、来源与恢复证明及无旧应用环境验收；退役前另行核验共用发送方校验和外部钩子，见[中文手册](../../../../.worktrees/v1.0/docs/workbench/serena-handoff.md)（工作区相对路径 `docs/workbench/serena-handoff.md`）。

## 唯一释放与零在途

1. 原问题 `msg_f25fdeadeed2`；等待答复 `msg_cb01a578f16a`（4896–4941）。原协调者 `msg_ccd6bcc85cdd`（4942–4969）正式转达用户「授权一次受控释放」，仅末跳，取代等待。释放前核实本段租约 active、唯一在途为末跳，工作树干净、4 个开发任务均 completed。旧跳最后一次 done 上报 `1797190692933`，`2026-12-13T19:37:54.575Z` 已结算撤权。投影过期并不等于退出；精确实例与归属未变、未转交，无接管或其他任务、无此前释放请求/回执。
2. 目标 `wtr_fa0a3719b08d`，原句柄 `term_93574ac9-7816-4091-876c-87102a76c00d`，专属标签 `worker-task_f17129a92864`，原进程代次 `@@3d9cc683:93becbdf-bc17-404e-b0f0-52cebacd0bc7`。仅按 D1 第 5 项等价官方操作，对 `ctx_b08eb3e9a473` 一次 `worker-release`，启用 pipefail，命令和 tee 各退出 0。**唯一回执 4970–4989 行**，ID `5dc1b7d7-7302-495f-b62c-da09aa0f883e`，requestId `8e285dc2-7535-4135-aebe-96bc67e37270`，`replayed=false`、`released / closed_agent_terminal`、`archive.status=unavailable`。未重试、未重放、未停止或放弃其他资源。
3. `releaseCompletedAt=2026-12-13 22:45:12`。`worker-show` 精确原进程 `exactWorker=true / observation=exited / liveness=exited (resource_release)`；资源、终端、释放态均 `released`。原句柄已断开且不可写，未转交、无错误、恢复次数 0。未截断布局 3 个终端变为 2 个，旧标签、句柄与代次已消失。`worker-list` 未分页 33 跳中 28 succeeded/exited、4 failed/exited，仅本段 ready/live；任务清单 28 completed、3 failed、1 blocked、1 dispatched（本段）。既有失败和阻塞未改。
4. 以上核验后才经 `relay.py append` 落唯一 `Dispatch: released dispatch:ctx_b08eb3e9a473`，第 315 行。再核 `active`、`inflight=[]`、末次完成 `cab250d`、Git 干净。没有另起任务。

## 📊 证据摘要与 ✅ 铁律合规性声明

实际命中 G1、G2、G6、S1、S2、S4、S5。S2 钩子兼标 S3 不重复计数。原生 Serena `initial_instructions` 明确本工作区绝对根，精确 `/parseFrame` 查询成功，未返回可选 Source URI，管理工具未暴露。全部日志绝对路径与行数如下；按实际子命令归行，复合命令钩子只标首操作。详细逐行对应见两份单项验收报告的铁律声明。

| JSONL 绝对路径 | 行数 | 关键行 |
|---|---:|---|
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-hook-main.jsonl` | 314 | G1 → 4、8、15、32、40、48、53–54、108、131–132、197、221、239、253–254；G2 → 5、8、15、40、54、108、132、197、221、239、254；G6 → 252；S1 → 3、255–284、298、312、314；S2 → 285–297、299；局部编辑 240–241、243–245。 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-dev-worker.jsonl` | 180 | G1 → 4–6、8–9、11–12、95–96、100–101、170–171；G2 → 7、10、97、102、172；G6 → 94、169；S1 → 13–24、29、72–89、103–106、154–165、167–168、173–176；S2 → 25–28、30、90–93、177–180；S4 → 31–71、107–153、166。 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-s5.jsonl` | 1 | S5 → 1，完整 14 文件，13 份源码诊断 300–311、313 无错误警告。 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task21-hook-main.jsonl` | 352 | G1 → 1、6、13、59–60、121、141、181、205、283–284；G2 → 1、6、13、61、121、181、284；G6 → 282；S1 → 285–319；S2 → 320–337；S4 → 207、209、212、215、228。 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task21-dev-worker.jsonl` | 151 | G1 → 4–7、79–80、97–98、145–146；G2 → 8–9、81、99、147；G6 → 78、144；S1 → 10–19、57–72、76–77、82–88、141、143、148、151；S2 → 20–21、89–93、149–150；S4 → 22–56、73–75、100–140、142。 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task21-s5.jsonl` | 1 | S5 → 1，完整 16 文件，14 份代码及 Markdown 诊断 338–352 无错误警告。 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-hook-conv-c362f74a.jsonl` | 174 | 开发者自动镜像，不重复认领。 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task21-hook-conv-c362f74a.jsonl` | 155 | 开发者自动镜像，不重复认领。 |

校验共 1328 个物理行，不等于调用数。共享日志 20 的 203–220、21 的 122–140 为等待期间其他只读复核，不作本段本人调用。

## ⛔ 硬停标记

第 8 段限定范围内无待处理硬停。仅将本段结果交回原协调者，未取得任何后续任务、真实产品交接或跨仓处置权限。
