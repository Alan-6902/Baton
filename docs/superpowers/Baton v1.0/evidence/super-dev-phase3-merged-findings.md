# Phase 3 终审合并清单

- spec 结论：no；quality 结论：no
- 同一位置的多条已归为一组：确认是同一问题就只修一次，严重度取组内最高；不是同一问题则分别处理。

## Critical（2）

### C1 worktrees/v1.0/src/core/protocol.ts:60

[quality · 原判 Critical]

1. **异步 Report 不会唤醒已结束轮次的上级，主协作链停在收件箱。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:60-61`、`:87-90`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:26-27`。
   - 输入状态 → 错误行为：lead 委派后结束轮次并进入 idle，worker 随后提交 ready 或 attention → `report` 只 push 上级 inbox；没有调度上级下一轮，attention 仅改变展示状态，不启动 Runner。根不会转述结果或调用 ask_user，直到用户另发输入才可能领取该消息。多级树中，已经结束的中间节点同样无法转问。
   - 影响：违反端到端成功标准 1、3；根 persona 要求委派后安静，但运行时没有结果到达时的恢复机制。
   - 测试盲点：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/tests/e2e/fake-roundtrip.test.ts:15-30` 人为让根在同轮 wait 后直接 ask；`:35-50` 由测试代码直接 delegate、读取全局 attention 并调用根 askUser，绕过中间节点转问，未验证真实链路。
   - 修复方向：消息/Report 到达时，对已无活动轮次的上级调度一次续话，并合并并发到达的输入；补根先退出、子后报告以及中间节点先退出的完整 FakeRunner 测试。

### C2 worktrees/v1.0/src/core/protocol.ts:72

[quality · 原判 Critical]

2. **节点状态与轮次生命周期脱钩，旧轮次结束会错误终结或重跑新 Assignment。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:72-78`、`:92-105`、`:124-132`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/state.ts:66-69`、`:92-94`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:30-35`、`:42`。
   - 输入状态 → 错误行为：worker 调 report(waiting) 后尚未退出，节点已变 idle；父节点立即 send_message → 创建第二个 Assignment 并启动第二个进程。旧进程随后结束时，回调只有 node.name，`onTurnEnded` 按名称取得最新未结束 Assignment，而不是旧轮次的 Assignment。新轮尚未 report 时会被错误触发 no-report 兜底重跑；已经 report 时会被旧结果提前结束。
   - 同类触发：对运行中的节点 ticket_retry，`stop()` 仅等 handle.result，不等事件消费与旧 job 的 onTurnEnded 完成；旧 aborted 回调可把新派工标成 failed。handles 按名称覆盖也会丢失旧活动进程的管理入口。
   - 影响：多进程同时执行同一任务、汇报归属污染、派工提前结束；普通后续消息或重试即可触发。
   - 修复方向：按节点串行化轮次切换，以 generation/Assignment ID 绑定 Report 与结束回调；stop 等待旧轮次完整收尾。不要用 Report 导出的 idle/done 代替进程是否已退出。用可控延迟 Runner 覆盖 report 后延迟退出及 retry 后旧回调晚到。

## Important（14）

### I1 worktrees/v1.0/src/core/protocol.ts:17

[quality · 原判 Important]

4. **delegate 接受 cwd，但执行始终使用根工作目录。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:17`、`:41-44`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:29`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/shim/tools.ts:6`。
   - 输入状态 → 错误行为：delegate({cwd:'/repo-B', prompt:'修改文件'}) 在 /repo-A 的 runtime 中调用 → schema 接受 cwd，但 Protocol 不保存也不传递；SpawnRequest.cwd 固定为 registry 的 opts.cwd，即 /repo-A。
   - 影响：worker 在错误仓库读写，用户以为限定到 B 的任务实际操作 A。
   - 修复方向：保存派工执行目录并传给 Runner，后续续话/retry 保持同一目录；无法支持时应明确拒绝该参数而非静默忽略。用 FakeRunner 检查 req.cwd 即可，无需真实 CLI。

### I2 worktrees/v1.0/src/core/protocol.ts:37

[quality · 原判 Important]

1. **并发 delegate 可接受两个相同名称，覆盖节点并创建两张工单。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:37-43`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/state.ts:25-31`。
   - 输入状态 → 错误行为：同一 caller 并发两次 delegate(name='a') → 两次都在 await 写日志前通过 nodes.has；createNode 内也在写盘前检查，写盘后直接 set。结果两次成功、同名节点被覆盖、children 重复、两张 Ticket 都绑定同一名称，后续 activeAssignment/report 归属不可靠。
   - 测试盲点：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/tests/core/protocol.test.ts:33-39` 只测试顺序重复，不能证明 Review Focus 3 的并发安全。
   - 修复方向：名称在异步落盘前原子预留，或将整个 delegate 事务按 caller 串行化；失败释放预留。补 Promise.allSettled 并发同名断言，必须只创建一个节点、一张工单。

### I3 worktrees/v1.0/src/core/protocol.ts:41（同位置多条）

[spec · 原判 Important]

4. **委派 `cwd` 被接受但执行时静默忽略**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:41-44`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:29`。
   - 输入状态 → 错误行为：运行时 cwd 为项目 A，根合法调用 `delegate({cwd:项目B,prompt:'修改当前仓库文件'})`；字段通过 shim schema，但没有存入节点、Ticket 或启动请求，最终 SpawnRequest.cwd 仍固定为项目 A。
   - 影响：职能节点可能在错误仓库执行读写；明确的授权目录参数与真实执行边界不一致。
   - 修复：在委派绑定中保存并解析 cwd，启动、续话和 retry 沿用正确目录；验证传入 SpawnRequest 的目录，而非只验证 schema 接受参数。
   - 依据：spec §6 delegate 的 cwd 契约、Task 4／8。语义证据：hook 第 14、18、64 行。

[quality · 原判 Important]

5. **output_schema 只被传给部分 Runner，Baton 从未验证 report.structured。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:41`、`:49-57`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/report-schema.ts:12`、`:16-19`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:29`。
   - 输入状态 → 错误行为：委派要求 structured 为含必填字段的对象，Pi/Codex/FakeRunner 报 ready，structured 缺失或类型错误 → z.unknown().optional() 原样接受，直接持久化 ready；没有读取 Ticket 的 outputSchema 做校验。
   - 影响：无原生 schema 能力的 Runner 完全绕过结构化结果契约；也没有证明 Claude 的原生最终输出与 MCP report.structured 是同一个已校验对象。违背账本 Task 8 的“由 Baton 校验”裁决。
   - 修复方向：在绑定工单后按其 JSON Schema 校验 structured；缺失、无效 schema、验证失败均显式错误。补合法/非法/缺失 structured 测试，不只测试 argv。

### I4 worktrees/v1.0/src/core/protocol.ts:61

[spec · 原判 Important]

1. **当前轮次无法读取新消息正文，轮次结束也不自动接续待处理输入**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:61,67-83,88-105,135-139`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:26-34`。
   - 输入状态 → 错误行为：父节点在当前轮调用 `wait_agent`，子节点随后 `send_message` 或提交 attention；等待只返回 `{timedOut:false}`，正文仍在 Inbox。唯一 `claim` 位于下一次 `RunnerRegistry.start` 开头，MCP 没有领取正文的工具。当前轮继续等待会立即再次返回 false，却无法得知消息内容；父节点结束轮次后也不会因已排队消息自动启动下一轮。
   - 影响：普通消息无法在活跃轮次使用；三层待答上抛和根自动转述不能靠现有等待契约可靠完成。已知 Ticket 可通过 `ticket_get` 查报告，但这不解决普通消息与 attention-answer 正文，也不解决 idle 上级被唤醒。
   - 修复：保留 `wait_agent` 不消费的约定，补齐明确的轮次交接／收件箱读取机制，并在轮次边界调度待处理输入；中间节点回答后不能只改成 running 而没有实际轮次。
   - 依据：spec §1 成功标准 1、3，§6 轮次模型、send_message、wait_agent；Task 4、8、12。语义证据：hook 第 10、12、16、18、30、31、45 行。

### I5 worktrees/v1.0/src/core/protocol.ts:92

[spec · 原判 Important]

7. **已提交 ready 后被 kill，工单仍展示待验收的成功报告**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:92-104`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/state.ts:115-118`。
   - 输入状态 → 错误行为：子节点提交 `ready` 后，在进程退出前被 SIGKILL；processHandle 正确返回 error，但 onTurnEnded 因 assignment 已在 reported 中而跳过 failed 汇报，仅结束 Assignment 并设 node.failed；ticketStage 优先看到旧 ready，仍为 person/review，父 Inbox 也只有成功 Report。
   - 影响：根和任务板可继续把异常终止的结果当正常待验收，进程错误没有进入任务级汇报；当前 kill 测试只检查 processHandle，不覆盖此组合状态。
   - 修复：异常终止时保留已有产物／报告但追加或投递明确失败诊断，使最新任务阶段与进程失败一致；不得触发缺 report 重跑。
   - 依据：Review Focus 5、Task 5／8、spec §7 失败显式记录。语义证据：hook 第 11、42、63、68 行。

### I6 worktrees/v1.0/src/core/report-schema.ts:12

[spec · 原判 Important]

2. **`output_schema` 没有校验 `report.structured`**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/report-schema.ts:12,16-19`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:49-57`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:29`。
   - 输入状态 → 错误行为：委派声明 `{type:'object',required:['ok'],properties:{ok:{type:'boolean'}}}`，Pi／Codex 子节点提交 `ready` 且 `structured:{ok:'不是布尔值'}`，或完全省略 structured；schema 将它作为 unknown 接受，协议直接持久化并投递给上级。
   - 影响：承诺“校验通过的值”实际未校验；Claude 的最终输出约束也不等于 MCP report 参数校验。
   - 修复：按当前 Assignment 对应 Ticket 的 mandate schema 验证结构化结果，再接受、记录和投递；增加三种 Runner 共用的协议级非法值用例。
   - 依据：spec §5.3、§7；Task 8 Ruling（账本第 66 行）明确 Codex 由 Baton 校验。语义证据：hook 第 9、18、26、28、30、34 行。

### I7 worktrees/v1.0/src/core/report-schema.ts:16

[quality · 原判 Important]

6. **摘要截断永久丢弃尾部，more 指针无法续读。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/report-schema.ts:16-19`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/ticket-tools.ts:15-23`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/tests/core/ticket-tools.test.ts:26-31`。
   - 输入状态 → 错误行为：提交 601 字符 summary，关键信息位于第 601 字符 → parseReport 仅保留前 600，再持久化；ticket_get(assignment=...) 仍返回同一个截断 Report。chars/more 宣称可以续读，但原文已不存在。
   - 影响：Inline & Spill 变成不可恢复的数据丢失，长结果末尾的结论或风险无法被上级检索。当前测试恰好把展开结果仍为 600 当作正确行为。
   - 修复方向：持久化完整内容，仅在摘要返回时截断并提供有效的定位信息；展开指定 Assignment 返回完整报告。测试必须断言最后一个字符可恢复。

### I8 worktrees/v1.0/src/core/report-schema.ts:17

[spec · 原判 Important]

3. **Inline & Spill 提示无法读回原文，且其他返回文本未限长**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/report-schema.ts:17-19`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/ticket-tools.ts:13,20-22`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/consensus/store.ts:38`。
   - 输入状态 → 错误行为：提交 601 字符 summary 后，保存进日志和 Assignment 的已是 600 字符版本；按 more 提示调用 `ticket_get` 并指定 assignment，返回的仍是同一个截断 Report，第 601 字符永远取不回。601 字符共识 value／decision.text／attention.question 则会完整返回，没有 chars／more。
   - 影响：续读是无效承诺，长报告的验收信息丢失；“所有返回体文本字段 ≤600”未实现。现有测试只验证展开后仍为 600 字符，不能证明 spill。
   - 修复：保存原文，以稳定 ID 续读；普通查询返回摘要及可执行续读指针，对其他返回文本同样落实限长策略。
   - 依据：spec §5.3、§6 Inline & Spill；Global Constraints 第 23 行、Task 2、5、10。语义证据：hook 第 26、27、32、58 行；review package 第 4638-4643 行。

### I9 worktrees/v1.0/src/core/socket-server.ts:24

[quality · 原判 Important]

3. **socket 断开不会取消 wait_agent 的长定时器，正常退出仍可挂住一小时。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/socket-server.ts:24-29`、`:62`、`:78-79`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:135-139`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/inbox.ts:23-35`。
   - 输入状态 → 错误行为：节点调用 wait_agent(timeout_ms=3600000)，没有新消息；Runner 被终止或 runtime.close 销毁连接 → Core 的 dispatch Promise 不取消，Protocol 没把 signal 传给支持取消的 Inbox.waitFor。waiter 与有引用的 setTimeout 留在 core，直到满一小时。
   - 影响：即使 Runner 已停、server 已关闭，Node 事件循环仍被计时器保持；多次中断还会累积悬挂 waiter。
   - 修复方向：为连接/轮次建立 AbortController，断连、中断及关闭时取消未完成请求，将 signal 传入 waitFor。测试应断言关闭后 waiter 和活动定时器清零，不能只测 RPC 返回。

### I10 worktrees/v1.0/src/core/socket-server.ts:68

[quality · 原判 Important]

8. **崩溃留下的 Unix socket 会阻止同 workspace 再次启动。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/socket-server.ts:68-75`。
   - 输入状态 → 错误行为：Baton 被 SIGKILL，core.sock 路径残留但已经没有监听进程；重新启动相同 cwd → listen 直接绑定已有路径并报 EADDRINUSE，没有探测并区分存活 core 与陈旧 socket，也没有恢复路径。
   - 影响：一次异常退出使该 workspace 不能按 README 的普通启动方式再运行，必须用户手工清理。此处是重新启动的资源清理，不是已明确延后的节点日志回放恢复。
   - 修复方向：启动时安全检测现有 socket；存活实例明确拒绝，确认陈旧后移到废纸篓再绑定，避免删除活动实例 socket。补 stale socket 与 active core 两种启动测试。

### I11 worktrees/v1.0/src/core/state.ts:89

[spec · 原判 Important]

6. **根处于 waiting-user 时仍能开启第二个根进程**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/state.ts:89-91`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/cli.ts:50-54`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:30`。
   - 输入状态 → 错误行为：根进程尚在执行，子 Report attention 把根 state 改成 waiting-user，但根还未调用 ask_user，因此输入区没有 pendingAsk；用户提交普通输入，submit 仅拒绝 running，遂启动第二个同名根进程，并覆盖 handles 中第一个 handle。
   - 影响：两个进程并发控制同一树／会话，违反用户只面对一个根节点；中断和关闭也不能可靠追踪被覆盖的进程。
   - 修复：用真实活跃轮次标记而非领域状态判定 busy，根待答期间锁定普通输入或排队；同节点 start 必须拒绝重入。
   - 依据：spec §3 反目标、§6 单节点轮次、§9 输入锁；Task 11／12。语义证据：hook 第 9、17、29、69、81 行。

### I12 worktrees/v1.0/src/runners/mcp-config.ts:4

[quality · 原判 Important]

7. **MCP 配置文件名的路径编码有碰撞，会把不同节点绑定为同一身份。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/mcp-config.ts:4-6`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:28-30`。
   - 输入状态 → 错误行为：同一种 Runner 的合法节点 lead/a-b 与 lead/a/b 并行启动，maxDepth=2 → 两者 node.replaceAll('/', '-') 都是 lead-a-b，写入同一个配置文件。后写覆盖前写，CLI 读取配置时可能拿到另一节点的 --node。
   - 影响：汇报落到错误节点/工单，继承错误 preset 工具集合，违反 shim 身份不可伪造的前提；并发非原子覆盖还可能让 CLI 读到半份 JSON。
   - 修复方向：用完整名称的无碰撞编码/摘要或独立轮次配置路径，避免跨节点共享文件。补上述两个名字的配置路径及实际 --node 隔离断言。

### I13 worktrees/v1.0/src/runners/mcp-config.ts:5

[spec · 原判 Important]

5. **合法名称路径会碰撞同一 MCP 配置文件，串错节点身份**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/mcp-config.ts:5-6`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:28-30`。
   - 输入状态 → 错误行为：maxDepth=2，同一 Runner 同时存在合法节点 `lead/a-b` 与 `lead/a/b`；两者都写 `claude-lead-a-b.json`。后一次写入覆盖前一次文件，前一 CLI 若随后读取 MCP 配置，会启动绑定后一节点的 shim。
   - 影响：破坏“节点身份由 shim 启动参数决定”的前提，Report／消息可能绑定错误工单；也可能在覆盖写入过程中读到不完整 JSON。
   - 修复：采用名称路径的无碰撞编码或哈希，配置文件按轮次唯一且写完再提供给 CLI。
   - 依据：spec §5.1 名称路径、§6 身份不可伪造；Task 7／8、Report 绑定 Ruling。语义证据：hook 第 9、79、85 行。

### I14 worktrees/v1.0/src/runners/registry.ts:21

[quality · 原判 Important]

2. **关闭时未完成配置写入的 job 仍可在关闭之后 spawn，且永远错过 stop 快照。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:21-30`、`:43`。
   - 输入状态 → 错误行为：start 已进入 job，停在 await writeMcpConfig，尚无 handle；此时 close 设置 closing 并停止当前 handles 快照 → 配置写完后 job 不复查 closing，仍 runner.spawn，再等待事件流。这个新 handle 没被关闭过程停止；close 只能等它自然完成。
   - 影响：退出操作仍启动模型任务，关闭挂起，子进程可继续访问或修改业务目录。
   - 修复方向：取消准备中的 job；spawn 前再次核验关闭/取消状态，关闭过程覆盖准备中与已启动的所有轮次，而不是只取 handles 快照。

## Minor（0）
