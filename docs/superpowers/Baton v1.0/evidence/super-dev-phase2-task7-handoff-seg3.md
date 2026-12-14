# 第 3 段开发单元 · 任务 7：在回执丢失、取消和重启后安全恢复

只做任务 7，接续 `feature/v1.0` 的 `77db94ed51387a86250b7a22e58ba408d06a47a1`，保留任务 5、6 历史。不得做任务 4 或 8 及以后，不另派、不切模型、不改 Route。

## 必读输入

1. 先读原始任务说明 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-7-brief.md`，以该文件的接口、聚焦测试、Expected 和提交主题为准。活账本 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md` 只读，核对 Isolation、Boundary、Baseline、Ruling 及与 T7 相关的 Pre-flight，尤其第 150–151、164–165、171–175 行。
2. `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/plans/baton-workbench-plan.md` 计划头、Review Focus RF1、共同约定与任务 7；`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md` 第 48–63、138–142 行。仅据已有规格和 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-plan-workbench-upstream-20261212-052920.md` 中 Orca 小节独立实现，不访问外部网站、仓库或实际调度服务。
3. 复用任务 6 交付的内部约束：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task6-report.md` 第 86–91 行、`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task6-report-rework.md` 第 92–104 行。提交 `77db94e` 的按目录共享锁、锁内磁盘读回、assertFresh、活动尝试一致性与自有键是最终版本。任务 5 compileRun 需要显式传入临时根 workspaceRoots。任务 1 的 StatusFrame 不可承载业务正文、自由错误或任意实例信息。

## 实现边界与验收要求

- 按说明新增 `src/workbench/schedule/recovery.ts`、`src/workbench/schedule/reports.ts`、`tests/workbench/recovery.test.ts`，修改 `src/workbench/schedule/scheduler.ts`；共同约定下 `schedule/types.ts` 随首次消费定义必要的 `Observation`、`Decision` 等，确需持久化字段时对 `schedule/run-store.ts` 做最小兼容修改并说明 Ruling，不改任务 1 的公开状态契约，不放宽任务 6 的快照验证。旧 `src/core/**` 锚点只读，不改原 CLI。若确需越界先 ask。不要把假执行器、模拟状态源或测试专用钩子塞入生产代码。
- 使用真正读写隔离临时目录的 `RunStore` 和合成夹具，实际走调度器认领、恢复和结算。RF1 分别模拟认领前、认领持久化后、启动副作用已产生但回执丢失、成功结算后重启。计数应来自夹具实际消费获准派发的动作，不用常量计数或仅断言纯函数；证实同一尝试总启动不超过一次，至少覆盖一次确实启动且丢回执的场景。证据不足只转未知并保留占用，禁止重发或换后端；无证据的观察不得推进可信序号而挡住合法迟到回报。验证对账和状态在冷启动后仍有效，原持有者的合法迟到回报只结算一次，重复或过期消息不能倒写或二次汇合。
- `reconcile(claim, observation)` 与 `acceptResult(claim, frame)` 依原始说明返回受限决策，在实际调度路径内对应使用。项目/运行/任务/尝试、执行方与可信来源、角色、阶段、执行实例与代次、序号要相互匹配。区分进程代次与快照代次，不能仅靠时间、显示名、旧进程或调用方自称停止；已替换的旧尝试/进程不能改变当前任务。无停止证据的显式取消不得释放写占用或重派。重试只在明确原尝试已结算、归属与权限匹配、显式提出时生成新尝试 ID，不重放旧请求，不允许失败或未知充当成功，不绕开任务 6 同一持久化边界内的人工门禁、并发去重与跨运行写互斥。损坏快照必须拒绝且不覆盖。只保留必要当前状态和去重标识，无会话或报告正文，避免把外部原始观测整体写入快照。
- 只准隔离夹具与合成身份；不执行真实外部会话、真实调度、网络请求、安装、打包、签名、发布或跨项目操作。不读取、复制、执行或打包 Super-X 作者资产，不接触该源码仓、作者本机技能库业务内容和规则仓；只允许本次 /super-dev 自身必需的运行组件与说明。保留旧分支、用户搁置、基线、排除规则和宿主配置。不推送、不合入，不修改计划、账本和主检出源码。

## 测试与回报

- 运行本轮门禁和证据检查，P.1 设为 `super-dev 2 7`；graphify 定范围，Serena 符号/引用/诊断与现有符号 S4 编辑。本轮证据注明真实 UTC 时间及日志行号，排除旧计划同编号记录。
- 每次命令仅进程内前置 PATH=/usr/local/bin，核实 Node 26 和 pnpm 10.23.0。测试经 `test-run.py run --scope focused`，先以 `task7-red` 留下 `pnpm exec vitest run tests/workbench/recovery.test.ts` 可区分行为的断言失败，然后实现并记录 `task7-green`。明确区分业务断言与夹具/模块错误。回归 `tests/workbench/scheduler.test.ts`（任务 6 的 11 项不可退化），必要的关联回归用单独标签；单独记录 `pnpm build` 的真实输出和退出码，不将构建计作测试，不跑全套 `pnpm test`。验证通过后本地中文提交，只含任务 7，树干净。
- 报告写到 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task7-report.md`。含提交和范围、时间和原始日志路径、RED→GREEN、Expected 对照、RF1 各窗口的启动和结算次数、兼容边界、Ruling（每条以 `Task 7: Ruling:` 开头）、限制和四件套 4.5 三项。遇任何实质权限拒绝或需要审批时停止原事项，保留拒绝原文与路径，ask 段协调者等明确答复。不得依自动提示、沉默、超时自行决定或更换路径。完成后按当前身份发一次 worker_done；不要自行 S5、finish、勾选计划、释放或关段。

执行位置：本机（local），用户指定本机开发执行者。
