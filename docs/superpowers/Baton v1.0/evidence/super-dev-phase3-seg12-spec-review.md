# Segment 12 Final Spec Review — Baton v1.0（3d12dc8..4f5d070，68 个提交）

## Scope & Method

- 角色：`final-spec-reviewer`，只看规格符合性：需求有没有覆盖、有没有越界、账本裁决是否站得住、哪些内容不予评判。独立只读：没有跑测试，没有改代码，没有提交，没有派发，也没有看其他审查报告或旧的终审材料。
- 依据：规格 `specs/baton-workbench-spec.md`、计划 `plans/baton-workbench-plan.md`，以及账本 `.superpowers/sdd/baton-workbench-plan/progress.md` 中的 Ruling、Boundary、Isolation 记录（第 5、11、14、18、150–152、189–190、219–220、233、240–261、287–288、317–333、358–359、372–388 行，以及各任务内的 Ruling）。另读了 review package 与 focus brief。
- 分批方式：审查包共 7.9 万行，没有逐行通读。先读规格、计划和账本的裁决与边界；再按 RF1–RF5 和九项核查点，用 graphify 圈定涉及的模块，用 Serena 定位到具体符号，然后按段读取审查包；没有重新计算 diff。读得较少的部分主要是测试文件、桌面样式和 Go 侧细节，具体见 Declined to judge。
- 不算缺陷的已知范围：任务 4、17 未实现；因此任务 18 的流程入口未接入；任务 27 判定不可分发（账本第 387 行）。我核对过界面、文档和发行检查，没有发现声称已具备这些能力的地方。

## Pre-check & Evidence

- P.1：`gates-env.sh env` 通过。WORKSPACE 为 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`，HEAD 为 `4f5d070906b726c562413dca2a786a0ddbbbdd14`（Orca 的 `worktree current/show` 返回同一地址），evidence_mode 为 hook。
- P.3 graphify：`graphify query --help` 退出码为 0。`graph.json` 的修改时间是 1797231544，HEAD 提交时间是 1797231467，图谱比 HEAD 新。
- P.3 Serena：`initial_instructions` 明确返回 `The project with name 'v1.0' at /Users/ma/cache/AI/Baton/.worktrees/v1.0 is activated`，与 canonical 根一致（realpath 相同）。`get_current_config` 未暴露，不算故障。语义健康探针 `find_symbol(relative_path=src/workbench/contracts.ts, name_path_pattern=/parseFrame, include_info=true, max_matches=1)` 返回 `function parseFrame(raw: unknown): StatusFrame`。工具返回中没有 Source URI 字段；因为已拿到明确的项目路径，P.3 第 2 步的补证在这里不适用。
- 证据模式：`evidence-hook.py probe` 结果为 hook，`evidence-context.sh hook-seen 2026-12-14T07:23:34Z` 退出码为 0。工具调用由 hook 写入 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-hook-main.jsonl`。并行的另一个审查会话也写入这个文件，两边的 subagent 字段都是 `main`。下面列出的行号是按本代理独有的调用参数比对出来的。
- 命中行与日志行号（本代理）：S1 → 77、100、102、104、105、113、116、125、126、147、149、162、240、244、251、261、301、302、322、329、335、345、351、376 等；S2 → 101、106、107、111、114、117、118、120、174、245、252、307、308、320、347、367、369；S3（hook 为 `find_referencing_symbols` 的多跳追踪自动标记，同样走 Serena）→ 与 S2 同行；G1 → 76、82、83、84、122、123、124、148、188、197、203–205、216、270、271、297、298、321、328；G2 → 81。门禁类调用（NA）→ 74、75。
- 状态声明（P.5 原文）：

```text
📋 [Phase 3] 证据工具状态声明
- MAIN_REPO_ROOT = /Users/ma/cache/AI/Baton
- WORKSPACE      = /Users/ma/cache/AI/Baton/.worktrees/v1.0
- CURRENT_BRANCH = feature/v1.0
- serena   = ACTIVE
- graphify = ACTIVE
- evidence = hook
- iron-law：命中行摘录 ✅
- 活体探测：serena ✅ / graphify ✅
本 Phase 将按 super-init/iron-law-graphify.md + super-init/iron-law-serena.md 执行。
```

## Review Focus Results

| 项 | 结论 | 依据 |
|---|---|---|
| RF1（任务 7） | 部分满足。不会启动第二个执行者；但如果进程已启动、绑定还没落盘时服务崩溃，原执行者的合法迟到回报会被拒绝，任务卡死（Important 1） | `src/workbench/schedule/scheduler.ts:495` 起先落盘，再交出 `fresh=true`；`src/workbench/execution/coordinator.ts:232` 生成确定性请求号；进程在 `local.ts:1036/1053` 启动，绑定在 `local.ts:1133` 才落盘；`status-channel.ts:476` 起只认内存里的绑定 |
| RF2（任务 8） | 满足 | `tmux.ts` 的 `focusOrigin` 先比对 projectId 和 workspaceKey；`inspectTmuxPane` 比对 tmux 服务 PID 与启动时间、会话/窗口/窗格 ID、窗格 PID 与启动时间，有多个候选时要求用户选择；`status-channel.ts` 的 `verifyRecordLive` 在每次鉴权和回报时都实时核验原进程，发现被替换就吊销 |
| RF3（任务 14、23） | 满足 | `board/observe.ts` 的 `boardObservation` 去掉配置模型和实际模型引用；`service.ts:50` 的 `boardRowSchema` 是严格白名单；状态通道 `reportSchema` 只收枚举值和不透明句柄；快照封存时 `snapshot.ts` 的 `validatePortableSetForSeal` 对便携配置再走一遍 `parsePortableConfigBytes` 严格白名单；运行数据不会进入 PortableSet |
| RF4（任务 19、21，独立复核） | 隔离演练内满足，真实路径默认关闭 | `resume.ts` 的 `classifyProject`：三处来源任一记为 stopped 就跳过；外置盘离线、目录缺失、无权限、软链或状态未知一律保留原状。`resumeDesired`：两方同时管理、多个恢复项、依赖旧 App 包时整体阻断，请求真实执行时拒绝。`inventory.ts` 的 `inspectProjectRoot` 只读，离线卷返回 `offline-or-missing`。`runNative` 在 src 中没有调用方 |
| RF5（任务 24） | 双写被挡住；但接收端不能写和发布保持关闭这两点只靠客户端代码约定（Important 2、3） | `github.ts:1345` 先撤销旧写权再授予新写权；`conditionalPublish` 在服务端核验凭据，并比对代次和 HEAD；问题出在 `github.ts:883`、`:894`、`:1309–1382` |

| 核查点 | 结论与依据 |
|---|---|
| ① 任务 22 的选区与 RF3 | 未见缺陷。这是独立的静态复核，用来弥补同段接手、中途换模型造成的验收不独立。`sources.ts` 的 `collectSelection` 在第一次 await 之前就规划并复制好全部选区；`collectScopedFilesystem` 沿子路径逐级 lstat，不列出同级目录；遇到软链、同步标记或未选来源就拒绝，机器文件则排除；Magpie 选区先锁定，每次等待后再复核；便携配置走严格 schema，封存时再校验一次 |
| ② 任务 24 只认自报的 storeKind | 需要改成不可伪造的登记（Important 2） |
| ③ 任务 27 证据文件的可信边界 | 伪造的证据文件加上真实签名的包，可以被判为可分发（Important 4） |
| ④ 任务 26 的 ipc.ts 超出放行原文 | 偏离合理，不算功能缺陷。严格条目在账本第 374 行"及严格 schema"的放行范围内；新增的 6 个错误码是实现必需的，Go 侧 `desktop/bridge.go:144–172` 的 `allowedErrorCodes` 同步加了同样 6 项，只有追加，没有删除或通配。但账本裁决文本没有提到这些错误码（Minor 1） |
| ⑤ 任务 25 的定时互斥只覆盖单进程 | 当前范围可以接受。`syncOnce` 和 `createAutoSyncController` 在 src 中没有调用方，服务是单实例（任务 2）。接入真实同步前要加跨进程锁（Minor 2） |
| ⑥ 任务 20、21 的 Serena 隔离演练与 RF4 | 满足，见 RF4。真实管理默认关闭：`runtime.lock.json` 是 guidance-only，`resumeDesired` 收到 `realExecutionRequested` 时拒绝 |
| ⑦ 任务 12 的真实 Orca 默认关闭 | 满足。`orca.ts` 的 `OrcaExecutor` 没有注入模拟对象时，`#session()` 抛出 `orca-unverified`；`coordinator.ts` 的 `startRun` 对 orca 后端要求显式传入执行器；`local.ts` 的 `isDisallowedOrcaExecutable` 禁止启动 orca；`service.ts` 的 `main()` 没有接入它 |
| ⑧ 旧 CLI/TUI 与 src/core 的兼容 | 满足（静态核对）。`git log d09ab48..4f5d070` 在 `src/core`、`src/cli.ts`、`src/runners`、`src/tui`、`src/shim`、`src/consensus`、`src/index.ts`、README、docs、examples 和旧测试上没有任何提交；`package.json` 只追加了 `workbench:package` 和 `workbench:release-check` 两条脚本，`bin`、`test`、`build`、`dev` 都没变。没有复跑 `pnpm test`/`pnpm build` |
| ⑨ 真实前提默认阻断，没有联网或真实写入路径 | 满足。`service.ts` 的 `main()` 只调用 `serveWorkbench(home, {})`，桌面动作除 health 外都返回 `action-unavailable` 或静态的"未接入"；同步、恢复、知识模块在产品代码中没有调用方；`secrets.go` 在真实钥匙串未验证时拒绝；`release-check.mjs` 只运行只读命令，带签名参数时拒绝；图谱显示没有模块引入 `node:https/http/tls/dgram/dns`。打包时会把旧的 build 产物移进废纸篓，这是仓库外唯一的写入，符合删除规则 |

## Strengths

- 真实前提默认阻断做得彻底。产品入口没有注入任何处理器，真实发布（`REAL_PUBLISH_VERIFIED=false`）、钥匙串（`RealKeychainVerified() == false`）、Serena 运行时（guidance-only）、Orca（`orca-unverified`）都要显式注入才会启用，界面和文档也如实标明了"未接入"和"测试包不可分发"。
- RF1 的安全一半站得住：认领在同一个持锁事务里先落盘再交出派发权，自动派发用确定性请求号，启动回执未知时保持占用，不改判失败（`coordinator.ts:1266` 起）。
- RF2 的定位与身份校验层层把关：先比项目，再比 tmux 服务、窗格 ID 和进程启动时间，切换焦点后再回查一次。
- RF3 的投影是白名单式的：看板、状态帧、错误码都只保留固定字段，同步包对便携配置做两次严格校验。
- RF4 的演练逻辑覆盖了离线卷、主动停用、两方同时管理、多个恢复项和旧 App 依赖，冲突只隔离到具体目标，不连累其他项目。
- RF5 在模拟私库中由"服务端"自己维护唯一写者、不可回退的代次和 HEAD 条件更新；凭据比对用常量时间比较；响应不确定时先读回远端状态，不盲目重试。
- 旧 CLI 和 TUI 完全没被触碰，新模块都放在 `src/workbench/` 和 `desktop/` 下，符合计划第 21 行的目录约定。

## Issues

### Critical (Must Fix)

无。

### Important (Should Fix)

1. **`src/workbench/execution/local.ts:1133` — 触发：本机执行器已经启动子进程（`local.ts:1053`）或建好 tmux 会话（`local.ts:1036`），但 `await this.#persistBindings()` 落盘完成前服务崩溃或被杀；影响：重启后原执行者的合法迟到回报被拒绝，任务无法取消、无法重试，永久卡住，子进程变成无法关联的孤儿进程，违背 RF1 后半句和规格 A"暂时未知仍接受本次尝试持有者的合法迟到回报"。**
   - 依据：状态通道的绑定元数据只在内存中（`status-channel.ts` 的 `bindAttempt` 只把密钥写到 `attempts/<bindingId>.key`）。重启时 `LocalExecutor.#ensureLoaded` 只从 `local-execution-bindings.json` 恢复，这个尝试没有记录，所以子进程鉴权会在 `status-channel.ts:476` 起的查找中以 `binding-mismatch` 失败。`coordinator.ts:925–928` 看到绑定缺失，只撤销交接授权就跳过，任务停在 running 状态，尝试停在 starting 状态。`LocalExecutor.cancel` 找不到记录，只能返回未验证结果，无法证明进程已停止。重试又要求先结算为 failed 或 cancelled。不会重复派发，安全性仍然满足。
   - 修复建议：启动前先预写一条 launching 绑定，包含 bindingId、sessionId、instanceId、processEpoch、tmux 会话名 `baton-<sessionId>` 和 claimedAt。恢复时用 Baton 私有 tmux 服务里唯一的会话名和窗格启动时间重建身份；无法重建时标为 unknown，并给出有证据的重新关联或放弃入口。补一条在"启动之后、落盘之前"注入崩溃的用例，断言启动次数不超过 1，且迟到回报被接纳一次（或者明确显示 unknown 及原因）。
   - 判定：PLAUSIBLE（静态追踪得出，未运行验证）。

2. **`src/workbench/sync/github.ts:894` — 触发：任何注入的 PrivateStore 只要自报 `storeKind: 'isolated-test-double'`，`isolated-publish-drill` 模式下的 `GitHubStore` 就会交出写接口（`initializeEmptyRepo`、`publish`、`transferOwner`、`suspendPublishing` 都经过 `getInjectedStoreForIsolatedWrite`）；影响："真实发布默认关闭"全靠适配器作者如实填写这个字段，将来接入真实远端的适配器只要标错，就能绕过 `REAL_PUBLISH_VERIFIED=false`，违背规格 G"仅靠客户端开关不能保证单发布者，未满足则不启用发布"，也违背计划任务 24"单机开关不能代替独占授权"。**
   - 依据：账本第 354 行把这一项点名交给终审裁决。目前 src 中没有真实的 PrivateStore，产品代码也没有构造 `GitHubStore` 的地方（Serena 查到的引用只在 sync 目录内部），所以眼下没有可以触发的路径。
   - 修复建议：改成不可伪造的登记。由 `createSimulatedPrivateStore` 把产出的 store 放进模块私有的 WeakSet，写入门禁检查是否在 WeakSet 里，不再比较字符串；让 `storeKind` 只作展示用。补一条"自报 isolated-test-double 的普通对象被拒绝"的用例。
   - 判定：CONFIRMED（代码事实）；目前无法触发。

3. **`src/workbench/sync/github.ts:883` 与 `:1309–1382` — 触发：接收端（receive-only）`GitHubStore` 的公开方法 `getInjectedStoreForReadOnly()` 原样返回带全部写方法的 PrivateStore，而模拟私库的 `revokeDeviceWrite`（`:1309`）、`grantDeviceWrite`（`:1333`）、`suspendPublishing`（`:1363`）请求里不带调用方凭据；影响：接收端只要拿到这个"只读"句柄，就能读出当前写者的 credentialId，撤销它把合法发布端锁死，给任意设备授权，或者直接停发。也就是说，"接收端连设备清单都不能写"这条 RF5 要求只靠客户端代码约定，模拟服务端并没有拦住它，与计划任务 24"测试替身必须独立于客户端校验写入身份和有效代次"不符。**
   - 依据：三个请求接口 `RevokeDeviceRemoteRequest`、`GrantDeviceRemoteRequest`、`SuspendRemoteRequest`（`github.ts:200–217`）都只有 repoKey、目标设备和代次/HEAD 字段。RF5 用例断言的"接收端写方法调用 0 次"证明的是客户端没有调用，不是服务端会拒绝。双写本身仍被"先撤后授"加代次/HEAD 条件更新挡住，所以定为 Important，不是 Critical。
   - 修复建议：把 `getInjectedStoreForReadOnly` 改成 `#` 私有方法，或者只返回由 `getRepoMeta`、`readSnapshotByOid`、`listHistory` 组成的只读视图。给模拟私库的撤销、授权、停发加上调用方鉴权：当前所有者凭据，或者单独的"远端管理员撤销"凭据，用来覆盖旧机丢失的情况。补一条"接收端经底层句柄撤销或授权时被服务端拒绝"的用例。
   - 判定：CONFIRMED（代码事实）；产品入口目前不可达。

4. **`scripts/workbench/release-check.mjs:637` — 触发：`--evidence` 提供的 JSON 声称 `notarized`、`stapled`、`staplerValidated` 都为 true，`tasks.task4Completed`、`tasks.task17Completed` 为 true，七项实机验收都是 `status: 'passed', mode: 'real-device'`，再配上一个真有 Developer ID 签名、开启了 Hardened Runtime、能通过 spctl 的包；影响：`verifyRelease` 会输出 `distributable: true`，也就是"可分发"，即使没做实机验收、没装订、任务 4 和 17 也没完成。这违背规格第 2 节"缺证书、公证授权或验证机时标为未完成分发"，也违背计划任务 27"缺项明确阻断发行"。**
   - 依据：CLI 的 `parseArgs`（`:705` 起）没有打开 `allowStaplerCheck` 的参数，所以默认走 `:637–638` 分支，只核对证据文件就判公证通过。任务完成度（`:648–656`）和实机结果（`:684–694`）也只检查字段格式。证据和产物之间没有任何绑定（没有产物清单指纹或 App 指纹）。账本第 382 行已经点名这一风险。"绝不自动发布"仍然成立，所以这是判定结果可不可信的问题，定为 Important。
   - 修复建议：没有实际运行 `xcrun stapler validate` 时（`allowStaplerCheck=false`），一律加上 `stapler-unvalidated` 阻断，不能只信证据文件。要求证据带上产物清单的 SHA-256，并与实际算出的指纹比对。任务 4、17 的完成度改从计划进度或账本读取，不接受证据自报。实机项要求带验收人，并与产物指纹绑定；做不到的话，就在结论里标明"外部证据自报，未经工具核实"。
   - 判定：CONFIRMED（代码路径）。

### Minor (Nice to Have)

1. **`src/workbench/ipc.ts:106–111` — 触发：任务 26 在计划文件清单之外改了 ipc.ts，新增 6 个错误码（`secret-input-forbidden` 到 `recheck-required`），而账本第 374 行的放行只写了"6 个动作及严格 schema"；影响：代码本身没问题（只有追加，没有删除或通配，Go 侧已同步，没有放宽既有校验），但裁决记录和实际改动对不上，以后审计时会困惑。**
   - 修复建议：在账本补一条裁决，写明这 6 个错误码及各自对应的失败路径。代码不用改。

2. **`src/workbench/sync/auto.ts:121` — 触发：两个独立进程（比如以后另起的 CLI，或第二个服务 home）对同一个 stateDir 或同一个目标库执行 `syncOnce`；影响：`ACTIVE_SYNC_MUTEXES`（`auto.ts:119`）和 `restore.ts` 的 `RESTORE_STORE_LOCKS` 都只在进程内生效，跨进程时可能并发暂存或应用同一个来源。**
   - 依据：目前 src 中没有产品代码调用它们，服务又是单实例（账本第 367–368 行已经说明），所以在本次交付范围内可以接受。
   - 修复建议：接入真实同步前，在 stateDir 下加跨进程独占锁（用 O_EXCL 创建锁文件并记录 PID 和启动时间，或者用 flock）；写入目标根之前同样加锁。

3. **`src/workbench/sync/restore.ts:707` — 触发：恢复到一个已绑定的大型 Obsidian 库（含视频等大附件，或者这次只选了其中一个子目录）；影响：`scanLocalDestinationManifest` 会递归整个绑定根，把每个普通文件全量读进内存来算摘要，不限类型和大小，也不限于本次选区。大库会长时间卡住或内存暴涨，与规格 G 对大附件"保留上一份完整快照、不把半成功报成完成"的稳健性预期不符。不会泄露数据，摘要只在本机计算。**
   - 修复建议：只扫描这个来源选区涉及的路径；改用流式哈希，并沿用任务 22 的大小和类型上限；超限的条目按"本地保留、不参与比较"处理。

## Recommendations

- 接入任何真实远端之前，Important 2 和 3 一起改：门禁用不可伪造的登记，模拟服务端对撤销、授权、停发都核验调用方。否则 RF5 的接收端零写入只在客户端层面成立。
- RF1 的启动预写（write-ahead）建议和任务 7、8 的恢复用例一起补上，把"启动之后、落盘之前"这个崩溃点纳入回归测试。
- 发行判定的证据要和产物指纹绑定；"可分发"结论只能来自工具实测，或者明确标为"人工签署的外部证据"。
- 账本第 387 行已经说明：补做任务 4、17 后，要针对增量重新审查任务 17 的流程入口、任务 18 首页接线和任务 27 发行判定的集成部分。
- 本审查只做了静态核对。任务 12–16、22 由同一段实施并验收，验收不独立；真实宿主、真机和发行条件仍要在获得授权后另行实测。

## Declined to judge

- 代码质量维度（文件过大、`canonicalJson` 和路径校验函数在多个模块重复等）：不属于规格符合性，交给质量评审。
- 测试和构建是否真的通过：说明禁止跑测试，账本记录的 PASS 没有独立复跑。
- 真实机器上的行为（真实 tmux 会话、Gatekeeper、钥匙串、Orca、Magpie、原生 Serena 服务、四种 CLI 的真实会话）：禁止使用真实环境，无法验证；演练结果不能当实测。
- Go 侧 `bridge.go`、`confirm.go`、`secrets.go` 的内部实现：只核对了错误码白名单与 TS 侧是否同步，Go 细节交给质量或安全评审。
- 登录恢复的幂等记录只存在内存中（`resume.ts` 的 `seenLoginSessionSet`，服务重启后丢失）：真实登录恢复没有启用，目前只是隔离演练；做真实实现时必须持久化。
- 旧的 12 个 CLI 任务的实现质量：属于旧规格 `baton-v1.0-spec.md`，本规格明确不继承；这里只核对了工作台提交没有改动它们。
- README 没有介绍独立工作台：规格和计划都没要求更新 README，README 在 d09ab48 之后也没有被改动。
- Proxy RS 侧的停写、`isSerenaSender` 拆分和旧模块退役：属于跨仓变更，规格明确不由 Baton 计划代改。
- 不经 import 的全局网络调用（例如全局 `fetch`）：图谱只覆盖模块导入；为遵守"不用文本搜索冒充结论"的约束，没有用文本搜索补查，标为证据受限。产品入口没有注入任何处理器这一点已经单独确认。

## Assessment

**Ready to merge:** With fixes

**Reasoning:** 在获批的隔离范围内，规格主体是符合的：真实前提默认阻断，旧 CLI 没受影响，RF2、RF3、RF4 成立，已知未完成项也没有被夸大。但还有四项 Important：RF1 在"进程已启动、绑定还没落盘"时崩溃会丢掉合法迟到回报；RF5 的接收端零写入和发布保持关闭只靠客户端约定；发行判定可以被自报证据放行。合入前应修复这四项，或者由执行者逐项明确裁决接受。
