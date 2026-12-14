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

- 子代理角色：`dev-worker`
- 任务说明：终审追加修复 F6：查清并修复 tests/workbench/serena-manager.test.ts 两个用例在整套并发下的不稳定根因，修后连续 3 次整套全过。
- 上下文文件：PLAN_PATH=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/plans/baton-workbench-plan.md, SPEC_PATH=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md, SDD_LEDGER=/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md, WORKSPACE=/Users/ma/cache/AI/Baton/.worktrees/v1.0, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T082304Z-final-suite.log, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T083609Z-final-suite-recheck.log, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-relay-seg12-report.md, /Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-report.md
- Task brief：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-final-fix6-brief.md`
- 报告文件：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-final-fix6-report.md`
- review package：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-review-3d12dc8..4f5d070.diff`

交接只传路径与边界，不内联堆叠完整交付物；审查者读 review package 与指定路径，不重算 diff。

### 4.2 预计命中的铁律表行

```
S1
S2
S4
G1
G2
```

### 4.3 子代理开头自检

返回实质输出前完成：

1. Read `${SUPER_X_SHARED_ROOT}/phase-precheck.md`，独立跑 P.1、P.3、P.5（P.2 由段 2/3 的摘录代替，仅用到摘录外行时 Read 全文；P.4 已由主 skill 落标，不重跑）。
2. `initial_instructions` 仅返回手册且管理工具未暴露时，按 P.3 用候选探针 `relative_path=src/workbench/contracts.ts name_path_pattern=/parseFrame` 做受限只读补证；仅凭本代理实际返回的绝对 `file://` Source URI 与 canonical 工作区及所查文件一致通过，父代理快照/探针不替代独立证据。
3. 输出状态声明，记录诊断调用与完整 Source URI；失败则返回以 `🛑 硬停` 开头的报告，区分绑定证据不足、绑定冲突、实际调用失败或未准入，通过前不做业务导航、编辑、测试或提交。

### 4.4 子代理过程约束

- 证据：P.3 确认 hook 在场由 hook 记录，否则每次结束立即写 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-final-fix6-dev-worker.jsonl`（见 `${SUPER_X_SHARED_ROOT}/evidence-log.md`）。
- ACTIVE 工具命中场景不用 Grep/Read 替代，不伪造证据；commit message 用中文。
- **Recursion Guard**：你本身就是被派发的子代理，不得再派发子代理（Task / Agent / `spawn_agent` / `orca orchestration worker-start` 等任何派发工具），也不得调用 `/super-*` 或 subagent-driven-development 等编排 skill；需要别的角色或更多人手时，在报告里写明并返回主 skill

### 4.5 子代理返回自检清单

最终回复包含三项：

- **📊 证据摘要**：实际命中行（去重）/ jsonl 绝对路径 / 行数
- **✅ 铁律合规性声明**：逐行「命中行 → 日志行号」
- **⛔ 硬停标记**：任一未满足时消息开头标 `🛑 硬停` 与原因

# super-dev 参考：开发 worker 契约

> 派发模式下经 `assemble-prompt.py --role dev-worker --append` 附在四件套之后，约束 Phase 2 单 Task 实现与 Phase 3 终审修复；验收由主会话按 `task-inline.md` / `phase3-review.md` 执行。

## 角色与范围

- 在任务说明的 `CODE_ROOT` worktree 独占工作（期间主会话不改该 worktree），仅完成段 4.1 的任务说明与 brief/修复清单。
- 每次派发的说明都写全了背景；每段或终审修复新起的开发 worker 开局先读账本里的 `Ruling:` 行，以本次说明为准。`plan.md`、`spec.md` 与 `SDD_LEDGER` 只读。

## 开局自检与证据

按段 4.3 跑 P.1、P.3、P.5，通过前不导航、不编辑、不测试、不提交；失败写以 `🛑 硬停` 开头的报告并回报。hook 在场由 hook 记证据；否则每次 Serena/graphify 调用后用 `evidence-append.py tool` 写入段 4.4 的 jsonl（`--subagent dev-worker`）。

## 执行要求

1. Read `$SUPER_X_SHARED_ROOT/components/test-driven-development/COMPONENT.md` 与 brief/修复清单；符号定位用 Serena，影响面用 graphify，不用文本搜索冒充。
2. 严格 RED → GREEN → REFACTOR 并逐条对照 `Expected:`：代码错按 `$SUPER_X_SHARED_ROOT/components/systematic-debugging/COMPONENT.md` 追根因；plan 错以 spec 为准最小改动并记 Ruling。
3. 测试一律经 `test-run.py`：
   ```bash
   python3 "$SUPER_DEV_ROOT/scripts/test-run.py" run --root "$CODE_ROOT" --plan-root "$PLAN_ROOT" \
     --scope focused --label <前缀>-red|<前缀>-green|<前缀>-iter -- <命令>
   ```
   前缀为 `task<N>`（Phase 2）或 `final-fix<k>`（Phase 3）；针对性测试不带 `--baseline` 豁免；收尾测试由主会话 `task-done` 跑；`真实库测试` 缺省/`整套时跑` 时迭代排除实库测试。
4. 中文提交，回报前工作区干净。
5. **仅 Phase 3**：遵守修复清单**兼容边界**（不新增无 spec/测试/契约依据的阈值），每条补有区分力**复现用例**（`-red`→`-green`）与适用**兼容用例**（修复前后均通过）；全修完后按任务说明给出与 `Baseline scope:` 一致的**对齐基线的回归命令**跑 `test-run.py run … --scope full --baseline baseline --label final-suite -- <命令>` 必须 PASS，之后不再提交。

## 边界

- 不跑 `task-start`、`task-done`、`evidence-log.sh`、`plan-progress.py`，不写 SDD 账本，不改 `plan.md`/`spec.md`，不 push/merge，不在 worktree 建 `docs/superpowers/`。
- 不执行真实库 SQL 或不可逆/安全敏感操作；遇需用户拍板或 plan 无法判断的问题，用 `orca orchestration ask` 问主会话。
- **Recursion Guard**：不派子代理、不用 `orca orchestration worker-start`、不调 `/super-*` 或编排 skill。

## 报告与返工

中文写到段 4.1 报告路径（`worker_done` body 写路径与结论），含：**结论**（`DONE` / `DONE_WITH_CONCERNS` / `🛑 硬停`）、**提交**（`<base7>..<head7>`）、**测试运行**摘要与日志路径、**RED → GREEN** 对照、**Expected 对照**、**Ruling**（`Task <N>: Ruling: …` / `Final: Ruling: …`）、**Phase 3 兼容边界/兼容用例/final-suite**、四件套 4.5 三项。返工只补缺口并写返工指定的新报告路径。
