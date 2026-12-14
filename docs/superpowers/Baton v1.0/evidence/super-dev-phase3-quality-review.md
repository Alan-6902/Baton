### Strengths

- `Protocol.report` 使用独立串行队列，正常重复 Report 能更新最新汇报，并发创建第二个 attention 会被拒绝；`ReportSchema` 校验六态，并要求 blocked 带 attention。对应 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:47-65`、`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/report-schema.ts:6-14`。
- `EventLog` 串行追加、补齐损坏末行后的换行并跳过无法解析的行；外部截断后重新读取合法 seq，符合账本最终裁决。对应 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/events.ts:40-65`。
- Core 对 tool 输入和 preset 权限做服务端检查，shim 的 socket 缺失路径有明确非零退出；身份上下文没有加载共识 value。对应 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/socket-server.ts:38-54`、`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/shim/index.ts:50-59`、`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/identity.ts:4-8`。
- Codex 仅作职能节点、根初始化不预跑模型、真实续话留给人工验收，均有明确 Ruling，不将这些已批准边界误报为缺陷。

### Issues

#### Critical

1. **异步 Report 不会唤醒已结束轮次的上级，主协作链停在收件箱。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:60-61`、`:87-90`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:26-27`。
   - 输入状态 → 错误行为：lead 委派后结束轮次并进入 idle，worker 随后提交 ready 或 attention → `report` 只 push 上级 inbox；没有调度上级下一轮，attention 仅改变展示状态，不启动 Runner。根不会转述结果或调用 ask_user，直到用户另发输入才可能领取该消息。多级树中，已经结束的中间节点同样无法转问。
   - 影响：违反端到端成功标准 1、3；根 persona 要求委派后安静，但运行时没有结果到达时的恢复机制。
   - 测试盲点：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/tests/e2e/fake-roundtrip.test.ts:15-30` 人为让根在同轮 wait 后直接 ask；`:35-50` 由测试代码直接 delegate、读取全局 attention 并调用根 askUser，绕过中间节点转问，未验证真实链路。
   - 修复方向：消息/Report 到达时，对已无活动轮次的上级调度一次续话，并合并并发到达的输入；补根先退出、子后报告以及中间节点先退出的完整 FakeRunner 测试。

2. **节点状态与轮次生命周期脱钩，旧轮次结束会错误终结或重跑新 Assignment。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:72-78`、`:92-105`、`:124-132`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/state.ts:66-69`、`:92-94`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:30-35`、`:42`。
   - 输入状态 → 错误行为：worker 调 report(waiting) 后尚未退出，节点已变 idle；父节点立即 send_message → 创建第二个 Assignment 并启动第二个进程。旧进程随后结束时，回调只有 node.name，`onTurnEnded` 按名称取得最新未结束 Assignment，而不是旧轮次的 Assignment。新轮尚未 report 时会被错误触发 no-report 兜底重跑；已经 report 时会被旧结果提前结束。
   - 同类触发：对运行中的节点 ticket_retry，`stop()` 仅等 handle.result，不等事件消费与旧 job 的 onTurnEnded 完成；旧 aborted 回调可把新派工标成 failed。handles 按名称覆盖也会丢失旧活动进程的管理入口。
   - 影响：多进程同时执行同一任务、汇报归属污染、派工提前结束；普通后续消息或重试即可触发。
   - 修复方向：按节点串行化轮次切换，以 generation/Assignment ID 绑定 Report 与结束回调；stop 等待旧轮次完整收尾。不要用 Report 导出的 idle/done 代替进程是否已退出。用可控延迟 Runner 覆盖 report 后延迟退出及 retry 后旧回调晚到。

#### Important

1. **并发 delegate 可接受两个相同名称，覆盖节点并创建两张工单。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:37-43`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/state.ts:25-31`。
   - 输入状态 → 错误行为：同一 caller 并发两次 delegate(name='a') → 两次都在 await 写日志前通过 nodes.has；createNode 内也在写盘前检查，写盘后直接 set。结果两次成功、同名节点被覆盖、children 重复、两张 Ticket 都绑定同一名称，后续 activeAssignment/report 归属不可靠。
   - 测试盲点：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/tests/core/protocol.test.ts:33-39` 只测试顺序重复，不能证明 Review Focus 3 的并发安全。
   - 修复方向：名称在异步落盘前原子预留，或将整个 delegate 事务按 caller 串行化；失败释放预留。补 Promise.allSettled 并发同名断言，必须只创建一个节点、一张工单。

2. **关闭时未完成配置写入的 job 仍可在关闭之后 spawn，且永远错过 stop 快照。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:21-30`、`:43`。
   - 输入状态 → 错误行为：start 已进入 job，停在 await writeMcpConfig，尚无 handle；此时 close 设置 closing 并停止当前 handles 快照 → 配置写完后 job 不复查 closing，仍 runner.spawn，再等待事件流。这个新 handle 没被关闭过程停止；close 只能等它自然完成。
   - 影响：退出操作仍启动模型任务，关闭挂起，子进程可继续访问或修改业务目录。
   - 修复方向：取消准备中的 job；spawn 前再次核验关闭/取消状态，关闭过程覆盖准备中与已启动的所有轮次，而不是只取 handles 快照。

3. **socket 断开不会取消 wait_agent 的长定时器，正常退出仍可挂住一小时。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/socket-server.ts:24-29`、`:62`、`:78-79`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:135-139`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/inbox.ts:23-35`。
   - 输入状态 → 错误行为：节点调用 wait_agent(timeout_ms=3600000)，没有新消息；Runner 被终止或 runtime.close 销毁连接 → Core 的 dispatch Promise 不取消，Protocol 没把 signal 传给支持取消的 Inbox.waitFor。waiter 与有引用的 setTimeout 留在 core，直到满一小时。
   - 影响：即使 Runner 已停、server 已关闭，Node 事件循环仍被计时器保持；多次中断还会累积悬挂 waiter。
   - 修复方向：为连接/轮次建立 AbortController，断连、中断及关闭时取消未完成请求，将 signal 传入 waitFor。测试应断言关闭后 waiter 和活动定时器清零，不能只测 RPC 返回。

4. **delegate 接受 cwd，但执行始终使用根工作目录。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:17`、`:41-44`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:29`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/shim/tools.ts:6`。
   - 输入状态 → 错误行为：delegate({cwd:'/repo-B', prompt:'修改文件'}) 在 /repo-A 的 runtime 中调用 → schema 接受 cwd，但 Protocol 不保存也不传递；SpawnRequest.cwd 固定为 registry 的 opts.cwd，即 /repo-A。
   - 影响：worker 在错误仓库读写，用户以为限定到 B 的任务实际操作 A。
   - 修复方向：保存派工执行目录并传给 Runner，后续续话/retry 保持同一目录；无法支持时应明确拒绝该参数而非静默忽略。用 FakeRunner 检查 req.cwd 即可，无需真实 CLI。

5. **output_schema 只被传给部分 Runner，Baton 从未验证 report.structured。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:41`、`:49-57`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/report-schema.ts:12`、`:16-19`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:29`。
   - 输入状态 → 错误行为：委派要求 structured 为含必填字段的对象，Pi/Codex/FakeRunner 报 ready，structured 缺失或类型错误 → z.unknown().optional() 原样接受，直接持久化 ready；没有读取 Ticket 的 outputSchema 做校验。
   - 影响：无原生 schema 能力的 Runner 完全绕过结构化结果契约；也没有证明 Claude 的原生最终输出与 MCP report.structured 是同一个已校验对象。违背账本 Task 8 的“由 Baton 校验”裁决。
   - 修复方向：在绑定工单后按其 JSON Schema 校验 structured；缺失、无效 schema、验证失败均显式错误。补合法/非法/缺失 structured 测试，不只测试 argv。

6. **摘要截断永久丢弃尾部，more 指针无法续读。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/report-schema.ts:16-19`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/ticket-tools.ts:15-23`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/tests/core/ticket-tools.test.ts:26-31`。
   - 输入状态 → 错误行为：提交 601 字符 summary，关键信息位于第 601 字符 → parseReport 仅保留前 600，再持久化；ticket_get(assignment=...) 仍返回同一个截断 Report。chars/more 宣称可以续读，但原文已不存在。
   - 影响：Inline & Spill 变成不可恢复的数据丢失，长结果末尾的结论或风险无法被上级检索。当前测试恰好把展开结果仍为 600 当作正确行为。
   - 修复方向：持久化完整内容，仅在摘要返回时截断并提供有效的定位信息；展开指定 Assignment 返回完整报告。测试必须断言最后一个字符可恢复。

7. **MCP 配置文件名的路径编码有碰撞，会把不同节点绑定为同一身份。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/mcp-config.ts:4-6`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:28-30`。
   - 输入状态 → 错误行为：同一种 Runner 的合法节点 lead/a-b 与 lead/a/b 并行启动，maxDepth=2 → 两者 node.replaceAll('/', '-') 都是 lead-a-b，写入同一个配置文件。后写覆盖前写，CLI 读取配置时可能拿到另一节点的 --node。
   - 影响：汇报落到错误节点/工单，继承错误 preset 工具集合，违反 shim 身份不可伪造的前提；并发非原子覆盖还可能让 CLI 读到半份 JSON。
   - 修复方向：用完整名称的无碰撞编码/摘要或独立轮次配置路径，避免跨节点共享文件。补上述两个名字的配置路径及实际 --node 隔离断言。

8. **崩溃留下的 Unix socket 会阻止同 workspace 再次启动。**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/socket-server.ts:68-75`。
   - 输入状态 → 错误行为：Baton 被 SIGKILL，core.sock 路径残留但已经没有监听进程；重新启动相同 cwd → listen 直接绑定已有路径并报 EADDRINUSE，没有探测并区分存活 core 与陈旧 socket，也没有恢复路径。
   - 影响：一次异常退出使该 workspace 不能按 README 的普通启动方式再运行，必须用户手工清理。此处是重新启动的资源清理，不是已明确延后的节点日志回放恢复。
   - 修复方向：启动时安全检测现有 socket；存活实例明确拒绝，确认陈旧后移到废纸篓再绑定，避免删除活动实例 socket。补 stale socket 与 active core 两种启动测试。

#### Minor

无；本轮不列纯风格问题。

### Recommendations

- 优先修复节点级轮次串行化与异步上级恢复，再补“旧回调晚到”“报告后延迟退出”“配置准备中关闭”的可控 FakeRunner 测试，避免仅增加 happy-path 断言。
- 把三层验收测试改成由各层 Runner 真正收到上一层/下一层输入并通过 MCP 转问原 attentionId；断言答案出现在孙节点下一轮 SpawnRequest.prompt，而不只是 attention/answered 日志存在。
- 已按 Review Focus 逐项检查：socket 缺失、Report 并发 attention、事件损坏尾行、信号退出路径已有实现证据；重名的并发场景仍缺安全保证。现有信号测试只检验 processHandle，标题中的“without retry turn”没有覆盖 Registry → Protocol 集成。
- 未裁判事项（不作为源码缺陷）：真实 Claude/Codex/Pi 的安装版本、模型可用性及续话兼容性，本轮遵守禁止真实 CLI 的边界，仍须按已批准的 live-check 人工验收；崩溃后节点状态回放、跨分支通信、共识写回，spec 明确为首版非目标；生成的锁文件逐个依赖包内部实现不在本次 correctness 审查范围。

### Assessment

- 审查依据：指定 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-review-3d12dc8..22a6024.diff` 的源码/测试变更，已掌握的 plan/spec/账本全部 Ruling 与 Review Focus；使用 graphify 定范围、Serena 定义与引用核验并回图校验。未自行重算 diff、未修改源码、未运行构建/测试或真实 CLI，因此不宣称本轮测试通过。
- 证据摘要：hook 已核验在场；实际命中 NA、S1、S2、G1。独立席位日志为 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-hook-general-purpose-a11028f8.jsonl`，当前 84 行。
- 工具行合规性：S1 → 第 6、16、17、23、24、31、37、47、55、61、69-73、79-81 行等；S2 → 第 7、18-20、25、27-28、36、39、41、46、48、51、57、59、67-68、74、82-84 行；G1 → 第 4、22、42、53、60、78 行。`evidence-log.sh super-dev 3` 返回通过；该校验是 Phase 汇总，本席位上述三个必需行也独立齐全。第 2 行原复合命令被归 NA 已原样保留，恢复后没有伪造或改写旧记录。
- 原中断过程保留在独立的 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-quality-review-interrupted.md`；恢复后未调用 Skill、Agent、Workflow 或委托其它会话，全部源码发现由原审查席位独立完成。本报告不把中断记录当作源码 finding，也不将证据行齐全说成此前流程从未违规。

**Reasoning:** 基础模块边界清晰，但关键异步协作、轮次归属和关闭路径仍存在可导致任务停滞、重复执行、错误目录写入及结果丢失的实际缺陷。现有测试主要覆盖顺序 happy path，不能支撑这些边界的生产就绪结论；必须修复并补充针对性验证。

**Ready to merge?** No
