## 段 1：super-gates 快照

```
main_repo_root=/Users/ma/cache/AI/Baton
workspace=/Users/ma/cache/AI/Baton/.worktrees/v1.0
current_branch=feature/v1.0
plan_root_name=Baton v1.0
initialized_at=2026-11-10T09:26:32Z
graphify=ACTIVE
serena=ACTIVE
evidence_mode=hook
graphify
serena
```

## 段 2：super-init/iron-law-serena.md 命中行摘录

```
<!-- 摘录自 /Users/ma/.agents/skills/super-init/iron-law-serena.md；全文含未命中行与执行模板，用到摘录外的行先 Read 全文 -->
## 红线（先工具、再降级）

- 先核验项目绑定与语义健康再使用首选工具；调用失败时立即记录真实错误证据（MCP payload / stderr / state）并阻塞依赖语义能力的工作。
- 管理工具未暴露不算故障；实际语义故障后不用 Grep、`rg`、手工扫描或其它 LSP 降级替代。
## 工具使用表（本 Task 预计命中行）

`serena=ACTIVE` 分支：

| # | Phase/场景 | 首选工具 | 首选命令/模板 | 兜底工具 | 兜底命令/模板 | 触发兜底条件 | 证据要求 |
|---|---|---|---|---|---|---|---|
| S1 | 符号定位（类/方法/字段定义） | Serena MCP | `find_symbol` / `get_symbols_overview`（精确 `relative_path`） | 无 | — | 已准入故障 → 停；未准入 → 准入流程；DECLINED 不做语义任务 | 绑定信息、错误 payload/stderr |
| S2 | 直接引用查询（单跳调用方） | Serena MCP | `find_referencing_symbols` | 无 | — | 同 S1，不用文本搜索或其它 LSP | 同 S1 |
| S4 | 符号体编辑（替换/插入方法或类） | Serena MCP | `replace_symbol_body` / `insert_before_symbol` / `insert_after_symbol` | 无 | — | 同 S1；新建文件不受本条约束但不免除项目门禁 | 同 S1 |
| S5 | `super-dev` Phase 2 Task 后共享语义验收 | Serena MCP（当前共享后端） | 见下节「执行模板：S5」 | 无 | — | `DECLINED` 跳过；故障按 S1 阻塞，不另起索引进程 | 变更清单、查询参数/结果与对照结论 |
## DECLINED 通用约束

- 不伪造 Serena 证据，不反复重试挂载；确因语义证据不足受阻时，经结构化询问确认是否重跑 `/super-init`。
## 跨状态通用禁止

- 不以其他类 LSP MCP server 替身；不绕过 `/super-init`（缺 `serena=` 行即停）；同一 Phase 内不擅切 ACTIVE/DECLINED。
## 零容忍硬停

| 触发条件 | 处置 |
|---|---|
| `serena=ACTIVE` 命中 S1–S4 未走 Serena 且无首选失败证据 | 停下并报告违反点 |
| `super-gates` 缺 `serena=` 行，或状态声明缺失/与 state 不一致 | 停下并引导 `/super-init` 或补声明 |
| 使用其他类 LSP MCP server 替代 Serena | 停下 |
```

## 段 3：super-init/iron-law-graphify.md 命中行摘录

```
<!-- 摘录自 /Users/ma/.agents/skills/super-init/iron-law-graphify.md；全文含未命中行与执行模板，用到摘录外的行先 Read 全文 -->
## 红线（先工具、再降级）

- 先执行首选命令；仅在调用失败并记录 stderr / 退出码 / state 证据后查表取兜底。未尝试首选或未记失败证据即走兜底视为流程失败。
- 不用 Grep、`rg`、`find` 或 IDE 文本搜索冒充影响面、依赖路径或架构结论。graphify 的唯一兜底是 Serena 语义递归；Serena 也不可用时如实标注「证据受限」，不做文本降级。
## 工具使用表（本 Task 预计命中行）

`graphify=ACTIVE` 分支：

| # | Phase/场景 | 首选工具 | 首选命令/模板 | 兜底工具 | 兜底命令/模板 | 触发兜底条件 | 证据要求 |
|---|---|---|---|---|---|---|---|
| G1 | 影响面评估（改动波及类/模块/接口） | graphify CLI | `graphify affected "<类/接口/文件节点>" --depth 2`（扇出大、跨模块、评审或重构）或 `--depth 1`；报 `No unique node match`/`Ambiguous` 先走 G2 取完整 node id | Serena 递归（仅 `serena=ACTIVE`） | `find_referencing_symbols` 逐层递归 | CLI 非 0；或缺图且用户拒绝建图 | stderr 首 20 行 + state 截取；标注「影响面基于有限证据」 |
| G2 | 节点邻域 / 架构概览（取 node id、看模块结构） | graphify CLI | `graphify explain "<节点>"` | Serena（仅 `serena=ACTIVE`） | `get_symbols_overview` 逐个已知文件 | 同 G1 | 同 G1；标注「完整性无保证」 |
## DECLINED 通用约束

- 不伪造 graphify 证据，不反复重试安装；确因缺宏观证据受阻时，经结构化询问确认是否重跑 `/super-init`。
## 跨状态通用禁止

- 不调用 `CallMcpTool(server="graphify", ...)`；不绕过 `/super-init`（缺 `graphify=` 行即停）；同一 Phase 内不擅切 ACTIVE/DECLINED；不用文本搜索结果冒充 G1–G3 结论。
## 零容忍硬停

| 触发条件 | 处置 |
|---|---|
| `graphify=ACTIVE` 命中 G1–G6 未走 CLI 且无首选失败证据 | 停下并报告违反点 |
| `super-gates` 缺 `graphify=` 行，或状态声明缺失/与 state 不一致 | 停下并引导 `/super-init` 或补声明 |
| 尝试 `CallMcpTool(server="graphify", ...)` 或以文本搜索冒充 G1–G3 结论 | 停下并按 G1–G3 重做 |
```

## 段 4：本任务指令 + 自检清单

### 4.1 本任务指令

- 子代理角色：`relay-dev`
- 任务说明：按 relay.md 仅受控续跑第 5 段 TASKS 11 12 13，先做租约 check 与原始基线恢复核验，读最新 Boundary、Ruling、Pre-flight、Isolation、计划头和前两段交接约束；逐 Task 按 task-inline.md 用原 Route 派出开发执行者，首项 --keep-open、后续经 task-step.py 走同一可靠执行者的 follow_up，验收真实模型。上段点名接手不延伸至本段。逐项真实 RED→GREEN、中文本地提交、D2、S5、finish 与写回。任务 11 先用合成流程和隔离替身证明无 Orca 的双审、待答、幂等汇合和授权产物定位；不得把不受信的任务引用、会话 ID 或自报权限当认证。严格区分本次编排与产品真实联调，不取用户真实终端、私密日志、配置、凭据或第三方仓库源码。任务 12 开工前依计划核对非 Orca 桌面进程合法协调、回传及切换前提；禁止借用身份、代读他人邮件或把本次调度回执当产品联调。任务 13 仅本机无副作用帮助及隔离替身验证通用资源归属，不接入作者工作流。任务 4 继续暂缓，不读、复制或打包作者资产。真实联调、启动会话、界面切换、调用模型、网络、付费、安装、配置写入及跨项目动作均未授权。遇依赖无法核验、权限、未送达或真实操作需求时，先 ask 原协调者，列出最小所需操作、范围和代价并保持停止；不得因自动通知或无答复自行选择，不手写派发行、不绕过检查、不跳项、不虚报完成。段末释放后核实资源和无在途，写报告、close 再 worker_done，禁止再发起下一段。
- 上下文文件：PLAN_PATH=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/plans/baton-workbench-plan.md, SPEC_PATH=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md, WORKSPACE=/Users/ma/cache/AI/Baton/.worktrees/v1.0, PLAN_ROOT=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0, SDD_LEDGER=/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md, ORCA_RECEIPTS=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-orca-receipts.jsonl, Route: dispatch — ORCA cli=/Applications/Orca.app/Contents/Resources/bin/orca coordinator=term_2f2a8581-a1b5-49ae-8a2f-7711c20ecb2d worktree=/Users/ma/cache/AI/Baton/.worktrees/v1.0 — --agent antigravity --model gemini-4-neon-xhigh, /Users/ma/.agents/skills/super-dev/references/task-inline.md, /Users/ma/.agents/skills/super-dev/integration-strategy.md, /Users/ma/.agents/skills/super-x-shared/dispatch-policy.md, /Users/ma/.agents/skills/super-x-shared/entry-contract.md, /Users/ma/.agents/skills/super-dev/SKILL.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-relay-seg3-report.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-relay-seg4-report.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task8-report-takeover.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task9-report.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task10-report.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-plan-workbench-upstream-20261212-052920.md
- Task brief：`/Users/ma/.agents/skills/super-dev/references/relay.md`
- 报告文件：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-relay-seg5-report.md`
- review package：`-`

交接只传路径与边界，不内联堆叠完整交付物；审查者读 review package 与指定路径，不重算 diff。

### 4.2 预计命中的铁律表行

```
S1
S2
S4
S5
G1
G2
```

### 4.3 子代理开头自检

返回实质输出前完成：

1. Read `${SUPER_X_SHARED_ROOT}/phase-precheck.md`，独立跑 P.1、P.3、P.5（P.2 由段 2/3 的摘录代替，仅用到摘录外行时 Read 全文；P.4 已由主 skill 落标，不重跑）。
2. `initial_instructions` 仅返回手册且管理工具未暴露时，按 P.3 用候选探针 `relative_path=src/workbench/contracts.ts name_path_pattern=/parseFrame` 做受限只读补证；仅凭本代理实际返回的绝对 `file://` Source URI 与 canonical 工作区及所查文件一致通过，父代理快照/探针不替代独立证据。
3. 输出状态声明，记录诊断调用与完整 Source URI；失败则返回以 `🛑 硬停` 开头的报告，区分绑定证据不足、绑定冲突、实际调用失败或未准入，通过前不做业务导航、编辑、测试或提交。

### 4.4 子代理过程约束

- 证据：P.3 确认 hook 在场由 hook 记录，否则每次结束立即写 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-relay-seg5.jsonl`（见 `${SUPER_X_SHARED_ROOT}/evidence-log.md`）。
- ACTIVE 工具命中场景不用 Grep/Read 替代，不伪造证据；commit message 用中文。
- **Recursion Guard**：你是经真实上游手动入口受控派出的接力段 worker（角色 `relay-dev`，Segment 5）。写入前必须先执行 `relay.py check --ledger /Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md --dispatch <你的 Dispatch ID> --segment 5 --role relay-dev`，只有退出 0（已激活且归你）才拥有本段写权，业务账本写入一律经 `relay.py append`；持有已激活租约时，仅可按对应 skill 派发段内工作单元 worker（`dev-worker` / `final-spec-reviewer` / `final-quality-reviewer` / `test-executor` / `test-fixer`），严禁再派发下一接力段（`relay-dev` / `relay-test`），严禁自动启动其他 `/super-*` 手动入口。作为 Orca worker 禁止使用本地结构化询问：遇到需用户拍板的问题或租约未激活，一律通过 `orca orchestration ask` 向原协调者（编排会话）提问并结束本轮等待回复；本段所有在途写入者完成并释放、经 `relay.py close` 关段后再向原协调者发送 `worker_done`

### 4.5 子代理返回自检清单

最终回复包含三项：

- **📊 证据摘要**：实际命中行（去重）/ jsonl 绝对路径 / 行数
- **✅ 铁律合规性声明**：逐行「命中行 → 日志行号」
- **⛔ 硬停标记**：任一未满足时消息开头标 `🛑 硬停` 与原因
