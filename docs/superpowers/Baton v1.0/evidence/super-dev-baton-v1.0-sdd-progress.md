# SDD ledger — plan: /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/plans/baton-v1.0-plan.md

Exec: {"审查模型":"宿主默认","SQL":"不需要","基线失败":"停下","真实库测试":"整套时跑"} / REVIEW_MODEL=opus
Baseline: 空仓库无 package.json，pnpm test 无法启动（baseline 日志 20261110T123138Z）；用户当次明确授权 Task 1 后建立基线。
Ruling: 先创建测试框架配置再执行 Task 1 RED，完成脚手架后建立基线 — 用户确认空仓例外；无框架不能运行失败测试 — 错了的代价：基线不能证明新增前行为，仅可验证新项目测试。

## Pre-flight 接口对照

| 生产 Task → 消费 Task | 接口 | 对照结果 / 裁决 |
|---|---|---|
| 1 → 2 | EventKind、LIMITS | 一致 |
| 1、2 → 3 | 枚举、EventLog | 一致；所有状态变更先日志后内存 |
| 3 → 4 | BatonState | Report 在 spec 含 ticket/assignment，由协议推断，模型保存绑定 |
| 4、8 → 4、5 | RunnerRegistry、onTurnEnded | 4 先依赖窄的类型边界，8 接完整 Registry；避免倒序 Task |
| 3、4 → 5 | Report、Protocol | blocked 必带 attention；无报告兜底仅一次；error 不重跑 |
| 1 → 6 | topicMax | 一致 |
| 4、6 → 7 | Protocol、ConsensusStore | 7 用精确 tool dispatcher，10/12 后续接完整 handler；未实现 tool 显式错误 |
| 4、5、7 → 8 | 生命周期、shim | Registry 必须绑定回调，不把调度放进 CLI adapter |
| 6、8 → 9 | 配置、SpawnRequest | 一致；共识值不进 identity |
| 3、8 → 10 | Ticket、Registry | 一致；只允许创建者 retry |
| 2、3 → 11 | 日志、状态 | log rows 从事件派生，不以 state Map 冒充日志 |
| 1–11 → 12 | 入口及完整接线 | 缺口由最终 FakeRunner 端到端覆盖 |

Ruling: Report 持久化保存 ticket/assignment，协议接收省略二者的输入，attention id 由 core 生成 — spec §5.3/§6 优先于 plan 简化类型 — 错了的代价：绑定错误会污染工单与待答路由。
Ruling: 根收到子 Report attention 时根等待用户；中间上级等待上游，发起节点也暂停等待答案 — spec §6 的路由描述优先，回答后恢复等待节点 — 错了的代价：等待状态与 TUI 可能不一致。
Ruling: Task 4 对 Runner 定义窄接口，Task 8 完整实现；7 dispatcher 允许10/12补齐 handler — plan 存在前向依赖，串行任务不能直接导入不存在文件 — 错了的代价：最终接线必须由集成测试证明。
Ruling: 事件日志修复损坏末行时保留合法事件并隔离损坏尾巴，恢复追加可解析行 — 仅 append 到半行会合并损坏新事件，违背 seq/JSONL 要求 — 错了的代价：崩溃尾部碎片不再在主日志里。
Ruling: 三种真实 Runner 续话是否可用保留为 live-check 人工验收结论，不用 argv 快照宣称真实可用 — spec §12.1 禁止默认测试调真实 CLI — 错了的代价：真实兼容性待用户人工验收。

## 环境修复

- 已授权补齐独立 Serena 配置为 typescript, markdown，原生 restart；MCP 绑定与 Markdown 符号复验通过，TS 在新建源码后验收。
- 修复 Shell 多行矩阵参数：使用 Bash while/read 数组；graphify 实际查询单独调用，避免含 --help 的复合命令被 hook 误归为 NA。

Task 1: 测试计数阻塞已由共享源码现有提交 3cc0f5f 修复并分发，本会话未重复修改；task1-count-recheck PASS tests=2。
Task 1: RED=20261110T123535Z-task1-red.log（模块不存在，与 brief 一致）；GREEN=20261110T130101Z-task1-count-recheck.log（2/2）；pnpm build 通过。
Task 1: Ruling: 枚举直接作为对外契约固定 tuple 并冻结，沿用 brief 断言 — 此处 tuple 是公共协议而非私有实现 — 错了的代价：协议改版需要同步更新断言。
Task 1: 已提交测试与实现，HEAD=f0034549f1cd08233ab58847dd94e60672a5fb1c；只暂存本 Task 的 .gitignore 片段，用户既有 .cursor/ 忽略项保持未提交。
Task 1: complete (commits 3d12dc8..f003454, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task1 -- pnpm vitest run tests/core → PASS focused tests=2 failures=0 errors=0 skipped=0 exit=0 0.8s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T130413Z-task1.log)

Baseline: Task 1 后重建成功（20261110T130437Z-baseline.log），pnpm test 2/2，0失败。
Task 2: Ruling: 不隔离或删除损坏尾巴，追加前补换行、读取时跳过损坏行 — 修正先前 pre-flight 裁决，保持严格仅追加与所有合法事件可读 — 错了的代价：原日志保留损坏行，消费者必须容错读取。
Task 2: Ruling: append 串行扫描当前文件最后合法 seq，不只依赖构造时缓存 — 外部截断时内存 lastSeq 失效，当前小型日志先选正确性 — 错了的代价：每次追加 O(日志体积)，大型日志应优化。
Task 2: RED 模块缺失，与 brief 一致；GREEN 4/4；pnpm build 通过；测试临时目录移入废纸篓。
Task 2: complete (commits f003454..d6d0438, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task2 -- pnpm vitest run tests/core/events.test.ts → PASS focused tests=4 failures=0 errors=0 skipped=0 exit=0 0.8s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T130756Z-task2.log)

Task 3: Ruling: EventLog.append 支持以 seq 构造 payload 的回调，保留既有对象调用 — attention ID 必须在写盘前确定，不能用空 ID 日志再改内存 — 错了的代价：回调只能构造事件，不能提前提交状态。
Task 3: 测试转问原 ID 修正后5/5；新增持久化 ID 测试 RED 空字符串 vs attn-5；修复后状态机/日志9/9，编译通过。
Task 3: complete (commits d6d0438..249852c, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task3 -- pnpm vitest run tests/core/state.test.ts tests/core/events.test.ts → PASS focused tests=9 failures=0 errors=0 skipped=0 exit=0 1.0s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T131715Z-task3.log)

Task 4: Ruling: TurnDriver.start/stop 是调度器窄边界，Task8 RunnerRegistry 将通过同边界接入 — Runner 实体只管进程，避免 CLI 调度逻辑 — 错了的代价：完整生命周期必须在8/12集成验收。
Task 4: RED 缺少 Inbox 模块；GREEN8/8，编译通过；非法名称和 wait 范围追加显式错误码。
Task 4: complete (commits 249852c..420c4ad, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task4 -- pnpm vitest run tests/core/protocol.test.ts → PASS focused tests=8 failures=0 errors=0 skipped=0 exit=0 0.8s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T132150Z-task4.log)

Task 5: Ruling: parseReport 返回会话未绑定的 ReportInput，Protocol 用会话补 ticket/assignment — spec MCP report 不允许伪造工单绑定；plan ZodType<Report> 签名与实际工具输入矛盾 — 错了的代价：绑定只能由 Protocol 创建，不能直接将输入持久化。
Task 5: Report 提交串行化，保障并发两个 attention 只有一个被接受；正常重复 report 更新最新汇报。RED模块缺失；GREEN13/13（含协议回归），编译通过。
Task 5: complete (commits 420c4ad..8d13271, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task5 -- pnpm vitest run tests/core/report.test.ts tests/core/protocol.test.ts → PASS focused tests=13 failures=0 errors=0 skipped=0 exit=0 0.9s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T132748Z-task5.log)

Task 6: YAML frontmatter按spec独立解析主题和条目；key NFKC/空白/大小写归一化；无查询拒绝，主题超过50要求细化。RED模块缺失；GREEN4/4；编译通过。示例数据仅写仓库examples，不写用户共识配置。
Task 6: complete (commits 8d13271..cda0d2d, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task6 -- pnpm vitest run tests/consensus/store.test.ts → PASS focused tests=4 failures=0 errors=0 skipped=0 exit=0 0.8s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T133157Z-task6.log)

Task 7: MCP仅本机stdio/shim和Unix socket，启动缺socket退出2；Core执行schema及tool权限检查；Task9将注册preset工具子集，Task10/12补handler。RED缺模块/退出1；GREEN3/3，编译通过。
Task 7: complete (commits cda0d2d..1d45c54, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task7 -- pnpm vitest run tests/shim → PASS focused tests=3 failures=0 errors=0 skipped=0 exit=0 1.3s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T133759Z-task7.log)

Task 8: Ruling: 用户明确选择 Codex 仅作职能节点，rootSafe=false，根启动显式拒绝 — CLI read-only不能移除apply_patch，不能满足根无执行工具 — 错了的代价：首版根可换范围为Claude/Pi，Codex根延后。
Task 8: Ruling: MCP配置统一保存JSON，Codex在spawn时转成-c参数；Codex outputSchema=false先走Baton校验 — 避免空格路径参数串拆分错误，schema文件注入需后续原生兼容验收 — 错了的代价：Codex结构化输出由Baton验证。
Task 8: 实测help确认Claude/Pi禁内置工具参数；仅快照和伪进程测试，未调用真实CLI模型。RED缺模块；快照格式修正后7/7，stdin/empty RED→GREEN8/8，编译通过。
Task 8: complete (commits 1d45c54..1f1743f, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task8 -- pnpm vitest run tests/runners → PASS focused tests=8 failures=0 errors=0 skipped=0 exit=0 1.0s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T135508Z-task8.log)

Task 9: preset载入时根execution必须false；Protocol.delegate默认Runner来自preset；Core工具子集与Registry身份/执行配置在Task12完整绑定。RED模块缺失；GREEN13/13含协议回归，编译通过。默认模型遵循已审批plan的claude-sonnet-5-5。
Task 9: Ruling: 纠正误声明 S4，保留原声明备份与原始 JSONL — 实际三次 replace_content 仅改导入、构造参数及 delegate 局部语句，按工具矩阵归 NA；不是整体方法/类符号体替换，不补造 S4 调用 — 错了的代价：若将整体符号替换误归局部编辑，会削弱门禁；本次已逐项核对真实 needle/repl。原始 hook JSONL SHA256=8ea726a6c7bbfc4ccc1fb2dbb110800c303db956c7fe1e6709d0b35dbf8f0703。
Task 9: complete (commits 1f1743f..e8ee855, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task9 -- pnpm vitest run tests/core/preset.test.ts tests/core/identity.test.ts tests/core/protocol.test.ts → PASS focused tests=13 failures=0 errors=0 skipped=0 exit=0 1.0s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T140119Z-task9.log)

Task 10: RED4失败（tool缺失与未隐式retry），GREEN12/12含协议回归，编译通过。TurnDriver增加可选continuable，真实Registry在最终接线提供；retry按同一Ticket记录原任务/汇报/新输入。
Task 10: complete (commits e8ee855..c1b07ec, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task10 -- pnpm vitest run tests/core/ticket-tools.test.ts tests/core/protocol.test.ts → PASS focused tests=12 failures=0 errors=0 skipped=0 exit=0 0.7s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T141859Z-task10.log)

Task 11: Ruling: project接受可选事件列表，App只从EventLog读取日志 — plan纯函数只接state不足以提供日志，保留state投影且显式事件输入 — 错了的代价：调用者需提供事件才能显示日志。UI skill移动端建议不适用于Ink，保留键盘/文本/状态清晰要求。RED模块缺失，GREEN2/2，编译Array.fromAsync问题改for-await后通过。
Task 11: complete (commits c1b07ec..f1a8d95, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task11 -- pnpm vitest run tests/tui → PASS focused tests=2 failures=0 errors=0 skipped=0 exit=0 0.9s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T142430Z-task11.log)

Task 12: Ruling: 根在收到输入时开始轮次；初始化仅建立根与socket，避免空任务消耗模型 — spec终端输入驱动；CLI启动无需预跑未知任务 — 错了的代价：启动后需用户输入才有Runner事件。
Task 12: 入口绑定preset工具、identity/execution、任务板/ask handlers与Runner；轮次开头领取Inbox。RED缺cli；GREEN14/14覆盖e2e/runners/shim，编译通过；help及非live模式实测通过，未调用真实模型。
Task 12: complete (commits f1a8d95..22a6024, tests: python3 /Users/ma/.agents/skills/super-dev/scripts/test-run.py run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root '/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0' --scope focused --label task12 -- pnpm vitest run tests/e2e tests/runners tests/shim → PASS focused tests=14 failures=0 errors=0 skipped=0 exit=0 1.2s dirty=true log=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261110T143639Z-task12.log)

Final review attempt: 质量审查者误调用派发型code-review技能后硬停，未形成源码结论；违规后台已停止，结果未采用。失败报告另存super-dev-phase3-quality-review-interrupted.md；恢复同一质量审查者完成原审查，不是修复后复审、不新增审查席位。

## Final 修复与裁决

Final: fixed C1 / I4 异步报告不唤醒及消息正文不可领 — late worker report wakes idle root / active round can claim messages RED→GREEN, suite 69/69。
Final: fixed C2 / I11 旧轮污染及根重入 — waiting-user cannot start a second root / message after waiting report never starts an overlapping assignment RED→GREEN；late old assignment completion 验证原Assignment ID隔离，suite69/69。
Final: fixed I1 / I3(cwd) 委派目录被忽略 — delegate cwd reaches actual SpawnRequest RED→GREEN, suite69/69。
Final: fixed I2 并发同名覆盖 — concurrent identical delegates create only one ticket RED→GREEN, suite69/69。
Final: fixed I3(schema) / I6 结构化输出未校验 — invalid structured output is rejected before report persistence RED→GREEN, suite69/69。
Final: fixed I5 ready后kill仍显示成功 — ready then process error replaces success with failure report RED→GREEN, suite69/69。
Final: fixed I7 / I8 续读丢失及其它长文本无界 — spill report can recover its final character / long consensus values have an executable bounded read pointer RED→GREEN, suite69/69。
Final: fixed I9 关闭后等待定时器残留 — closing server aborts pending wait timers / closing fake runner blocked in wait exits promptly RED→GREEN, suite69/69。
Final: fixed I10 陈旧socket阻止重启 — stale socket is recoverable but active core is never replaced RED→GREEN, suite69/69。
Final: fixed I12 / I13 MCP配置碰撞 — MCP configs for slash and hyphen names cannot collide RED→GREEN, suite69/69。
Final: fixed I14 配置准备中关闭仍spawn — closing during config preparation never spawns a runner RED→GREEN, suite69/69。
Final: Ruling: 新增inbox_claim与read_more两个只读协作工具 — wait_agent按spec不消费正文，已有工具不足以领取普通消息；600字符分页需可执行指针，闭合原有契约 — 错了的代价：预设必须允许这两个工具，外部客户端应使用新工具名单。
Final: Ruling: Report持久化保留原文，仅MCP输出层递归摘要与spill分页 — 修正Task5截断实现与旧断言，避免不可逆丢失尾部 — 错了的代价：内存和JSONL增加原文字节，spill指针限当前运行时。
Final: Ruling: structured在ready时要求满足工单schema，progress/waiting/失败可不含最终结果 — 中间汇报不是最终schema产物；ready必须验证 — 错了的代价：消费者只能将ready.structured视为已校验最终结果。
Final: Ruling: 真实CLI续话/模型兼容性仍留人工验收；日志回放、DAG、共识写回、跨分支通信、Cursor/Orca适配器及依赖内部实现不纳入首版 — 对应两席Declined to judge与spec非目标 — 错了的代价：不宣称这些能力已完成。
Final: minor (deferred): 无。
Final review: fixed — spec No / quality No 的全部已核实承重发现已在一次修复中处理，原报告No保留不改；整套69/69通过，进入Phase4最终构建和冒烟。

Phase 4: full tests69/69 + build通过（20261110T154324Z-phase4.log）；PTY启动冒烟退出超时，Phase4硬停，不宣告最终完成。失败记录phase4-tui-smoke-failed.log；临时状态移废纸篓。未提交用户业务任务、不调真实模型；需用户决定后续，未自动进入第二次修复。

Phase 4 recovery: 用户明确授权诊断与必要额外修复。原openpty+Popen未建立控制终端，Ctrl-C只回显、不能按真实终端投递；窗口尺寸不是唯一因素。pty.fork建立控制终端，30x100并等待输入就绪后，编译TUI三区启动成功、Ctrl-C退出0（phase4-tui-smoke-controlling.log）。本次未改应用代码、不调用真实模型。
Final: Ruling: 最终启动冒烟用控制终端pty.fork而非无控制终端openpty — 对照复验确认原失败属于验证环境，不修应用绕过 — 错了的代价：验证覆盖本机控制终端场景，非交互PTY不承诺同样行为。
Phase 4: verified — 完整套件69/69、pnpm build通过（20261110T160042Z-phase4-verified.log）；真实TUI启动和Ctrl-C退出0；回归20文件保留。无push/merge，用户原改动未提交。
