# 第 4 段续派：仅任务 9，接入 Claude Code 与 Codex 并保留根角色限制

本单是边界补充，不替代简报。唯一工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`，基点 `5da3ca8c0d32bb940df1c799a68634a38019af34`。按四件套独立完成本 Task 的 P.1/3/5，再读原简报 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-9-brief.md` 和下列资料。仅原任务 9 的四个新文件：`src/workbench/execution/{claude,codex}.ts`、`scripts/workbench/session-check.mjs`、`tests/workbench/claude-codex.test.ts`。不做任务 10，不返工任务 8，不交叉修改调度器或旧 Runner。必须扩范围时先经 Orca ask 报本段并结束本轮等明确回复。

## 先核实的交接

- `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md` 只读。复核最新 Boundary、Ruling、Pre-flight，尤其 5–11、23–28、32–34、43–44、90、140、150–153、164–165、172–175、182–186、189–190、198–206。任务 8 本段按 D3 接手后提交 `5da3ca8`，三处又经修复，原 93/93 不代表最终版本。此跳只做任务 9。
- 计划根 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0`：读 `plans/baton-workbench-plan.md` 的全局约束、共同验收、任务 9 与 `specs/baton-workbench-spec.md` §2、§3 A/F。该根下 `evidence/super-dev-phase2-task2-report.md` 12–18 行，`evidence/super-dev-relay-seg3-report.md` 41–62 行，`evidence/super-dev-phase2-task7-report-rework.md` 17–38 行，`evidence/super-dev-phase2-task8-report-rework.md` 16–33 行和 `evidence/super-dev-phase2-task8-report-takeover.md`。不要内联复制原文。任务 8 使用服务端受控 `CliAdapter`、按尝试鉴别、未知保锁、同工作区写互斥及新旧实例验证。`fresh` 首次授权且选中本机后端才可实际起进程。按图和 Serena 重查实际接口、锚点、引用；新文件无需虚构旧定义，已有符号整段修改读 iron-law-serena.md 的 S4 并使用原生符号工具。JS/MJS 新文件也要实际验证共享服务语义能力（本项目已有 MJS）；工具或证据故障即停，不降级搜索。

## 开发及验收边界

- 默认仅隔离夹具、私有临时 HOME/工作区与受控伪交互程序；涉及 tmux 必须用本次专属绝对 socket、空配置和最小环境，禁默认服务，禁附着、操控、探查、读取或记录任何用户真实终端或会话。无真实 AI CLI 会话授权。仅无副作用的本机可用性、版本、帮助可按账本边界核实，不读宿主配置、凭据、私密日志，不联网。真实开始、待答、完成、返回或恢复须另行逐项获准，禁止为验证自行触发。默认 `checkSession(id, mode)` 只测隔离夹具，不接收未经鉴别的命令或把用户输入布尔值、安装状态、帮助、假进程和合成上报当成真实授权或真实 CLI 能力。无真实证据的能力保持未核实或禁用；缺状态通道列为真实验证未通过。任何依赖这种能力才能继续的步骤必须先 ask，再等待；不得凭超时、无回复、代理调查或自动提示选方案。
- 对接任务 8 已有契约并隔离旧 `src/runners` 全文路径。区分内部不透明 `sess-*`、tmux 标识与实际原生 CLI 会话 ID；精确接续必须使用完整、来源可信且属于原尝试的目标 ID，不得回退最近、短 ID、选项注入或用内部随机标识冒充真实会话。原会话仍活跃的定位与已退出后的显式按 ID 接续分开，取消不启动新任务。Codex 不得作 `rootSafe` 根，角色前提在外层能力与实际参数入口都要成立；不可仅凭旧 Runner 声明赋予任何适配器根权限。会话授权仅限当前运行，状态通道只传白名单字段，不记录/解析对话正文，不把密钥放在 argv、输出或日志；不改宿主 Hook、权限、配置。UNKNOWN 和无法鉴别状态不得猜成功。
- 任务 4 持续暂缓，不读、打包或借用作者资源。禁止转派、修改 stash/排除规则、操作主检出源码、越过用户决策、安装、付费、网络、持久化通知、界面操作、真实联调、push 或合并。测试清理只用仍能核实归属的子进程句柄，退出即注销，绝不按旧 PID 补杀；本次自建临时文件清理进废纸篓。其他需授权事项、实际工具拒绝、身份不明、需破坏性操作均先经 Orca ask 停下，绝不擅自继续。
- 严格按 dev-worker.md、TDD 及原简报顺序，进程内 `export PATH="/usr/local/bin:$PATH"`，禁止自动下载。所有测试经 `test-run.py run --scope focused`，标签 `task9-red`、`task9-green`、`task9-iter` 等。原命令 `pnpm exec vitest run tests/workbench/claude-codex.test.ts tests/runners/argv.test.ts`；先有精确 ID、取消不重启、Codex 根权限等真实业务断言红灯，不计导入失败。独立构建与类型检查；仅提交验证通过的本次文件、中文本地提交、复核干净树和诊断。不跑整套、不调 task-step、task-done 或 finish，不改计划、账本、原报告与旧证据。交回中文报告及结算，列红绿日志/命令/实际断言、裁决、四件套证据物理行号、真实未验证项，避免混用同号旧计划记录。任务 8 的接手及模型、发布等例外不适用于本任务。

Placement: this machine (local), 用户指定本机当前工作区。