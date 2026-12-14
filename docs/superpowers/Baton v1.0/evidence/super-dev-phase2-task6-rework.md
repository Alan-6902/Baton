先读本轮原任务说明 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task6-dev-worker-prompt.md` 和它指向的第 3 段交接说明，沿用其全部边界。只做任务 6 的一次 D3 返工，当前 HEAD `b47726189ac0d52d19fc38df8bd4444b838a6c99`，不改原有提交，不做任务 4、7，不读任何作者资产或外部源码，不使用真实调度或会话。

## 缺口与可判别的验证

1. **同一服务进程里，同一存储目录的两个 RunStore 可以漏看对方的活跃写租约和请求去重。** `run-store.ts:342–365,399–449` 只在实例内排队、首次加载缓存、提交前只查本次脏运行的代次；`scheduler.ts:301–360` 使用这个缓存检查全局请求和其他运行的占用。原 oneClaim 最后一项只覆盖同一实例跨运行和不同实例写同一运行时旧代次，并未覆盖两者交集。先在同一隔离 storeDir 注册两个写同一真实根的运行 A、B，让两个实例都预读当前快照，第一实例认领 A，再从第二实例尝试认领 B；即便两次不并发，也不得都拿到 fresh=true。还要用两个实例并发竞争同任务及跨运行相同 requestId 覆盖该问题，写不同根原有行为不退化。在单一持锁服务进程边界内，对相同实际存储目录串行化，跨运行判断需基于锁内最新事实或明确拒绝过期事务，不得只锁单个 runId。保持原有旧代次冲突保护，不要删弱原用例；只读不可建目录。不引入新服务、真实跨进程联调或新的外部依赖。考虑写入已发生但返回失败后缓存不能继续对其他运行给出虚假的无占用结论。
2. **活动尝试与任务状态矛盾时可能二次认领。** `validateSnapshotObject` 只检查 currentAttemptId 存在，不检查归属和活动态一致性；`collectActiveWriteWorkspaces`、`extractUnitStates` 与 `claim` 只看任务的 state。用现有测试写入旧 ready 相同的 `transact` 夹具手法：已取得写单元的首次认领且未终结时，把任务标为 ready 但保留 currentAttemptId 和活动 attempt，再尝试另一个请求认领。不能出现第二个 fresh 或让其他运行拿到同一写占用。验证一致性时允许拒绝矛盾快照或以受信尝试保守占用，同时保留无活动尝试的旧 ready 人工门禁用例；检查 currentAttemptId 指向别的任务或遗漏仍在活动的尝试等同根因。只处理任务 6 的认领与存储不变量，显式重试、恢复决策仍归任务 7。
3. **请求 ID 与对象继承属性重名会被误当作已有请求。** `scheduler.ts:303` 在 `existingRun.requests` 普通对象上直接读动态键；例如符合现有 ID 格式的 `constructor` 或 `toString`，在从未认领时可能被误判为 request-conflict。用合成合法请求 ID 验证首次领取、重放、跨目标拒绝，修复只查自有记录，同类关键索引一并核对。沿用现有 ID 校验，不扩大格式。

先逐例证明；若某个推断与真实实现不符，用可核查的反证说明，不为预设结论修改正常行为。以上只针对本任务 5 个文件内的必要变更。保持同一次尝试至多一次派发权、跨运行互斥以及独立分支、人工门禁、等待/未知保锁、双成功一次汇合。禁止依赖轮询、任意延时或伪造快照已获授权来通过测试。

## 证据和回报

- 按本次任务的门禁、图和符号工具复核影响面与引用；现存符号使用 Serena S4。保留原 34 行及已有报告，新增记录标注准确范围和时间。
- 先保存 `task6-rework-red` 再 `task6-rework-green`，原命令为 `pnpm exec vitest run tests/workbench/scheduler.test.ts`。全部测试经 `test-run.py` 且只跑聚焦测试，补关联 `ipc.test.ts`、`graph.test.ts` 回归和单独 `pnpm build`。修复通过后中文本地提交，确认干净树。重报时请更正初次报告的「7/7 都是断言」：15:17:07Z 原日志第 10 行是目录不存在的 ENOENT，第 16 行是缺失视图的 TypeError，不能算单独的业务断言；不篡改原日志。`oneClaim` 的原始直接断言红灯有效。
- 将四件套 4.5、精确 RED/GREEN/兼容用例、构建与提交范围、Expected、Ruling、剩余限制及任务 7 接口影响单独写 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task6-report-rework.md`，用此次返工的身份回报一次 worker_done。S5 和 finish 由段协调者执行。遇到权限拒绝、审批或授权不明即 ask 并等待明确答复，不自行重试或改道。
