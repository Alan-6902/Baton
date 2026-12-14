# 任务 8 · 第 4 段 D3 接手与验收记录

**结论：DONE_WITH_CONCERNS，D3 降级完成。** 本次接手仅限任务 8，执行者是原第 4 段 `ctx_93a01be475f8`，实际 `claude/codex/gpt-6.3-astra[1m]`。原段兼任修复者与验收者，终审须独立复核 RF2。原开发者不是接手提交的作者。初交及返工报告分别见 [初次记录](super-dev-phase2-task8-report.md)、[唯一返工](super-dev-phase2-task8-report-rework.md)，两份均保留。

## 接手依据

- 原开发者 `antigravity/gemini-4-neon-xhigh`：`task_237acb713283` / `ctx_6d9a0130a1b7`（MATCH）交付 `bff46e0`，首次未覆盖旧窗格即时鉴别、保守停止、真正独立重启。`task_afeecf8fe9db` / `ctx_8d08c7552ed1`（INHERITED，同进程 follow_up）交付 `a256d30`，原三处修复，但仍有后列残余问题，不能用其 93/93 或继承记录替代最终验收。
- 决定 `msg_2c51c9ea41ee`、`msg_2c7416d02902`、`msg_1f320a470e7e`，依据本次 D3，而非上段例外。写前租约 active，唯一 inflight 是已交回、保留会话待续派的返工。17 条派发与 17 项任务未截断，只有本段在工作。返工 completed / succeeded / settled，派发权与结算同步于 2026-12-12T17:51:22.839Z 撤销。原工作区和 paneKey 唯一对应 antigravity 的最后上报 done（1797097896823），没有转交，exactWorker=true。同一份旧上报的投影为 activity=unknown、unverifiable/stale_status，不当作新心跳或退出依据。工作区干净，HEAD 与返工一致；无新开发回合。未释放、停止、刺激探活或重派，账本 198 行先经 relay.py append 写明裁决。
- 本段提交 `a256d3095e006e6e34fde95717d810372d5c21b2..5da3ca8c0d32bb940df1c799a68634a38019af34`：`fix: 限定测试子进程清理，区分 tmux 服务代次并保护待核实的无头启动`。只改 `src/workbench/execution/local.ts`、`tests/workbench/local.test.ts`。任务总范围 `2141a4c46f572e7bce77e1d9945b5eeed4cba7c2..5da3ca8c0d32bb940df1c799a68634a38019af34`，6 文件，`git diff --check` 通过。未动任务 4、恢复点、宿主配置、主检出源码或打包锁。

## RED → GREEN 和同类检查

时间均为 2026-12-12 UTC，日志位于本报告相邻的 `test-runs/`。Node v26.5.0 arm64，pnpm 10.23.0，所有测试都由 `test-run.py` 运行，未跑整套或真实 AI CLI。

1. 清理：初次仅运行 `-t hostCleanup`，使用合成事件及拦截的 `process.kill`，其余 15 项全部过滤。[19:30:06 红](test-runs/20261212T193006Z-task8-seg4-cleanup-red.log) 拦截 3 次对已结束对象的旧 PID 强制信号，未发真实信号。两处独立测试服务改用活跃子进程对象集合，exit / close 注销，不按旧数字 PID 补杀；相邻 IPC 子进程使用自己的句柄。正常、异常、早退、同号新对象和重复清理在 [19:30:57 绿](test-runs/20261212T193057Z-task8-seg4-cleanup-green.log) 通过后才运行隔离集成用例。
2. 冷恢复：最初 [19:32:06 夹具错误](test-runs/20261212T193206Z-task8-seg4-tmux-red.log) 误以为 tmux 退出一定移除专用 socket，改以原进程退出为证，不算业务红灯。[19:32:26 红](test-runs/20261212T193226Z-task8-seg4-tmux-red.log) 实证新旧服务复用同 socket、会话、窗口和窗格编号时新尝试被误拒为 unlocated。在原有判重条件中补入服务 PID 与出生时间，不改变快照格式；[19:32:55 绿](test-runs/20261212T193255Z-task8-seg4-tmux-green.log) 实证新尝试可定位及取消、旧身份不能误控、相同 PID 不同出生时间可区分、同代重复及跨项目仍拒绝。
3. 无头启动：[19:35:47 红](test-runs/20261212T193547Z-task8-seg4-headless-red.log) 两个自退程序已写出就绪标记，但启动回执均为 failed/launch-failed。将成功 spawn 与出生时间取证分开，暂不可核时原尝试返回 unknown/source-unavailable，保留防重发记录，不写未确认 PID、子进程句柄或秘密。仅当前服务持有仍未退出的原子进程对象时可补证，状态通道接收前复核；服务重启前仍无身份的只阻止重发，不复活控制权或签发停止证明。异步启动失败仍按原失败路径。[19:37:57 绿](test-runs/20261212T193757Z-task8-seg4-headless-green.log) 两项通过，另加强未落盘验证与原进程主动重鉴别断言。原服务退出时若无法证明身份，需要另行对账，不能凭 PID 重新认领。

## 最终验证

- 提交前 [19/19](test-runs/20261212T194014Z-task8-seg4-green.log) 和 [78/78](test-runs/20261212T194019Z-task8-seg4-regression.log)。干净提交后关联回归 [19:41:14](test-runs/20261212T194114Z-task8-seg4-regression.log)：IPC 15、恢复 15、调度 11、契约 37。独立 `pnpm build` 和六文件严格 `tsc --noEmit` 均通过；TypeScript 服务入口内存编译零错误，输出恰好 `contracts.js`、`ipc.js`、`service.js`、`storage.js`，符合 `desktop/runtime.lock.json`。
- 共享 S5 覆盖任务总范围全部 6 个 TS 文件，无删除或重命名，概览、精确定义、引用和诊断通过。`task-step.py finish` 最终 [19:43:36 本机生命周期 19/19](test-runs/20261212T194336Z-task8.log)；与同一干净提交回归共 97 项，失败/错误/跳过均为 0。`task_done=recorded evidence=PASS plan=updated s5=recorded`，再次证据校验退出 0。任务 8 为 4/4，计划共 7/27，任务 4 仍 0/4。账本 198–206 行如实区分接手，不将返工标作整项 accepted。裁决见 [7 条明细](super-dev-phase2-task8-rulings-seg4.md)。临时回归根 `b8reg.98jkt3jT` 和 `b8reg.NDctGVAW` 已核对并移入废纸篓；隔离测试自收回本次 `b8t-*`，无本轮同前缀残留。
- 仅证明无正文帧、隔离伪交互、专属 tmux 服务及受控独立进程退出重建；不保证异常强杀残留 socket 可无证明抢占，不代表发布包或用户 CLI 已具备能力。不接触用户真实终端或会话，不安装或修改 Hook。后续适配器须将内部 `sess-*`、tmux 标识和经验证的 CLI 原生会话标识分开，不能从测试假 ID 推断真实可恢复。

## 📊 证据摘要

接手实际命中 G1、G2、G6、S1、S2、S4、S5。`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-hook-main.jsonl` 到此共 379 行；接手单列 204–379（176 条；图查询 17 次、符号和诊断 165 次，复合命令按子命令计）。先前本段 29–176 及其他会话 177–203 不计作本次接手。Serena `initial_instructions` 明确激活当前 canonical 根，`/parseFrame` 探针成功，无 URI 的 hover 不伪造 Source。正式 S5 为 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-s5.jsonl` 第 1 行。

## ✅ 铁律合规性声明

- G1 → 205–206、233、265、299、327、337、344、351；G2 → 207；G6 → 344 的 `graphify-ready` 实际更新两个变更文件，无 LLM。
- S1 → 208–212、214–220、223–226、228–230、232、239–240、248、250–261、263–264、269–273、276–279、281–284、286–289、291–292、296、298、323–326、328–332、334–336、338–339、345–350、352–365。
- S2 → 213、221–222、227、231、241–242、249、262、274–275、280、285、290、293–295、297、320、333、366–373（钩子兼标 S3，为直接引用）。
- S4 → 236–237、243–245、266、268、303、306–307、312；NA → 204、234–235、238、246–247、267、300–302、304–305、308–311、313–319、321–322、340–343、374–379（门禁、局部替换、诊断）。
- S5 → `super-dev-phase2-task8-s5.jsonl` 1，底层事实 344–379，六文件最终诊断 374–379。

## ⛔ 硬停标记

接手停点按原协调者两次明确决定解决，无尚待处理的任务 8 门禁。仅当前段完成任务 8 验收，不等同于段已关或后续任务已开始。