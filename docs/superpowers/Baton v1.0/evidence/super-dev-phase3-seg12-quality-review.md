# Final Quality Review · Segment 12 · Baton Workbench

- 范围：`3d12dc856de385b18b1d3be3a6c5ee777a015df7..4f5d070906b726c562413dca2a786a0ddbbbdd14`，68 个提交，只读审查。按账本，工作台实际范围是 `d09ab48..4f5d070`（任务 1–3、5–16、18–27）；任务 4、17 暂缓。
- 维度：质量（代码、架构、测试、生产就绪度）。审查依据：指定审查包、规格、计划、SDD 账本，以及 Serena 符号查询和 graphify 影响面查询。
- 未做的事：没跑测试和构建，没改代码，没提交，没联网，没看其他审查报告。审查包很大，分批读了相关段落，没有重算 diff。旧 CLI 兼容性用 `git log d09ab48..4f5d070 -- <路径>` 查过提交历史，没有生成新的 diff。
- 门禁：`serena=ACTIVE`。`initial_instructions` 返回的激活项目是 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，和工作区 canonical 根一致；`find_symbol(src/workbench/contracts.ts, /parseFrame)` 返回 `function parseFrame(raw: unknown): StatusFrame`，语义查询正常。`graphify=ACTIVE`，`graph.json` 的修改时间晚于 HEAD 提交，图谱是新的。证据模式为 hook，`hook-seen` 退出码 0。

---

### Strengths

- 边界契约很严。`src/workbench/contracts.ts` 的 `StatusFrame`/`Receipt` 全部用 `z.strictObject` 和枚举原因码，没有自由文本字段，校验失败只抛固定错误（`invalid-status-frame`）。看板投影（`board/observe.ts`、`board/view.ts`）只保留身份、状态和跳转句柄，模型引用和未核验观测一律降为 `unknown`。窗口能拿到的数据从结构上就排除了正文。
- 不确定时一律保守。调度器在同一持久化事务里核对前置、人工门禁和跨运行写互斥（`schedule/scheduler.ts#claim`）。回报按尝试、代次、实例、进程代次和序号逐项比对（`schedule/reports.ts#acceptResult`）。显式取消必须有停止证明才释放写占用（`execution/local.ts#cancel`）。未知不改判失败，旧尝试不能覆盖新结果。
- 存储可靠。`storage.ts#writePrivateFileAtomic` 先对临时文件 fsync，再同目录 rename，最后 fsync 目录。恢复暂存先整份认证解密，再按来源原子替换（`sync/restore.ts`）。私有目录和文件都检查权限和软链。
- 单发布端模型放在“服务端”，不靠客户端。隔离私库替身自己维护设备表、撤销、唯一写者、不可回退的 `ownerEpoch` 和 `expectedHeadOid` 条件更新（`sync/github.ts#createSimulatedPrivateStore`）。`transferOwner` 严格按先撤旧、复核清零、再授新、复核唯一写者的顺序执行（`sync/transfer.ts:162`）。
- 文件系统防护到位。知识采集用 `O_NOFOLLOW` 加 `nlink===1` 挡软链和硬链接别名；选中子目录时只沿 lstat 链往下走，不读同级目录；`.baton`、`.superpowers` 及各 CLI 私有目录都在排除集（`knowledge/sources.ts:312`）。
- 真实能力默认关闭，且有结构保障。生产入口 `service.ts:1175` 是 `serveWorkbench(home, {})`，所有桌面动作默认返回 `action-unavailable`。图谱显示全仓没有引用 `node:http`、`node:https`、`node:dns`、`node:tls`；`node:child_process` 在 `src/workbench` 里只出现在执行器（`execution/local.ts`、`execution/tmux.ts`）。Serena 和 Magpie 的操作、真实发布、Orca、钥匙串都要显式注入，或固定为未验证。
- 旧 CLI 完全没动。工作台阶段没有任何提交改过 `src/cli.ts`、`src/core`、`src/runners`、`src/tui`、`src/shim`、`src/consensus` 及其测试；`package.json` 只加了两个脚本。
- 文档如实交代边界。`docs/workbench/acceptance.md` 和 `serena-handoff.md` 都明确写了“隔离演练、未切换、不可分发”，并列出真实前提。
- 测试数量多，而且有不少对抗用例。审查包里工作台测试标题约 344 条，覆盖窗格复用、旧进程回报、换根、篡改、双端竞争、慢来源替换等场景。

### Review Focus Verification

- **RF1（任务 7）：只成立一半。** “重启不起第二个执行者”成立：认领先落盘，重放时 `fresh=false`，`#advanceLocked` 只领取 ready 状态的单元。但“合法迟到回报仍有效”在“子进程已拉起、绑定还没落盘”这个窗口里不成立，而且会留下无法解除的写占用，详见 Important 1。`tests/workbench/recovery.test.ts:409` 的四窗口用例在调度器层用 `SyntheticDispatchHarness` 模拟，没有走 `LocalExecutor` 的持久化路径。
- **RF2（任务 8）：成立。** `execution/tmux.ts:524#inspectTmuxPane` 逐项核对 tmux 服务进程号和出生时间、会话/窗口/窗格编号、窗格进程号和出生时间。`tmux.ts:660#focusOrigin` 遇到跨项目或工作区不一致就返回 `identity-mismatch`，有多个存活候选时要求用户选择。`execution/status-channel.ts:320#handleReport` 在接收时核对 attemptId、sessionId 和 processEpoch，并实时确认身份；身份已被替换就当场吊销。对应用例在 `local.test.ts:728`、`:812`。
- **RF3（任务 14、23）：成立。** 状态帧和看板行没有文本字段。`ipc.ts#createDispatcher` 把处理器的异常统一成 `action-failed`；`service.ts` 启动失败只打印固定文案。`sync/portable.ts#portableConfig` 只接受白名单字段，拒绝密钥、绝对路径、正文标记、会话、端口和设备授权。快照条目路径由 `snapshot.ts#assertSafeRelativeMetaPath` 拒绝绝对路径和路径穿越。对应用例在 `board.test.ts:183`（noTranscript）和 `snapshot.test.ts` 的 RF3 用例。
- **RF4（任务 19、21）：在隔离演练范围内成立。** `serena/resume.ts:147#classifyProject`：三个来源中任意一个标为停用就不唤醒；离线、目录缺失、无权限、软链和未知状态都保留原状，`unregistered:false` 写死。`resume.ts:229#resumeDesired` 遇到双管理、旧 CLI 仍在或存在双恢复项时整体拒绝。`serena/takeover.ts:688#evaluateTakeoverBlockReasons` 要求独立审计出具停写证明，且证明旧版重启或更新都不会覆写。真实环境下的 RF4 仍待验（acceptance M3）。登录幂等记录目前只存在内存里（`resume.ts:97`），演练够用，接入真实环境时必须持久化。
- **RF5（任务 24）：在隔离替身范围内成立。** 授权新写者要求活跃写者为零；发布要求唯一写者、代次和期望版本都匹配；离线旧端的凭据已撤销，回来会被 `unauthorized-writer` 拒绝；仅接收模式在构造时就拒绝写凭据，写入闸门也会拦截；响应不确定时先读回再判断（`github.ts#publish`）。用例在 `publisher.test.ts:453`、`:583`。剩下的问题是“真实发布禁用”只靠存储自报的类型标签，见 Important 3。

### Specified Checks ①–⑨

1. **任务 22 的选区与 RF3。** 我独立复核了 D3 遗留的五组问题：
   - 选区在第一次 await 之前就复制并冻结（`knowledge/sources.ts:1483#collectSelection`）。
   - 选中子目录时只沿 lstat 链深入，不读同级目录（`sources.ts:1060`）。
   - 整库扫描排除插件、缓存、私密目录和 CLI 目录。
   - 便携配置要求是 0600、属主为当前用户、`O_NOFOLLOW`、无硬链接别名（`sources.ts:1163`）。
   - 重复的 JSON 成员整份拒绝；Magpie 选区锁定后，每次 await 结束都复核一次。

   没有发现新的 RF3 泄漏。唯一的保留意见是 Magpie 的“合并已证实”实际上是适配器自报，见 Minor 5。
2. **任务 24 只认 `storeKind`。** 结论是必须改成不可伪造的登记，而且建议本轮就改，见 Important 3。
3. **任务 27 证据文件的可信边界。** 确认成立：伪造证据加上真实签名、能通过 Gatekeeper 的 App，可以被判为可分发，见 Important 2。
4. **任务 26 的 `ipc.ts` 超出原放行范围。** 判定为必要且可接受，不算缺陷。理由如下：
   - 请求是按 action 判别的联合类型，每个新动作都必须有自己的严格条目（`ipc.ts:248-305`）。
   - 参数全是枚举、带长度上限的正则或不透明句柄（`keyHandleId`），没有任何口令字段。
   - 6 个错误码是枚举追加（`ipc.ts:84`）。
   - 生产 `main()` 没有注册这 6 个处理器，调用一律返回 `action-unavailable`。
   - Go 侧的动作常量和 `DESKTOP_ACTIONS` 是同样的 19 项。

   建议把这 4 个随附文件补进计划里任务 26 的文件清单，便于追溯。
5. **任务 25 的定时互斥只覆盖单进程。** 现阶段可以接受：`createAutoSyncController` 没有生产调用方（Serena 查引用为空），服务进程又是单实例。接入前必须补跨进程锁，见 Minor 4。
6. **任务 20、21 的 Serena 隔离演练与 RF4。** 独立复核成立，依据见上面的 RF4。
7. **任务 12 的真实 Orca 默认禁用。** 成立：
   - 没注入 `IsolatedOrca` 时，`OrcaExecutor` 一律抛 `orca-unverified`（`execution/orca.ts:43`、`:74`）。
   - `coordinator.ts#startRun` 拒绝后端与执行器不匹配的组合。
   - 生产服务没有接线。
   - 全仓没有调用 Orca CLI 的代码，`no-orca.test` 还会拒绝 orca 可执行文件和 `ORCA_*` 环境变量。
8. **旧 CLI/TUI 与 `src/core` 兼容。** 按构造就成立：工作台阶段没有提交碰过这些路径及其测试，`tsconfig.json`、`vitest.config.ts` 也没改。交付整套 `pnpm test` 由 3.3 执行，我没有跑。
9. **真实前提默认阻断。** 成立：
   - 图谱显示网络模块零引用。
   - 子进程只出现在三处：执行器（生产服务没接线）、打包脚本、`release-check`。`release-check` 的只读白名单会拒绝 `--sign`、`notarytool` 等。
   - `session-check` 不是 fixture 模式就直接拒绝。
   - 钥匙串固定为未验证，`REAL_PUBLISH_VERIFIED=false`，Serena 运行时锁是 `guidance-only`。
   - 实际发生的系统写入只有三类：把旧构建产物和临时目录移进废纸篓、创建服务私有目录、创建 socket。

**已知范围的表述核查**：界面和文档里，只在两处文案中发现对任务 4、17 能力的超前表述，见 Important 4。其余地方，包括 flow.js、onboarding.js、`workflow-not-connected` 文案和 acceptance.md，都如实写了“未接入”。

---

### Issues

#### Critical (Must Fix)

无。

#### Important (Should Fix)

1. **`src/workbench/execution/local.ts:1036`、`:1133`｜触发：本机执行器已经用 tmux 或无头方式拉起 CLI，但服务在 `#persistBindings()` 写完之前崩溃或被杀｜影响：重启后，原进程的合法迟到回报永远被拒；任务停在 `starting`，写占用无法释放，同一工作区之后所有运行的写任务都会被挡住（RF1 后半句不成立）**
   - 问题：`LocalExecutor.start` 的顺序是：先 `bindAttempt`（只把每个尝试的密钥写成 `attempts/<bindingId>.key`，`local.ts:904`），再 `startTmuxSession` 或 `spawn`（`local.ts:1036` 起），最后才在 `local.ts:1133` 把尝试绑定写进 bindings 文件。崩溃落在这个窗口时，磁盘上只剩调度器里 `starting` 状态的认领和一个孤立的密钥文件。
   - 重启后的连锁反应：
     - `#ensureLoaded`（`local.ts:616`）只按 bindings 文件重建记录，找不到这个尝试，所以不会调用 `restoreAttemptBinding`。原进程带着合法的 bindingId 和密钥回报时，状态通道查不到绑定，直接拒收。
     - `reattachRun` 在 `coordinator.ts:926` 发现 `getAttemptBindingInfo` 为空，只撤销产物授权就 `continue`，不做 reconcile，视图一直显示 `starting`，而不是 `unknown`。
     - `cancelTask` 调用的 `LocalExecutor.cancel` 在没有记录时只返回 `unknown/source-unavailable`，拿不到停止证明。`retryTask` 要求原尝试已结算，也走不通。
     - 结果是写占用永久保留，用户没有任何证据化的放弃入口。
   - 同类问题：`bindAttempt` 本身抛错时（`local.ts:904` 不在 try 里，例如写密钥文件时遇到 EACCES 或 ENOSPC），`start` 会以异常退出而不是返回回执。这时其实没有拉起任何进程，结果却同样是 `starting` 加写占用。
   - 为什么重要：RF1 明确要求合法迟到回报仍然有效；规格 §3 A 也要求“暂时未知仍接受本次尝试持有者的合法迟到回报”。另外，一次崩溃就能永久锁住一个工作区的写入，用户只能手改状态文件。
   - 修复建议：
     - 拉起子进程前，先落盘一条“启动意图”记录，包含 bindingId、sessionId、instanceId、processEpoch、确定的 tmux 会话名 `baton-<sessionId>`，以及 `receipt=unknown`。密钥文件本来就先落盘了。
     - 恢复时按会话名，或按启动器写出的 pid 文件，重建身份并恢复状态通道绑定。
     - 重建不了的，明确标为 `unknown`，并提供“经用户确认已停止 / 放弃该尝试”的显式结算入口：保留证据，不自动重发。
     - `bindAttempt` 抛错时按“确定未启动”返回 `failed`。
     - 补一条回归测试：用真实 `LocalExecutor`，在 spawn 之后、持久化之前杀掉服务。

2. **`scripts/workbench/release-check.mjs:638`、`:648`、`:684`｜触发：用 `--evidence` 传入一份证据，声称已公证、已装订、`staplerValidated`、任务 4/17 已完成、7 项实机全部通过，同时搭配一个真实 Developer ID 签名、开了 Hardened Runtime、Gatekeeper 放行的 App｜影响：`verifyRelease` 返回 `distributable: true`，但装订、任务完成度和实机结果都没有被独立核验，也没有和本次产物绑定**
   - 问题：
     - `allowStaplerCheck` 默认是 false，CLI 的 `parseArgs`（`release-check.mjs:705`）没有开启它的办法。这时 `:638` 直接按证据把 `checks.notarization` 判为通过；`:630` 的真实 `stapler validate` 分支永远走不到。
     - 任务 4/17（`:648` 起）只看两个自报的布尔值。
     - 实机项（`:684` 起）只做形式检查（`status`、`mode`、`arch`、`osVersion`、`verifiedAt`、`evidenceRef`），证据里没有产物指纹，旧构建的实机证据可以原样拿来给新构建用。
     - 证据还能覆盖期望版本（`:305` 的 `expectedVersion = evidence?.projectVersion || …`），也能指定拿哪份清单做比对（`:465` 的 `evidence.manifestPath`）。
   - 补充：未公证的 Developer ID 包通常过不了 spctl，所以 Gatekeeper 放行基本能间接证明已公证。真正被绕过的是三项：装订、任务完成度、本次产物的实机证据。账本任务 27 的 Ruling 已经预警过这一点，这里确认成立。
   - 文档：`docs/workbench/acceptance.md:46` 写的是“缺公证/装订……一律返回 distributable: false”。证据不可信时，这句话说得太满。
   - 修复建议：
     - 没有实际跑 `xcrun stapler validate` 时，加一个 `stapler-not-run`（notarization 类）阻断项，不再凭证据放行，并给 CLI 加显式开关。
     - 证据必须携带 `Baton.app.manifest.json` 的 SHA-256，或全部产物指纹的摘要；每个实机项也带同一个摘要，不一致就阻断。
     - 任务 4/17 的完成度从包内产物判断（例如获准后的 Super-X 清单及其校验），不接受自报的布尔值。
     - `projectVersion` 和 `manifestPath` 不允许由证据覆盖。

3. **`src/workbench/sync/github.ts:894`｜触发：以后有人实现真实 `PrivateStore` 适配器时，把 `storeKind` 写成（或复制粘贴成）`'isolated-test-double'`，再以 `isolated-publish-drill` 模式注入｜影响：空库初始化、发布、转移、停发这几条写路径全部放行，`REAL_PUBLISH_VERIFIED_FLAG=false` 不参与任何放行判断，真实远端可能在独占授权未经验证的情况下被写入（RF5）**
   - 问题：`getInjectedStoreForIsolatedWrite` 只核对存储自报的字符串，而 `PrivateStore.storeKind`（`github.ts:241`）只是一个普通的接口字段。Serena 查引用显示，它是 `initializeEmptyRepo`、`publish`、`verifyOwnerFromRemote`、`transferOwner`、`suspendPublishing` 这五处写路径唯一的闸门；`REAL_PUBLISH_VERIFIED_FLAG` 的所有引用都只用来回显状态。
   - 为什么重要：现在没有真实适配器，也没有网络代码，今天无法被利用。但这是 RF5“真实发布禁用”的唯一闸门，靠的却是一个自报标签，与规格 §3 G“仅靠客户端开关……不能保证单发布者”的原则相悖。
   - 修复建议：`createSimulatedPrivateStore` 产出的对象登记进模块私有的 `WeakSet`，闸门只认这个集合；对没登记的存储，额外要求 `REAL_PUBLISH_VERIFIED_FLAG === true`，否则固定返回 `real-publish-unverified`。改动很小，建议本轮就改。

4. **`desktop/ui/sync.js:95`、`desktop/ui/knowledge.js:70`｜触发：桌面未连接私库时，打开“私人同步与恢复”或“知识来源与绑定”页｜影响：页面写着“即可正常使用内置工作流”“不影响内置流程浏览”，而任务 4、17 根本没有实现，流程页自己也写着“未接入 · 不可执行”，与规格 §3 C“没有准备好时不得报告可运行”冲突**
   - 问题：这是本次核查中唯一找到的、对任务 4/17 能力的超前表述，而且是没有任何条件判断、一定会显示的文案。
   - 修复建议：改成类似“无需配置私人同步即可使用本地工作台；Super-X 流程入口尚未接入”的表述。如果 `private-setup.test` 断言了原文案，要一起改。

#### Minor (Nice to Have)

1. **`src/workbench/execution/tmux.ts:473`、`:489-501`｜触发：`new-session` 已经建出会话，但回执解析失败（`tmux-launch-unparseable`），或读取出生时间失败而且 `kill-session` 也失败（`:499` 吞掉了错误）｜影响：执行器返回 `failed/launch-failed`（`local.ts:1076`），协调器按 `coordinator.ts:1302` 的“明确未启动子进程”结算失败并释放写占用，允许重试；而原会话可能还在运行，就会出现第二个执行者。**
   这两条路径应该区分“确定未启动”和“会话已建但无法确认”：后者返回 `unknown` 并保留占用；kill 失败时不能返回 failed。触发概率低，但违反了代码自己在 `local.ts` 写下的原则：“不能把不确定的启动改判为失败”。

2. **`src/workbench/execution/coordinator.ts:1280`｜触发：执行器回执为 `delivered`｜影响：协调器直接 return，不把 `delivered` 写进调度器，运行视图在第一个状态帧到达前一直显示 `starting`；规格 §3 A 要求“启动中、已送达……分别表示”。**
   建议在 delivered 时写一次不推进序号的 `delivered` 观测，或者在视图层把回执状态投影出来。

3. **`src/workbench/execution/coordinator.ts:192`、`src/workbench/execution/handoff.ts:100`，对照 `src/workbench/contracts.ts:13`、`src/workbench/execution/status-channel.ts:24`、`src/workbench/schedule/scheduler.ts:40`｜触发：传入含 `.`、`:` 或超过 128 个字符的 ID｜影响：同一个 ID 在协调器层通过，到调度器或状态通道被拒（或者反过来），错误码不一致。**
   计划的全局约束要求“枚举和跨模块常量有唯一来源”，`desktop/ui/commands.js` 里却还有第三种写法。建议由 `contracts.ts` 导出唯一的 `ID_PATTERN`（带长度上限），各处引用。同类重复还有 `canonicalJson`、`sha256*`、`CONTROL_CHAR_PATTERN`、`MACOS_SYSTEM_ROOT_SYMLINKS`、`UTF8_STRICT_DECODER`，在 sync 和 knowledge 的多个文件里各自定义。

4. **`src/workbench/sync/auto.ts:242`、`:260`，`src/workbench/sync/restore.ts:1006`｜触发：第二个进程用同一个 stateDir 调 `syncOnce` 或 `applyStagedRestore`，例如以后加的 CLI 入口，或误启动的第二个服务｜影响：`ACTIVE_SYNC_MUTEXES` 和 `RESTORE_STORE_LOCKS` 都只是进程内的 Map，两个进程对 `state.json` 的读改写会互相覆盖，基线或未解决冲突的记录可能丢失。**
   目前没有生产调用方，服务又是单实例，所以只是接入前必须补上的前提。建议接入前在 stateDir 加一个 `O_EXCL` 锁文件，或复用服务的单实例锁，并写进模块注释。

5. **`src/workbench/knowledge/magpie.ts:380`、`:658`｜触发：以后接入真实的 Magpie 适配器｜影响：`isValidMergeProbeOutcome` 只是拿适配器自己返回的结果对象和预期常量比对，所以 `mergeContractVerified = true` 的真实含义是“适配器自报”，而不是 Baton 观察到的行为；这个名字会让后续代码把它当成已验证。**
   建议由 Baton 在临时库里实际跑四个场景、比对文件结果，或者把字段改名为 `mergeContractAttested`。

6. **`src/workbench/sync/github.ts:1130`、`:1515`｜触发：`pnpm build` 把 `src/` 全量编译进 `dist/`｜影响：测试替身 `createSimulatedPrivateStore`（约 400 行，带 `unsafeRevealSecretForTestOnly` 和注入失败的开关）和生产类 `GitHubStore` 在同一个模块里导出，会随 dist 一起分发；`OrcaExecutor` 的模拟端口也写在生产类里。服务四文件锁不包含这些模块，所以打包产物不受影响。**
   建议把替身挪到 `tests/` 或单独的 `testing/` 入口，并从构建中排除。

7. **`README.md:14`｜触发：使用者通过 README 了解项目｜影响：“当前状态”一节只描述了旧 CLI，没有提到独立工作台、`pnpm workbench:package`、`pnpm workbench:release-check`，也没说明“本地测试包不可分发、大部分能力是隔离演练”这条边界。**
   建议加一节，指向 `docs/workbench/acceptance.md` 和 `serena-handoff.md`。

### Recommendations

- 在执行器层补崩溃窗口测试：现有 RF1 测试是调度器层的合成派发，应该再加一组用真实 `LocalExecutor` 和真实（隔离的）tmux 的用例，分别覆盖“spawn 后持久化前”和“持久化后回执前”两个时点。
- 统一“未知尝试”的出口：现在所有证据不足的路径都会永久保留写占用，这在安全上是对的，但需要一个带证据、经用户确认的结算入口，否则一次异常就会锁死工作区。
- 发行门禁做到“证据绑定产物”：证据文件签名或摘要绑定，装订状态只认实际命令的结果，任务完成度从包内产物推导。
- 拆分超大模块：`sync/snapshot.ts`（约 2300 行）、`sync/restore.ts`（约 1870 行）、`serena/takeover.ts`、`knowledge/sources.ts`、`execution/local.ts` 各自都承担了多项职责，建议抽出共享的哈希、规范 JSON 和路径工具，同时满足“跨模块常量唯一来源”。
- 修正证据归属：本次两路终审是并发的独立会话，都以 `subagent=main` 写进了同一个 `super-dev-phase3-hook-main.jsonl`，只能靠命令参数区分。建议给并行评审设置不同的证据上下文角色名。
- 真实环境验收仍是发行前提：acceptance M1–M8（新机、已有配置机、停用与重登、四种 CLI、无 Orca 双审与直连 Orca、知识恢复、旧 CLI 实机、签名公证装订）都还没做，这份审查不能替代它们。

### Declined to judge

- Go 原生层逐行实现（`desktop/bridge.go` 的各个 verify* 投影函数、`confirm.go`、`secrets.go`）：只核了动作白名单和服务拉起（`spawnService` 用空环境变量和 `Setsid`）。Go 侧由原生 `go test` 日志覆盖，按要求我不跑测试。
- 真实环境下的行为（不同 tmux 版本的 `-P -F` 输出、真实 CLI 钩子的回报时序、真实钥匙串、真实 Gatekeeper 和公证）：只读审查无法验证，已在 acceptance M1–M8 列为待验。
- 测试是否全部通过：按要求不跑测试，也没有复核 test-run 日志的内容。
- 用户已经拍板的产品决策：默认仅接收、远端删除永不自动删本地文件、任务 4/17 暂缓、任务 27 判不可分发，都属于已定范围。
- 旧 CLI（`src/core` 等）的内部质量：本范围内没有被工作台提交改动，属于上一个计划的审查范围。
- 超大库和大附件的容量与内存表现：只看了边界处理（stat 预检、单文件上限），没有做容量评估。
- 界面视觉与交互细节：规格写明暂不设计视觉样式。
- Proxy RS 侧的交接与退役：跨仓库，不在本仓。
- 逐条核对计划完成度：属于规格维度的终审，我只在和质量相关的地方引用规格。

### Assessment

**Ready to merge?** With fixes

**Reasoning:** 隔离交付物结构清晰，处理不确定性时一贯保守，没有发现 Critical 级缺陷。但有四处需要在合入前修掉：RF1 的迟到回报保证在“已拉起、未落盘”窗口失效，并会留下无法解除的写占用；发行门禁能被未认证的证据满足；RF5 的真实发布闸门只认一个自报标签；两处界面文案声称一个尚未实现的内置工作流。四项都是局部修改。

---

### 附：证据摘要与合规声明

- **📊 证据摘要**
  - 实际命中行（去重）：S1、S2、S3、G1、G2。S3 是对 `find_referencing_symbols` 的逐层上溯（例如 `startTmuxSession → LocalExecutor.start → #launchClaimLocked`），属于预计 S2 的递归延伸，全部走 Serena，没有用兜底。另有两条 NA：`initial_instructions`，以及 graphify 的 `query --help` 探测。
  - jsonl：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-hook-main.jsonl`。hook 模式下 P.3 `hook-seen` 退出码 0，按规范没有另写手工日志。
  - 行数：从本审查起点开始，第 78–380 行共 303 行。这个文件同时被并行的规格终审写入，双方都记为 `subagent=main`；下面只列能按独有参数确认归属本审查的行。
- **✅ 铁律合规性声明**
  - S1 → 80、147、309、316、332、353、354、363、366、370、371、373、377、378、379、380。同一批次还有若干 find_symbol 和 get_symbols_overview，因为和并行评审的参数重合，没有逐一认领。
  - S2/S3 → 120、160、165、233、281、282、319、320。
  - G1 → 91、92、148、188、197、198、216、321。第 79 行实际也执行了 `graphify affected "contracts.ts" --depth 2`，但因为命令以 `query --help` 开头，被 hook 记成了 NA。
  - G2 → 90、358。358 行的 `explain 'bridge.go'` 没有匹配节点，按 G2 兜底改用 Serena `get_symbols_overview desktop/bridge.go`（353 行）；Go 层的结论标注“完整性无保证”。
  - 以上记录 exit 全部为 0。没有用文本搜索代替语义或影响面结论。在审查包上用 Python 做的行号换算、用例标题和界面文案提取只用于定位；`git log -- <路径>` 只用来确认旧 CLI 没被改动。
- **⛔ 硬停标记**：无。
