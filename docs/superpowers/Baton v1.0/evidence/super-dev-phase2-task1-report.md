# Task 1：限定桌面可见的状态契约

**结论：DONE**。仅新增约定的契约与测试。最新聚焦测试 37/37 通过，两个文件的严格类型检查通过，提交后工作区干净。此次只验收帧格式，不代表已经鉴别任何外部执行者或接通桌面。

## 提交与边界

- `feature/v1.0`，提交 `d09ab48..df797d6`，HEAD `df797d69a4015264ff1acaee588363e1f62634cd`，主题 `feat: 限定桌面可见的状态契约`。
- `git diff --name-status -z --find-renames d09ab486e7da74110366d639380c73274c6f6dec HEAD` 仅 `A src/workbench/contracts.ts`、`A tests/workbench/contracts.test.ts`，合计 121 行。`git diff --check`、旧 `src/core/enums.ts` / `src/core/model.ts` 对基准无差异检查和提交后 `git status --porcelain=v1 --untracked-files=all` 均无输出。
- 在 `/Users/ma/cache/AI/Baton/.worktrees/v1.0` 独立完成。Orca 的 current 与 show 一致，环境 local；当前模型 `codex/gpt-6.3-astra[1m]`。未碰用户搁置内容、排除配置、计划、规格或账本；原恢复点 `d17c2e87d2f618fb0268669be6a4d7bcc80ac639` 按账本保留，由原协调者管理。未作外部写入或推送。

## 测试运行与 RED → GREEN

进程内 `export PATH="/usr/local/bin:$PATH"`，`pnpm --version` 为 `10.23.0`，`pnpm exec node` 实测 `/usr/local/bin/node v26.5.0 arm64`。各次 Vitest 都由 `test-run.py run --scope focused` 指定本工作区与计划根执行 `pnpm exec vitest run tests/workbench/contracts.test.ts`，无基线豁免。

日志根：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/`。

| 阶段 | 日志文件 | 观察 |
| --- | --- | --- |
| 测试先行 | `20261212T094930Z-task1-red.log` | exit 1，`ERR_MODULE_NOT_FOUND`，契约尚未创建，未收集用例；不当作有效断言红灯。 |
| RED | `20261212T095006Z-task1-red.log` | exit 1，37 项中 11 失败、26 通过。普通对象默认剔除多余字段而非拒收，普通数字未限制序号和代次。 |
| 迭代 | `20261212T095035Z-task1-iter.log` | exit 1，两层严格对象使 5 项正文/未知字段断言转绿，余下 6 项为数值边界。 |
| GREEN | `20261212T095110Z-task1-green.log` | exit 0，归属代次、序号和观测时间校验后 37/37 通过。 |
| 去重后复验 | `20261212T095236Z-task1-green.log` | exit 0，统一拒收断言后 37/37 通过，失败、错误、跳过均为 0。 |

静态校验：`pnpm exec tsc --noEmit --strict --target ES2023 --module NodeNext --moduleResolution NodeNext --skipLibCheck src/workbench/contracts.ts tests/workbench/contracts.test.ts` 两次均退出 0。未提前执行整套回归、构建、真实库操作或 `task-done`。

## Expected 对照

- `Ref` 仅有 `projectId/runId/taskId/attemptId`，不传本机规范根绑定。`StatusFrame` 严格限制顶层和嵌套 `ref`；`subject`、`reports`、嵌套正文、诊断和未知键均使解析失败，不静默删除。失败仅抛 `invalid-status-frame`，不透传 Zod 的输入、字段名或诊断。
- 允许 `local`、`orca`、`verified-external` 三种来源标签。来源标签不是身份证据。角色、阶段、配置模型、实际模型、跳转均使用标识符，不收命令、路径或嵌套对象；模型引用互不推断，原因仅取有限代码。
- `waiting-user` 和 `waiting-upstream` 分离，`unknown`、`disabled`、`pending-confirmation` 分离；存在、已送达和成功不互换。未识别状态拒收。代次与序号为正安全整数，`observedAt` 为非负 Unix 毫秒安全整数。
- 旧 `NODE_STATES` 在状态机、协议和 CLI 有按位置取值的调用；`Assignment` 含 `reports` 和自由诊断。新契约不复用这些数据结构，不修改旧枚举。图和语义均未发现除新增测试外的消费方。

**Task 1: Ruling:** 无计划或规格冲突。`parseFrame` 做格式校验，不根据自报标签认领身份；后续服务、状态通道须独立核验发送方、来源和尝试归属。`ProjectRef` 对应账本 T1→T5；未提前实现审批、回执或调度。

**Phase 3 兼容边界 / 兼容用例 / final-suite**：不适用，本次为 Phase 2 Task 1。旧模块差异检查见上。

## 📊 证据摘要

P.1 校验根并设置 `super-dev 2 1`。P.3 `probe=hook`，起点 `2026-12-12T09:45:24Z`；首次单独调用 `hook-seen` 因新 Shell 未导出 `PLAN_ROOT` 返回 1，按 P.1 重新导出后对同一起点返回 0。`graphify query --help` 返回 0。P.5 `declare 2 --serena ok --graphify ok --iron-law excerpt` 成功，均为 ACTIVE，证据模式 hook。

Serena 第 44 行 `initial_instructions` 直接返回激活项目 `v1.0`，绝对根 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，与 canonical cwd、Git 根一致，语言 `typescript, markdown`。未暴露 `get_current_config`。第 46 行 `find_symbol(relative_path=src/core/enums.ts, name_path_pattern=/NODE_STATES, include_info=true, max_matches=1)` 唯一返回六状态只读元组。此处不是仅返回手册的缺根场景，故无须 URI 补证；工具结果不含 `Source` URI，不构造 `file://` 代替工具证据。

日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task1-hook-main.jsonl`。回报前共 95 行，本轮仅第 44–95 行，52 条；不使用旧的 1–43 行。实质命中 G1、G2、G6、S1、S2、S4、S5（提交后自检）；hook 对单跳引用也自动标记 S3，无独立多跳追踪。未手写或修改 hook 事实。

## ✅ 铁律合规性声明

- G1 → 47、49、56、57、77；G2 → 48。旧枚举、模型与 `Assignment` 范围核验后回图；新 `contracts.ts` 只连到对应测试。
- G6 → 77 的 `output_excerpt` 明确记载 `graphify-ready` 自动执行 `graphify update .`，重新提取 2 个文件，未调用 LLM；该行 hook 主标签为 G1。
- S1 → 46、50–51、53–54、58–61、70、72、78–79、82–87、94–95。
- S2 → 52、55、62–63、71、88–93；S3 为这些行的自动共标。
- S4 → 67、73；另外 64、68、74–75 是行内 `replace_content`，hook 未单列行号标签。
- S5 提交后自检 → 78–95。两个新增文件的概览及 `Ref`、`ProjectRef`、`StatusFrame`、`parseFrame`、`strictFrame`、`expectRejected` 定义可见。第 80–81 行两个文件的 `get_diagnostics_for_file(min_severity=2)` 均为 `{}`。第 88 行 `parseFrame` 反查在源项目内为空，`tsconfig.json` 只包含 `src`；第 93–95 行从测试引用和 `find_declaration` 正向核实，解析函数及类型确实指向 `src/workbench/contracts.ts:42` 和 `:40`。`ProjectRef` 尚无生产调用，符合本任务边界。以上是 worker 自检，hook 按底层工具记行；正式 S5 汇总及 `task-done` 由协调会话执行。

## ⛔ 硬停标记

无硬停。未跨入下一任务。
