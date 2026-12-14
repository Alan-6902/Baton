# 第 2 段开发单元：任务 5（团队分工编译为受约束的任务依赖）

先完整 Read 以下路径；命令里含空格的路径要加引号。第 1 份是 `task-step.py brief` 生成的原始任务说明，文件清单、测试、预期和提交主题以它为准。

1. `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-5-brief.md`
2. `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task3-language-20261212.md`（授权与恢复边界，不得扩大）
3. 活账本 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md`：读全部 `Ruling:` 行（尤其第 18 行关于 T5 的那条和所有 `Task 4:` 行），以及 `Pre-flight` 里含 T1→T5、T4→T5、T5→T6、T5→T11、T5→T15、T5→T27 的行，还有 Isolation、Boundary、Baseline 行。
4. 计划 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/plans/baton-workbench-plan.md` 只读第 1–58 行（计划头和共同约定）和第 98–106 行（任务 5）。规格 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md` 只读第 48–60 行（§3 A）和第 88–98 行（§3 D）。不要推进任务 6 及以后的任务。

## 原协调者的三条要求（22:05 转达用户的决定）

- **任务 4 已按用户决定暂缓**：`src/workbench/flows.ts`、`loadFlows`、`bundleFlows` 都不存在，不要补建，也不要建 `resources/workbench/super-x/`。
- **最小 Flow 类型**：按账本已有的 Ruling「T5 先定义编译所需的最小 Team/Flow 输入」，由 `src/workbench/schedule/types.ts` 定义 `compileRun` 需要的最小 `Flow` 和 `Team` 类型（以及 `Backend = 'local' | 'orca'`），只用测试夹具，不出现 Super-X 的真实入口、名称或内容。这个 `Flow` 将来就是任务 4 补做时 `loadFlows` 必须产出的同一个类型，所以字段要按「流程目录只限定可编译的步骤、依赖和人工入口」来设计，并在代码注释里写清楚。
- **其余要求**照计划任务 5 一节（第 98–106 行）和规格执行。

## 范围与验收

- 工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`，基点 `6031d803b96d2474e711911e6929f419c1ae089d`。只新建原始任务说明列出的三个文件。确实需要额外文件时，先按最小改动做，并写 `Task 5: Ruling:` 说明理由。
- **旧代码只读**：`src/core/model.ts#Assignment` 和 `src/core/preset.ts#loadPresets` 是隔离锚点。graphify 显示它们牵连旧 CLI 的 state、protocol、runners、socket-server 和大量测试，所以不修改 `src/core/**`、`src/runners/**`、`src/cli.ts`。规格要求复用旧工单的身份和权限约束（例如根角色没有执行权限），但不能把旧 CLI 的全文事件存储接进来；优先在 `schedule/types.ts` 定义独立类型，确实要引用旧类型时只做类型导入，并写 Ruling。
- **契约**：`ProjectRef` 来自任务 1 的 `src/workbench/contracts.ts`（`Pick<Ref, 'projectId'> & { rootBindingId: string }`），直接复用，不复制、不修改。`RunPlan` 是不可变快照，只放版本引用和每个单元的读写范围，不放提示词、报告正文或任何业务正文；修改原模板不能影响已编译的运行。
- **行为**：双审用两个独立上下文；缺人、形成循环、重复实例、越权、跨运行依赖都要失败。只展开内置流程允许的并行段；校验权限下限与角色上限、前置关系和真实根。多个单元写同一个工作区时必须串行；手动入口不能自动推进，也不能模拟确认。验证目标是：不冲突的双审能同时就绪，写冲突和人工门禁不会放行。错误一律用固定原因码，不带自由文本或正文。
- **参考 Orca**：计划要求参考 Orca `task-store.ts#promoteReadyTasks`，不导入它的数据库。只能通过 HTTPS 只读查看公开仓库 stablyai/orca 在 v1.4.304 标签下的对应文件（与 `super-plan-workbench-upstream-20261212-052920.md` 同一版本）：不克隆、不下载到工作区、不复制代码，只借鉴设计并独立实现。报告里写明看过的 URL；如果找不到这个文件或访问受限，如实写明，然后按规格实现，不要换其他来源。
- **编辑方式**：本任务只新建文件，预计不涉及现有符号编辑（S4）。新建的 TS 文件要在真实文件上做符号、引用和诊断检查；宏观影响面用 graphify。

## 环境、测试与回报

- 每条命令只在进程内 `export PATH="/usr/local/bin:$PATH"`。不安装、不签名、不发布、不跨仓改动，也不启动窗口。
- 先用 `test-run.py` 留下可判别的 `task5-red` 断言红灯（模块缺失不算），再实现到 `task5-green`，都用原始任务说明里的聚焦命令；尽量让每个用例都先见红，做不到的如实说明原因。转绿后，再跑一次 `pnpm build`（标签 `task5-verify-build`）确认严格类型检查通过。不提前跑 `pnpm test`，不改测试运行器。
- 中文提交，主题用任务标题「把团队分工编译成受约束的任务依赖」。回报前工作区要干净。
- 遇到授权、外部资产、需要用户拍板的问题，用 Orca ask 问段协调者，然后结束本轮等待。不另起执行者，不切换模型。报告写到四件套指定的路径，含结论、提交范围、RED → GREEN 对照、Expected 对照、Ruling、剩余限制和四件套 4.5 三项。S5、finish、写回和释放由段协调者负责。
