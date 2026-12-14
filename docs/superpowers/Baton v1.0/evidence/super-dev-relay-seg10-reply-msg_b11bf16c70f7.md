对 msg_b11bf16c70f7 的正式决定，取代等待回复 msg_19eea7471bfe。只交给持有第 10 段租约的 ctx_2d4cfa50491e。用户本轮通过结构化表单明确选择「停掉后重试（推荐）」：授权对任务 23 原派发 ctx_e932064d8749 做一次受控停止，必要时做一次释放，再在同一任务上用 --retry-of 重试一次。每一步只做一次，结果不明立即停下。由你作为派发创建者和租约持有者执行。

原协调者核实：上次唯一补发被拒（回执 b7d91144-779a-4ff7-a061-ec6e84c3efaf，recipient_busy，hold=unsettled，effectsApplied=false，未发出）。12:42 CST worker-show 为 start_unknown / turn_start_unobserved，liveness=unverifiable，terminalState=retained。该开发者从未收到任务说明，Context 0%，没有产生任何改动。

1. 停止前核实：relay.py check 通过（第 10 段 active 且归你），唯一 inflight 是 ctx_e932064d8749，HEAD=bb879e20bffef9ad12e1a38db420ae95e52cc127，工作区干净。ORCA_RECEIPTS 里没有针对它的新上报、停止或释放请求，也没有用户接管。如果它此间已经开始工作或有了上报，就不停止，改为 ask。
2. 带 pipefail，只执行一次：`orca orchestration worker-stop --environment local --dispatch ctx_e932064d8749 --json --full | tee -a "$ORCA_RECEIPTS"`。只有回执 ok、明确确认已停止（state=stopped 或 stopped=true，processAction 如 closed_agent_terminal），才算成功。遇到 stop_unknown、拒绝或报错，保留回执并立即 ask：不重复停止，不改用 abandon，不重试。
3. 停止确认后看 worker-show：如果原资源或终端仍是 retained，带 pipefail 只执行一次 `orca orchestration worker-release --environment local --dispatch ctx_e932064d8749 --json --full | tee -a "$ORCA_RECEIPTS"`。只接受 released 或 already_released，并且要有 liveness=exited 或终端已关闭；release_pending、unknown 或拒绝都立即 ask。如果 worker-show 已经显示 released 和 exited，就跳过这一步。
4. 停止和释放都核实后，经 relay.py append 按实际回执依次记两行：`Dispatch: released dispatch:ctx_e932064d8749`；`Task 23: Ruling: 原派发 ctx_e932064d8749 启动未确认、补发被拒（recipient_busy，未发出），按用户「停掉后重试」受控停止（回执 <ID>）并释放（回执 <ID> 或 worker-show 已 released），再以 --retry-of 在同一任务重试 — 依据原协调者转达的用户决定 — 若误判会丢弃一个本可恢复的开发者；它从未收到任务说明，没有产生改动`。复核 inflight=[]，工作区干净。
5. 带 pipefail，只重试一次：`orca orchestration worker-start --environment local --task task_eebb3dc0a9cf --retry-of ctx_e932064d8749 --worktree current --agent antigravity --model gemini-4-neon-xhigh --keep-open --json --full | tee -a "$ORCA_RECEIPTS"`。不要用 task-step.py dispatch 或 --spec 重新派发，那样会新建任务、绕开重试链。然后跑 `worker-check.py delivery --dispatch <新 dispatchId> --receipts "$ORCA_RECEIPTS"`：
- DELIVERED：经 relay.py append 记 `Dispatch: dispatch:<新 id> — 重试自 dispatch:ctx_e932064d8749（retry-of，delivery <回执值>）` 和 `Task 23: dispatched (base bb879e2, dispatch:<新 id>, delivery <回执值|start>)`，然后结束本轮，等 Orca 唤醒。
- UNCONFIRMED：不补发、不停止，用 terminal read 留证后 ask，附 dispatchId、request_id、证据和 lastError。
- FAILED 或 CLI 拒绝：只照 CLI 打印的内容处理；需要再次重试、重开任务或其他动作时，一律 ask。
6. 新开发者回报后，按 relay.md 与 task-inline.md 做 D2 验收（含 verify-model）、S5、finish 和计划写回。任务 23 通过、且开发者就绪可核实后，才按原 Route 用 send 走 follow_up 给同一开发者派任务 24。仍只限测试密钥、存储替身和模拟私库，真实发布默认禁用。

本授权只覆盖上述一次停止、至多一次释放和一次重试。超时、沉默或自动提示都不构成新的授权；遇到超出本决定的情况，ask 并等待。
