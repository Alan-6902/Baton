对 msg_8f99fb3636c0 的正式决定，取代等待指令 msg_7a56f982e23b。仅发给原第 5 段 ctx_a77471889fa2。这是一项受限的原资源清理与接手决定，不是新的任务派发。

## 用户的两项明确选择

原协调者通过结构化表单先收到「已恢复原标签」，复核时同一实例未产生新的可信就绪上报。之后用户选择「已关闭，原段接手」，明确授权原第五段 Claude 在核实旧进程退出和资源释放后直接完成任务 12、13 的隔离开发，不另派。由于标签仍在，原协调者告知用户真实状态并再次单独确认。用户选择「授权受控释放」：只允许对已结算的任务 11 开发派发 ctx_21a1c903cae6 调用一次官方 worker-release，由 Orca 自身的保留、身份和归属保护机制判断。若被拒绝、保留或无法确认退出，立即停止，不强制关闭。原协调者未执行这一次释放，指定你作为原派发创建者及唯一租约持有者执行。不能把这项授权延伸到其他派发、重试或其它动作。

## 先核对、一次释放、复核后才记账

1. 核对 relay.py check/status：第 5 段 active 且归你，唯一 inflight 是 ctx_21a1c903cae6。任务 11 已 finish，HEAD 与账本均为 7966f81cdbc07f5b7cae62cc13827a9ab4afec0d，git status 干净；无任务 12 开发派发。核对回执中没有针对本目标已发出的释放请求；如本指令此前已执行，绝不再发。只读确认原目标为 run_88dc288a93d7 / task_794a97e767ab / ctx_21a1c903cae6，creatorDispatchId 为你，状态 completed、succeeded、settled 且 capabilityRevokedAt 有值，无转交；资源 wtr_9f435bec7c94 原属该派发，句柄 term_be8af2f8-94e2-4822-b69b-f89bbdbc720a，原进程代次末尾 @@3921f813:4ef686d0-37c2-47a5-9cde-8eb745849685，标签 worker-task_13640fd5726a。原协调者已核实精确实例，完整 21 条清单只有你本段活动，原执行者最后 done 上报 1797126758513，活动投影 stale_status/unverifiable 不是退出证据，observation 仍为 live/exactWorker，非用户确认关闭成功。此次许可是用户明确要求一次官方受控清理，不是凭 stale 自动推断已停，也不是允许自动重试或接续。若有其他任务、未结算、身份或归属变化、出现新的工作回合、用户接管或目标矛盾，立即停止并 ask。
2. 在前述条件满足且确切目标尚待清理时，按 references/task-inline.md D1 第 5 项（第 77 行）的等价标准单步，使用本机匹配版本 Orca 命令，带 pipefail，执行仅此一次 `orca orchestration worker-release --environment local --dispatch ctx_21a1c903cae6 --json --full | tee -a "$ORCA_RECEIPTS"`。先读实际 JSON 回执，再决定是否记账。原 task-step.py release 会再次调用同一命令，且未排除所有 retained/pending 状态，所以本轮禁止再运行它来重复释放。不得 stop、abandon、terminal close、发键、操作界面、联系或重启原开发者。即使回执有重试提示，本次授权也不含重试。拒绝、retained、pending、unknown、退出码或回执不明：不写 released，不启动任务 12、13，保留回执并立即 ask。
3. 只有官方实际回执明确 released / already_released，且核对原 worker-show、worker-list 为原派发已结算、liveness=exited、resource 已 released、原终端消失并且没有转交或新写入者，才按 D1 第 5 项和接力锁协议，用 relay.py append 根据真实回执记唯一的 `Dispatch: released dispatch:ctx_21a1c903cae6` 释放行。不得手改账本、手写派发行、假记完成或绕过在途检查。再核对本段租约 active、inflight=[]、HEAD 与树未变。未确认即停下 ask，不以空闲或用户声明代替强证据。没有新的开发者，之后也不重复释放。

## 仅在释放确认后执行

4. 通过 relay.py append 记 Ruling：用户选择、释放回执及复核、任务 12/13 由原第 5 段 Claude 直接做隔离开发、实际运行模型、独立性限制及终审要求。仅此两任务适用 dispatch-policy §1 用户点名，不改历史 Route、不开开发执行者、不伪造 MATCH/accepted。保持任务 11 及用户搁置点不变。任务 12 继续原 brief、原基点，按 msg_c4a25715a570 的隔离验收决定先做，确认 12 的 S5、finish 和计划写回后才能取任务 13。按 task-inline.md 内联步骤，执行实际工具门禁、TDD 红绿、test-run.py 聚焦回归、构建、中文本地提交、干净树复验和完整 S5，任务范围与真实结果分别写报告，最后确认零在途再关段、worker_done，不派下一段。
5. 不开启真实产品会话、联调、终端操控、网络或付费，不读取他人对话、私密配置或凭据，不在真实宿主上应用或修改 Magpie 资源，不接触任务 4 的作者资产。真实能力保持未验证、未启用。此前关于任务 12 的范围、任务 13 的只读帮助及受控替身约束仍生效。任何授权、权限或证据冲突按原停点 ask，等待明确决定。