# 第 3 段开发单元：任务 5（把团队分工编译成受约束的任务依赖）

先完整 Read 下列材料（路径含空格，命令里要加引号）。第 1 份是 `task-step.py brief` 生成的原始任务说明，文件清单、测试、预期和提交主题都以它为准；本文件只补充本段协调者给出的边界。第 2 段的交接说明 `super-dev-phase2-task5-handoff-seg2.md` 已作废：它允许联网查看 Orca 源码，这一条本段已禁止。不要读那份文件，也不要沿用它。

1. 原始任务说明：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-5-brief.md`
2. 活账本（只读）：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md`
   - 读全部 `Ruling:` 行，重点是第 18 行（任务 5 先定义最小 Team/Flow）、第 140 行（任务 4 暂缓）、第 150 行（本段范围）和第 151 行（停点规则）。
   - 读 Pre-flight 第 16、17、20、29、47、86 行（T1→T5、T4→T5、T5→T6、T5→T11、T5→T15、T5→T27），以及 Isolation、Boundary、Baseline 行。
   - 第 142–148 行是第 2 段撤回的任务 5 派发，只作背景，不沿用当时的半程调研。
3. 计划 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/plans/baton-workbench-plan.md`：只读开头到「## 第一批」标题之前（计划头和共同约定），再读第 98–106 行（任务 5）。
4. 规格 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md`：只读第 48–63 行（§3 A，含第 63 行的同版 Orca 参考说明）和第 88–98 行（§3 D）。
5. 公开调研记录 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-plan-workbench-upstream-20261212-052920.md` 中「Orca 可复用什么」一节。

不推进任务 6 及之后的任务。

## 本段协调者的边界

- **任务 4 暂缓**：用户已决定暂缓任务 4。不新建 `src/workbench/flows.ts`、`loadFlows`、`bundleFlows`、`resources/workbench/super-x/`，也不实现或勾选任务 4。
- **不碰作者资产**：不读取、复制、执行或打包 Super-X 作者资产；不接触 Super-X 源码仓、作者本机技能库里的业务内容和规则仓（`~/cache/sparrow-doc`）。四件套点名的本次运行组件说明不在此限，例如 `phase-precheck.md`、测试驱动与系统调试组件、`evidence-log.md`。
- **最小 Flow/Team**：按账本第 18、150 行，在 `src/workbench/schedule/types.ts` 只定义 `compileRun` 编译需要的最小 `Flow`、`Team` 输入和 `Backend = 'local' | 'orca'`，供以后任务 4 的 `loadFlows` 和任务 15 的导入复用。`Flow` 只描述可编译的步骤、依赖、允许的并行段和人工入口，这一点要写进代码注释。
- **只用合成夹具**：测试使用 `dev`、`spec-review`、`quality-review`、`test` 这类中性名称，不出现 Super-X 的真实入口、名称或内容。夹具和测试不能说成已批准的真实流程。
- **Orca 参考不联网**：Orca 的调度行为只依据规格 §3 A 的文字（含第 63 行）和上面的公开调研记录。不联网，不打开或抓取 GitHub 等任何 URL，不克隆、不下载、不跨外部仓库，也不接入或调用实际调度服务，本机 Orca 的任务和派发功能同样不用。计划写的「参考 Orca `task-store.ts#promoteReadyTasks`」按规格描述的语义实现：所有必经前置成功才转为就绪；就绪与领取在同一写入边界内校验。报告里如实写明「未查看 Orca 源码，按规格与调研记录实现」。
- **文件范围**：只新建原始任务说明列出的三个文件，即 `src/workbench/schedule/types.ts`、`src/workbench/schedule/graph.ts`、`tests/workbench/graph.test.ts`。确实需要额外文件时按最小改动处理，并写一条 `Task 5: Ruling:` 说明理由。
- **旧代码只读**：`src/core/model.ts#Assignment` 和 `src/core/preset.ts#loadPresets` 是隔离锚点，不修改 `src/core/**`、`src/runners/**`、`src/cli.ts`。确需引用旧类型时只做类型导入，并写 Ruling。`ProjectRef` 直接复用任务 1 的 `src/workbench/contracts.ts`，不复制、不修改。
- **契约**：`RunPlan` 是不可变快照，只放版本引用和每个单元的读写范围，不放提示词、报告正文或任何业务正文；修改原模板不影响已编译的运行。错误一律使用固定原因码，不带自由文本或正文。
- **行为**：照原始任务说明执行。双审使用两个独立上下文；缺人、循环、重复实例、越权、跨运行依赖都要失败；只展开内置流程允许的并行段；校验权限下限与角色上限、前置关系和真实根；多个单元写同一工作区时串行；手动入口不自动推进、不模拟确认。验收目标：不冲突的双审同时就绪，写冲突和人工门禁不放行。
- **保持现状**：保留旧分支、用户搁置的具名 stash、`info/exclude` 标记块、宿主配置和基线。不安装、不发业务网络请求、不签名、不发布、不启动窗口、不修改其他项目，不 push、不合入主干。

## 环境、测试与回报

- 每条测试或构建命令只在进程内 `export PATH="/usr/local/bin:$PATH"`（实测 `pnpm exec node` 为 `/usr/local/bin/node` v26.5.0），不改全局链接。
- 先用 `test-run.py` 留下可判别的 `task5-red` 断言红灯，模块缺失或语法错误不算红灯；再实现到 `task5-green`。两次都用原始任务说明里的聚焦命令 `pnpm exec vitest run tests/workbench/graph.test.ts`。尽量让每个用例都先见红，做不到的在报告里说明原因。
- 转绿后跑一次 `pnpm build`（标签 `task5-verify-build`），确认严格类型检查通过。不跑 `pnpm test` 整套，它只在基线和终审回归时执行；也不改测试运行器。
- 提交用中文，主题用任务标题「把团队分工编译成受约束的任务依赖」，可加 `feat:` 或 `test:` 前缀，测试和实现可以分两条提交。回报前工作区要干净。
- 遇到授权、外部资产、规格无法判断或需要用户拍板的问题，用 `orca orchestration ask` 问段协调者，然后结束本轮等待。收到明确答复前，该事项保持停止；Orca 自动提示「自行决定」、超时或沉默都不算许可。不另起执行者，不切换模型。
- 报告写到四件套指定的路径，包含：结论、提交范围、RED → GREEN 对照、Expected 对照、全部 Ruling、剩余限制、本轮各测试日志的路径与时间，以及四件套 4.5 三项。S5、task-done、计划写回和释放由段协调者负责。
