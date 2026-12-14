### Strengths

- 已落实 core Unix socket／stdio shim／Runner 分层；preset 工具子集在 core 再校验，Report 的 ticket、assignment 由会话绑定，不能从 MCP 输入覆盖。
- `report` 串行提交，重复普通汇报可更新最新值，第二个未答 attention 被拒绝；名称保留、深度、跨分支消息、祖先中断权限有明确检查。
- 事件追加从当前文件最后合法 seq 继续，损坏尾行前补换行，不覆盖旧日志；共识 key 归一化、无条件查询拒绝、主题上限已落实。
- Codex 仅作职能节点、根收到输入才启动、真实续话留待人工验收，均对应账本明确 Ruling，未将参数快照冒充真实 CLI 验收。

### Issues

#### Critical

无已核实 Critical。以下为必须修复的功能／规格缺口，不按安全事故或数据丢失夸大等级。

#### Important

1. **当前轮次无法读取新消息正文，轮次结束也不自动接续待处理输入**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:61,67-83,88-105,135-139`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:26-34`。
   - 输入状态 → 错误行为：父节点在当前轮调用 `wait_agent`，子节点随后 `send_message` 或提交 attention；等待只返回 `{timedOut:false}`，正文仍在 Inbox。唯一 `claim` 位于下一次 `RunnerRegistry.start` 开头，MCP 没有领取正文的工具。当前轮继续等待会立即再次返回 false，却无法得知消息内容；父节点结束轮次后也不会因已排队消息自动启动下一轮。
   - 影响：普通消息无法在活跃轮次使用；三层待答上抛和根自动转述不能靠现有等待契约可靠完成。已知 Ticket 可通过 `ticket_get` 查报告，但这不解决普通消息与 attention-answer 正文，也不解决 idle 上级被唤醒。
   - 修复：保留 `wait_agent` 不消费的约定，补齐明确的轮次交接／收件箱读取机制，并在轮次边界调度待处理输入；中间节点回答后不能只改成 running 而没有实际轮次。
   - 依据：spec §1 成功标准 1、3，§6 轮次模型、send_message、wait_agent；Task 4、8、12。语义证据：hook 第 10、12、16、18、30、31、45 行。

2. **`output_schema` 没有校验 `report.structured`**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/report-schema.ts:12,16-19`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:49-57`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:29`。
   - 输入状态 → 错误行为：委派声明 `{type:'object',required:['ok'],properties:{ok:{type:'boolean'}}}`，Pi／Codex 子节点提交 `ready` 且 `structured:{ok:'不是布尔值'}`，或完全省略 structured；schema 将它作为 unknown 接受，协议直接持久化并投递给上级。
   - 影响：承诺“校验通过的值”实际未校验；Claude 的最终输出约束也不等于 MCP report 参数校验。
   - 修复：按当前 Assignment 对应 Ticket 的 mandate schema 验证结构化结果，再接受、记录和投递；增加三种 Runner 共用的协议级非法值用例。
   - 依据：spec §5.3、§7；Task 8 Ruling（账本第 66 行）明确 Codex 由 Baton 校验。语义证据：hook 第 9、18、26、28、30、34 行。

3. **Inline & Spill 提示无法读回原文，且其他返回文本未限长**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/report-schema.ts:17-19`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/ticket-tools.ts:13,20-22`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/consensus/store.ts:38`。
   - 输入状态 → 错误行为：提交 601 字符 summary 后，保存进日志和 Assignment 的已是 600 字符版本；按 more 提示调用 `ticket_get` 并指定 assignment，返回的仍是同一个截断 Report，第 601 字符永远取不回。601 字符共识 value／decision.text／attention.question 则会完整返回，没有 chars／more。
   - 影响：续读是无效承诺，长报告的验收信息丢失；“所有返回体文本字段 ≤600”未实现。现有测试只验证展开后仍为 600 字符，不能证明 spill。
   - 修复：保存原文，以稳定 ID 续读；普通查询返回摘要及可执行续读指针，对其他返回文本同样落实限长策略。
   - 依据：spec §5.3、§6 Inline & Spill；Global Constraints 第 23 行、Task 2、5、10。语义证据：hook 第 26、27、32、58 行；review package 第 4638-4643 行。

4. **委派 `cwd` 被接受但执行时静默忽略**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:41-44`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:29`。
   - 输入状态 → 错误行为：运行时 cwd 为项目 A，根合法调用 `delegate({cwd:项目B,prompt:'修改当前仓库文件'})`；字段通过 shim schema，但没有存入节点、Ticket 或启动请求，最终 SpawnRequest.cwd 仍固定为项目 A。
   - 影响：职能节点可能在错误仓库执行读写；明确的授权目录参数与真实执行边界不一致。
   - 修复：在委派绑定中保存并解析 cwd，启动、续话和 retry 沿用正确目录；验证传入 SpawnRequest 的目录，而非只验证 schema 接受参数。
   - 依据：spec §6 delegate 的 cwd 契约、Task 4／8。语义证据：hook 第 14、18、64 行。

5. **合法名称路径会碰撞同一 MCP 配置文件，串错节点身份**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/mcp-config.ts:5-6`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:28-30`。
   - 输入状态 → 错误行为：maxDepth=2，同一 Runner 同时存在合法节点 `lead/a-b` 与 `lead/a/b`；两者都写 `claude-lead-a-b.json`。后一次写入覆盖前一次文件，前一 CLI 若随后读取 MCP 配置，会启动绑定后一节点的 shim。
   - 影响：破坏“节点身份由 shim 启动参数决定”的前提，Report／消息可能绑定错误工单；也可能在覆盖写入过程中读到不完整 JSON。
   - 修复：采用名称路径的无碰撞编码或哈希，配置文件按轮次唯一且写完再提供给 CLI。
   - 依据：spec §5.1 名称路径、§6 身份不可伪造；Task 7／8、Report 绑定 Ruling。语义证据：hook 第 9、79、85 行。

6. **根处于 waiting-user 时仍能开启第二个根进程**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/state.ts:89-91`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/cli.ts:50-54`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/runners/registry.ts:30`。
   - 输入状态 → 错误行为：根进程尚在执行，子 Report attention 把根 state 改成 waiting-user，但根还未调用 ask_user，因此输入区没有 pendingAsk；用户提交普通输入，submit 仅拒绝 running，遂启动第二个同名根进程，并覆盖 handles 中第一个 handle。
   - 影响：两个进程并发控制同一树／会话，违反用户只面对一个根节点；中断和关闭也不能可靠追踪被覆盖的进程。
   - 修复：用真实活跃轮次标记而非领域状态判定 busy，根待答期间锁定普通输入或排队；同节点 start 必须拒绝重入。
   - 依据：spec §3 反目标、§6 单节点轮次、§9 输入锁；Task 11／12。语义证据：hook 第 9、17、29、69、81 行。

7. **已提交 ready 后被 kill，工单仍展示待验收的成功报告**
   - 位置：`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/protocol.ts:92-104`；`/Users/ma/cache/AI/Baton/.worktrees/v1.0/src/core/state.ts:115-118`。
   - 输入状态 → 错误行为：子节点提交 `ready` 后，在进程退出前被 SIGKILL；processHandle 正确返回 error，但 onTurnEnded 因 assignment 已在 reported 中而跳过 failed 汇报，仅结束 Assignment 并设 node.failed；ticketStage 优先看到旧 ready，仍为 person/review，父 Inbox 也只有成功 Report。
   - 影响：根和任务板可继续把异常终止的结果当正常待验收，进程错误没有进入任务级汇报；当前 kill 测试只检查 processHandle，不覆盖此组合状态。
   - 修复：异常终止时保留已有产物／报告但追加或投递明确失败诊断，使最新任务阶段与进程失败一致；不得触发缺 report 重跑。
   - 依据：Review Focus 5、Task 5／8、spec §7 失败显式记录。语义证据：hook 第 11、42、63、68 行。

#### Minor

未纳入风格类问题；本轮优先处理可触发的规格缺口。

### Recommendations

**审查边界与覆盖记录**

- 已完整读取用户指定四件套、spec、plan、progress 及 review package 的业务源码／测试部分；未自行重算 diff，未修改源码、索引、HEAD 或分支，未运行测试、构建或真实 CLI，未派发子代理。
- Task 1：枚举、路径与配置覆盖；Task 2：严格追加及损坏尾行；Task 3：Report 绑定、待答和阶段；Task 4：委派／Inbox／链路权限；Task 5：并发 report、一次兜底及事件顺序；Task 6：共识查询；Task 7：shim 启动与工具权限；Task 8：Runner 参数、信号及调度；Task 9：preset／身份；Task 10：工单权限／重试／续读；Task 11：投影／输入；Task 12：入口／ask／live 清单，均已作只读核对。问题 1–7 是其中已坐实的缺口，不意味着其余边界全部通过。
- Review Focus 1：缺 socket 失败路径存在；2：并发 attention 通过串行提交拒绝，普通重复 report 接受；3：顺序重名／lead 拒绝且不创建 Ticket；4：损坏尾行和外部截断从合法 seq 继续；5：无 report 的 kill 不重跑，但已报告后 kill 存在问题 7。
- Ruling 逐条核对：账本第 5、26、51 行的空仓／前向接口／窄调度边界为实施过程裁决；第 24、55 行绑定由 core 推断已实现；第 25 行等待恢复存在问题 1、6；第 27 行损坏尾巴隔离被第 42 行严格追加裁决覆盖，当前实现遵从后者；第 28 行真实续话人工验收未宣称完成；第 37 行 tuple 冻结已实现；第 43、47 行重新扫描 seq／写盘前 attention ID 已实现；第 65 行 Codex 根拒绝已实现；第 66 行统一 JSON 配置已实现，但 Baton schema 校验缺失（问题 2）；第 71 行 S4 更正属于执行方证据归类，本审查未重放写请求；第 77 行显式事件输入已实现；第 80 行根输入驱动已实现。

**Declined to judge**

- 真实 Claude／Codex／Pi 续话、模型名称实际可用性和原生参数兼容性：用户禁止运行真实 CLI，且账本明确留给人工验收，不由快照推定通过。
- 崩溃后的节点持久化恢复、Ticket DAG、共识写回、Cursor／Orca 适配器：spec 明列首版非目标；未以此提缺失功能问题。
- 原报告因 G2 前置阅读违规暂缓结论的受影响范围，已在同一原终审席位完成补正；不再作为未审范围，也不把实现缺口判为通过。真实 CLI 验收和明列非目标仍按以上边界处理。

**证据摘要与铁律合规性**

- evidence_mode=hook，活体 hook 已核验；未重复手写指定 `super-dev-phase3-final-spec-reviewer.jsonl`。本审查者实际证据文件为 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-hook-general-purpose-a4a1f8aa.jsonl`，现为 116 行：原始 89 行保留，本次新增 27 行，所有 output_excerpt 非空。
- 项目绑定：第 1 行 initial_instructions 明确返回 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，与当前 canonical cwd 相等；第 2 行 `/createRuntime` 精确语义查询成功。该查询未返回 Source URI，但已由独立 MCP 项目元信息确认绑定，不适用“只返回手册时以绝对 URI 补证”的分支；不伪造 URI。
- 实际 iron_law_row 去重：NA、S1、S2、G1、G2。S1 → 第 2、5–9、11 等行；S2 → 第 10、12、16、33 等行；G1 → 第 3、4、13、35、51、60、84 行；G2 → 第 59 行；NA → 第 1 行。
- graphify 对 `consensus/store.ts` 的未唯一命中保存在第 51 行，随后第 59 行 explain 得到 node ID `src_consensus_store`，第 60 行按 ID affected 成功。未将首次未命中当作图谱不可用。
- 阶段证据脚本已返回通过（当时阶段聚合 131 条）；这只证明有日志覆盖，不能替代前置阅读顺序合规。
- **旧硬停记录：流程不合规。** 本审查者在第 59 行调用 G2 `graphify explain` 前，仅载入四件套 G1 摘录，未先 Read G2 对应全文，违反四件套 §4.3／摘录边界要求。发现后停止继续导航，不补读来掩盖先前违规。另有门禁辅助定位的缺文件／Shell 参数错误已在宿主 transcript 保留，未当作 Serena 核心故障，也未降级文本导航。此旧违规永久保留，本次事后阅读不能使第 59 行追溯合规。

**本次原终审补正覆盖**

- 根据继续原终审的指令，先完整 Read `/Users/ma/.agents/skills/super-init/iron-law-graphify.md`，包含 G2 全部规则，再执行新 G2 查询；未派发代理、调用派发型 Skill 或重新全盘审查。
- HEAD 仍为 `22a60245d3d6f4ccc1053a7982954ac0d3d48f6a`；第 91 行 MCP 明确确认当前 worktree，第 92 行精确 `/createRuntime` 查询成功；hook 已核验，未改源码、未重算 diff、未运行测试、构建或真实 CLI。
- 原始前 89 行在补正前后 SHA256 相同：`12da5896d1e5bcedde18fd48a229a1c9766f501f53047775ef7c9a6376e5defe`；仅由 hook 追加第 90–116 行，不删除、不改写旧证据。
- G2 → 第 93 行新 `explain store.ts`；G1 → 第 90、94、116 行保鲜与回图；S1 → 第 92、95、97、98、100–104、106–114 行；S2 → 第 96、99、105、115 行；NA → 第 91 行。旧违规行不计为本次 G2 合规证据。
- G2 重查仍返回 `src_consensus_store`。用于结论的边由第 99、95 行核实 `createRuntime → ConsensusStore.load`，第 96、98 行核实 `CoreServer.dispatch → ConsensusStore.query`，第 97 行确认存储／查询真实定义；同名方法匹配造成的图上自调用不用于结论。第 116 行回图无新增结论范围。
- 七项发现均复核保留：①第 100–105 行确认消息只在 start 领取、等待不返回正文、结束不自动接续；②第 100、103、107 行确认 schema 没有约束 Report.structured；③第 97、106、108 行确认截断原文未保存、展开仍同一 Report、共识值未限长；④第 110、103 行确认 delegate 未保存 cwd、spawn 固定 runtime cwd；⑤第 109、103 行确认合法路径映射碰撞配置文件；⑥第 95、111、113、103 行确认 waiting-user 仍可普通输入并覆盖 handle；⑦第 114、115、102、112 行确认 kill 的 error 路由仍保留旧 ready 最新报告。
- 阶段证据脚本本次返回通过（当时聚合 205 条，新回图证据随后即时追加）。本次补正读取顺序、G2 重查、结论用边语义核验及七项复核已完成，无新增未满足门禁；这不洗掉旧违规，也不等于实现问题已修复。

### Assessment

原规格终审及其受影响部分补正现已完成，七项 Important 问题均仍成立，合入结论依据实现缺口为 No。旧 G2 阅读顺序违规保留并由新合规证据覆盖受影响结论；本报告不是修复后复审，不要求在 super-dev 的一次终审修复后另开审查席位。

本次补正覆盖声明：G2 原查询已按规则重做，结论使用的边已由 Serena 坐实，七项发现全部复核；原始证据未改写。

**Ready to merge?** No
