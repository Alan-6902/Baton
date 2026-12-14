# 任务 9 · Claude Code 与 Codex 隔离适配验收

**DONE_WITH_CONCERNS：仅隔离开发范围通过。真实 CLI 会话、状态通知、等待、原会话定位和真实根权限未获准、未验证，不记真实能力通过。** 用户指定原第 4 段 `ctx_93a01be475f8`（claude/codex/gpt-6.3-astra[1m]）直接执行；实现和验收非独立，需终审复核。基点 `5da3ca8c0d32bb940df1c799a68634a38019af34`，提交 `67c2d075904898b285c68d4103c8280db988841a`，仅新增 `src/workbench/execution/{claude,codex}.ts`、`scripts/workbench/session-check.mjs`、`tests/workbench/claude-codex.test.ts`。计划 8/27，任务 9 已写回 3/3，任务 4 仍暂缓。

## 原派发与授权边界

- 原任务 `task_11ff23f79a8e` / `ctx_015f878f3f2e` 的 follow_up 回执 `d70c56a8-01d1-4bc5-a93c-b7b905da841d` 是 UNCONFIRMED。`msg_stop_36a532be95df09d87bcf79d3` 明示 10 分钟未就绪、说明从未投递。2026-12-12T19:57:30.970Z `failed/agent_readiness`，不记 accepted 或冒领模型。无代码、测试或报告交回。
- 用户选择「已关闭，原段接手」及「已按标签名关闭」，协调者 `msg_3afb2d80264b`。独立核对原标签、句柄及名称全部从未截断工作区布局消失；worker-read 仅取原句柄元数据，terminal 与 liveness 都 exited；worker-show 为 exactWorker=true、observation=exited，无转交。初始投影仍 unverifiable/retained，未当作释放。原 `wtr_2e8d02e71511` 官方释放 `35308c12-88e7-42c3-81ff-7369961b6cca`，released/closed_exited_terminal，命令与 tee 均 0；复核 failed 保留、projection exited、resource 与 terminal released，才经 `task-step.py release --allow-pending` 幂等登记 `fb1d0b14-7a4e-4b39-8803-3fb0149f16be` already_released/none。当前租约 active、inflight=[]，账本 207–210 行及 [原始收据](super-dev-orca-receipts.jsonl)。未重派、换 Route 或手写派发行。
- 首次自设禁网探针拒绝了 cwd，`Can't read the current directory (EPERM). Start Claude Code from a different directory.` 按 `msg_c1e356f8908e` 仅增加对原工作区根条目的 literal 读取，禁网、隔离 HOME、仅临时根可写、禁止用户文件和项目内容读取。Claude Code 2.1.346 `--help` 见 `--session-id <uuid>`、`--resume [value]`、`--tools` 和 `--strict-mcp-config`；Codex 0.174.0 `--help` 与 `resume --help` 见 `--cd`、`resume [OPTIONS] [SESSION_ID] [PROMPT]`。仅证实参数形式。Codex 三条命令均 exit=0，stderr 各 225 字符，未将其作为能力证据。探针临时目录 `bt9probe-c6fnyrt6` 已核对并移入废纸篓。未读用户终端、私密内容或宿主凭据，未改配置或 Hook。

## RED → GREEN、Expected 与限制

- 2026-12-12 UTC [20:35:55 红](test-runs/20261212T203555Z-task9-red.log)：已有拒绝式骨架，18 项中 10 失败、无导入错误，含 resume-unavailable、启动未送达、根限制错误与夹具不可用。旧参数 4 项通过。取消用例首次红在启动前置，不是误发第二个进程的独立复现。[20:38:20](test-runs/20261212T203820Z-task9-iter.log) 18/18；严格 JS 类型校验暴露 JSDoc、Promise 及数组类型问题。改用固定项目加载器时 [20:39:55](test-runs/20261212T203955Z-task9-iter.log) 两例因 `__vite_ssr_import_meta__.resolve is not a function` 失败，改用 createRequire 固定解析，清空 JS 诊断后 [20:40:38](test-runs/20261212T204038Z-task9-green.log) 18/18。
- 追加对根角色冲突的回归，[20:41:17 红](test-runs/20261212T204117Z-task9-guard-red.log) 未抛预期错误；启动及恢复均对照原绑定，[20:41:48 绿](test-runs/20261212T204148Z-task9-guard-green.log) 20/20；[20:42:36 关联](test-runs/20261212T204236Z-task9-local-regression.log) 19/19。按 `msg_fdee2c10f124` 复核原暂存四文件、无未暂存差异及新写入者，再完成原提交。
- 2026-12-13 UTC 干净树 [00:24:11 关联](test-runs/20261213T002411Z-task9-local-regression.log) 19/19，[00:25:42 最终聚焦](test-runs/20261213T002542Z-task9.log) 20/20，测试命令 `pnpm exec vitest run tests/workbench/claude-codex.test.ts tests/runners/argv.test.ts`，无失败、错误或跳过。`pnpm build`、四文件 `tsc --allowJs --checkJs --noEmit --strict`、`node --check` 和 `git diff --check` 均通过。`finish` 记录 task_done、evidence PASS、S5、plan updated，账本 211–213，复查证据门退出 0。
- 给定完整原生 UUID 精确构造参数，拒绝缺失、短 ID、选项、跨尝试或错工作区。Baton 内部 `sess-*` 只做鉴别，不能作 CLI 原生 ID。实测 `focusOrigin` 不放行混用，需由适配器的 `resumeOrigin` 提供显式原生恢复描述；任务 8 的默认窗口定位和旧 Runner 不改。Codex 未收到本次宿主分配的原生 ID 禁止续接，永不授予 rootSafe。Claude 根需受信服务端证明，命令构造阶段禁执行工具。真实能力来源未接入，不能依赖此处的服务端注入契约宣布可用。
- 验证 `LocalExecutor.cancel` 对自建受控进程的停止证明和幂等性，不额外启动或接续。`checkSession` 只启动固定 Node 夹具，以任务 8 每尝试通道收 running、waiting-user、succeeded 合成帧，禁止任意程序与真实模式，输出明确标记两个 native 字段 unverified。无真实宿主原生事件证明，真实联调仍未通过。工作目录、临时 HOME 和测试数据独立，测试沙箱回收至废纸篓。未跑整套、网络、付费、UI 或任何真实 CLI 会话。

裁决原文：[super-dev-phase2-task9-rulings-seg4.md](super-dev-phase2-task9-rulings-seg4.md)。

## 📊 证据摘要

`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task9-hook-main.jsonl` 共 205 行，排除旧计划 1–15，本计划 16–205（含派发前 16–36）。`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task9-s5.jsonl` 第 1 行。Serena 直接声明激活当前工作区，`/parseFrame` 精确查询正常，未伪造 Source。新增前 graphify explain session-check.mjs 返回 `No node matching 'session-check.mjs' found.` exit=4（钩子未单列），改用已有 package.mjs 探针，提交后新增节点可定位；同名符号的 max_matches 限制用工具返回的 `[0]` 索引消歧，不是后端故障。

## ✅ 铁律合规性声明

- G1 → 16、38、40、46、111、131、184、205；G2 → 17、40、47、205（复合命令按实际子命令）；G6 → 184 更新 4 个文件，未用 LLM。
- S1 → 18–23、26–29、33、39、41–45、48–70、78、80–85、87–89、91、93–102、104、108、112–117、119–122、132–133、149–152、161–163、168、170、172–173、178–179、185–195。
- S2 → 24–25、30–32、34–36、71–77、79、86、90、92、103、105–107、109–110、118、123–126、134、153–155、164、171、180、182、196–197、200–201、203；S3 为自动共标。
- S4 → 129–130、137–139、141–144、157–158、174–175，均为本任务新文件。NA → 37、127–128、135–136、140、145–148、156、159–160、165–167、169、176–177、181、183、198–199、202、204。
- S5 → `super-dev-phase2-task9-s5.jsonl` 1；底层事实 184–205，四个最终诊断 198–199、202、204 均为空。

## ⛔ 硬停标记

隔离范围无未解决硬停。真实授权边界始终有效；不得据隔离验收把真实状态桥、真实恢复或最终交付误标为通过。
