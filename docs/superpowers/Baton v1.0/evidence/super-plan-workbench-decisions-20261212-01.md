# super-plan Phase 2：工作台设计核验与决定

**组件**：LOAD_COMPONENT brainstorming 已从 `/Users/ma/.agents/skills/super-x-shared/components/brainstorming/COMPONENT.md` 读取执行。用户明确要求只讨论文字方案，无界面草图。路线选择与前期决定见同目录 `super-plan-workbench-discussion-20261212-01.md`；先前的建议状态被下列批准记录更新。未继承旧项目审批。

**Route**：ORCA，本机主会话负责 super-plan。独立 builder check 仅一次，`task_d7ddee5b6eb3` / `ctx_98de8df70be4`，Antigravity `gemini-4-neon-xhigh`，`verify-model` MATCH，Orca worker completed/succeeded，回报 `msg_7060881da852`。独立输入为 `specs/baton-workbench-spec.md` 初稿，登记指纹 `ecb5d200faa4bb8e149924fcdc748243e5259905f43a45d9cc37bda606767efa`，与回报实测值相同。工作会话的单独报告写入被主分支保护拦截，未重试也未改道写入，改用 worker_done 正文；本文件是主会话决策记录，不是该报告。独立门禁 `super-plan-phase2-workbench-builder-check-20261212-083516.jsonl` 三行已核实。

| 复核问题 | 决策归属及处理 | 设计位置 |
|---|---|---|
| 1. 技术栈、Mac 范围及分发 | 用户选择苹果芯片优先；本地测试包与 Developer ID、公证、新机验证分开。Go/Wails + 独立的 Node 26 服务作为随修订稿批准的技术建议 | §2 |
| 2. Magpie 与流程资源 | 用户选择需要配套 Skill 时引导装好 Magpie。流程、可分发资源与个人配置分离，不从真实用户目录打包 | §3.C、E |
| 3. CLI 与原位跳转 | 用户选常用四种：Claude Code、Codex、Pi、Antigravity CLI；批准先验 tmux 和 Orca 终端；无凭据无法定位时不冒充成功 | §3.F、H |
| 4. 本机调度、状态接入 | 用户原文“直接参考 orca 源码自己实现一套”。Baton 独立管理并行、汇合和恢复；默认不注入全局 Hook。额外接入须单独获批，绝不解析日志补状态 | §3.A、F |
| 5. 导入和外部配置归属 | 从已有共存约束得出，只写 Baton 偏好，外部资源走原管理方，未支持的不覆写 | §3.B、D、E |
| 6. 同步冲突与跨机恢复 | 按用户要求给出建议后由用户整体批准。保留本地改动、逻辑标识去重、未绑定时暂存，不自动扫描其他会话；真实远端和机器授权尚未授予 | §3.G |
| 7. 基线与兼容 | 以当前工作区 d09ab486e7da74110366d639380c73274c6f6dec 为可复现起点，不依赖、覆盖或提交用户已有改动；旧 CLI/TUI 与数据格式保持兼容 | §6 |

**设计审批**：AskUserQuestion「设计审批」选择「批准设计，编写计划」，审批对象是复核后登记指纹 `63f9e682248e9ccd9d40f1070858c542e1eec0c9d4473d172f919607bc00f456`。非开发、非同步、非迁移或发布授权。

**2.A**：Baton 的图与真实 Serena 证据见 `super-plan-phase2-hook-main.jsonl`，本轮第 45–108 行（7 次文件诊断无警告或错误，图谱查询与精确定位、引用均有证据）。此前同一工作区调研与 `super-plan-phase2-workbench-extra-20261212-0511.jsonl` 为补证。已查运行时、注册器、旧事件订阅、工单含正文、测试依赖。外部 Proxy RS 仅按用户直接要求完成独立普通只读调研，原跨仓 Super-X P.1/P.5 并未通过；本规划没有授权在其他仓库执行修改。Magpie 只使用上游公开发行版参考，未把该仓未完成的本地任务当作已交付。

**2.B**：映射本机 TypeScript、Node 版本、测试发现规则与现有权限分工，保持旧 CLI 退出语义。Baton 工作台需要独立的状态接口与任务服务；Node 26 的绝对路径仅是开发机可用证据，非内置默认路径。未改批准方案。

**2.C**：仅在同一份设计的 §6 补充静态本地约束，并更新文首、决策归属与审批状态。重新登记指纹 `25aac27cccc28fd30f8576522b5738627e0c68672f7926c0171d4509117e7f7d`。无第二份设计。

**2.D**：核对新增内容不改变批准决定，无重复 builder check。A/H 用无 Orca 双审与有 Orca 跳转校验，B 覆盖独立新机、接管/回退与读路径零副作用，C/D/E 用离线预设、缺资源及两种配置输入验证，F 用真实身份、状态与正文标记排除，G 用双设备冲突、撤销与重启验证。未知契约另列首个依赖前的验证及停点。所有阶段尚未执行产品验收。