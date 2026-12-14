# Baton v1.0 技术方案设计

> 版本：v0.1　日期：2026-11-10　对应立项书：`docs/01-立项书.md`（v0.1）　状态：待 builder check 与用户审批
>
> 本文是 `/super-plan` Phase 2 的设计产物，供 writing-plans 直接拆任务。决策按 Super-X 约定标注归属：**[用户已定]**、**[代理决定]**（用户授权代理决定的细节）、**[尚待确认]**。

## 0. 本文回答立项书的什么

立项书 §8 列了五个待决事项，§10 列了一个待核对项。本文全部给出结论：

| 立项书待决 | 本文结论 | 归属 |
|---|---|---|
| 实现语言 / TUI 栈 | TypeScript + Ink | [用户已定] |
| 共识库形态 | 目录化 Markdown/YAML，按 key / 主题查询，经本地 MCP server 暴露 | [用户已定] |
| 执行体通信协议 | 各 CLI 自带的 headless JSON 事件流，参数矩阵复用 super-review `cli-matrix.md` | [用户已定] |
| 节点状态机 | 节点六态 + Report 六态 + Assignment 终止原因五值，见 §5 | [用户已定]（文章修订后确认） |
| TUI 布局 | 树 + 状态 + 日志三区，待人工项置顶 | [代理决定] |
| §10「DeepSeek super agent 机制未核实」 | 已核实：DeepSeek Harness（`dsh`，MIT）的 subagent/team 工具层 + 知乎文章《Super-agent 设计探索》+ 原型 `dsh-superagent-prototype`（MIT）。Baton 对齐其契约、不依赖其运行时 | [用户已定] |

同时修订立项书两处（不改原文，写入本文供评审时一并决定）：

- §6.1-3「打通 Orca worker 适配器」→ 改为「通用 Runner 适配器，任意本地 CLI 均可作为执行体；Orca 只参考其交接语义，不作为依赖」。[用户已定]
- §2「本机已有 Orca…」→ 补充 super-x 与 dsh 两个参照系及各自取舍（见 §2）。[代理决定]

## 1. 意图与为什么

**要做什么**：一个运行在终端里的 agent 调度层。用户只与根节点对话；根节点把任务分派给职能节点执行；职能节点向直接上级汇报；所有节点通过 tool 按需查询组织共识，共识从不进入任何节点的初始上下文。

**为什么现在做**：本机已有 super-x（流程工具链）、Orca（worker 管理 GUI）、pi / claude / codex / cursor 四种 CLI agent。它们各自解决一段，但「谁来做、何时做、做完向谁汇报、共识从哪查」没有统一层。Super-agent 文章与 dsh 原型验证了「常驻 Router 只路由不执行 + 隔离 Worker」这条路，Baton 把它落到本机终端、不绑定任何一家 harness。

**成功是什么样**（立项书 §9 M2–M4 的可验证表述）：
1. 启动 `baton`，用户对根节点说一句话，根节点用 `delegate` 派给一个职能节点，职能节点以结构化 Report 回到根，根转述给用户——端到端跑通。
2. 新建任何节点，其 system prompt 中不含任何共识事实；节点通过 `consensus_query` 能答出示例共识（如「发薪日」）。
3. 三层树（根 → 职能 → 职能）跑通；最底层的「待人工决定」沿链上抛，最终以根节点一次结构化询问呈现给用户。
4. 同一个任务用 claude、codex、pi 三种 Runner 各跑一遍，**根节点与职能节点都可换**，调度层代码零改动。[用户已定]

## 2. 参照系与取舍

| 参照 | 拿什么 | 不拿什么 | 理由 |
|---|---|---|---|
| **dsh**（`deepseek-ai/deepseek-harness`） | subagent 契约字段：名称路径 `lead/a/b`、`maxDepth`、`outputSchema`、`SubagentResult.stopReason`、「完成通知与 agent 自己的话分 kind」、身份上下文极小化、preset 即角色 | 运行时本身（它是完整 harness，自带 agent loop、模型适配）、Cordis 插件体系、Web/Electron UI | Baton 不实现 agent 本体；dsh 处于开发者预览，README 明示破坏性变更 |
| **Super-agent 文章 + `dsh-superagent-prototype`** | 双层架构（Router 不配执行工具）、异步 start/Started、Report 六态、Ticket / Assignment 分离、「待人工决定」是 Report 的结构化字段而非自由文本、Inline & Spill（摘要 + ID，按需展开）、「只在需要人决策或可用结果时说话」 | 事件驱动 Trigger / Source、两级过滤、投机执行、存算分离、Watchdog、IM / GitHub 信道 | 这些面向持续在线的外部事件流，是立项书 §4.2 非目标 |
| **super-x**（本机 `~/.agents/skills/super-*`） | 决策归属三分类、阻塞交互契约（超时 / 空答不算选择）、evidence JSONL 字段与「每次调用立即写一行」、CLI headless 参数矩阵与六个实测陷阱（`cli-matrix.md`）、结构化输出 schema + 解析失败即判失败、按 workspace 分片的状态文件、阶段汇总表格式 | 铁律 / 规则整段注入 prompt（这正是共识 tool 要替代的）、任务账本（绑测试命令，留后续）、Recursion Guard（Baton 要多级树） | super-x 本轮不动；Baton 落地后再依托 Baton 删减 super-x [用户已定] |
| **Orca**（`com.stablyai.orca`，闭源 Electron） | `ask / reply / worker_done / escalation(stopReason)` 的交接语义作为对照 | 任何依赖 | 用户要求不依赖、不强制安装 [用户已定] |

## 3. 目标 / 非目标 / 反目标

**目标（首版）**
1. `baton` 终端程序：TUI 三区（树 / 状态 / 日志），承接用户输入。
2. 协作协议：`delegate`、`report`、`send_message`、`wait_agent`、`list_agents`、`interrupt_agent`、`consensus_query`、`ask_user`、`answer_attention` 九个 tool，经本地 MCP shim 暴露。
3. 通用 Runner 适配器：声明能力位（`continuable`、`outputSchema`、`mcp`），首版实测 claude、codex、pi；cursor-agent 延后（§7）。[用户已定]
4. 共识库：目录化文件 + key / 主题查询。
5. 任务板：Ticket / Assignment 两级，三个 tool。
6. 事件日志 JSONL：唯一真相，TUI 从日志投影。

**非目标（首版）**
- 不实现 agent 本体，不做模型调用，不做自己的 tool-use loop。
- 不做 Web UI、服务端、多用户。
- 不做共识写回与版本化。
- 不做事件驱动（Trigger / Source / 订阅扇出）、投机执行、Watchdog。
- 不做节点间跨分支直接通信（只沿汇报链）。
- 不做 Ticket 间依赖（`blockedBy` DAG）。
- 不做节点持久化恢复（崩溃后从日志回放树状态是后续项）。
- 不接 Orca worker、不接 `intent_recognition_routing`。[用户已定]

**反目标（做了也算失败）**
- 任何节点的 system prompt 里出现共识事实。
- 根节点拥有 Bash / Edit 等执行工具。
- 为某一种 CLI 写专属调度逻辑。
- 用户同时面对两个节点的输出。
- 首版代码量超出「一个人两周能读完」。

## 4. 约束（立项书 §7，全部接受为硬约束）[用户已定]

1. 用户只面对根节点；下级要问用户必须沿链上抛。
2. 共识不进 context，只经 tool。
3. 调度层与执行体解耦，换 CLI 只加适配器。
4. 保持小，不预留抽象。
5. 本地优先，不依赖远程服务。

新增硬约束（来自文章修订）[用户已定]：
6. **根节点无执行工具**：根 preset 只含协作 tool 与 `ask_user`；分派是工具集决定的，不是提示词偏好。
7. **Report 状态结构化**：节点是否在等人，只看 Report 的 `status` 与 `attention` 字段，不从自由文本推断。

## 5. 核心模型

### 5.1 概念

| 概念 | 定义 | 规则 | 对齐来源 |
|---|---|---|---|
| **Node（节点）** | 一个运行中的 agent 实例 | 属性：`name`（斜杠路径，根为 `lead`）、`preset`、`runner`、`parent`、`children[]`、`state`、`depth`。有 `children` 即为管控者 | dsh 名称规则 |
| **Preset（角色）** | 节点的 persona + 允许的 tool 集 + 默认 Runner 与模型 | 配置文件定义；根 preset 不含执行工具 | dsh `agentPreset`、文章 Router / Worker preset |
| **Runner（执行体）** | 跑一个节点的 CLI 子进程适配器 | 声明能力位；不承载调度逻辑 | dsh `SubagentProvider.capabilities` |
| **Ticket（工单）** | 一个被授权的工作单元 | 只由管控者的 `delegate` 创建；持有 `mandate`（任务描述、范围）、`channels`（汇报给谁）、`assignments[]`；状态 `open → ended`；定义自己的状态，不跟随 Assignment | 原型 001-domain |
| **Assignment（派工）** | Ticket 与一个 Node 实例的一次绑定 | 一个 Ticket 随时间可有多个；`pending → running → ended`；终止原因 `stopReason` | 原型 001-domain |
| **Report（汇报）** | Assignment 向其 Ticket 的结构化回报 | 见 §5.3；只能发给直接上级 | 原型 Report 六态 + super-x 决策归属 |
| **Attention（待人工决定）** | Report 内的结构化问题 | 只有根能把它变成对用户的询问；中间节点可以自己回答或原样上抛 | 原型 Attention |
| **Consensus（共识）** | 组织级事实条目 | 只读；按 key / 主题查询；不支持全量导出 | 立项书 §5 |
| **Event（事件）** | 仅追加日志的一行 | 「模型可见即已记录」；所有状态从事件派生 | dsh 会话日志、super-x evidence JSONL |

### 5.2 节点状态机

```
idle ──delegate/消息到达──► running
running ──Report(waiting)──► idle
running ──Report(ready|blocked|failed|dropped)──► done | failed
running ──Report(attention)──► waiting-user（根）/ waiting-upstream（非根）
waiting-upstream ──上级回答──► running
waiting-user ──用户回答──► running
任意 ──interrupt / 进程异常──► failed
```

六态：`idle / running / waiting-upstream / waiting-user / done / failed`。[用户已定]

### 5.3 Report 结构

```ts
interface Report {
  ticket: string;                 // Ticket id
  assignment: string;             // Assignment id
  status: 'progress' | 'waiting' | 'ready' | 'blocked' | 'failed' | 'dropped';
  summary: string;                // ≤ 600 字符；超出部分 spill，带续读指针
  artifacts?: string[];           // 产物路径
  decisions?: Array<{             // super-x 决策归属三分类
    kind: 'user-decided' | 'agent-decided' | 'pending';
    text: string;
  }>;
  attention?: {                   // 原型：待人工决定是结构化字段
    question: string;             // 一次只问一个
    options?: string[];
  };
  structured?: unknown;           // 若 delegate 带 outputSchema，这里放校验通过的值
}
```

`status` 语义（原型 003-execution）：`progress` 中间进展；`waiting` 本轮做完、无待决问题、等下一条输入；`ready` 等人验收；`blocked` 等人决策（必带 `attention`）；`failed` 失败；`dropped` 无需处理。

### 5.4 Assignment 终止原因

`stopReason: 'completed' | 'aborted' | 'error' | 'max-tokens' | 'refusal'`（dsh `SubagentStopReasonMap`）。这是**进程级**原因，与 Report `status`（**任务级**）分层：一个 `completed` 的 Assignment 可能带 `blocked` 的 Report。

### 5.5 Ticket 阶段（TUI 展示用，从 Report 派生，自上而下首个命中）

| 阶段 | 条件 | TUI 标签 |
|---|---|---|
| person / answer | 最新 Report 带 `attention` 且未答 | 待回答 |
| person / review | 最新 Report `ready` | 待验收 |
| person / blocked, failed | 最新 Report `blocked` 或 `failed` 且其后无人工输入 | 受阻 · 失败 |
| working / queued | 无 Assignment 或 Assignment `pending` | 排队 |
| idle | 最新 Report `waiting` 或 Assignment 已结束 | 等待输入 |
| working | 其它 | 执行中 |

## 6. 协作协议：Baton MCP server

**进程拓扑** [代理决定]：Baton core（TUI 所在进程）持有收件箱、节点状态、任务板与事件日志，并监听一个 unix socket（`~/.local/state/baton/by-workspace/<sha>/core.sock`）。每个 Runner 子进程通过各自 CLI 的 MCP 配置 spawn 一个 **stdio shim**（`baton mcp-shim --node <name>`），shim 只做两件事：把 MCP tool 调用原样转发到 core socket、把结果写回 stdio。节点身份由 shim 启动参数决定，agent 无法伪造。`wait_agent` / `ask_user` 的长阻塞由 core 承载，shim 只是挂起等待。选 stdio 而非 loopback HTTP 的理由：三种首版 CLI 的 MCP 配置都原生支持 stdio command，不需要令牌区分身份。

**轮次模型** [代理决定]：Runner 进程**每轮重新 spawn**，不长驻。一轮 = 一次 CLI 非交互调用；轮次结束进程退出，节点进入 `idle`（可恢复）或终态。有新输入时，可续话 Runner 带会话参数（claude `--resume <id>`、codex `exec resume <id>`、pi `--session-id`）重新 spawn 并把收件箱内容作为输入；`wait_agent` 因此只在**当前轮次内**有效，轮次结束后未到的消息在下一轮开头领取。对 `continuable=false` 的 Runner，父节点向其 `idle` 子节点 `send_message` 时，Baton 自动结束当前 Assignment 并开新 Assignment（等价隐式 `ticket_retry`），新轮次的 prompt 为「原任务 + 历史 Report 摘要 + 新消息」。

所有节点间协作都是 tool 调用，Baton 不解析 agent 的自由文本。

| tool | 谁可调 | 参数 | 返回 | 语义 |
|---|---|---|---|---|
| `delegate` | 管控者（含根） | `prompt`, `name?`, `preset?`, `runner?`, `output_schema?`, `cwd?` | `{ ticket, assignment, name }` | **不阻塞**；创建 Ticket + 首个 Assignment，spawn 子节点，立即返回 `started subagent <name>`。深度达 `maxDepth` 时 tool 仍可见但返回错误 |
| `report` | 任何非根节点 | §5.3 `Report` 去掉 `ticket/assignment`（由会话推断） | `{ accepted: true, attentionId? }` | 写入日志；投递给**直接上级**的收件箱；`attention` 存在时分配 `attentionId`，上级节点进入 `waiting-upstream`，根节点进入 `waiting-user` |
| `send_message` | 任何节点 | `agent`（名称路径或 `lead`）, `message` | `{ messageId }` | 只允许父 → 子、子 → 父；跨分支拒绝 [用户已定]。投入目标收件箱，在其轮次边界领取 |
| `wait_agent` | 任何节点 | `timeout_ms`（10 s–1 h） | `{ timedOut }` | 阻塞到自己收件箱有新输入；不消费、不返回正文 |
| `list_agents` | 任何节点 | — | `Array<{ name, status, description? }>` | 稳定前序列出根与可达后代；`status ∈ running / inactive`，不表示任务成败 |
| `interrupt_agent` | 祖先 | `agent` | `{ accepted }` | 停止后代当前轮次；一次性 Runner 永久停止 |
| `consensus_query` | 任何节点 | `key?`, `topic?` | `Array<{ key, value, source }>` | 二者至少一个；无 `key` 且无 `topic` 拒绝（§10「不支持全部给我」） |
| `ask_user` | **只有根** | `question`, `options?`, `attentionId?` | `{ answer }` | 阻塞直到用户在 TUI 作答；非根调用返回错误并提示用 `report.attention`。带 `attentionId` 时视为代下级转问 |
| `answer_attention` | 管控者 | `attentionId`, `answer` | `{ delivered }` | 回答下级的待决问题；Baton 按 `attentionId` 把答案投递回**发起节点**（沿链自动下传，中间节点不参与），发 `attention/answered`，发起节点回到 `running`。中间节点也可用它自己回答而不上抛 |

**attention 路由** [代理决定]：由 Baton 按 `attentionId` 自动路由，不靠 agent 逐级 `send_message`。TUI「待回答」在 `attention/answered` 落日志时清除。

**子节点轮次结束却未调 `report`** [代理决定]：Baton 回注一条系统消息「你的轮次已结束但未提交 report，请用 report({...}) 汇报当前状态」并再跑一轮（仅一次）；仍无 report 则由 Baton 合成 `status: failed`、`summary` 为最后一段 assistant 文本、`diagnostic: 'no-report'` 的 Report。`assignment/ended` 事件总在最终 `report` 事件之后落日志。

任务板三个 tool（Team 进首版 [用户已定]）：

| tool | 谁可调 | 语义 |
|---|---|---|
| `ticket_list` | 任何节点 | 列出自己创建的与自己承接的 Ticket（`id, subject, stage, owner`） |
| `ticket_get` | 同上 | 单个 Ticket 的 Assignments 与最近 Report（摘要 + ID，续读走 `ticket_get` 带 `assignment`） |
| `ticket_retry` | 创建者 | 结束当前 Assignment，新开一个（可换 `runner` / `preset`），同一 Ticket 继续 |

**身份上下文**（唯一注入 prompt 的东西，经 Runner 的 `--append-system-prompt` 或等价）：

```
You are a subagent delegated by agent "<parent>". Your name is "<name>".
The root agent of your collaboration tree is "lead".
Report with report({...}); ask the person only through report.attention.
Query shared facts with consensus_query({key|topic}).
```

根节点另有一段：`You are the root agent "lead". You have no execution tools; delegate work and talk to the person.` 以及 `lead` preset 里的输出规范（§6.1）。

### 6.1 Preset 与根节点输出规范 [代理决定]

- 位置：`~/.config/baton/presets/<name>.yaml`，用户可用 `--presets-dir` 覆盖。内置两个随仓库附带：`lead`、`worker`。`delegate` 不传 `preset` 时默认 `worker`。
- 字段：`persona`（追加到 system prompt 的角色文本）、`tools`（允许的 Baton tool 名单）、`runner`（默认 Runner）、`model`（默认模型，claude 需全名）、`execution`（`true` 允许 CLI 自带执行工具，`false` 封死）。
- 落到各 CLI 的方式：claude `--allowedTools` / `--disallowedTools`；codex `-c` 覆盖 sandbox 与 approval；pi `--tools` / `--exclude-tools`。`lead.execution` 固定 `false`，配置文件写 `true` 也拒绝加载（约束 6）。
- `lead` 的输出规范（写进 `lead.persona`，直接复用原型 000-philosophy）：只在需要用户决策或有可用结果时对用户说话；确认请求一次、说明将做什么，然后沉默；结果就绪、需要决定、无法完成时再说；一次只问一个结构化问题（经 `ask_user`）；下级 `attention` 到达时原样转问，不自行猜测；汇报 `ready` 时转述 `summary` 与 `artifacts`，不复述过程；单次对用户输出不超过 100 词。

**Inline & Spill**：所有返回体的文本字段上限 600 字符，超出截断并附 `{ chars, more: '<tool 调用提示>' }`。

## 7. Runner 适配器

```ts
interface Runner {
  name: 'claude' | 'codex' | 'cursor' | 'pi' | string;
  capabilities: {
    continuable: boolean;   // 能否接收后续消息（根必须 true）
    outputSchema: boolean;  // 能否原生约束结构化输出
    mcp: boolean;           // 能否注入 MCP server（首版四种均 true）
  };
  spawn(req: { cwd, prompt, systemAppend, mcpConfig, model?, outputSchema? }): RunnerHandle;
}
interface RunnerHandle {
  events: AsyncIterable<RunnerEvent>;   // 归一化后的事件流
  send(message): Promise<void>;         // continuable 才有
  stop(): Promise<void>;
  result: Promise<{ stopReason, raw }>;
}
```

首版三种的参数基线（来自本机 `--help` 实测与 `cli-matrix.md`；计划阶段按 Task 逐个复核）：

| Runner | 非交互 | 事件流 | 结构化输出 | 续话 | MCP 注入 |
|---|---|---|---|---|---|
| claude | `-p` | `--output-format stream-json` | `--json-schema` | `--resume <id>` / `--session-id` | `--mcp-config` |
| codex | `exec` | `--json` | `--output-schema <file>` | `exec resume <id>`（本机 `--help` 存在，M2 前实测） | `-c mcp_servers.*` 覆盖 |
| pi | `-p` | `--mode json` / `rpc` | 无（Baton 侧校验） | `--session-id` | `--mcp-config` |
| cursor-agent | — | — | — | — | **延后**：本机无 `--mcp-config`，MCP 只能写 `.cursor/mcp.json`，会污染被调度仓库 [用户已定] |

**根节点可换 Runner** [用户已定]：根要求 `continuable: true`；三种首版 Runner 的续话参数实测列为 M2 第一个 Task，实测不通过的 Runner 降为「职能节点可用、根不可用」并在能力位标注。默认根 Runner 与模型写在 `lead` preset（§6.1），仓库附带的默认值为 claude + 全名模型，用户可改。

**陷阱清单**（照搬 `cli-matrix.md`，必须写进适配器注释与测试）：claude plan 模式不是只读沙箱，写工具用 `--disallowedTools` 封死；claude 模型必须全名；codex 在 worktree 内非交互会因准入询问死锁，需 `--skip-git-repo-check` 或显式信任；codex `exec review` 不接受 `--sandbox`；脚本须兼容 bash 3.2；失败 / 超时 / 解析失败一律显式记 `status`，不当作「无问题」。

**只读与指纹**：职能节点默认可写（它是干活的）；根节点 Runner 一律以只读参数启动并 `--disallowedTools` 封写工具（约束 6 的技术落实）。

## 8. 共识库

- 位置：`~/.config/baton/consensus/`（[代理决定]，XDG 风格，用户可用 `--consensus-dir` 覆盖）。
- 格式：每个文件一个主题，YAML frontmatter（`topic`, `updated`）+ 若干条目：

```yaml
---
topic: hr
---
- key: payday
  value: 每月 10 日
- key: work-hours
  value: 10:00–19:00
```

- 查询：`key` 精确匹配（大小写、全半角不敏感）；`topic` 返回该主题全部条目（单主题上限 50 条，超出要求细化）；两者皆无 → 拒绝。
- 示例数据随仓库附一份 `examples/consensus/`。
- 不做写回、不做版本、不做全文检索。[用户已定]

## 9. TUI

三区布局 [代理决定]：

```
┌─ 树 ──────────────┬─ 状态 ──────────────────────┐
│ lead [running]    │ 待人工（置顶，空则不占行）    │
│ ├ reviewer [idle] │  • reviewer/checker 待回答… │
│ │ └ checker [⏸]  │ Ticket 列表（按阶段分组）     │
│ └ builder [run]   │                             │
├───────────────────┴─────────────────────────────┤
│ 日志（事件流，最新在下；可按节点过滤）             │
├─────────────────────────────────────────────────┤
│ > 用户输入（只对 lead）                           │
└─────────────────────────────────────────────────┘
```

- 树区：名称路径 + 六态图标。
- 状态区：先列「待人工」（`person/*` 阶段），健康状态不占空间（原型 000-philosophy）。
- 日志区：从事件 JSONL 投影，每行 `时间 节点 事件类型 摘要`。
- 输入区：只有 `lead` 能收用户输入；`ask_user` 到来时在此处渲染选项，用户选完才解锁。
- 不做鼠标、不做主题、不做多窗口。

## 10. 事件日志

- 路径：`~/.local/state/baton/by-workspace/<sha256(cwd)>/events.jsonl`（super-x 分片方式 [代理决定]）。
- 行格式：`{ ts, seq, node, kind, payload }`，`kind ∈ node/created, node/state, ticket/created, ticket/ended, assignment/started, assignment/ended, report, message, attention/asked, attention/answered, consensus/queried, runner/event`。
- 规则：每次状态变化立即追加一行；TUI 与任务板只从日志派生；进程退出不删日志。
- 首版不做回放恢复，但格式按可回放设计（有 `seq`，payload 自包含）。

## 11. 方案铺陈（已选项与被否项）

| 问题 | 候选 | 选择 | 否决理由 |
|---|---|---|---|
| 定位 | 薄壳（走 Orca）/ 独立运行时 / super-x 底座 / dsh 插件 | **独立运行时，对齐 dsh 契约** | Orca 闭源且用户要求不依赖；super-x 底座要先解决铁律注入 vs 共识 tool 冲突；dsh 插件违背「不实现 agent 本体」且绑定预览期产品 |
| 语言 | TS + Ink / Go + Bubble Tea / Python + Textual / Rust + Ratatui | **TS + Ink** | 负载是 I/O 等待型，Rust 优势（启动、内存、单二进制）在此场景用户感知为零；TS 与 dsh / pi / claude 同生态，契约类型可直接对齐 |
| 共识形态 | 文件 + key / SQLite + FTS / 知识 agent / 路由服务召回 | **文件 + key** | 零依赖、可 diff、天然满足「不支持全部给我」；路由服务是分类决策不是事实查询，且引入 Redis + Python |
| 共识投递 | 本地 MCP / 每 CLI 写插件 / 文件放 workspace | **本地 MCP** | 四种 CLI 都原生支持；文件放 workspace 会被整读进 context |
| Runner 协议 | headless JSON / ACP / 自定义行协议 | **headless JSON** | 本机已实测，陷阱已踩；ACP 在 cursor / codex 未实测 |
| 分派决策 | 根 agent 自判 / `intent_recognition_routing` 前置 | **根自判** | 用户判断 agent 间协议交互足够，不需要路由 |
| 任务板 | 不进首版 / 进首版 | **进首版**（Ticket / Assignment，无依赖） | 用户决定；按原型两级建模而非 dsh `blockedBy` DAG |
| 子节点问人 | 子调 `ask_user` 再上抛 / `report.attention` 结构化字段 | **`report.attention`** | 原型明确：Worker 没有问人工具；结构化字段避免从文本推断 |

## 12. 留给 builder 的

- 包结构与模块切分（建议 `core/`（模型、状态机、日志、socket server）、`shim/`（stdio MCP shim）、`runners/`、`consensus/`、`tui/`，不强制）。
- Ink 组件拆分与键位。
- 三种 Runner 事件流的归一化映射表（计划阶段逐个实测后填）。
- `maxDepth` 默认值、根节点轮次结束后的展示状态、事件日志 cwd 口径、包管理器。
- 测试框架选 vitest（[代理决定]，与 dsh 原型一致）。

## 12.1 测试口径 [用户已定]

- 协议、状态机、任务板、共识查询、attention 路由、未 report 兜底：用**脚本化 FakeRunner**（按预设事件序列产出 `RunnerEvent` 并响应 `send`）做 TDD，不调真实 CLI、不耗 token。
- 真实 claude / codex / pi：只走 `BATON_LIVE=1` 开关下的人工验收脚本（`scripts/live-check.sh`），对应成功标准 1–4；不进默认测试集。
- Runner 适配器的参数拼装（argv、环境变量、MCP 配置文件内容）用快照测试覆盖，不启动进程。

## 13. 尚待确认

无。builder check 提出的 8 个问题已全部关闭：3 个由用户拍板（根可换 Runner、FakeRunner 口径、cursor-agent 延后），5 个由代理决定并在 §6、§6.1、§7 标注 [代理决定]，用户可在审批时推翻。

## 15. 代码现状证据与本地约束（super-plan 2.A/2.B 加厚，2026-11-10）

**代码现状**（Serena markdown LS + graphify 23 节点图，均在 worktree `/Users/ma/cache/AI/Baton/.worktrees/v1.0`）：
- 仓库 tracked 文件 4 个：`.editorconfig`、`.gitignore`、`README.md`、`docs/01-立项书.md`。**无任何源码、无 `package.json`、无 `tsconfig.json`**。立项书 11 个章节已由 Serena 索引为 Namespace 符号；graphify 图只有文档节点与 `README.md → 01-立项书.md` 引用边。
- 本机 CLI 旗标（`--help` 实测）：claude 有 `--resume`、`--session-id`、`--mcp-config`、`--allowedTools`/`--disallowedTools`、`--json-schema`、`--append-system-prompt`；codex 有 `exec resume [SESSION_ID]`、`--output-schema`、`-c key=value`；pi 有 `--mcp-config`、`--session-id`、`--tools`/`--exclude-tools`、`--mode json|rpc`、`--append-system-prompt`。§7 表中 codex / pi 续话旗标已存在，但端到端续话行为仍需 M2 实测。
- 可复用的 super-x 资产（只读引用、不复制进仓库）：`~/.agents/skills/super-review/references/cli-matrix.md`（陷阱清单）、`~/.agents/skills/super-review/assets/finding.schema.json`（结构化输出 schema 范式）、`~/.agents/skills/super-x-shared/scripts/evidence-append.py`（JSONL 追加字段校验范式）。

**本地约束**：
- `.editorconfig`：2 空格缩进、LF、UTF-8、末尾换行；Markdown 不裁尾空格。新建 TS 文件遵守。
- `.gitignore` 已覆盖 `node_modules/`、`dist/`、`build/`，注释写明「语言栈定稿后按需收窄」——计划里的首个 Task 应收窄为 TS 口径并移除 Python 条目（`__pycache__/`、`*.pyc`、`.venv/`）。
- 语言栈 TS + Ink：Node 版本以本机 `node --version` 为准写入 `engines`；包管理器留给 builder（§12）。
- Git：所有实现只在 `feature/v1.0` worktree；不 push、不向 `main` merge；提交信息中文。
- 枚举与常量：Report 六态、节点六态、`stopReason` 五值、事件 `kind` 一律定义为 TS 联合类型 / `as const` 枚举，禁止散落字符串字面量（全局规则「避免魔法值」）。
- 共识库、preset、事件日志、socket 的路径默认值集中在一个 `paths.ts`，均可被 CLI 旗标覆盖。

**交付边界**：
- 首版产物目录：`src/`、`tests/`、`examples/consensus/`、`examples/presets/`、`scripts/live-check.sh`、`docs/02-技术方案.md`（由本 spec 定稿后同步，不另写第二份设计）。
- 不写 cursor-agent 适配器、不写 Orca 适配器、不写路由服务对接、不写共识写回。
- `docs/01-立项书.md` 本轮不改；§0 列出的两处修订意见随技术方案一起进评审。

**验证口径**（每条验收都能映射到测试或命令）：
- 成功标准 1–4 → `BATON_LIVE=1 scripts/live-check.sh <runner>` 人工脚本；其协议层等价行为 → FakeRunner 下的 vitest 用例。
- 约束 2「共识不进 context」→ 快照测试断言 spawn argv 与 system-append 文本中不含任何 `examples/consensus/` 条目的 value。
- 约束 6「根无执行工具」→ 快照测试断言 `lead` preset 生成的 argv 含写工具 deny 旗标；`lead.execution=true` 的配置加载抛错。
- 约束 7「等人只看结构化字段」→ 状态机测试：自由文本含「请问」但无 `attention` 字段时节点不进入 `waiting-*`。
- Inline & Spill → 单元测试：>600 字符 `summary` 被截断并带 `chars` 与 `more`。
- 事件日志 → 每个状态变迁的测试同时断言对应 `kind` 行已追加且 `seq` 单调。

## 16. 验收口径（映射到立项书 §9）

| 里程碑 | 验收 | 对应本文 |
|---|---|---|
| M1 技术方案 | 本文获批 | — |
| M2 骨架 | 成功标准 1；三种 Runner 续话参数实测结论 | §6 `delegate` / `report`、§6.1 preset、§7 Runner 能力位、§9 TUI、§12.1 FakeRunner |
| M3 共识库 | 成功标准 2 | §8、§6 `consensus_query`、§6 身份上下文 |
| M4 多级 | 成功标准 3、4 | §6 `maxDepth`、`report.attention` 上抛、§7 三种 Runner |
| M5 收口 | 文档、示例、已知问题 | `docs/02-技术方案.md`（本文定稿后同步）、`examples/consensus/` |
