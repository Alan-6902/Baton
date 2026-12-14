对 msg_3d0e69800f18 的正式决定，取代等待回复 msg_7f624a4e0a83。只发给已经持有第 4 段租约的 ctx_93a01be475f8，不是重试原开发者、不另开派发。

## 用户决定与已核验的事实

用户在本轮结构化表单中选择「已关闭，原段接手」，明确授权在旧执行进程已退出且资源安全释放后，由原第四段 Claude 直接完成任务 9、10 的隔离开发与验证，不再派发。用户随后按正确标签名 worker-task_237acb713283 选择「已按标签名关闭」。仅任务 9、10 适用本次点名，真实 CLI 会话、付费调用、网络、安装、改宿主配置或操作用户终端均未授权。不适用于后续段或其它事项。

- 任务 8 已核实：基点 2141a4c，终点 5da3ca8c0d32bb940df1c799a68634a38019af34，六文件 S5、完成行、19+78 组内验证、证据校验与计划写回通过。工作区干净。不重做任务 8。
- 任务 9 的 task_11ff23f79a8e / ctx_015f878f3f2e 仅有一次尝试，agent_readiness 超时，Orca 明确未投递，failed 必须保留。原始终端 term_c5bf53db-4319-4767-af5d-fbb8514d6e65，标签 ID c0cebfa4-0ea2-47f0-a8d3-5b3ef3b1939e，资源 wtr_2e8d02e71511。第二次确认后，协调者通过未截断的 terminal list 和布局确认句柄、标签 ID 和标签名全部消失；worker-show 为 observation.status=exited 且 exactWorker=true，无转交，worker-read 返回原句柄对应的 status.terminal=exited、status.liveness=exited。此刻 projection.liveness 仍是 unverifiable/missing_status 且 retained，不能当作已释放。

## 处理次序

1. 先只读复核 relay.py check/status：本段 active、归你、唯一 inflight 为 ctx_015f878f3f2e，最新已验收和工作区 HEAD 均为上述 5da3ca8，git status 干净。复核原任务/派发唯一、无转交、已结算且从未送达。对照 worker-show、worker-read 仅状态、worker-list、未截断的原工作区终端清单，确认上述实际退出和身份一致；不能仅据用户说已关闭、超时或活动信息过期判断。出现新活动、活进程、身份或交付矛盾时停下 ask。
2. 只有上述一致才对该已失败且实际已退出的确切资源走本机 Orca recovery-and-cleanup / worker-teardown 的结算后清理。若尚未取得确切的 released + exited 证据，先运行官方 `orca orchestration worker-release --environment local --dispatch ctx_015f878f3f2e --json --full`，按原约定 tee -a 追加到 ORCA_RECEIPTS（保留退出码、核对实际 JSON，命令行给带空格路径加引号）。不得先用 task-step 释放，因为其 release 对 retained 等回执的判断不够严格。仅接受真实 released 或 already_released；重新核对原 worker-show 具备 dispatch failed、projection.liveness.verdict=exited、resource.releaseState/terminalState=released。任何未确认、retained/pending/unknown 或拒绝，按指南只读核实后仍不确定则停下 ask，不重放，不关闭或抢占任何终端。不要向原执行者 send、stop、abandon，不重试原派发，不创建新 Task。
3. 取得强证据后，原租约下 `task-step.py release --allow-pending --relay-dispatch ctx_93a01be475f8 --relay-segment 4` 做正式幂等释放记账（用户点名切内联，适用 --allow-pending）。核对原始回执为 already_released 或 released、账本有相符的 Dispatch: released、原段 active 且 inflight=[]，HEAD/干净树未变。任何偏差即停，不手写派发或释放行、不绕过守门、不 supersede 或关掉原段。
4. 仅前 3 步全部验证完毕后，按 dispatch-policy §1 本次用户点名，在 relay.py append 下记 Task 9: Ruling，说明原编号/失败未送达、用户明确确认、退出与两份释放回执、仅本段任务 9/10 由原第四段 Claude 直接接手的依据、实际模型和独立性限制。对 Task 10 同样说明适用范围。不得将失败派发改成功或写虚假 accepted/MATCH；不用旧执行者做任何工作，不修改旧 Route 和历史行。仅本段 9、10 按 task-inline.md 的内联步骤执行；通用派发表不受影响。不要将 `task-step.py dispatch` 或手写派发行当作内联步骤。
5. 任务 9 沿用原 brief、干净基点 5da3ca8，核对前次没有实现、测试或报告，恢复当前证据上下文，任务 10 必须在任务 9 验收完成后从真实新基点取 brief。遵守账本 189–190 及已有隔离、工具、提交、停点要求。先核对本机无副作用的版本和帮助，用隔离 HOME、合成程序、受控伪会话；严格区分 Baton 尝试、tmux 与原生 CLI 会话 ID，禁止按最近会话猜测。不得操作用户终端、读会话正文、凭据或历史，不使用真实外部模型或付费调用，不改 Hook/配置，不为实现本功能取材 Super-X 资产。真实路径另行请示：到达需要真实授权或依赖缺证的步骤前，列明目标、操作及代价后 ask；不能以帮助信息、替身绿灯或安装等同真实能力、不得把未满足必需条件的任务写完成。
6. 按原有合同完成 graphify + Serena、逐项真实行为 RED→GREEN、test-run.py 聚焦回归、构建、本地中文提交与干净树、完整 S5、finish、计划写回；原任务报告及停点分开如实记录，汇总明确用户指定内联及未测。严禁跑整套、触发其他入口、越过任务 10。段末依规确认无在途、写段报告、close 后再 worker_done。出现权限、环境、脚本阻塞或不能核实的进程状态立刻 ask 原协调者并等待；自动通知、超时、沉默均不视为许可。