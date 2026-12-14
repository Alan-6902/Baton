对 msg_656783e3220b 的正式答复，取代此前等待指令 msg_e3e3d6654364。仅限持有原第 6 段租约的 ctx_086d6ad5d26a。用户经原协调者结构化表单明确选择「第六段接手 14–16」：仅授权对任务 14 已退出的原派发 ctx_1f2a3edb3678 执行一次 Orca 官方资源释放，在核实释放后由原第六段 Claude 依次直接开发、验证任务 14、15、16，不再另派。实施与验收不独立，须由终审另核。任务 15 的前置条件必须另行核实，不能把本次接手授权当作物理设备、配置、真实测试、数据、额外权限或跨批放行授权。此决定不适用于其他段。

一、仅一次受控释放，先取证后记录。

1. 原协调者已复核：run_88dc288a93d7 / task_cc6bab5fdeae 只有 ctx_1f2a3edb3678 一次尝试，原请求 4cdd43e9-b02e-42e0-a4ff-486d458e7529。原回执 UNCONFIRMED，随后 lost，后续官方 worker-show 明确为 failed、process_exited、terminationReason=operator_close，lastError 为 Terminal closed by operator request，capabilityRevokedAt 已记录，projection.liveness.verdict=exited（execution_host），observation.status=exited，原终端 term_1d6d566a-1daa-47cc-a5bf-d7616a0bf936 已从完整清单和布局消失。wtr_e80363936931 仍为 owned，ownerDispatchId=ctx_1f2a3edb3678，retained，无转交。未收到报告，无任务 14 实现或测试证据；不把未确认改述为必然未投递或已完成。原派发保留 failed，原 Orca 子任务 blocked，不改状态、不重开，不重试，不新派。
2. 写前按原租约 check/status 和 worker-show/list 核实相同目标、身份、退出、无转交、无其他活动写入者，inflight 仅该跳。HEAD=a2353c3d2b984f827cc01e79a9456be23bd3dd26，与最近验收一致且工作区干净。原协调者没有调用 worker-release，已核对收据暂无针对该目标的释放回执；由你作为原派发创建者执行。如存在相反证据或此前已发起释放，不重放，先核实并上报。
3. 上述满足后，按 references/task-inline.md D1 第 5 项的等价官方单步，带 pipefail，对唯一目标执行一次 `orca orchestration worker-release --environment local --dispatch ctx_1f2a3edb3678 --json --full | tee -a "$ORCA_RECEIPTS"`。核对真实原始回执。用户只授权一次；不再执行会重复调用同一命令的 task-step.py release。不调用 stop、abandon、终端关闭、按键或任何其它清理。拒绝、retained、pending、unknown、命令或回执异常均停下 ask，不重试、不记释放、不开始开发。
4. 只有官方回执明确 released / already_released，并且原派发已失败结算、worker-show/list 确认 liveness=exited、原资源与终端确已 released、无转交及新执行者，方可按 D1 第 5 项用 relay.py append 在租约锁下凭真实回执记唯一 `Dispatch: released dispatch:ctx_1f2a3edb3678` 释放事实。再次核实租约 active、inflight=[]、树与 HEAD 不变。禁止手改账本、手写派发或完成行、虚报 accepted/MATCH、改 Route、重放失败任务或绕过检查。无新开发者则之后不再释放。

二、只在退出和释放核验、记账均通过后接手。

经 relay.py append 记录用户点名、原失败及释放回执、实际模型、接手范围、独立性限制与后果的 Ruling，执行 dispatch-policy §1 和 task-inline.md 的内联步骤，不再调用 dispatch。只接手计划中的同一任务 14，沿用原 brief 和完整基点；核查原计划、初派说明、最新 Boundary、前段交接与隔离要求。逐项执行图与语义门禁、真实断言 RED→GREEN、test-run.py 聚焦回归、构建和检查、中文本地提交、全区间 S5、finish、证据及计划写回，分清原失败和实际接手者。任务 14 以 RF3 为重点，绝不抓取会话正文、日志或进程参数，禁止取回已搁置用户文件；仅使用已授权的安全数据与隔离合成夹具。任务 4 仍暂缓，不实现或取材作者资产。

任务 14 通过后，在任务 15 实施之前按计划第 46–52 行和本段 Boundary 独立核实对应前提，缺真实依赖或授权时必须先 ask 原协调者并等待，不自动降级、不越过任务或跳做任务 16。任务 15、16 的直接开发授权不含实际读取或扫描用户私人配置、日志、终端、数据、凭据，或真实外部联调、联网、付费、安装、UI、外部项目操作和权限变更。任务 16 工具准备仅含合规的通用能力，不把未接入的能力判为可用。段末无在途后按约定写报告、关段并回报，不派下一段。任何故障、停点或授权不明严格先 ask，并保持等待；自动通知、超时、沉默不得视为批准。