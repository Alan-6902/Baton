# 工作台调研：第一批事实与待验证项

2026-12-12，super-plan Phase 2 讨论前取证。不是 spec、选型结论或实施授权。已加载 `super-x-shared/components/brainstorming/COMPONENT.md`，尚未进行方案选择或审批。没有修改源码、设置、权限或远端内容。

## 已有能力

- **管理与分发**：本机 `magpie --version` 为 0.1.5560。`magpie library`、库内分类计数与共享链接核对：44 个 Skill 实体、44 个对应共享链接、13 项 MCP 登记、8 项 Applied 记录。登记、宿主应用和本次在线可用不能画等号。Serena 不在公共库中。`magpie library --help` 已有按宿主分发、仅本机与直连设置，`magpie group --help` 已有模型路由与保持会话策略，未证明能安排开发、审查、测试的先后与并行关系。
- **配置同步**：`magpie github --help` 声明支持已有私有仓库、加密文件、同步前预览、本地撤销、单机只接收、自动同步关闭或 3/15/30/60 分钟。可分别控制资源库、Skill、MCP、密钥、登录态、记忆和用量等；未运行同步或读取远端配置。不要推论能同步未受管的流程脚本或任意笔记。密钥、账号、用量历史、机器路径、项目端口、准入和信任记录不纳入拟议同步；需查清嵌入资源内容的凭据。
- **工具管理**：`serena-native inspect` 的运行时为 2.1.0，当前根已登记，实际语义查询通过。依据本机 `@AI/rules/refs/serena-project-whitelist.md` 的预览、确认登记、启停与宿主复核分工；不另写登记库，不接公共 Hub。`uv tool list` 与 CLI 确认包为 graphifyy 0.9.128，需区分图谱工具已安装、当前项目已建图和索引是否过期。
- **Super-X**：本机六个手动入口文件可用，`super-x-shared` 是库外实际目录。`plan-progress.py status --plan …` 可从旧计划得到 12/12 与任务级完成数；`worker-check.py` 能区分路由、实际模型和送达。进度展示可利用已有输出，但不等于已有完整实时接口，不自动执行下一手动入口，执行与审批仍由原流程负责。

## 调度与只看状态

- 工作区为包含未提交修改的 Baton，依据当下文件而非仅 HEAD。`src/cli.ts:27` 的 `createRuntime` 组装状态、对话、角色和 Claude/Codex/Pi 三个默认 Runner。`src/core/preset.ts:8` 已有角色、工具、执行权限和模型。`src/core/protocol.ts:34` 建立工单和本次分派，`src/runners/registry.ts:25` 是本地进程执行模式。Orca 是另一种任务管理者，不能先假设等同于一个 CLI 模型。
- `src/core/protocol.ts:144` 的 `listAgents` 仅从当前 lead 遍历，结果只分 running/inactive；`src/tui/workspace.ts:60` 把等上游与等用户都显示成 waiting。`src/core/state.ts:43` 将提示词用作工单标题，`src/tui/workspace.ts:65` 把标题带入角色行。`src/core/events.ts:41` 写入事件内容。因此现有展示行和原始事件不能直接当无日志看板数据。建议单独列出允许的元数据，标题默认角色名或用户指定别名；身份/时间无法确认时显示未知。
- Orca 1.4.304 `agent installed` 本机检测到 7 个可启动 CLI，不代表正在运行或可精确监控 7 类。`agent list --help` 有 working、blocked、waiting、done，`worktree ps` 等接口可能携带最近对话；不要原样持久化、传到界面或同步。是否能由独立 App 在 Orca 终端外创建受监督任务、接收唤醒、只取元数据，尚需单独验证。本次会话在 Orca 中，不是外部 App 的运行证明。
- 同版 [Orca 启动回执](https://github.com/stablyai/orca/blob/4bc25c26e6925c18d440acee96522eb1917e4468/src/cli/orchestration/workers/worker-start-agent-view.ts#L36-L66) 区分启动中、未见会话开始和 ready；[结果处理](https://github.com/stablyai/orca/blob/4bc25c26e6925c18d440acee96522eb1917e4468/src/main/runtime/orchestration/db/dispatch-context/worker-report-settlement.ts#L75-L153) 校验任务和派发身份，识别重复和过期回报；[看板状态](https://github.com/stablyai/orca/blob/4bc25c26e6925c18d440acee96522eb1917e4468/src/shared/orchestration/fleet/orchestration-fleet-agent-status-evidence.ts#L17-L62) 区分进程实例、观察与接收时间。公开仓库标记 MIT；仅查阅公开源码，未克隆或移植。建议一次执行只由一方派发，送达未知不能自动换后端重发。
- AgentHUD 同名实现未指定。[garunnir/AgentHUD](https://github.com/garunnir/AgentHUD/blob/7619c8f9356c57bb8bf14c2ef295919eeb070317/README.md#L73-L90) 区分需答复、工作、完成、未知，明确部分权限等待不可见；[neochoon/agenthud](https://github.com/neochoon/agenthud/blob/d8c4ff13260dfaae1d2b8c5492b1d21aa4534b62/README.md#L7) 聚合同项目会话但依赖 JSONL/SQLite；[mferraznw/agenthud](https://github.com/mferraznw/agenthud/blob/d5542ef7c61a87a35c4fe4b1b5e1d95cda778a76/README.md#L33-L40) 展示 Hook 汇总的可行性，但也保存任务数据。仅参考状态与交互，不复制历史采集方案。
- [Obsidian URI](https://help.obsidian.md/Extending+Obsidian/Obsidian+URI) 可用 vault 与文件路径打开笔记；[官方同步说明](https://github.com/obsidianmd/obsidian-help/blob/master/en/Obsidian%20Sync/Frequently%20asked%20questions.md) 不建议同一库多套同步并行。配置同步和笔记同步应分别授权，不能默认把知识库传到 GitHub。

## 待补证

Route: ORCA，本机唯一匹配的 `yetone/magpie` 原仓，调研档 `--agent antigravity --model gemini-4-neon-xhigh`。只读核对源码是否可作为 App 基座、许可证、扩展点与现有库/同步能力界限。保留原计划审批记录，不在本轮调研中继承。
