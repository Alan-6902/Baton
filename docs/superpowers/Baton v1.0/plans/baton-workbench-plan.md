# Baton 独立工作台 Implementation Plan

<!-- super-dev-progress:start -->
**总体进度**：已完成 25/27 · 最近完成: Task 27 · 当前进行中: Task 4 · 最后更新: 2026-12-14 15:03
<!-- super-dev-progress:end -->

> **For agentic workers:** 本计划由用户手动运行 `/super-dev` 逐 Task 实施与审查。Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让首次使用者在 Apple Silicon Mac 上取得作者的 Super-X 流程，用自己的资源跑通本机或 Orca 团队协作，查看状态、回到原会话，并可在不同设备上恢复环境。

**Architecture:** 独立 Wails v3/Go 窗口选择性复用 Magpie 的桌面能力；自带的 Node 26 服务在窗口之外管理任务状态。Baton 参考 Orca 的依赖、认领与恢复机制独立实现本机调度，也可把整次运行交给 Orca；不读写 Orca 的内部数据库。Magpie 仍管理模型和公共资源，Serena 交接通过后由 Baton 独立管理。

**Tech Stack:** macOS arm64；Go/Wails v3、内嵌 Web 资产；TypeScript ESM、Node 26、pnpm 10.23.0、现有 zod/yaml/Vitest；本机 Unix socket、tmux，外部 CLI 均按版本和能力校验。

**Spec:** `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md`

## Global Constraints

- 工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`，规划基准 `d09ab486e7da74110366d639380c73274c6f6dec`。开工重查实际 HEAD、脏文件和活账本。`baton-v1.0-plan.md` 已完成，不能沿用旧账本或旧测试基线；新归档前保全原账本。不得丢弃、打包或提交用户已有改动，必需重叠时先停。主仓只放 Super-X 文档与证据。
- 开发前核实 Node ≥26、pnpm 10.23.0。当前 `/usr/local/bin/node` 为 26.5.0 arm64，默认 `node` 是 22，验证实际子进程的版本，不改全局链接。新增 Go、JS 语言须在相应真实项目核实 Serena 语义能力，不能以本机有 Go 代替；当前仅证实 TypeScript/Markdown。必要的语言变更另行准入，严禁自行改登记。
- `src/workbench/` 负责独立服务，`desktop/` 是带单独 go.mod 的窗口和嵌入资产，`resources/workbench/` 放清单及可分发资源，`scripts/workbench/` 放构建、受控诊断与验收入口，`tests/workbench/` 放 Vitest。TypeScript 用 NodeNext、严格模式、UTF-8、LF、2 空格，Go 用 gofmt。枚举和跨模块常量有唯一来源。未列出的旧模块一律不顺手重构。
- 本计划给出相对工作区的拟新增文件和目标符号。每个 **锚点** 是现存的隔离/复用边界，已经 `graphify affected --depth 2` 与 Serena 引用核验，不代表需编辑它。新增符号不存在，不能假称已查询。落地时先对真实依赖重查图与语义，提交后检查新增或改动符号、引用和诊断。Phase 3 原始证据见 `evidence/super-plan-phase3-hook-main.jsonl`。
- 本地存储用受限目录下分域、版本化的原子文件；任务认领由唯一持锁服务串行化，按运行写完整当前快照，临时文件同步后同卷替换，崩溃恢复校验代次和校验值。跨运行写工作区的互斥在派发前获取，重启先从未终结快照保守重建。没有业务数据库变更，不改 Serena 存储结构。应用状态、私有知识、工具授权、可携带配置相互隔离。
- 所有外部输入按不可信数据处理。只调用受控命令及参数，不拼 Shell；窗口只传已验证的资源句柄和固定动作。系统凭据不进日志、命令行或仓库。不能借审核、模拟测试、公证或迁移名义更改正在用的环境。所有真实安装、授权、付费会话、写入、发布和跨项目迁移均须独立获准；不 push、不建远程 PR、不合入主干。删除走废纸篓。
- 每个任务先写下列测试，再用其验证命令确认目标行为红灯；补最小实现后用同命令验绿。原始命令交 `/super-dev` 的 `test-run.py` 记录，聚焦测试需退出 0、用例数非零、具名断言通过。Go 原生校验另以 `go -C desktop test ./...` 记录，桌面任务的 Vitest 用子进程断言实际 Go 测试通过，不能只匹配文件文本。界面验收按宿主允许的后台方式或人工完成。每项完成只提交该任务的代码和测试，中文本地提交；验证失败不提交，不自行勾选。
- 原项目全套基线和交付命令均为 `pnpm test`（只在规定的基线与最终回归执行）；`pnpm build`、Go 校验及桌面打包单独核验。失败、跳过、授权不足、只通过替身验证分开报告。不能为了干净工作树清除既有改动。无法完成真实验证时，保留阻塞，不能将测试包当成可分发版本。

## Review Focus

- RF1：派发已经生效、回执前服务崩溃，重启不得启动第二个执行者，合法迟到回报仍有效（Task 7）。
- RF2：复用旧窗格或同名会话时，不跳进另一项目、不把已退出进程报告当新进程结果（Task 8）。
- RF3：嵌套诊断、工单标题或来源事件夹有模拟私密标记时，窗口、状态存储、错误输出和同步包都不应含该标记（Task 14、23）。
- RF4：外置盘离线、旧版应用重新启动和机器重登，不注销项目、不出现双管理、不拉起主动停用项（Task 19、21）。
- RF5：发布权转移时旧设备离线后携旧版本返回，或新旧设备同时申请发布，不得出现双写，接收端连设备清单都不能写（Task 24）。

---

## 执行参数

## 共同验收与依赖

**参数说明**：用户未为开发点名执行者，未登记独立 SQL，故执行参数段无自定义键，使用解析器默认值。以上不构成对外部变更的授权。

**跨任务类型与传输**：类型按下列归属随首次使用创建，不提前生成空模块。`contracts.ts` 定义 `Ref`、`ProjectRef`（逻辑 ID、规范根的本机绑定 ID）、`StatusFrame`、`Approval`（绑定动作/对象/预览指纹和一次有效性，非通用授权）、`Receipt`（请求/尝试、已送达/失败/未知和受限原因码）。`ipc.ts` 定义版本请求、`Peer` 和动作映射；`storage.ts` 存带版本与代次的 `Snapshot`。`schedule/types.ts` 定义 `RunPlan`、`Claim`、`RunView` 和 `Observation`；`execution/local.ts` 定义两种执行方共用的 `Executor` 和 `CliAdapter`；`knowledge/sources.ts` 定义 `PortableSet` 与 `Manifest`。外部命令由服务端注册，不能从导入包或界面接受命令字符串。业务正文由原宿主保管，执行端拿授权引用解析，UI 只持句柄。

**先验证再依赖**：Task 3 的 Go 语言接入、Task 4 的可分发资产、Task 8 的会话及只含状态事件、Task 12 的身份和受监督交接、Task 19 的运行时与 Task 24 的独占写授权，不满足时不可退化成“已有完整能力”。凭据和发布不是开发门槛，但在实际依赖它们之前必须先取得相应授权。

四批依次交付：1–14 为可运行基础与两种调度；15–18 为新手端到端；19–21 为工具与交接；22–27 为私人恢复及发行。按任务号顺序执行；接口中的编号表示必要依赖，不代表允许自动并发执行本计划。跨项目的旧应用修改只定义交接验收条件，不混入 Baton 提交。

**验证约定**：`pnpm exec vitest run tests/workbench/文件.test.ts` 为下文各自的聚焦命令，新增冒烟脚本的默认入口只验证隔离夹具；真实检查必须是显式启用且有授权的独立步骤。每个任务的最后一步均以目标测试 PASS、审查改动范围后完成该任务本地提交为终点。按任务标题作为中文提交主题。`【待验证】` 是开始依赖该能力之前的停点，不是已确认的 API。

**开工时先查的外部前提**：在 Task 3 前核实 Wails 版本、arm64 打包和重新连接；Task 4 先核准作者发行资产来源和再分发范围；Task 8–13 分别实测会话与状态通道。尽早由用户准备新机、授权的测试账户、可独立分发的 Serena 管理源版本及发行凭据。最晚分别在 Task 15、19、22、24、27 的第一步完成相应能力验证，验证前不进入依赖实现。

## 第一批：独立桌面入口和完整本机调度

### Task 1: 限定桌面可见的状态契约

**Files:** Create: `src/workbench/contracts.ts#StatusFrame`、`src/workbench/contracts.ts#parseFrame`；Test: `tests/workbench/contracts.test.ts#strictFrame`。锚点 `src/core/enums.ts#NODE_STATES`、`src/core/model.ts#Assignment`。

**Interfaces:** Consumes: 不可信 `unknown`。Produces: `parseFrame(raw: unknown): StatusFrame`；`Ref` 固定 projectId/runId/taskId/attemptId；`StatusFrame` 含 Ref、source、roleId、phase、state、ownerEpoch、序号和观测时间。身份、内容与实际模型分层，受限错误码不含原文。

- [x] RED：`strictFrame` 对额外 `subject`、`reports`、异常序号拒收；断言 `waiting-user !== waiting-upstream`，未知不归为成功。运行末步命令，预期不通过。
- [x] GREEN：用严格 schema 和命名常量定义状态；限定来源为本机、Orca 或经核验的外部源；模型和跳转只持引用，瞬时未知、停用、待确认分开。
- [x] 验证：`pnpm exec vitest run tests/workbench/contracts.test.ts` → 未知字段与正文均不可进入，旧枚举不变。

### Task 2: 让独立任务服务与窗口安全重连

**Files:** Create: `src/workbench/service.ts#serveWorkbench`、`src/workbench/ipc.ts#acceptRequest`、`src/workbench/storage.ts#replaceSnapshot`；Test: `tests/workbench/ipc.test.ts#reconnect`。锚点 `src/core/socket-server.ts#CoreServer.setTools`、`src/core/paths.ts#resolvePaths`。

**Interfaces:** Consumes: Task 1、只在本机的私有目录和启动凭据。Produces: `serveWorkbench(home: string, handlers: ActionMap): Promise<ServiceHandle>`、`acceptRequest(raw: unknown, peer: Peer): Request`、`replaceSnapshot(path: string, value: Snapshot): Promise<void>`；版本、请求 ID、操作枚举、参数按动作校验。

- [x] RED：`reconnect` 验证第二个实例不能抢占活动 socket、错凭据和错版本拒绝、连接关闭不停止执行者、写入中断后只读到一份完整快照；执行末步命令应失败。
- [x] GREEN：与旧 `core.sock` 隔离。限定本用户目录及 socket 权限，使用系统凭据存储或受限文件和专用管道交接凭据；不信任客户端声明身份。无路径所有权证明不删除旧 socket。注册固定的健康检查和订阅动作，禁止任意命令、任意文件入口。为新增服务提供可独立运行的模块入口，导入模块不得启动服务或接入旧 `createRuntime`。
- [x] 验证：`pnpm exec vitest run tests/workbench/ipc.test.ts` → 真实临时 socket 重连、并发抢占、损坏快照测试通过。

### Task 3: 交付可启动且与 Magpie 隔离的本地 Mac 窗口

**Files:** Create: `desktop/go.mod`、`desktop/go.sum`、`desktop/main.go#main`、`desktop/bridge.go#Bridge.Call`、`desktop/ui/index.html`、`desktop/ui/app.js#mount`、`desktop/ui/app.css`、`desktop/Info.plist`、`desktop/NOTICE.md`、`scripts/workbench/package.mjs#packageLocal`、`desktop/runtime.lock.json`；Modify: `package.json#scripts`；Test: `desktop/bridge_test.go#TestDetached`、`tests/workbench/shell.test.ts#separateApp`。锚点 `src/cli.ts#createRuntime`、`src/cli.ts#createRuntime.close`。

**Interfaces:** Consumes: Task 2 的握手；MIT Magpie `v0.1.5560` 的审定桌面资源。Produces: Go `(*Bridge).Call(request []byte) ([]byte, error)` 与 `pnpm workbench:package` 本地包入口，版本锁记录来源、许可、架构、散列与兼容协议。

- [x] RED：`separateApp` / `TestDetached` 断言启动两次只有一个窗口管理者、窗口重开复用同一服务、系统 PATH 中没有 Node 仍能握手。运行末步命令确认红灯。
- [x] 【待验证】在已具备语言准入的开发环境验证 Wails v3、固定 WebView 资产、签名嵌套 Node 26 和依赖打包；清点复用文件、MIT 与第三方声明。无可行签名布局或合法来源时停止，不复制 Magpie 的进程、更新器和网关。
- [x] GREEN：独立 Bundle ID、菜单、私有目录、单实例锁，资源只从 App 内的固定清单加载；窗口只调用受限 Bridge，服务进程独立托管。构建不从用户目录复制敏感信息，不抢占 `magpie://`、登录项或原网关；锁定构建依赖并核对架构。
- [x] 验证：`pnpm exec vitest run tests/workbench/shell.test.ts`、`pnpm build`、`go -C desktop test ./...`、`pnpm workbench:package` → 本地测试包在 arm64 开启，既有 Magpie 路径和 CLI 无变化；非正式发行。

### Task 4: 安装即见可验证的作者工作流

**Files:** Create: `resources/workbench/super-x/manifest.json`、`resources/workbench/super-x/workflows.json`、`resources/workbench/super-x/NOTICE.md`、`scripts/workbench/bundle-flows.mjs#bundleFlows`、`src/workbench/flows.ts#loadFlows`；Modify: `scripts/workbench/package.mjs#packageLocal`、`desktop/ui/app.js#mount`；Test: `tests/workbench/flows.test.ts#offlineFirst`。锚点 `src/core/identity.ts#identityText`。

**Interfaces:** Consumes: Task 3、经作者授权的固定发行归档。Produces: `loadFlows(bundle: string): FlowCatalog`，每个入口含 ID、版本、动作、依赖、手动条件、相对路径与指纹；只读清单和可执行资产分开验证。

- [ ] 【待验证】先确认可分发的 Super-X 来源、六个入口、配套脚本/组件、最小规则和许可证。找不到经过授权的完整发行输入时阻止真实打包，不能复制本机技能库充数。
- [ ] RED：`offlineFirst` 对离线新机能看流程但缺 Magpie 不能启用 Skill、篡改脚本/软链越界/绝对路径或携带作者标识必须拒绝。运行末步命令确认失败。
- [ ] GREEN：构建时按审定清单取材并复核哈希，随 App 嵌入。覆盖初始化、规划、开发、测试、评审、更新各自前提；无凭据时仅展示，本机私有偏好不跟随更新覆写。
- [ ] 验证：`pnpm exec vitest run tests/workbench/flows.test.ts` → 新机离线预览正确，损坏资产不能执行，清单不含作者环境。

### Task 5: 把团队分工编译成受约束的任务依赖

**Files:** Create: `src/workbench/schedule/graph.ts#compileRun`、`src/workbench/schedule/types.ts#RunPlan`；Test: `tests/workbench/graph.test.ts#dualReview`。锚点 `src/core/model.ts#Assignment`、`src/core/preset.ts#loadPresets`。

**Interfaces:** Consumes: Task 1、4、`Team`（角色、CLI、模型组、人数、可并行关系、权限、版本）、`Flow`、`ProjectRef` 和 `Backend=local|orca`。Produces: `compileRun(flow: Flow, team: Team, project: ProjectRef, backend: Backend): RunPlan`，含不可变版本引用和每个单元的读写范围。

- [x] RED：`dualReview` 断言双审使用两个独立上下文，缺人、形成循环、重复实例、越权、跨运行依赖均失败；修改原模板不影响已编译运行。运行末步应红。
- [x] GREEN：只展开内置流程允许的并行段；校验权限下限与角色上限、前置关系和真实根。重复写入同一个工作区串行，手动入口不可自动推进。参考 Orca `task-store.ts#promoteReadyTasks`，不导入其数据库。
- [x] 验证：`pnpm exec vitest run tests/workbench/graph.test.ts` → 非冲突双审同时就绪，写冲突和人工门禁不放行。

### Task 6: 持久化任务认领、并行派发和汇合

**Files:** Create: `src/workbench/schedule/scheduler.ts#Scheduler.claim`、`src/workbench/schedule/run-store.ts#RunStore.transact`；Test: `tests/workbench/scheduler.test.ts#oneClaim`。锚点 `src/core/state.ts#BatonState.startAssignment`、`src/core/ticket-tools.ts#ticketList`。

**Interfaces:** Consumes: Task 2、5。Produces: `Scheduler.claim(runId: string, taskId: string, requestId: string): Promise<Claim>`、`Scheduler.settle(frame: StatusFrame): Promise<RunView>`。`Claim` 绑定尝试 ID、执行方、运行版本和角色，不含用户输入。

- [x] RED：`oneClaim` 并发两次点击只返回一次有效派发；一名审查员完成另一名失败或待答时 `next.ready === false`；末步应红。
- [x] GREEN：发起前持久化认领，校验依赖和所有活跃写租约；在同一串行更新中结算和解锁，按尝试处理失败与取消。只存当前最小状态及去重标识，禁止把旧 `ticketList` 的 subject 写入。
- [x] 验证：`pnpm exec vitest run tests/workbench/scheduler.test.ts` → 同请求幂等，跨运行写冲突被挡，双成功只触发一次汇合。

### Task 7: 在回执丢失、取消和重启后安全恢复

**Files:** Create: `src/workbench/schedule/recovery.ts#reconcile`、`src/workbench/schedule/reports.ts#acceptResult`；Modify: `src/workbench/schedule/scheduler.ts#Scheduler.settle`；Test: `tests/workbench/recovery.test.ts#lostReceipt`。锚点 `src/core/protocol.ts#Protocol.onTurnEnded`、`src/core/report-schema.ts#parseReport`。

**Interfaces:** Consumes: Task 6、`Observation`（受确认的尝试、运行代次、执行实例、状态、序号）。Produces: `reconcile(claim: Claim, observation: Observation): Decision`、`acceptResult(claim: Claim, frame: StatusFrame): Decision`，决策限定接纳、忽略、待核实或拒绝。

- [x] RED：RF1 `lostReceipt` 模拟认领前、认领后、启动后、结算后崩溃；断言恢复总启动次数不超过 1，合法迟到结果被接纳一次。运行末步应红。
- [x] GREEN：先核对身份、来源和进程代次；无证据时显示未知并保留占用，禁止改派。显式取消需证明停止，重试必须原尝试已结算且生成新 ID。失败和未知不能伪装成完成。
- [x] 验证：`pnpm exec vitest run tests/workbench/recovery.test.ts` → 旧回报、不明停止、重复回报和损坏快照分别受控，无消息/报告正文持久化。

### Task 8: 本机原会话启动、状态回传和 tmux 定位

**Files:** Create: `src/workbench/execution/local.ts#LocalExecutor`、`src/workbench/execution/tmux.ts#focusOrigin`、`src/workbench/execution/status-channel.ts#bindAttempt`；Modify: `src/workbench/service.ts#serveWorkbench`；Test: `tests/workbench/local.test.ts#paneReuse`。锚点 `src/runners/registry.ts#RunnerRegistry.start`、`src/core/ask-user.ts#AskUser.ask`。

**Interfaces:** Consumes: Task 2、6、7。Produces: `Executor.start(claim: Claim): Promise<Receipt>`、`observe(ref: Ref): Promise<Observation>`、`cancel(ref: Ref): Promise<Observation>`、`focusOrigin(origin: Origin): Promise<FocusResult>`；`CliAdapter` 定义能力、受控启动参数及精确接续参数。

- [x] 【待验证】先用隔离 tmux 服务、伪交互程序检验独立服务退出/重连、会话与窗格定位、不靠录屏传状态。若无法证明跳转，只返回未定位，不用最近会话替代。外部系统终端必须提供受支持的用户主动进入路径。
- [x] RED：RF2 `paneReuse` 断言窗格 ID 复用或进程更换不能接收旧身份，两个候选要求选择，窗口断开不停止任务。末步应红。
- [x] GREEN：实现仅本机、每尝试鉴别的状态通道和受控会话入口。将会话范围的状态通知与原生 CLI 对接；保留 `source + sessionId + processEpoch` 绑定，以 `attemptId + seq` 去重，进程存在不等于执行中。受支持的生命周期接口或由作者批准的流程组件只送结构化结果码、所需动作及产物句柄。需额外持久通知时给出确认、取消与卸载路径，不能自动改动宿主 Hook。无头单元回到协调会话。无 tmux 时给准备指引，不接管用户终端。
- [x] 验证：`pnpm exec vitest run tests/workbench/local.test.ts` → 使用测试专属 socket 的 tmux 往返、未知进程、拒绝错误身份、关闭界面后的原任务存活均通过。

### Task 9: 接入 Claude Code 与 Codex 并保留根角色限制

**Files:** Create: `src/workbench/execution/claude.ts#ClaudeSession`、`src/workbench/execution/codex.ts#CodexSession`、`scripts/workbench/session-check.mjs#checkSession`；Test: `tests/workbench/claude-codex.test.ts#exactSession`。锚点 `src/runners/claude.ts#ClaudeRunner`、`src/runners/codex.ts#CodexRunner`。

**Interfaces:** Consumes: Task 8 `CliAdapter`。Produces: `ClaudeSession`、`CodexSession` 及 `checkSession(id, mode)`，默认仅使用假进程，真实路径需单独授权。

- [x] RED：`exactSession` 验证给定 ID 而非最近会话、取消不发起新任务、Codex 不能被配置为要求 `rootSafe` 的根。运行末步应红。
- [x] GREEN：【待验证】按实际版本验证会话 ID、生命周期通知、等待信号与 CLI 能力；分别尝试 `--resume <id>`、`resume <id>` 的受控接续，不用 `--last`。只在当前运行范围传递状态授权，不调用旧全文日志接口。
- [x] 验证：`pnpm exec vitest run tests/workbench/claude-codex.test.ts tests/runners/argv.test.ts` → ID、权限和参数不回退；获准后对两种 CLI 分别实测开始、待答、回到原会话、完成。缺状态通道列为未通过。

### Task 10: 接入 Pi 和 Antigravity，并验证四种 CLI 的能力差异

**Files:** Create: `src/workbench/execution/pi.ts#PiSession`、`src/workbench/execution/agy.ts#AgySession`、`src/workbench/execution/capabilities.ts#capabilitiesFor`；Modify: `scripts/workbench/session-check.mjs#checkSession`；Test: `tests/workbench/pi-agy.test.ts#capabilityMatrix`。锚点 `src/runners/pi.ts#PiRunner`、`src/runners/types.ts#Runner`。

**Interfaces:** Consumes: Task 8、9。Produces: `capabilitiesFor(id: CliId, version: string): Capabilities`，覆盖发现、发起、精确接续、状态、等用户、跳转、根角色及安全退出。

- [x] RED：`capabilityMatrix` 拒绝 Pi 模糊短 ID、agy 未知版本假报能力、无事件时推断成功；运行末步应红。
- [x] GREEN：【待验证】实测 `pi --session` 与 `agy --conversation` 的精确定位，验证工具安装与状态来源分离；无经验证 `rootSafe` 不宣称可作根。四个 ID 适配器由同一映射表选择。
- [x] 验证：`pnpm exec vitest run tests/workbench/pi-agy.test.ts tests/runners/lifecycle.test.ts` → 四种能力分别可判定；获准后分别验证真实等待、恢复和跳转。不能安全获得事件时禁用对应能力，不解析聊天记录。

### Task 11: 打通不依赖 Orca 的团队执行与人工待办

**Files:** Create: `src/workbench/execution/coordinator.ts#startRun`、`src/workbench/execution/handoff.ts#resolveArtifact`；Modify: `src/workbench/service.ts#serveWorkbench`、`src/workbench/execution/local.ts#LocalExecutor.start`；Test: `tests/workbench/no-orca.test.ts#localTeam`。锚点 `src/core/protocol.ts#Protocol.onTurnEnded`、`src/runners/registry.ts#RunnerRegistry.start`。

**Interfaces:** Consumes: Task 5–10。Produces: `startRun(plan: RunPlan, requestId: string): Promise<RunView>`、`resolveArtifact(ref: Ref, handle: string): AuthorizedLocation`；本机执行器只传授权引用，正文在原会话内交接。

- [x] RED：`localTeam` 在 Orca 不存在、PATH 无 Orca 且禁止调用其进程的环境模拟主会话、开发和两个独立复核；断言一项等人时下游不启动。末步应红。
- [x] GREEN：绑定每运行唯一执行方；协调会话以已批准的任务引用分配角色，限制可读产物在授权根内，只有原会话完成答复才继续。支持并发上限、取消确认、失败后显式重试和重新附着。拒绝原流程不允许的转派。
- [x] 验证：`pnpm exec vitest run tests/workbench/no-orca.test.ts tests/e2e/final-regressions.test.ts` → 双审均独立、只汇合一次；授权后验证无 Orca 真实本地协作。若上游 Super-X 仍强制内联，先核实作者可分发接入契约，禁止绕过既有手动与权限边界。

### Task 12: 直接对接 Orca 原生协调会话

**Files:** Create: `src/workbench/execution/orca.ts#OrcaExecutor`、`src/workbench/execution/orca-receipt.ts#parseReceipt`；Modify: `src/workbench/execution/coordinator.ts#startRun`；Test: `tests/workbench/orca.test.ts#oneOwner`。锚点 `src/core/protocol.ts#Protocol.onTurnEnded`、`src/core/ticket-tools.ts#ticketList`。

**Interfaces:** Consumes: Task 7、8、11。Produces: `OrcaExecutor implements Executor`、`parseReceipt(raw: unknown, claim: Claim): Receipt`，本地 Ref 映射 Orca 的运行、任务、派发及会话身份。

- [x] 【待验证】从非 Orca 桌面进程验证支持的原工作区定位、真正的协调会话入口、状态回传和终端切换。根据同机匹配版指南；不能借用别人的 `--from`，不能消费原协调者邮件。不具备合法身份时提示用户进原会话，禁止伪造成功。
- [x] RED：`oneOwner` 覆盖重名目录、异机同名、未观察到首轮、回执丢失和重复结果；断言 `local.start` 调用次数 0。末步应红。
- [x] GREEN：按本机唯一地址和受支持命令进入协调会话，监督任务与回报归 Orca。仅取允许的元信息，状态面板不取终端正文；恢复按原请求标识和当版契约处理。获准点击才切换目标标签。
- [x] 验证：`pnpm exec vitest run tests/workbench/orca.test.ts` → 未知不重发、无身份不启动、结果归属正确；获准后一条真实 Orca 交接得到结果并返回原标签，不能替代 Task 11。

### Task 13: 将原版 Magpie 用作唯一公共资源入口

**Files:** Create: `src/workbench/resources/magpie.ts#readInventory`、`src/workbench/resources/ownership.ts#applyResource`；Test: `tests/workbench/magpie.test.ts#ownerOnly`。锚点 `src/runners/mcp-config.ts#writeMcpConfig`、`src/core/preset.ts#loadPresets`。

**Interfaces:** Consumes: Task 2、4、10。Produces: `readInventory(): Promise<Inventory>`、`applyResource(ref: ResourceRef, approval: Approval): Promise<ApplyResult>`；区分未连接、已登记、已应用、已验证和不支持。

- [x] 【待验证】对照本机版本帮助和受支持接口，用隔离替身确认发现、预览、分发、复核与恢复的能力。无接口时只打开原管理入口，不直接修改文件或暴露配置正文。
- [x] RED：`ownerOnly` 验证无 Magpie 时不清库、不启用受管 Skill，已挂载不冒充可用，Serena 不经 Hub，direct/共享/本机限制保持。末步应红。
- [x] GREEN：仅读非敏感引用，用户确认后交由所有者管理，重新读取确认结果。缺失时提供安装引导。不得把旧节点临时 MCP 配置作为全局分发方式。
- [x] 验证：`pnpm exec vitest run tests/workbench/magpie.test.ts` → 导入失败不留下第二份配置，权限和全局开关不放宽。

### Task 14: 汇总全局 Agent 状态而不记录会话

**Files:** Create: `src/workbench/board/observe.ts#mergeObservations`、`src/workbench/board/discovery.ts#discover`、`src/workbench/board/view.ts#boardRows`；Modify: `src/workbench/service.ts#serveWorkbench`；Test: `tests/workbench/board.test.ts#noTranscript`。锚点 `src/core/events.ts#EventLog.onAppend`、`src/tui/workspace.ts#teamRows`（未提交，仅作隔离参考）。

**Interfaces:** Consumes: Task 1、8、10–12。Produces: `discover(): Promise<Observation[]>`、`mergeObservations(rows: Observation[], now: number): BoardState`、`boardRows(state: BoardState): BoardRow[]`。

- [x] RED：RF3 `noTranscript` 注入独有标记到标题、正文、stderr 和嵌套字段，断言窗口、缓存、错误输出无标记，观察器从未打开会话日志。末步应红。
- [x] GREEN：优先结构化原生事件、当前受控会话元信息，外部只知进程时仅标存在。按实例与观测时间去重，过期为未知，等用户和等上级分开；不枚举命令参数。缺安全来源则能力降级，不收全文再丢弃。
- [x] 验证：`pnpm exec vitest run tests/workbench/board.test.ts` → 三来源重合、同名不同身份、乱序和超时测试通过；四种 CLI 的真实覆盖另逐项记载。

## 第二批：让新手完成第一个真实需求

### Task 15: 从配置包导入或从本机整理团队

**Files:** Create: `src/workbench/config/import.ts#previewConfig`、`src/workbench/config/team.ts#saveTeam`、`src/workbench/config/discover.ts#collectLocal`；Test: `tests/workbench/config.test.ts#twoEntries`。锚点 `src/core/preset.ts#loadPresets`、`src/core/identity.ts#identityText`。

**Interfaces:** Consumes: Task 5、10、13、`Source=package|local`。Produces: `previewConfig(source: Source, selection: Selection): Promise<ConfigDiff>`、`saveTeam(diff: ConfigDiff, approval: Approval): Promise<Team>`；配置包只含版本化声明及资源引用。

- [x] RED：`twoEntries` 对两入口各自生成可用团队；拒绝嵌套凭据、脚本字段、无效资源和预览后源已变化；验证取消不写入。末步应红。
- [x] GREEN：只读用户选定范围，区分新增、冲突、不可迁移项和负责工具。按许可保存 Baton 偏好，需外部更新的经管理者确认；未完成时保持前版有效。原模板编辑不改变运行快照。
- [x] 验证：`pnpm exec vitest run tests/workbench/config.test.ts tests/core/preset.test.ts` → 两种入口互不依赖，拒绝自动覆盖宿主，角色、并发、工具与实际模型状态可区分。

### Task 16: 检查项目、准备 graphify 和原生工具

**Files:** Create: `src/workbench/tools/project.ts#probeProject`、`src/workbench/tools/graphify.ts#prepareGraph`、`src/workbench/tools/install.ts#planInstall`；Test: `tests/workbench/project.test.ts#perRoot`。锚点 `src/core/paths.ts#resolvePaths`。

**Interfaces:** Consumes: Task 4、13、15。Produces: `probeProject(root: string): Promise<ProjectReadiness>`、`prepareGraph(project: ProjectRef, approval: Approval): Promise<GraphStatus>`、`planInstall(id: ToolId): InstallPreview`。

- [x] RED：`perRoot` 断言主仓与 linked worktree 的索引和绑定不同，未安装/无图/过期/不可查询各自显示；预览不安装、不联网、不自动建图。末步应红。
- [x] GREEN：规范化根，逐项解释依赖；提供 graphifyy、Serena、Magpie、tmux 和所选 CLI 的准备入口。graphify 缺图仅显式本地 `extract . --code-only`，过期走 `update .`，最后真实查询；不自动做语义抽取。Serena 状态调用 Task 19 接口前只显示待核验。
- [x] 验证：`pnpm exec vitest run tests/workbench/project.test.ts` → 非项目根、超限、同名工作区、可选工具缺失均不误触发；获准的样例项目验证缺图到可查询。

### Task 17: 把 Super-X 入口、审批和待办接到两个执行方

**Files:** Create: `src/workbench/flows/gates.ts#availableActions`、`src/workbench/flows/progress.ts#readProgress`、`src/workbench/flows/actions.ts#requestStage`；Modify: `src/workbench/service.ts#serveWorkbench`；Test: `tests/workbench/flow-actions.test.ts#manualOnly`。锚点 `src/core/ask-user.ts#AskUser.ask`、`src/core/protocol.ts#Protocol.onTurnEnded`。

**Interfaces:** Consumes: Task 4、11–13、15、16。Produces: `readProgress(project: ProjectRef, flowId: string): Promise<StageView[]>`、`availableActions(stage: StageView): ActionId[]`、`requestStage(action: StageAction): Promise<Receipt>`。

- [ ] RED：`manualOnly` 用两份同目录计划，断言旧 12/12 不认领新计划、审批失效不能开发、独立评审不强制先开规划、未答复不推进。运行末步应红。
- [ ] GREEN：【待验证】按发行入口能力核实 `plan-progress.py status` 与阶段凭证；严格绑定项目、计划、版本和运行。只读取必要状态，不取会话/审批正文。入口由本人在原会话触发，外部成功前显示等待，拒绝或超时不代批。
- [ ] 验证：`pnpm exec vitest run tests/workbench/flow-actions.test.ts` → 缺资产、手动启动、撤回、失败重连和结果关联按规则处理。

### Task 18: 接通桌面首页、团队、流程、CLI 调度和待办看板

**Files:** Create: `desktop/ui/onboarding.js#renderSetup`、`desktop/ui/team.js#renderTeam`、`desktop/ui/flow.js#renderFlow`、`desktop/ui/board.js#renderBoard`、`desktop/ui/resources.js#renderResources`、`desktop/ui/commands.js#dispatchAction`；Modify: `desktop/ui/app.js#mount`、`desktop/ui/app.css`、`desktop/bridge.go#Bridge.Call`、`src/workbench/service.ts#serveWorkbench`；Test: `tests/workbench/desktop.test.ts#firstTask`、`desktop/bridge_test.go#TestActionScope`。

**Interfaces:** Consumes: Task 3、13–17、`RunView` 和 `BoardRow[]`。Produces: `mount(root, bridge)`；用户操作只经 `dispatchAction(id, ref)` 白名单到当前项目；展示同一 Ref 的阶段与派发视图。锚点 `src/tui/App.tsx#App`、`src/tui/workspace.ts#teamRows`（后者仅参考）。

- [x] RED：`firstTask` 用界面状态及实际 Bridge 验证新手前进/返回、离线预览、模板选择、独立评审、重复点击、切换工作区、等人跳转和找不到会话。末步应红。
- [x] GREEN：首屏围绕开始一次工作而非设置列表；把检查环境、复用团队、发起评审和返回待办做成受控操作。展示真实/模拟及缺项原因、键盘焦点、缩放、非颜色状态。没有对话页、日志页或任意执行器。
- [x] 验证：`pnpm exec vitest run tests/workbench/desktop.test.ts`、`go -C desktop test ./...` → 状态一致，动作可追到原运行；获准后用干净和已配环境各走一次真实流程，分别核验本地和 Orca，留无正文结果，不以 DOM 替代实机。

## 第三批：Serena 自主管理与安全交接

### Task 19: 实现完全只读的 Serena 检查和新机准备

**Files:** Create: `src/workbench/serena/inventory.ts#inspectReadOnly`、`src/workbench/serena/runtime.ts#prepareRuntime`、`resources/workbench/serena/runtime.lock.json`；Modify: `src/workbench/tools/project.ts#probeProject`；Test: `tests/workbench/serena-inventory.test.ts#offlineVolume`。锚点 `src/core/paths.ts#resolvePaths`、`src/runners/mcp-config.ts#writeMcpConfig`，本仓没有既有 Serena 管理后端。

**Interfaces:** Consumes: Task 16、用户选择的项目、经审批的只读运行时描述。Produces: `inspectReadOnly(root: string): Promise<SerenaFacts>`、`prepareRuntime(preview: InstallPreview, approval: Approval): Promise<RuntimeCheck>`。

- [x] 【待验证】核实独立管理源版本、可合法分发的 Python 3.13、固定 Serena 与证书资源、哈希、宿主及 arm64 依赖。没有确认来源时只做指引，不复制当前机器的运行时或秘密。
- [x] RED：RF4 `offlineVolume` 模拟临时 ENOENT、重复端口、半登记与无权限，断言无停服、注销、镜像写入、修复或自动重登。末步应红。
- [x] GREEN：不调用会写入的旧 `snapshot`/`inspect`。区分准入、进程、宿主实际接入和语义验证；外部不可用只报未知。确认后分阶段安装并复查版本和文件完整性，保留此前可用版本。
- [x] 验证：`pnpm exec vitest run tests/workbench/serena-inventory.test.ts` → 隔离目录读前读后内容一致；新机安装另需用户批准与无 Proxy RS 的环境验证。

### Task 20: 迁入 Serena 管理核心、兼容 CLI 和原生确认界面

**Files:** Create: `src/workbench/serena/manager.ts#SerenaManager`、`src/workbench/serena/cli.ts#runNative`、`src/workbench/serena/hosts.ts#previewBindings`、`desktop/ui/serena.js#renderSerena`、`desktop/confirm.go#ConfirmAction`；Modify: `src/workbench/service.ts#serveWorkbench`、`desktop/ui/app.js#mount`、`scripts/workbench/package.mjs#packageLocal`；Test: `tests/workbench/serena-manager.test.ts#confirmedRoot`、`desktop/confirm_test.go#TestStalePreview`。锚点 `src/runners/mcp-config.ts#writeMcpConfig`、`src/core/socket-server.ts#CoreServer.setTools`。

**Interfaces:** Consumes: Task 19、经原仓核验并授权提供的独立管理核心发布物与共享类型。Produces: `SerenaManager.preview(root: string): Promise<Preview>`、`execute(action: NativeAction, approval: Approval): Promise<NativeResult>`、`runNative(argv: string[]): Promise<number>`。UI 和命令共用同一核验路径。

- [x] RED：`confirmedRoot`、`TestStalePreview` 断言 30000 文件可预览、30001 拒绝；跳转软链、确认后指纹改变、跨根复用、并发写、未停先注销均拒绝。运行末步应红。
- [x] GREEN：接入已有原生登记、锁、服务控制、迁移/回退、白名单、仅对归属项目的宿主连接与旧 CLI 兼容。白名单仍由受权 UI 显式操作。区分外部 Hook 维护的 Antigravity，保留他人 MCP；本机回环信任提示、语言成本与原生确认都保留。缺独立核心交付物时不得读取其他仓源码拷贝顶替。
- [x] 验证：`pnpm exec vitest run tests/workbench/serena-manager.test.ts`、`go -C desktop test ./...` → 预览、拒绝/批准、启停、重启、受控注销和锁互斥可验；经授权用独立测试项目重连后查真实符号，不能只测端口。

### Task 21: 交接 CLI 与登录恢复，验收后退役旧管理方

**Files:** Create: `src/workbench/serena/takeover.ts#planTakeover`、`src/workbench/serena/resume.ts#resumeDesired`、`desktop/ui/takeover.js#renderTakeover`、`docs/workbench/serena-handoff.md#交接及回退`；Modify: `desktop/ui/serena.js#renderSerena`、`src/workbench/serena/cli.ts#runNative`、`src/workbench/service.ts#serveWorkbench`；Test: `tests/workbench/takeover.test.ts#oneManager`。锚点 `src/cli.ts#createRuntime.close`、`src/core/paths.ts#resolvePaths`；外部边界见 spec §6 的只读回报。

**Interfaces:** Consumes: Task 19、20、旧管理方已停写的可验证事实。Produces: `planTakeover(facts: SerenaFacts, previous: OwnerFacts): TakeoverPlan`、`applyTakeover(plan, approval): Promise<Receipt>`、`rollbackTakeover(receipt, approval): Promise<NativeResult>`、`resumeDesired(): Promise<NativeResult>`。

- [x] RED：RF4 `oneManager` 覆盖旧版再次启动/更新、双恢复项、交接中断和主动停用项；断言没有停写证明只允许预览，任一失败可还原且绝不双写。末步应红。
- [x] GREEN：记录前态并核对后续写入归属。分开已有逐项目服务标识与唯一登录恢复项；新执行器不能引用 Proxy RS 的 App 包。沿用原登记、端口、期望状态、索引、锁和本机白名单。先停写旧方，再切 CLI 与恢复项；回退反向操作，不覆盖之后产生的合法变化。
- [x] 跨仓交接条件：Proxy RS 在自己的准入与变更流程中先禁启动覆写；Baton 无旧应用独立验证和回退演练后，才拆出共用 `isSerenaSender` 并保留用例，移除专属管理界面、分发、恢复与构建，复测意图路由及外部钩子、同步归属说明。未拿到两边证据不得宣称退役。此任务不授权直接修改其他仓或本机登录项。
- [x] 验证：`pnpm exec vitest run tests/workbench/takeover.test.ts` → 模拟每个中断点均保留可恢复版本；真实重登、重启旧方后零覆盖、注销及回退在独立授权环境逐项记录，未验证不切换。

## 第四批：私人知识、单发布端和可分发交付

### Task 22: 选择个人记忆、项目记忆和 Obsidian 内容

**Files:** Create: `src/workbench/knowledge/sources.ts#collectSelection`、`src/workbench/knowledge/obsidian.ts#noteLink`、`src/workbench/knowledge/magpie.ts#memoryExport`；Test: `tests/workbench/knowledge.test.ts#scopedVault`。锚点 `src/consensus/store.ts#ConsensusStore.query`、`src/core/paths.ts#resolvePaths`。

**Interfaces:** Consumes: Task 13、15、用户明确选择的 Markdown、Vault、原生记忆及便携配置。Produces: `collectSelection(scope: Scope): Promise<PortableSet>`、`noteLink(binding: Binding, relative: string): URL`、`memoryExport(scope: Scope): Promise<PortableSet>`。

- [x] 【待验证】先验证 Magpie 受支持的无密钥、无用量、无登录态导入导出，以及恢复的合并语义；无法安全拆分则阻断该来源并说明。验证 Obsidian URI 与已有同步目录冲突，不把共识查询当作私人记忆导出。
- [x] RED：`scopedVault` 断言整库与选中子目录只计一次，拒绝软链越界、私密目录、插件、缓存、未选来源和双同步。末步应红。
- [x] GREEN：按来源、逻辑 ID、相对路径和内容摘要去重；附件需通过大小及类型检查，超限明确列出。仅在用户动作打开对应笔记，正确编码特殊字符。不读取 CLI 私有历史。
- [x] 验证：`pnpm exec vitest run tests/workbench/knowledge.test.ts` → 单目录、整库、新机换根、大小写和 Unicode 冲突均有可核实结果。

### Task 23: 生成可校验、可恢复的加密快照

**Files:** Create: `src/workbench/sync/snapshot.ts#sealSnapshot`、`src/workbench/sync/portable.ts#portableConfig`、`desktop/secrets.go#KeyStore`；Test: `tests/workbench/snapshot.test.ts#sealedOnly`、`desktop/secrets_test.go#TestLocalOnly`。锚点 `src/core/events.ts#EventLog.append`、`src/core/state.ts#BatonState.createTicket`。

**Interfaces:** Consumes: Task 22 的 PortableSet 与只存在本机的密钥句柄。Produces: `sealSnapshot(set: PortableSet, key: KeyRef): Promise<SealedSnapshot>`、`openSnapshot(blob: SealedSnapshot, key: KeyRef): Promise<PortableSet>`。结构版本、加密清单、认证分块与上一份有效快照分开。

- [x] RED：RF3 `sealedOnly` 检查密钥、绝对配置路径、正文标记、端口、会话、设备授权未进入可携带配置；错密钥、缺块、重排和篡改均不替换可用版本。末步应红。
- [x] GREEN：只接受枚举允许字段，用户明确选定的笔记内容和配置分开。采用成熟库的认证加密、带随机盐的口令派生、每块独立随机数及版本/次序绑定，限制解包资源。密钥与设备授权放系统钥匙串，不随包移动，诊断不回显敏感原文。
- [x] 验证：`pnpm exec vitest run tests/workbench/snapshot.test.ts`、`go -C desktop test ./...` → 往返字节一致、篡改无落地、拒绝不安全配置，失败保留旧快照。

### Task 24: 实现私有仓库接收与唯一发布授权

**Files:** Create: `src/workbench/sync/github.ts#GitHubStore`、`src/workbench/sync/publisher.ts#authorizePublish`、`src/workbench/sync/transfer.ts#transferOwner`；Test: `tests/workbench/publisher.test.ts#stalePublisher`。锚点 `src/core/state.ts#BatonState.startAssignment`（只借鉴尝试归属，非同步接口）、`src/core/paths.ts#resolvePaths`（本机授权隔离）。

**Interfaces:** Consumes: Task 23、`PrivateStore` 测试替身与隔离授权。Produces: `fetchHead(): Promise<RemoteHead>`、`authorizePublish(owner: OwnerProof, expected: RemoteHead): WritePermit`、`publish(snapshot: SealedSnapshot, permit: WritePermit): Promise<RemoteHead>`、`transferOwner(request: TransferRequest): Promise<OwnerProof>`。

- [x] 【待验证】先核对专用私库的远端权限能否证明旧写权限撤销、当前独立设备身份、唯一写入者及条件提交。只在获准的测试环境验证。单机开关、共享 PAT、文件锁或 HEAD 比较均不能代替独占授权。若无法证明，只交付接收/预览且明确发布未通过，不能另建远端中介或偷偷放宽要求。
- [x] RED：RF5 `stalePublisher` 断言未授权、公共库、双端竞争、离线旧机恢复、旧授权撤销失败、版本变化都不能误写；接收端所有写方法调用次数为 0。运行末步应红。
- [x] GREEN：仅接收为默认，专用私库与 Magpie 同步目标不可重叠，空库初始化单独确认。先撤再授、远端复核所有者代次和预期版本；测试替身必须独立于客户端校验写入身份和有效代次。真实私库先验证独立设备凭据可撤销和权限可枚举性，再验证不可回退的所有者标记与 `expectedHeadOid` 条件更新。历史快照中不能含设备写凭据。条件发布完整密文及清单，响应不确定先读回，不盲重试。可停发至无发布者，无设备心跳写入。
- [x] 验证：`pnpm exec vitest run tests/workbench/publisher.test.ts` → 两台替身仅一个有效写入者，旧写入被拒绝；真实权限与条件提交须另验，不运行代理侧远程写命令。

### Task 25: 从新设备恢复并保留本地差异

**Files:** Create: `src/workbench/sync/restore.ts#planRestore`、`src/workbench/sync/bindings.ts#bindDestination`、`src/workbench/sync/auto.ts#syncOnce`；Test: `tests/workbench/restore.test.ts#preserveLocal`。锚点 `src/core/paths.ts#resolvePaths`、`src/consensus/store.ts#ConsensusStore.query`。

**Interfaces:** Consumes: Task 22–24、上次有效基线、本机绑定与本地变动。Produces: `planRestore(base: Manifest, local: Manifest, remote: Manifest): RestorePlan`、`bindDestination(id: string, root: string): Binding`、`syncOnce(policy: SyncPolicy): Promise<SyncResult>`。

- [x] RED：`preserveLocal` 覆盖未改直接接收、本地新增、双改、远端删除、同一仓多个检出、同名 Vault、下载中断；断言未绑定只暂存，所有冲突不静默覆盖。末步应红。
- [x] GREEN：校验完整密文后按来源暂存，首次由用户确认目标，已绑定且目标身份未变才自动恢复。冲突保留两份或删除标记；部分失败可按来源重试，未成功不推进该基线。切换发布端先预览，不自动发布旧私有差异。定时操作互斥、可暂停且无账号时不启动。
- [x] 验证：`pnpm exec vitest run tests/workbench/restore.test.ts` → 断网恢复、改名改根、错误解密和冲突重试不丢文件，不写入新机准入配置。

### Task 26: 将知识、同步及设备切换接入独立桌面

**Files:** Create: `desktop/ui/knowledge.js#renderKnowledge`、`desktop/ui/sync.js#renderSync`、`desktop/ui/devices.js#renderDevices`；Modify: `desktop/ui/app.js#mount`、`desktop/ui/commands.js#dispatchAction`、`src/workbench/service.ts#serveWorkbench`、`desktop/bridge.go#Bridge.Call`；Test: `tests/workbench/private-setup.test.ts#newMac`。锚点 `src/tui/App.tsx#App`、`src/core/events.ts#EventLog.onAppend`。

**Interfaces:** Consumes: Task 18、21–25。Produces: `renderSync(view: SyncView)`、`renderKnowledge(view: SourceView)`、`renderDevices(view: OwnerView)`；只展示来源、绑定、权限、最近有效版本、冲突项及可执行动作。

- [x] RED：`newMac` 断言不连仓库也能使用内置流程；配置私库后首次仅接收，未解密不应用；转移中、旧设备丢失和冲突必须明确提示。运行末步应红。
- [x] GREEN：提供范围预览、连接授权、恢复、冲突处理、停止发布和设备交接操作；任何密码不进前端持久化、URL、错误详情或诊断。不能用同步成功代替 Agent 已配置，恢复后重做环境检查。
- [x] 验证：`pnpm exec vitest run tests/workbench/private-setup.test.ts`、`go -C desktop test ./...` → 双端替身恢复完整，零误写，无个人仓库也能工作。

### Task 27: 验收本机测试包，独立核验新手发行条件

**Files:** Create: `scripts/workbench/release-check.mjs#verifyRelease`、`docs/workbench/acceptance.md#验收矩阵`；Modify: `scripts/workbench/package.mjs#packageLocal`、`desktop/NOTICE.md#来源`、`package.json#scripts`；Test: `tests/workbench/release.test.ts#failClosed`。锚点 `tests/e2e/final-regressions.test.ts#runtime`、`src/cli.ts#createRuntime.close`。

**Interfaces:** Consumes: Task 1–26、产物清单和独立实机结果。Produces: `verifyRelease(app: string, evidence: Acceptance): ReleaseVerdict`，区分本地可运行、真机验收未完成、可分发。绝不自动发布。

- [x] RED：`failClosed` 对漏签子组件、调试标识、缺版本或许可证、捆绑作者路径、缺公证和用模拟数据顶替实测判不可分发。运行末步应红。
- [x] GREEN：固定构建输入、签名校验和产物指纹；分别记录 Apple Silicon 新机、已有配置机、原服务停用/重登、四种 CLI、无 Orca 双审和直接 Orca、知识恢复与旧 CLI/TUI 兼容证据。排除敏感内容；无授权时仅验证本地包，禁止签名、提交公证或发布。
- [x] 验证：`pnpm exec vitest run tests/workbench/release.test.ts`、`pnpm build`、`go -C desktop test ./...`、`pnpm workbench:package` → arm64 主程序和嵌套运行时可验证；授权后的正式产物另验 `codesign --verify --deep --strict`、`xcrun stapler validate`、`spctl --assess --type execute`（均追加实际 App 路径）与真实干净机首次打开。缺项明确阻断发行，最终回归由 `/super-dev` 单独执行。

## 覆盖、回退与交付边界

| 设计 | 任务 | 失败时保留什么 |
|---|---|---|
| A 桌面与两种调度 | 1–3、5–12、27 | 原 CLI、原任务和待核对尝试；不向另一执行方自动重发 |
| B 工具、Serena 接管 | 16、19–21 | 原服务、数据、期望状态和唯一所有者；没有原仓交接凭据时不切换 |
| C 内置 Super-X | 4、13、17 | 前版已核验资源及用户偏好，不用半个包启用 |
| D 团队和配置 | 5、15、18 | 前版团队和原宿主配置 |
| E Magpie 资源 | 13、15、18 | 原版管理权和原库；失联不清空 |
| F 无日志看板 | 1、8–14、18 | 真实可证明的最小状态；不具备证据时显示未知 |
| G 知识与同步 | 22–26 | 最后可解密快照、未改动的本地差异、只读模式 |
| H 流程及调度可视化 | 6–8、11–12、14、17–18 | 原会话、未完成的人工门禁和当前执行者 |

每批验收失败时暂停依赖项；应用本身可回到上一已验证包，不回滚用户文件或伪造迁移完成。新工具接入、同机旧管理方的实际退出、真实私库权限和分发均有各自独立的验收门槛，不与代码计划审批合并。