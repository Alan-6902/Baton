# 第 7 段 · 任务 18 限定简报（唯一开发项）

先读原简报 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-18-brief.md`，但只在以下用户已确认范围内执行。`CODE_ROOT=/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`，任务起点 `fe0577998867526065bab202a3c8dba657c909fb`。只从这里执行命令、修改代码、测试和中文本地提交。主仓只用 `PLAN_ROOT=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0` 内指定文档与证据。先按派发说明独立做 P.1/P.3/P.5，自验 graphify + MCP Serena 项目和语义（包括 Go 与 JS）；未过不做代码任务，不替换为文本检索。业务文件先用 graphify 定范围、Serena 概览/定义/引用，已有符号体修改用 Serena，提交后回图、核对新增或变更符号与诊断。保留实际证据和四件套报告。不得再派、开新手动入口、改账本或计划、执行 S5/finish/release；由第 7 段做这些验收。

## 必看边界与交接

- `$CODE_ROOT/.superpowers/sdd/baton-workbench-plan/progress.md` 中最新 Ruling、Boundary（260–261 行）、Isolation、Pre-flight（特别是 59–64 行）及任务裁决。用户只批准隔离开发。以这次边界限定原简报，不能将历史批准沿用。原计划公共约定 16–52 行、规格 §1、§2、§3 A/D/E/F、§4 按需读，切勿整份重读。`$PLAN_ROOT/evidence/` 下 `super-dev-phase2-task3-report.md`、`super-dev-relay-seg4-report.md`、`super-dev-relay-seg5-report.md`、`super-dev-relay-seg6-report.md`、`super-dev-phase2-task16-report.md` 是交接，按相应约束做，不复用历史审批。
- **只做 18**。4、17 暂缓，流程入口只能明确未接入、说明原因并不可执行，不创建虚拟流程或 StageView、不接引作者资产、不实施任何实际 CLI 调度。不得查询、读取或恢复用户已搁置的那个 TUI 锚点或不存在的文件；禁止碰搁置点、排除块和原用户改动。不要做 19、20 或其他任务。
- 没有授权访问真实账户、日志、终端、原会话、私人数据、配置、凭据、作者发行包、真实 Serena 库或其他项目。不得联网、付费、安装、迁移、修改宿主、开 GUI/浏览器/应用、签名发布、推送或合并。不得以这次工作所用的 Orca 调度或开发门禁作为产品能力。隔离运行只用本工作区、临时合成数据、已有离线依赖和受控替身。必须按规则使用可用的界面设计技能（原宿主已加载 frontend-design、ui-ux-pro-max、dataviz），不下载字体、图片或依赖。不可核验、能力或权限不足、真实操作要求、新阻塞立即停止，用原生 Orca ask 向本段提问后等明确答复，不能据沉默、自动通知或历史一次性准许继续。不另发、不抢占、不用本地表单。

## 可交付与检查点

- 依原简报做能实际交互的首页引导、团队、资源、待办及隔离操作，不能只是文字/静态示意。首屏突出开始下一步而非设置堆砌，中文清楚、焦点可见且顺序合理、支持前进返回、键盘、缩放和非颜色状态。默认展示可靠事实，离线预览可用；演练必须显著标注、与真实模式/项目/运行分离。缺依赖、权限、授权、合法来源或原会话时正确阻止相关操作并给原因，其他安全操作不锁死。真实服务连接不等于配置已就绪。核对任务 13–16 的资源归属、两入口预览和逐项确认、模板复用、状态/待办投影与环境检查契约；用可控服务能力及合成样例实测可选模板、隔离评审、等人定位及缺会话，禁止真实跳转、冒充派发或假成功。
- 只允许有限动作及已验证的当前项目/运行/尝试引用，由可信端再次校验。防跨项目、过期/错配响应、切换和双击重发；不接收自由命令/路径、正文、日志、凭据及未校验数据；错误只呈现安全原因码对应的人话。不能只在 UI 禁用。保留健康握手、鉴别、独立服务和原窄桥接。原壳首次加载一次 health，错误和请求号不匹配必须安全。核实 `desktop/main.go` 的嵌入与明确白名单、`desktop/ui/index.html` 的 CSP/挂载容器、`desktop/runtime.lock.json` 的协议、`scripts/workbench/package.mjs` 的编译约束和 `tests/workbench/shell.test.ts`，新增静态模块不得漏放或放开通配。现服务包只编译 contracts/ipc/service/storage 四个 JS 文件和既有 zod，保持编译锁、隔离、实际打包可用。允许有明确依据的最小兼容调整，须写出涉及文件、裁决与影响；旧 Go 边界和壳测试保留有效，不删减或绕过断言，不改宿主、全局配置、依赖版本或旧 CLI。
- 依 TDD 组件先得真实行为红灯再绿。`test-run.py run --root "$CODE_ROOT" --plan-root "$PLAN_ROOT" --scope focused --label task18-red|task18-green|task18-iter -- <命令>` 逐次记录聚焦测试，原命令 `pnpm exec vitest run tests/workbench/desktop.test.ts`，Vitest 内实际执行 Go 子进程并断言 `TestActionScope` 和退出结果；不能只匹配源码或只测替身。实际界面状态与动作要由隔离、无 GUI 的交互测试执行。保留 `desktop/bridge_test.go` 和 `tests/workbench/shell.test.ts` 原有行为；跑关联回归、`pnpm build`、`go -C desktop test ./...`（另保留无缓存具名结果）和原壳隔离打包测试，不启动程序；构建和 Go 原始结果也留可核对证据。用进程内 PATH 优先 `/usr/local/bin`，核对 Node 26.5.0 arm64、pnpm 10.23.0；保持离线，Go 用本机工具链和缓存，禁网且只读依赖。不提前跑整套，不修改上游运行器。自查差异、只提交本任务文件，干净树回报。
- 报告需逐项列出原简报对照、实际通过与待验范围，注明仅用户改定的隔离范围、缺失功能/真实新机与已配机、真实窗口、真实 CLI/Orca 与流程均未验收。用 `Task 18: Ruling: 发现 — 决定与理由 — 错判代价` 给出每项差异、附原始测试和证据行号。只按本次派发指令交回本段，不能擅自接手下一任务。

Placement: this machine (local)，任务限定在当前本机工作区。
