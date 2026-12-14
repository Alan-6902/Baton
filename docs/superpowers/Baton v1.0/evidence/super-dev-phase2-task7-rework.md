先读本次原任务说明 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task7-dev-worker-prompt.md` 和它指向的第 3 段交接说明，沿用其中所有范围和约束。仅做任务 7 的一次 D3 返工。当前干净提交为 `27142b859fc841f933eb9122bc34f624e4ac4b54`，保留此前提交、报告及证据。只改本次任务 7 已有的 6 个文件中的必要部分，不做任务 4、8 或其他段的事，不接真实调度/会话，不读取任何作者资产或外部源码。

## 三项缺口与验证要求

1. **待核实数据覆盖可信跳转及模型引用。** `Scheduler.reconcile` 在 `decision.kind === 'verify'` 时仍将 `observation.jumpRef`、`actualModelRef`、`configuredModelRef` 写入快照和 `RunView`；`Scheduler.settle` 对 `unknown` 帧也有相同路径。先在合成运行内记录一组受确认实例与引用，再提供合法格式的无证据高序号观测（含不同 jumpRef、actualModelRef、configuredModelRef），或 `unknown` 帧。不得接受其新的定位/模型信息，更不能在冷重启后将之当成已证实的引用；此前无可信引用时也不得凭空写入。保留 unknown/保锁/不推进可信序号及合法迟到结果能正常结算的语义。核查所有 verify 分支，观测时间和受限原因码按各自语义处理。
2. **过期取消观测会倒写当前状态。** `scheduler.ts` 的 `Scheduler.cancel` 调 `decideReconcile` 后仅特判 `reject` 和 `accept(cancelled-confirmed)`；当其已裁决 `ignore(stale-sequence / duplicate-sequence)`，仍被兜底改为 `verify` 并持久化 `unknown`，增加 generation。先用已绑定运行中实例和匹配但过期的 stop-proven 观测、同序号重复观测分别验证，不能把本应忽略的旧消息写回，当前状态/序号/引用/占用/generation 不变。仍需保持新鲜但无停止证明的显式取消转待核实、保锁，以及真正受证实的停止只结算一次。核查其他入口，同一无证据消息重复到达不能反复重写相同快照。
3. **显式取消仍可能从另一条入口无证据释放。** `reports.ts` 的 `acceptResult` 将 `cancelled` 列为普通终态，`Scheduler.settle` 直接执行 releaseLease。请复现：已确认绑定实例，显式 cancel 因无停止证明而返回 verify，冷重启后仅以本尝试身份递交更高序号的普通 `cancelled` 帧（不含实例、进程代次或停止证明）。此时不得据此释放写占用、允许同根另一个写任务、允许 retry，必须由匹配的已证实停止或其他合法真实终结结果解决；受确认的合法迟到成功/失败不能被无证据观察阻断。检查 `reconcile`、`cancel`、`settle` 三条路径一致性。保留任务 1 公开帧结构，任务 6 已有 `scheduler.test.ts` 中未发生显式取消、原本通过受信执行方上报终态的路径仍需兼容，不要修改其测试掩盖冲突。内部如需新增最小的取消待核实状态，须兼容旧快照且在新尝试中隔离，说明 Ruling。如确有无法自行按规格裁决的冲突则用 ask 等明确答复。

以原始代码与 RED 证据为准，如某推断不成立，提供精确反证，不做无依据改动。不要只在测试端过滤输入或新增虚假的批准/执行行为。保留 RF1 四个崩溃窗口、重试幂等和正常分支。报告明确区分受信状态帧入口与需核对执行实例的观测入口的前提，不能把本地夹具说成真实外部鉴别。

## 证据与返回

- 使用 graphify 定范围、Serena 核实定义及引用，已有符号用 S4，改后复核诊断。保留首轮 JSONL L1–52，后续记录列时间和实际新增行号。
- 隔离临时目录，测试仅经 `test-run.py run --scope focused`，固定 Node 26 与 pnpm 10.23.0。`task7-rework-red` 和 `task7-rework-green` 都跑 `pnpm exec vitest run tests/workbench/recovery.test.ts`，各缺口要有真实行为失败的断言证据；重跑任务 6 关联回归和其他受影响的聚焦测试，独立 `pnpm build`。通过后本地中文修复提交并核验干净树，不跑整套，不改基线。
- 返工报告单独写 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task7-report-rework.md`，含 4.5 三项、提交、UTC 时间、原始日志路径、RED→GREEN、兼容用例及 Ruling、剩余限制。S5、finish、释放和关段由本段协调者执行。遇拒绝或授权不明严格 ask 并等待，不另起工作者、不切模型、不试别的路径。成功后按本轮返工的身份发送一次 worker_done。
