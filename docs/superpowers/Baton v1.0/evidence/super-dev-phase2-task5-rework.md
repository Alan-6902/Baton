先完整读取本轮原始任务说明 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task5-dev-worker-prompt.md`，并遵守其中指向的第 3 段交接边界。

# 第 3 段 · 任务 5 D3 返工

原派发 `ctx_afa7e24ac26d` 的模型、原始红绿记录、提交范围及干净树构建已核对。当前 HEAD 为 `a89e8ff8794c3155a13134f306f0c2386a719490`，不得重写提交、重新执行任务 4、动基线或推进任务 6。请在同一工作区、同一执行者会话修复以下两项，只改任务 5 的三个文件中的必要部分。本轮 S5 和计划写回仍由段协调者执行。

## 返工缺口

1. **没有真实根证据时仍会产出可认领的计划。** `src/workbench/schedule/graph.ts:548` 起：省略 `options.workspaceRoots` 时，`compileRun` 用绑定字符串作工作区键，跳过真实根与软链核验，仍产出与已校验计划同类型的 `RunPlan`。两个 ID 若指同一物理根，无法保证后续互斥。计划任务 5 要求校验真实根并串行同工作区写入。先为缺失映射和缺少任一引用绑定补 RED；确保缺证据时不产出可供认领的计划，使用现有固定原因码。有映射时保留原来的根校验与别名归并，且不得把绝对路径写入计划。用隔离临时根与合成输入提供证据，不接新登记来源、不扫描用户项目、不读宿主配置。最小调整需改变编译输入前提时，写 `Task 5: Ruling:` 明确调用前提及对后续调用者的影响。
2. **已标记 `ready` 的单元直接放行，没核对必经前置和人工入口。** `src/workbench/schedule/graph.ts:917` 的 `promoteReadyTasks` 先返回已有 `ready`，跳过后文的 `allDepsSucceeded` 和 `manualApprovals` 校验。构造本任务的合成手动下游：状态表中该单元已有 `ready`，但前置未成功，或前置成功却没有已验证的人工确认；两种情况都不得列入 `readyUnitIds`。先补 RED 再修。已有合法 `ready` 和未受影响的并行分支应正常，活动写冲突继续受控；不要新增真实批准流程，不把合成夹具称为批准凭据。

## 约束和验收

- 使用本任务的 `graphify` 定范围、Serena 定义/引用与符号编辑。此次若编辑现存函数须按 S4 查阅 `iron-law-serena.md` 并保留调用证据。记录本轮新增证据的时间、绝对路径与行号范围，不覆盖已有 27 行，不引用旧计划记录或第 2 段撤回记录作验收。
- 用 `test-run.py` 分别为这次返工记录 `task5-rework-red` 和 `task5-rework-green`，命令仍是 `pnpm exec vitest run tests/workbench/graph.test.ts`。新增用例先出明确断言红灯；旧用例不因夹具调整而失去区分力。用节点固定版本（PATH 前置 `/usr/local/bin`）单独验证 `pnpm build` 并记录真实退出码（构建命令本身不产出测试数量）。只在隔离夹具中验证，不跑整套、不调用实际调度服务、不联网、不安装。
- 验证后本地中文修复提交，保留 `a89e8ff` 历史；回报时工作区干净。将四件套 4.5、两个问题 RED→GREEN 的原始记录、兼容用例、构建、提交、Expected 与 Ruling 单独写至 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task5-report-rework.md`，保留原报告。若报告落盘被拦或权限、审批不明，回报原文并等待，不换路径或工具，不自行决定。成功后用当前返工派发的身份发送 `worker_done`。
