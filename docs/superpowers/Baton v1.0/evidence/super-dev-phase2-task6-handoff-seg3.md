# 第 3 段开发单元 · 任务 6：持久化任务认领、并行派发和汇合

只执行任务 6，接续本段已验收的 `68434589ba1530a032c0a35b220405a7f05168b9`，分支 `feature/v1.0`。保留原有提交和工作区隔离措施。任务 4 仍由用户暂缓，任务 7 尚未开始。不得改 Route、切模型、另派、补做任务 4 或提前做任务 7。

## 先核对的材料（路径含空格）

1. 原始任务说明 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-6-brief.md`。以它为准：`Scheduler.claim(runId, taskId, requestId): Promise<Claim>`、`Scheduler.settle(frame: StatusFrame): Promise<RunView>`、`RunStore.transact`、`oneClaim`。
2. 活账本 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md` 只读；全部 Ruling，特别是 150–151、162–165；Pre-flight 19–22、24、30、87；Isolation、Boundary、Baseline。第 2 段撤回派发和 2026-11-10 同号记录都不是验收依据。
3. 计划 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/plans/baton-workbench-plan.md` 的开头与共同约定及任务 6；规格 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md` 第 48–63、138–142 行。参考限这些文字和 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-plan-workbench-upstream-20261212-052920.md` 的 Orca 小节，不访问外部仓库、网站或真实调度服务。
4. 任务 2 持久化边界见 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task2-report.md` 第 14–18 行；任务 5 的最终编译前提见 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task5-report-rework.md` 第 83 行。编译时必须传入隔离真根 `options.workspaceRoots`，不用用户工作区当夹具，不把真实路径存进计划。

## 读写边界与验收

- 仅按原始说明新增 `src/workbench/schedule/scheduler.ts`、`src/workbench/schedule/run-store.ts`、`tests/workbench/scheduler.test.ts`。依共同约定在既有 `src/workbench/schedule/types.ts` 定义本任务首次使用的 `Claim`、`RunView` 等最小类型。任务 2 的 `storage.ts` 快照是严格的状态帧格式，只在确需时最小提取可共用的原子写入能力，保持原契约、校验和及错误语义，记录 Ruling 并补测原有 `ipc.test.ts`；不要放宽帧格式、把调度数据塞到帧中或另造全文存储。现有 `src/core/**` 锚点和旧 CLI 只读。超出以上边界的改动先 ask。
- 依计划和规格，先测红，再实现最小认领和结算。只在隔离临时目录和合成夹具内，验证聚焦用例：同一请求并发和重放复用同次尝试且仅一次可触发派发；不同请求并发争抢同一任务不能双领；请求不得认到别的运行或任务。认领返回前落盘，写失败不得交出派发权。按单一持锁服务边界在串行更新内检查所有必经前置、人工门禁和跨运行活跃写占用，不能只按 runId 加锁；相同物理根不同别名互斥，失败/等待不误放行，独立分支仍可推进，两名审查员都成功才汇合且只触发一次。处理当前尝试的可信状态，送达不等于完成，未知或等待不可释放写占用；不能只靠旧的 ready 标记或调用方传入的自称身份。使用真实可读回的版本化原子文件、校验值和受限权限，最小状态与去重标识不含 subject、正文、自由诊断、机密或任意命令。不得用假调度结果冒充外部执行。任务 7 负责进一步恢复、重试和迟到回报测试，不在这里接外部执行器。
- 禁止读取、复制、执行或打包作者 Super-X 资产，不接触其源码仓、作者本机技能库业务内容和规则仓。只允许本次 /super-dev 自身必需的运行组件与说明。禁止安装、发业务网络请求、真实外部会话、操作主检出源码、改配置/搁置/基线/排除规则、发布、推送、合并或修改其他项目。禁止用任何其他工具或路径绕过拒绝。对授权、实际工具拒绝或无法确定的前提，按原任务身份 ask 本段协调者，停止等待明确答复，Orca 自动通知、超时、沉默、推荐项都不算许可。

## 证据和交付

- 重新运行本次任务门禁，P.1 指向 `super-dev 2 6`。graphify 定范围，Serena 核对定义和引用；修改已有符号使用 S4，验新增 TS 文件定义、引用和诊断。每条记录按实际 hook 在场情况执行，报告列本轮 JSONL 绝对路径、时间及行号，不复用旧编号记录。
- 用进程内 `export PATH="/usr/local/bin:$PATH"` 核实 Node 26 与 pnpm 10.23.0。测试一律经 `test-run.py run --scope focused`，使用 `task6-red`、`task6-green` 与原聚焦命令 `pnpm exec vitest run tests/workbench/scheduler.test.ts`，先取得预期行为断言失败，再到非零用例全通过；必要的关联回归用独立 `task6-...` 标签。单独运行 `pnpm build` 记录真实输出与退出码，构建不冒充测试；不跑整套 `pnpm test`。测试与构建都通过后本地中文提交，只含任务 6，树干净。
- 报告按四件套指定路径 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task6-report.md`，包含完整提交、测试日志及时间、红绿与 Expected 对照、Ruling（每条以 `Task 6: Ruling:` 开头）、限制、后续任务 7 可复用契约以及 4.5 三项。报告如被拒绝，带原文及路径 ask 后停止。不要写账本、勾选计划、运行 task-done/finish 或释放。用本次收件身份发送一次 worker_done。

执行位置：本机（local），用户指定本机开发执行者。
