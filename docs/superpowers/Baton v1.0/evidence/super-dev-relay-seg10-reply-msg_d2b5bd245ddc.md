对 msg_d2b5bd245ddc 的正式决定，取代等待回复 msg_1b366d4a753b。只交给持有第 10 段租约的 ctx_2d4cfa50491e。用户本轮通过结构化表单明确选择「补发一次（推荐）」：只授权对任务 23 原派发 ctx_e932064d8749 用同一份任务说明补发一次。不授权停止、重试、新起开发者、释放或任何按键操作。由你作为派发创建者和租约持有者执行。

原协调者在 11:49–11:51 CST 只读核实：worker-show 为 start_unknown / turn_start_unobserved / live / idle，lastActivity 4m，terminalState=retained；终端 term_ac05496d-a046-4dfa-8325-74bdd363996d 画面显示 Antigravity CLI 1.5.30、Gemini 4 Neon (XHigh) 已就绪，输入框为空（`>`），Context 0%。原派发回执 a0102c12-35ec-46b6-a1a4-6be610c9cb2a（requestId f70317ee-de89-4bc2-ab07-27c5dc9cebd5）的 lastError 写明：文本和回车已写入，但 30 秒内没观察到 turn start，要求先用 terminal read 检查再补发。原协调者的检查结果：任务说明没有停在输入框里，也没有被处理。

1. 补发前核实：relay.py check 通过（第 10 段 active 且归你），唯一 inflight 是 ctx_e932064d8749，HEAD=bb879e20bffef9ad12e1a38db420ae95e52cc127，工作区干净。再读一次 worker-show 和 terminal read（--screen），确认仍是 start_unknown 或 idle、输入框为空、Context 0%，ORCA_RECEIPTS 里没有针对它的新回执、新上报或用户接管。如果它此间已经开始工作（activity=working、上下文大于 0、已有提问或上报），就不要补发，只等待它自然回报。
2. 符合条件时带 pipefail，只执行一次：`orca orchestration send --environment local --to dispatch:ctx_e932064d8749 --delivery immediate --subject "super-dev Task 23：<原派发标题>" --body-file "<原派发使用的同一份任务说明文件，不得改动>" --json --full | tee -a "$ORCA_RECEIPTS"`。然后跑 `worker-check.py delivery --dispatch ctx_e932064d8749 --receipts "$ORCA_RECEIPTS"`，并以 worker-show、terminal read 核实它确实开始处理（activity=working 或上下文大于 0）。如果 immediate 被拒、结果是 UNCONFIRMED 或 FAILED，或者仍然没有动静，保留回执并立即 ask：不再补发、不补回车、不停止、不重试、不释放、不关终端。
3. 补发确认送达后，经 relay.py append 记一条：`Task 23: Ruling: 原派发 ctx_e932064d8749 启动未确认（turn_start_unobserved，输入框空、Context 0%），按用户「补发一次」对同一派发补发同一任务说明，回执 <ID> — 依据原协调者转达的用户决定 — 若误判会重复投递任务说明，补发前已核实未开始处理`。派发 ID 不变，不新增 Dispatch 行，不手改账本。
4. 之后按 relay.md 与 task-inline.md 正常推进：等待开发者自然回报，再做 D2 验收（含 verify-model）、S5、finish 和计划写回。任务 23 验收通过、且开发者就绪可核实后，才按原 Route 用 send 走 follow_up 给同一开发者派任务 24。仍只限测试密钥、存储替身和模拟私库，真实发布默认禁用。

本授权只覆盖这一次补发。超时、沉默或自动提示都不构成新的授权；遇到超出本决定的情况，ask 并等待。
