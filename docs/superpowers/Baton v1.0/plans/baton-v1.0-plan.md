# Baton v1.0 Implementation Plan

<!-- super-dev-progress:start -->
**总体进度**：已完成 12/12 · 最近完成: Task 12 · 当前进行中: 无（全部完成） · 最后更新: 2026-11-10 22:36
<!-- super-dev-progress:end -->

> **For agentic workers:** 本计划由用户手动运行 `/super-dev` 逐 Task 实施与审查。Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付终端 agent 调度层 `baton`：根节点只路由不执行、职能节点经通用 Runner 跑任意本地 CLI、所有协作与共识查询走本地 MCP shim、TUI 从事件日志投影。

**Architecture:** Baton core 进程（TUI + 状态机 + 任务板 + 事件日志）监听 unix socket；每个 Runner 子进程由 CLI 的 MCP 配置拉起一个 stdio shim 转发 tool 调用到 core。Runner 每轮重新 spawn，续话靠各 CLI 会话参数；节点状态、Ticket/Assignment、Report 全部从仅追加 JSONL 派生。协议字段对齐 dsh subagent 契约与 Super-agent 原型 Report 六态。

**Tech Stack:** TypeScript（ESM，Node ≥ 26）、Ink 5、`@modelcontextprotocol/sdk`（shim 侧 server + core 不依赖 SDK，socket 走 JSON-RPC 行协议）、`yaml`、`zod`（schema 校验）、vitest、pnpm 10。

**Spec:** `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-v1.0-spec.md`

## Global Constraints

- 所有实现只在 worktree `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）；不 push、不向 `main` merge；提交信息中文。
- `.editorconfig`：2 空格、LF、UTF-8、末尾换行。
- 枚举全部 `as const` + 派生联合类型，禁止散落字符串字面量（spec §15）。
- 路径默认值集中 `src/core/paths.ts`，均可被 CLI 旗标覆盖（spec §15）。
- 文本字段上限 **600** 字符，超出截断并附 `{ chars, more }`（spec §6 Inline & Spill）。
- `wait_agent.timeout_ms` 范围 **10000–3600000**（spec §6）。
- `maxDepth` 默认 **1**（dsh 默认；`0` 禁止委派）。
- 共识 `topic` 查询单主题上限 **50** 条（spec §8）。
- 根 preset `execution` 固定 `false`，配置写 `true` 加载即抛错（spec §6.1）。
- 任何节点 system prompt 不得包含共识 value（spec 约束 2）。
- 自动测试不调真实 CLI；真实 CLI 只在 `BATON_LIVE=1 scripts/live-check.sh`（spec §12.1）。
- Node 以本机 `v26.5.0` 为基线，`engines.node: ">=26"`；包管理器 pnpm（本机 10.23.0）。

## Review Focus

1. **shim 在 core socket 不存在时启动**（core 已退出、路径错）——应立即以非零退出并向 stderr 打印 socket 路径，而不是挂起等 MCP 客户端超时。→ Task 7 测试 `shim exits non-zero when socket missing`。
2. **同一节点并发两次 `report`**（agent 在一轮里调两次）——第二次应被接受并覆盖「最新 Report」，但 `attention` 只允许一个未答；第二个带 `attention` 的 report 返回错误 `attention-pending`。→ Task 5 测试 `second report with attention while one pending is rejected`。
3. **`delegate` 的 `name` 与兄弟重名或为 `lead`**——拒绝并返回错误码 `name-taken` / `name-reserved`，不创建 Ticket。→ Task 4 测试 `delegate rejects duplicate or reserved name`。
4. **事件日志文件被外部截断或末行损坏**（进程被杀）——`appendEvent` 读取 `seq` 时跳过无法解析的末行并从最后一个合法 `seq` 继续，不崩溃。→ Task 2 测试 `appendEvent recovers from truncated last line`。
5. **Runner 进程在轮次中途被 kill**（用户 Ctrl-C 子进程、OOM）——`stopReason` 记 `error`，`diagnostic` 含信号名，节点进 `failed`，不触发「未 report 再跑一轮」兜底。→ Task 8 测试 `killed runner yields error stopReason without retry turn`。

---

### Task 1: 项目脚手架与枚举

**Files:**
- Create: `package.json`、`tsconfig.json`、`vitest.config.ts`、`src/core/enums.ts`、`src/core/paths.ts`、`src/index.ts`（空入口）
- Modify: `.gitignore#依赖与构建产物`（收窄为 TS 口径：移除 `__pycache__/`、`*.pyc`、`.venv/`、`bin/`；补 `coverage/`）
- Test: `tests/core/enums.test.ts`、`tests/core/paths.test.ts`

**Interfaces:**
- Consumes: 无
- Produces:
  - `NODE_STATES = ['idle','running','waiting-upstream','waiting-user','done','failed'] as const`，`type NodeState`
  - `REPORT_STATUSES = ['progress','waiting','ready','blocked','failed','dropped'] as const`，`type ReportStatus`
  - `STOP_REASONS = ['completed','aborted','error','max-tokens','refusal'] as const`，`type StopReason`
  - `EVENT_KINDS = ['node/created','node/state','ticket/created','ticket/ended','assignment/started','assignment/ended','report','message','attention/asked','attention/answered','consensus/queried','runner/event'] as const`，`type EventKind`
  - `TICKET_STAGES = ['person/answer','person/review','person/blocked','person/failed','working/queued','idle','working'] as const`，`type TicketStage`
  - `LIMITS = { textMax: 600, waitMinMs: 10000, waitMaxMs: 3600000, maxDepthDefault: 1, topicMax: 50 } as const`
  - `resolvePaths(opts: { cwd: string; stateDir?: string; configDir?: string }): { stateDir: string; eventsFile: string; socketPath: string; consensusDir: string; presetsDir: string }`——`stateDir` 默认 `~/.local/state/baton/by-workspace/<sha256(cwd) 前 16 位>`，`configDir` 默认 `~/.config/baton`

- [x] **Step 1: 写失败测试**

```ts
// tests/core/enums.test.ts
test('enums are frozen tuples with expected members', () => {
  expect(NODE_STATES).toEqual(['idle','running','waiting-upstream','waiting-user','done','failed']);
  expect(REPORT_STATUSES).toHaveLength(6);
  expect(STOP_REASONS).toContain('max-tokens');
  expect(LIMITS.textMax).toBe(600);
});
// tests/core/paths.test.ts
test('resolvePaths shards by sha256(cwd) and honours overrides', () => {
  const p = resolvePaths({ cwd: '/tmp/a' });
  expect(p.stateDir).toMatch(/by-workspace\/[0-9a-f]{16}$/);
  expect(p.socketPath).toBe(join(p.stateDir, 'core.sock'));
  expect(resolvePaths({ cwd: '/tmp/a', configDir: '/x' }).consensusDir).toBe('/x/consensus');
});
```

- [x] **Step 2: 运行确认失败**

Run: `pnpm vitest run tests/core`
Expected: FAIL，模块不存在

- [x] **Step 3: 建脚手架并实现 `src/core/enums.ts`、`src/core/paths.ts`**

`package.json`：`"type":"module"`、`engines.node ">=26"`、scripts `test`/`build`/`dev`；依赖 `ink`、`react`、`@modelcontextprotocol/sdk`、`yaml`、`zod`；dev `typescript`、`vitest`、`tsx`、`@types/react`。`tsconfig` `strict`、`module: NodeNext`、`jsx: react-jsx`。

- [x] **Step 4: 运行确认通过**

Run: `pnpm vitest run tests/core`
Expected: PASS

- [x] **Step 5: 提交**

```bash
git add package.json pnpm-lock.yaml tsconfig.json vitest.config.ts src tests .gitignore
git commit -m "chore: TS 脚手架、核心枚举与路径解析"
```

---

### Task 2: 事件日志

**Files:**
- Create: `src/core/events.ts`
- Test: `tests/core/events.test.ts`

**Interfaces:**
- Consumes: Task 1 `EventKind`、`resolvePaths`
- Produces:
  - `interface BatonEvent { ts: string; seq: number; node: string; kind: EventKind; payload: Record<string, unknown> }`
  - `class EventLog { constructor(file: string); append(node: string, kind: EventKind, payload): Promise<BatonEvent>; readAll(): AsyncIterable<BatonEvent>; onAppend(cb: (e: BatonEvent) => void): () => void }`
  - `truncate(text: string, max = LIMITS.textMax): { text: string; chars?: number; more?: string }`

- [x] **Step 1: 写失败测试**

```ts
test('append assigns monotonic seq and persists one JSON line', ...);  // seq 1,2,3；文件行数 3
test('appendEvent recovers from truncated last line', ...);          // 手写一行合法 + 半行垃圾，append 后 seq = 2
test('truncate returns chars and more when over 600', ...);          // 601 字符 → text 长度 600，chars 601，more 含 'read more'
test('onAppend fires synchronously after write', ...);
```

- [x] **Step 2: 运行确认失败**

Run: `pnpm vitest run tests/core/events.test.ts` → FAIL

- [x] **Step 3: 实现 `EventLog`、`truncate`**

`append` 用 `fs.appendFile` + 内存 `lastSeq`；构造时扫描文件末尾取最后合法 `seq`，解析失败的行跳过。

- [x] **Step 4: 运行确认通过** → PASS

- [x] **Step 5: 提交**

```bash
git commit -am "feat: 仅追加事件日志与文本截断"
```

---

### Task 3: 领域模型与节点状态机

**Files:**
- Create: `src/core/model.ts`、`src/core/state.ts`
- Test: `tests/core/state.test.ts`

**Interfaces:**
- Consumes: Task 1 枚举、Task 2 `EventLog`
- Produces:
  - `interface Report { status: ReportStatus; summary: string; artifacts?: string[]; decisions?: Array<{ kind: 'user-decided'|'agent-decided'|'pending'; text: string }>; attention?: { id: string; question: string; options?: string[]; answered?: boolean }; structured?: unknown }`
  - `interface Node { name: string; preset: string; runner: string; parent?: string; children: string[]; state: NodeState; depth: number; sessionId?: string }`
  - `interface Ticket { id: string; subject: string; mandate: { prompt: string; outputSchema?: object }; creator: string; channels: string[]; assignments: Assignment[]; ended?: { at: string; outcome: ReportStatus } }`
  - `interface Assignment { id: string; ticketId: string; node: string; state: 'pending'|'running'|'ended'; stopReason?: StopReason; diagnostic?: string; reports: Report[] }`
  - `class BatonState { constructor(log: EventLog); nodes: Map<string, Node>; tickets: Map<string, Ticket>; createNode(...)、setNodeState(...)、createTicket(...)、startAssignment(...)、endAssignment(...)、recordReport(node, report): { attentionId?: string }、answerAttention(id, answer)、ticketStage(id): TicketStage }`——每个变更先 `log.append` 再改内存
  - `latestReport(ticket): Report | undefined`、`waitsForPerson(ticket): boolean`

- [x] **Step 1: 写失败测试**

```ts
test('recordReport with attention moves non-root node to waiting-upstream and root child to waiting-user', ...);
test('answerAttention returns node to running and logs attention/answered', ...);
test('report with text "请问…" but no attention field keeps node running', ...);   // 约束 7
test('ticketStage follows spec §5.5 priority order', ...);  // attention → person/answer；ready → person/review；blocked → person/blocked；无 Assignment → working/queued
test('every mutation appends exactly one event with matching kind', ...);
```

- [x] **Step 2: 运行确认失败** → FAIL

- [x] **Step 3: 实现 `model.ts` 类型与 `BatonState`**

`recordReport`：`attention` 存在时生成 `attn-<seq>` id；上级为 `lead` → 上级状态改 `waiting-user`，否则 `waiting-upstream`。

- [x] **Step 4: 运行确认通过** → PASS

- [x] **Step 5: 提交** `git commit -am "feat: 领域模型、节点状态机与 Ticket 阶段派生"`

---

### Task 4: 协作协议（委派、消息、收件箱）

**Files:**
- Create: `src/core/protocol.ts`、`src/core/inbox.ts`
- Test: `tests/core/protocol.test.ts`

**Interfaces:**
- Consumes: Task 3 `BatonState`
- Produces:
  - `class Inbox { push(node, msg: InboxMessage): string; claim(node): InboxMessage[]; waitFor(node, timeoutMs, signal?): Promise<{ timedOut: boolean }> }`，`InboxMessage = { id; kind: 'message'|'report'|'attention-answer'|'system'; from: string; payload }`
  - `class Protocol { constructor(state: BatonState, inbox: Inbox, runners: RunnerRegistry /* Task 8 */, opts: { maxDepth: number }); delegate(caller, req: DelegateRequest): Promise<{ ticket; assignment; name }>; report(caller, r: Report): Promise<{ accepted: true; attentionId? }>; sendMessage(caller, agent, message): Promise<{ messageId }>; waitAgent(caller, timeoutMs): Promise<{ timedOut }>; listAgents(caller): AgentRow[]; interruptAgent(caller, agent): Promise<{ accepted }>; answerAttention(caller, attentionId, answer): Promise<{ delivered }> }`
  - 错误码 `PROTOCOL_ERRORS = ['name-taken','name-reserved','depth-exceeded','not-ancestor','cross-branch','attention-pending','root-only','not-root'] as const`，抛 `ProtocolError(code)`

- [x] **Step 1: 写失败测试**

```ts
test('delegate creates ticket+assignment and returns started name path', ...);  // name 'lead/reviewer'
test('delegate rejects duplicate or reserved name', ...);                      // 'lead' → name-reserved；重名 → name-taken
test('delegate at maxDepth throws depth-exceeded', ...);
test('sendMessage allows parent↔child only, rejects cross-branch', ...);
test('report delivers to direct parent inbox only', ...);
test('waitAgent resolves false when inbox gets message, true on timeout', ...);  // 用 fake timers
test('interruptAgent rejects sibling and self with not-ancestor', ...);
test('answerAttention routes to originating node and logs attention/answered', ...);  // 三层：孙 attention → 根 answer → 孙收件箱
```

- [x] **Step 2: 运行确认失败** → FAIL

- [x] **Step 3: 实现 `Inbox`、`Protocol`**

`delegate` 不等 Runner 结果：调 `runners.spawn` 后立即返回；轮次结束由 Task 8 回调 `protocol.onTurnEnded`。

- [x] **Step 4: 运行确认通过** → PASS

- [x] **Step 5: 提交** `git commit -am "feat: 协作协议——委派、消息、收件箱与 attention 路由"`

---

### Task 5: Report 校验与未 report 兜底

**Files:**
- Create: `src/core/report-schema.ts`
- Modify: `src/core/protocol.ts#Protocol.report`、`src/core/protocol.ts#Protocol.onTurnEnded`
- Test: `tests/core/report.test.ts`

**Interfaces:**
- Consumes: Task 3 `Report`、Task 4 `Protocol`
- Produces:
  - `ReportSchema: z.ZodType<Report>`；`parseReport(raw: unknown): Report`（summary 经 `truncate`）
  - `Protocol.onTurnEnded(node, result: { stopReason; lastText?: string; sessionId? }): Promise<void>`——若本轮无 `report`：首次回注 `system` 消息 `"你的轮次已结束但未提交 report，请用 report({...}) 汇报当前状态"` 并重跑一轮；第二次仍无 → 合成 `{ status:'failed', summary: lastText, diagnostic:'no-report' }`；`stopReason==='error'` 时**不**回注，直接 `failed`

- [x] **Step 1: 写失败测试**

```ts
test('parseReport rejects unknown status and truncates summary', ...);
test('second report with attention while one pending is rejected', ...);   // attention-pending
test('turn ended without report injects system message once then synthesizes failed', ...);
test('turn ended with stopReason error synthesizes failed without retry', ...);
test('assignment/ended event is logged after final report event', ...);
```

- [x] **Step 2: 运行确认失败** → FAIL
- [x] **Step 3: 实现** → 如签名
- [x] **Step 4: 运行确认通过** → PASS
- [x] **Step 5: 提交** `git commit -am "feat: Report 校验与未汇报兜底"`

---

### Task 6: 共识库

**Files:**
- Create: `src/consensus/store.ts`、`examples/consensus/hr.yaml`、`examples/consensus/env.yaml`
- Test: `tests/consensus/store.test.ts`

**Interfaces:**
- Consumes: Task 1 `LIMITS.topicMax`
- Produces:
  - `class ConsensusStore { static load(dir: string): Promise<ConsensusStore>; query(q: { key?: string; topic?: string }): Array<{ key: string; value: string; source: string }> }`；`key` 匹配大小写 / 全半角 / 空白不敏感；二者皆无抛 `ConsensusError('query-required')`；`topic` 超 50 条抛 `ConsensusError('topic-too-broad')`
  - 示例数据：`hr.yaml` 含 `payday: 每月 10 日`、`work-hours: 10:00–19:00`；`env.yaml` 含 `test-base-url`

- [x] **Step 1: 写失败测试**

```ts
test('query by key is case/width/space insensitive', ...);   // 'PayDay' / 'ｐａｙｄａｙ' / ' payday ' 均命中
test('query by topic returns all entries with source file', ...);
test('query with neither key nor topic throws query-required', ...);
test('topic over 50 entries throws topic-too-broad', ...);
```

- [x] **Step 2–5**：FAIL → 实现 → PASS → `git commit -am "feat: 共识库文件存储与 key/主题查询"`

---

### Task 7: Core socket server 与 stdio MCP shim

**Files:**
- Create: `src/core/socket-server.ts`、`src/shim/index.ts`、`src/shim/tools.ts`
- Test: `tests/shim/roundtrip.test.ts`、`tests/shim/startup.test.ts`

**Interfaces:**
- Consumes: Task 4 `Protocol`、Task 6 `ConsensusStore`
- Produces:
  - `class CoreServer { constructor(protocol, consensus, socketPath); listen(): Promise<void>; close(): Promise<void> }`——行分隔 JSON-RPC 2.0；请求 `{ id, method: ToolName, params: { node: string; args } }`
  - `TOOL_NAMES = ['delegate','report','send_message','wait_agent','list_agents','interrupt_agent','consensus_query','ask_user','answer_attention','ticket_list','ticket_get','ticket_retry'] as const`
  - shim CLI：`baton mcp-shim --node <name> --socket <path>`；用 `@modelcontextprotocol/sdk` `StdioServerTransport` 注册 `TOOL_NAMES` 中按节点 preset 允许的子集；每个 tool 的 zod 输入 schema 在 `src/shim/tools.ts`
  - shim 启动时 socket 不可连 → `process.exit(2)` 并 stderr 打印 `baton core socket not found: <path>`

- [x] **Step 1: 写失败测试**

```ts
test('shim forwards tool call to core and returns result', ...);   // 起 CoreServer（fake protocol）→ spawn shim → 用 SDK Client 调 list_agents
test('shim exits non-zero when socket missing', ...);              // exit code 2，stderr 含 socket path
test('core rejects tool not allowed by node preset', ...);
```

- [x] **Step 2–5**：FAIL → 实现 → PASS → `git commit -am "feat: core socket 服务与 stdio MCP shim"`

---

### Task 8: Runner 抽象、FakeRunner 与 claude/codex/pi 适配器

**Files:**
- Create: `src/runners/types.ts`、`src/runners/registry.ts`、`src/runners/fake.ts`、`src/runners/claude.ts`、`src/runners/codex.ts`、`src/runners/pi.ts`、`src/runners/mcp-config.ts`
- Test: `tests/runners/fake.test.ts`、`tests/runners/argv.test.ts`（快照）、`tests/runners/lifecycle.test.ts`

**Interfaces:**
- Consumes: Task 4 `Protocol.onTurnEnded`、Task 7 shim 命令行
- Produces:
  - `interface Runner { name: string; capabilities: { continuable: boolean; outputSchema: boolean; mcp: boolean }; spawn(req: SpawnRequest): RunnerHandle }`
  - `SpawnRequest = { cwd; prompt; systemAppend; mcpConfigPath; model?; outputSchema?; sessionId?; disallowExecution: boolean }`
  - `RunnerHandle = { events: AsyncIterable<RunnerEvent>; stop(): Promise<void>; result: Promise<{ stopReason: StopReason; lastText?: string; sessionId?: string; diagnostic?: string }> }`
  - `RunnerEvent = { kind: 'text'|'tool-call'|'tool-result'|'error'; data: unknown }`
  - `class RunnerRegistry { register(r: Runner); get(name): Runner }`
  - `FakeRunner`：构造传 `script: Array<RunnerEvent | { sleep: ms } | { call: ToolName, args }>`，`call` 项通过 socket 真实调 core
  - `writeMcpConfig(dir, node, socketPath, cli: 'claude'|'codex'|'pi'): Promise<string>`——claude/pi 写 JSON `{ mcpServers: { baton: { command: 'baton', args: ['mcp-shim','--node',node,'--socket',socketPath] } } }`；codex 返回 `-c mcp_servers.baton.command=...` 参数串
  - argv 基线：claude `-p --output-format stream-json --mcp-config <f> --append-system-prompt <s> [--json-schema <j>] [--resume <id>] [--disallowedTools Edit Write MultiEdit NotebookEdit Bash]`（`disallowExecution` 时）；codex `exec --json [--output-schema <f>] -c mcp_servers... [resume <id>]`，`disallowExecution` 时 `--sandbox read-only`；pi `-p --mode json --mcp-config <f> --append-system-prompt <s> [--session-id <id>] [--exclude-tools bash,edit,write]`
  - 进程被信号杀死 → `stopReason: 'error'`、`diagnostic: 'signal:<name>'`

- [x] **Step 1: 写失败测试**

```ts
test('FakeRunner replays script and calls core via socket', ...);
test('claude argv snapshot with and without disallowExecution', ...);   // toMatchInlineSnapshot
test('codex argv snapshot', ...); test('pi argv snapshot', ...);
test('mcp config for claude/pi contains shim command with node and socket', ...);
test('killed runner yields error stopReason without retry turn', ...);   // spawn `sleep 60` 伪 CLI 再 SIGKILL
test('runner result sessionId is persisted on node', ...);
```

- [x] **Step 2–5**：FAIL → 实现 → PASS → `git commit -am "feat: Runner 抽象、FakeRunner 与 claude/codex/pi 适配器"`

---

### Task 9: Preset 与身份上下文

**Files:**
- Create: `src/core/preset.ts`、`src/core/identity.ts`、`examples/presets/lead.yaml`、`examples/presets/worker.yaml`
- Modify: `src/core/protocol.ts#Protocol.delegate`（读取 preset 决定 runner / tools / execution）
- Test: `tests/core/preset.test.ts`、`tests/core/identity.test.ts`

**Interfaces:**
- Consumes: Task 6 `ConsensusStore`（仅测试用，断言不泄漏）、Task 8 `SpawnRequest`
- Produces:
  - `interface Preset { name: string; persona: string; tools: ToolName[]; runner: string; model?: string; execution: boolean }`
  - `loadPresets(dir): Promise<Map<string, Preset>>`——`lead.execution !== false` 抛 `PresetError('lead-execution-forbidden')`；缺 `lead` 或 `worker` 抛 `PresetError('builtin-missing')`
  - `identityText(node: Node, preset: Preset): string`——非根固定四行（spec §6）；根固定一行 + `preset.persona`
  - `lead.yaml`：`tools: [delegate, send_message, wait_agent, list_agents, interrupt_agent, consensus_query, ask_user, answer_attention, ticket_list, ticket_get, ticket_retry]`，`execution: false`，`runner: claude`，`model: claude-sonnet-5-5`，`persona` 为 spec §6.1 输出规范全文（≤100 词规则等）
  - `worker.yaml`：`tools: [report, send_message, wait_agent, list_agents, consensus_query, delegate, ticket_list, ticket_get]`，`execution: true`，`runner: claude`

- [x] **Step 1: 写失败测试**

```ts
test('loadPresets rejects lead with execution true', ...);
test('identityText for child mentions parent, name, lead and report/consensus_query only', ...);
test('identityText and spawn systemAppend never contain any consensus value', ...);   // 遍历 examples/consensus 全部 value
test('lead spawn request sets disallowExecution true', ...);
```

- [x] **Step 2–5**：FAIL → 实现 → PASS → `git commit -am "feat: preset 加载、根节点执行工具封禁与身份上下文"`

---

### Task 10: 任务板 tool

**Files:**
- Create: `src/core/ticket-tools.ts`
- Modify: `src/core/protocol.ts#Protocol`（挂 `ticketList/ticketGet/ticketRetry`）
- Test: `tests/core/ticket-tools.test.ts`

**Interfaces:**
- Consumes: Task 3 `BatonState`、Task 8 `RunnerRegistry`
- Produces:
  - `ticketList(caller): Array<{ id; subject; stage: TicketStage; owner: string }>`——只含 caller 创建或承接的
  - `ticketGet(caller, id, opts?: { assignment?: string }): { ticket; assignments: Array<{ id; state; stopReason?; latestReport?: { status; summary(截断) } }>; report?: Report }`
  - `ticketRetry(caller, id, opts?: { runner?; preset? }): Promise<{ assignment }>`——仅创建者；结束当前 Assignment（`stopReason: 'aborted'`）并开新的；非 continuable 子节点收到 `send_message` 时 Protocol 内部调用同一函数（spec §6 轮次模型）

- [x] **Step 1: 写失败测试**

```ts
test('ticketList scoped to creator or owner', ...);
test('ticketGet truncates summary and expands one assignment on request', ...);
test('ticketRetry by non-creator throws not-creator', ...);
test('sendMessage to idle non-continuable child triggers implicit retry', ...);
```

- [x] **Step 2–5**：FAIL → 实现 → PASS → `git commit -am "feat: 任务板 tool 与隐式重试"`

---

### Task 11: TUI

**Files:**
- Create: `src/tui/App.tsx`、`src/tui/Tree.tsx`、`src/tui/Status.tsx`、`src/tui/Log.tsx`、`src/tui/Input.tsx`、`src/tui/projection.ts`
- Test: `tests/tui/projection.test.ts`、`tests/tui/render.test.tsx`（`ink-testing-library`）

**Interfaces:**
- Consumes: Task 2 `EventLog.onAppend`、Task 3 `BatonState`
- Produces:
  - `project(state: BatonState): { tree: TreeRow[]; attention: AttentionRow[]; tickets: Record<TicketStage, TicketRow[]>; log: LogRow[] }`——纯函数
  - `App` props `{ state; log; onUserInput(text): void; pendingAsk?: { question; options? ; resolve(answer) } }`
  - 状态区「待人工」为空时不渲染该块；`pendingAsk` 存在时输入区渲染选项并锁定普通输入

- [x] **Step 1: 写失败测试**

```ts
test('project puts person/* tickets first and omits attention block when empty', ...);
test('render shows tree with state icons and locks input while ask pending', ...);
```

- [x] **Step 2–5**：FAIL → 实现 → PASS → `git commit -am "feat: Ink TUI 三区与事件投影"`

---

### Task 12: `baton` 入口、`ask_user` 接线与 live-check

**Files:**
- Create: `src/cli.ts`（`baton` / `baton mcp-shim` 子命令）、`src/core/ask-user.ts`、`scripts/live-check.sh`、`docs/02-技术方案.md`
- Modify: `package.json#bin`、`README.md#当前状态`、`README.md#目录约定`
- Test: `tests/e2e/fake-roundtrip.test.ts`

**Interfaces:**
- Consumes: 全部前序
- Produces:
  - `class AskUser { ask(question, options?, attentionId?): Promise<string>; resolve(answer) }`——只有 `lead` 可调（Protocol 校验 `root-only`）；在 TUI 作答前阻塞
  - `baton [--cwd] [--state-dir] [--config-dir] [--max-depth N] [--root-runner claude|codex|pi]`：启动 core、载入 preset / 共识、spawn `lead`，进入 TUI
  - `scripts/live-check.sh <runner>`：`BATON_LIVE=1` 才运行；依次做成功标准 1–4 的人工步骤并打印检查清单；非 live 直接退出 0 并提示
  - `docs/02-技术方案.md`：从 spec 定稿同步（去掉 super-plan 流程标注，保留 §0–§11 与 §15 本地约束）

- [x] **Step 1: 写失败测试**

```ts
test('e2e with FakeRunner: user → lead delegate → worker report ready → lead ask_user → answer', ...);
// FakeRunner 脚本：lead 调 delegate；worker 调 consensus_query('payday') 再 report ready；lead 调 ask_user；测试 resolve 答案；断言事件序列 kinds
test('non-root ask_user throws root-only', ...);
test('three-level attention bubbles to root ask_user and answer reaches grandchild', ...);
```

- [x] **Step 2–5**：FAIL → 实现 → PASS → `git commit -am "feat: baton 入口、ask_user 接线、live-check 与技术方案文档"`

---

## 执行参数

- 审查模型: 宿主默认
- SQL: 不需要
- 基线失败: 停下
- 真实库测试: 整套时跑
