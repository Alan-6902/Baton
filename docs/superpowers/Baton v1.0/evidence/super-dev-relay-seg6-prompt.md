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
- 任务说明：按 relay.md 在原手动入口内仅处理第 6 段 TASKS 14 15 16，先核租约和原基线。读账本最新 Boundary、Ruling、Pre-flight、Isolation、计划头与交接证据，再按 task-inline.md 和原 Route 启动本段新开发者，首项 --keep-open，其余经 task-step.py 同一可核验会话正常续派；上段点名和一次释放许可不延伸至此。先做任务 14，按 RF3 验证多来源状态、身份、过期及无正文泄漏；只用受控结构化来源及隔离夹具，不取用户实际终端、命令行参数、日志或个人配置。不要查询或取回搁置中的 src/tui/workspace.ts。遵守计划跨批前置条件，尤其任务 15 第一步必须核实计划第 52 行的适用前提，未具备或未获准先向原协调者 ask，不得擅自降级或跳项。任务 16 仅限通用工具准备，不依赖真实作者资产、用户授权或调用未证实的接口。任务 4 仍暂缓，不读、复制、启用或打包作者资产；此前 Orca 和 Magpie 仅做隔离验证。禁止真实产品联调、外部会话、联网付费、安装、宿主写入、其他项目操作及界面切换。只改本次任务文件和规定证据。每项 TDD 红绿、聚焦回归、构建、中文本地提交、逐项 D2/D3、完整 S5 与 finish 写回。续派前核实就绪；遇新授权、状态不明、工具拒绝或派发被拦，保持停止并 ask，不能手写派发或重发，不能把自动通知、超时或沉默视为批准。最后核对释放、无在途、段报告、close 后 worker_done，不开启下一段。
- 上下文文件：PLAN_PATH=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/plans/baton-workbench-plan.md, SPEC_PATH=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md, WORKSPACE=/Users/ma/cache/AI/Baton/.worktrees/v1.0, PLAN_ROOT=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0, SDD_LEDGER=/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md, ORCA_RECEIPTS=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-orca-receipts.jsonl, Route: dispatch — ORCA cli=/Applications/Orca.app/Contents/Resources/bin/orca coordinator=term_2f2a8581-a1b5-49ae-8a2f-7711c20ecb2d worktree=/Users/ma/cache/AI/Baton/.worktrees/v1.0 — --agent antigravity --model gemini-4-neon-xhigh, /Users/ma/.agents/skills/super-dev/references/task-inline.md, /Users/ma/.agents/skills/super-dev/integration-strategy.md, /Users/ma/.agents/skills/super-x-shared/dispatch-policy.md, /Users/ma/.agents/skills/super-x-shared/entry-contract.md, /Users/ma/.agents/skills/super-dev/SKILL.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-relay-seg3-report.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-relay-seg4-report.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-relay-seg5-report.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task12-report.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task13-report.md
- Task brief：`/Users/ma/.agents/skills/super-dev/references/relay.md`
- 报告文件：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-relay-seg6-report.md`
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

- 证据：P.3 确认 hook 在场由 hook 记录，否则每次结束立即写 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-relay-seg6.jsonl`（见 `${SUPER_X_SHARED_ROOT}/evidence-log.md`）。
- ACTIVE 工具命中场景不用 Grep/Read 替代，不伪造证据；commit message 用中文。
- **Recursion Guard**：你是经真实上游手动入口受控派出的接力段 worker（角色 `relay-dev`，Segment 6）。写入前必须先执行 `relay.py check --ledger /Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md --dispatch <你的 Dispatch ID> --segment 6 --role relay-dev`，只有退出 0（已激活且归你）才拥有本段写权，业务账本写入一律经 `relay.py append`；持有已激活租约时，仅可按对应 skill 派发段内工作单元 worker（`dev-worker` / `final-spec-reviewer` / `final-quality-reviewer` / `test-executor` / `test-fixer`），严禁再派发下一接力段（`relay-dev` / `relay-test`），严禁自动启动其他 `/super-*` 手动入口。作为 Orca worker 禁止使用本地结构化询问：遇到需用户拍板的问题或租约未激活，一律通过 `orca orchestration ask` 向原协调者（编排会话）提问并结束本轮等待回复；本段所有在途写入者完成并释放、经 `relay.py close` 关段后再向原协调者发送 `worker_done`

### 4.5 子代理返回自检清单

最终回复包含三项：

- **📊 证据摘要**：实际命中行（去重）/ jsonl 绝对路径 / 行数
- **✅ 铁律合规性声明**：逐行「命中行 → 日志行号」
- **⛔ 硬停标记**：任一未满足时消息开头标 `🛑 硬停` 与原因
