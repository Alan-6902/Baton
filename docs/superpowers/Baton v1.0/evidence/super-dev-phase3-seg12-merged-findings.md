# Phase 3 终审合并清单

- spec 结论：with fixes；quality 结论：with fixes
- 同一位置的多条已归为一组：确认是同一问题就只修一次，严重度取组内最高；不是同一问题则分别处理。

## Critical（0）

## Important（7）

### I1 desktop/ui/sync.js:95

[quality · 原判 Important]

4. **`desktop/ui/sync.js:95`、`desktop/ui/knowledge.js:70`｜触发：桌面未连接私库时，打开“私人同步与恢复”或“知识来源与绑定”页｜影响：页面写着“即可正常使用内置工作流”“不影响内置流程浏览”，而任务 4、17 根本没有实现，流程页自己也写着“未接入 · 不可执行”，与规格 §3 C“没有准备好时不得报告可运行”冲突**
   - 问题：这是本次核查中唯一找到的、对任务 4/17 能力的超前表述，而且是没有任何条件判断、一定会显示的文案。
   - 修复建议：改成类似“无需配置私人同步即可使用本地工作台；Super-X 流程入口尚未接入”的表述。如果 `private-setup.test` 断言了原文案，要一起改。

### I2 scripts/workbench/release-check.mjs:637

[spec · 原判 Important]

4. **`scripts/workbench/release-check.mjs:637` — 触发：`--evidence` 提供的 JSON 声称 `notarized`、`stapled`、`staplerValidated` 都为 true，`tasks.task4Completed`、`tasks.task17Completed` 为 true，七项实机验收都是 `status: 'passed', mode: 'real-device'`，再配上一个真有 Developer ID 签名、开启了 Hardened Runtime、能通过 spctl 的包；影响：`verifyRelease` 会输出 `distributable: true`，也就是"可分发"，即使没做实机验收、没装订、任务 4 和 17 也没完成。这违背规格第 2 节"缺证书、公证授权或验证机时标为未完成分发"，也违背计划任务 27"缺项明确阻断发行"。**
   - 依据：CLI 的 `parseArgs`（`:705` 起）没有打开 `allowStaplerCheck` 的参数，所以默认走 `:637–638` 分支，只核对证据文件就判公证通过。任务完成度（`:648–656`）和实机结果（`:684–694`）也只检查字段格式。证据和产物之间没有任何绑定（没有产物清单指纹或 App 指纹）。账本第 382 行已经点名这一风险。"绝不自动发布"仍然成立，所以这是判定结果可不可信的问题，定为 Important。
   - 修复建议：没有实际运行 `xcrun stapler validate` 时（`allowStaplerCheck=false`），一律加上 `stapler-unvalidated` 阻断，不能只信证据文件。要求证据带上产物清单的 SHA-256，并与实际算出的指纹比对。任务 4、17 的完成度改从计划进度或账本读取，不接受证据自报。实机项要求带验收人，并与产物指纹绑定；做不到的话，就在结论里标明"外部证据自报，未经工具核实"。
   - 判定：CONFIRMED（代码路径）。

### I3 scripts/workbench/release-check.mjs:638

[quality · 原判 Important]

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

### I4 src/workbench/execution/local.ts:1036

[quality · 原判 Important]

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

### I5 src/workbench/execution/local.ts:1133

[spec · 原判 Important]

1. **`src/workbench/execution/local.ts:1133` — 触发：本机执行器已经启动子进程（`local.ts:1053`）或建好 tmux 会话（`local.ts:1036`），但 `await this.#persistBindings()` 落盘完成前服务崩溃或被杀；影响：重启后原执行者的合法迟到回报被拒绝，任务无法取消、无法重试，永久卡住，子进程变成无法关联的孤儿进程，违背 RF1 后半句和规格 A"暂时未知仍接受本次尝试持有者的合法迟到回报"。**
   - 依据：状态通道的绑定元数据只在内存中（`status-channel.ts` 的 `bindAttempt` 只把密钥写到 `attempts/<bindingId>.key`）。重启时 `LocalExecutor.#ensureLoaded` 只从 `local-execution-bindings.json` 恢复，这个尝试没有记录，所以子进程鉴权会在 `status-channel.ts:476` 起的查找中以 `binding-mismatch` 失败。`coordinator.ts:925–928` 看到绑定缺失，只撤销交接授权就跳过，任务停在 running 状态，尝试停在 starting 状态。`LocalExecutor.cancel` 找不到记录，只能返回未验证结果，无法证明进程已停止。重试又要求先结算为 failed 或 cancelled。不会重复派发，安全性仍然满足。
   - 修复建议：启动前先预写一条 launching 绑定，包含 bindingId、sessionId、instanceId、processEpoch、tmux 会话名 `baton-<sessionId>` 和 claimedAt。恢复时用 Baton 私有 tmux 服务里唯一的会话名和窗格启动时间重建身份；无法重建时标为 unknown，并给出有证据的重新关联或放弃入口。补一条在"启动之后、落盘之前"注入崩溃的用例，断言启动次数不超过 1，且迟到回报被接纳一次（或者明确显示 unknown 及原因）。
   - 判定：PLAUSIBLE（静态追踪得出，未运行验证）。

### I6 src/workbench/sync/github.ts:883

[spec · 原判 Important]

3. **`src/workbench/sync/github.ts:883` 与 `:1309–1382` — 触发：接收端（receive-only）`GitHubStore` 的公开方法 `getInjectedStoreForReadOnly()` 原样返回带全部写方法的 PrivateStore，而模拟私库的 `revokeDeviceWrite`（`:1309`）、`grantDeviceWrite`（`:1333`）、`suspendPublishing`（`:1363`）请求里不带调用方凭据；影响：接收端只要拿到这个"只读"句柄，就能读出当前写者的 credentialId，撤销它把合法发布端锁死，给任意设备授权，或者直接停发。也就是说，"接收端连设备清单都不能写"这条 RF5 要求只靠客户端代码约定，模拟服务端并没有拦住它，与计划任务 24"测试替身必须独立于客户端校验写入身份和有效代次"不符。**
   - 依据：三个请求接口 `RevokeDeviceRemoteRequest`、`GrantDeviceRemoteRequest`、`SuspendRemoteRequest`（`github.ts:200–217`）都只有 repoKey、目标设备和代次/HEAD 字段。RF5 用例断言的"接收端写方法调用 0 次"证明的是客户端没有调用，不是服务端会拒绝。双写本身仍被"先撤后授"加代次/HEAD 条件更新挡住，所以定为 Important，不是 Critical。
   - 修复建议：把 `getInjectedStoreForReadOnly` 改成 `#` 私有方法，或者只返回由 `getRepoMeta`、`readSnapshotByOid`、`listHistory` 组成的只读视图。给模拟私库的撤销、授权、停发加上调用方鉴权：当前所有者凭据，或者单独的"远端管理员撤销"凭据，用来覆盖旧机丢失的情况。补一条"接收端经底层句柄撤销或授权时被服务端拒绝"的用例。
   - 判定：CONFIRMED（代码事实）；产品入口目前不可达。

### I7 src/workbench/sync/github.ts:894（同位置多条）

[spec · 原判 Important]

2. **`src/workbench/sync/github.ts:894` — 触发：任何注入的 PrivateStore 只要自报 `storeKind: 'isolated-test-double'`，`isolated-publish-drill` 模式下的 `GitHubStore` 就会交出写接口（`initializeEmptyRepo`、`publish`、`transferOwner`、`suspendPublishing` 都经过 `getInjectedStoreForIsolatedWrite`）；影响："真实发布默认关闭"全靠适配器作者如实填写这个字段，将来接入真实远端的适配器只要标错，就能绕过 `REAL_PUBLISH_VERIFIED=false`，违背规格 G"仅靠客户端开关不能保证单发布者，未满足则不启用发布"，也违背计划任务 24"单机开关不能代替独占授权"。**
   - 依据：账本第 354 行把这一项点名交给终审裁决。目前 src 中没有真实的 PrivateStore，产品代码也没有构造 `GitHubStore` 的地方（Serena 查到的引用只在 sync 目录内部），所以眼下没有可以触发的路径。
   - 修复建议：改成不可伪造的登记。由 `createSimulatedPrivateStore` 把产出的 store 放进模块私有的 WeakSet，写入门禁检查是否在 WeakSet 里，不再比较字符串；让 `storeKind` 只作展示用。补一条"自报 isolated-test-double 的普通对象被拒绝"的用例。
   - 判定：CONFIRMED（代码事实）；目前无法触发。

[quality · 原判 Important]

3. **`src/workbench/sync/github.ts:894`｜触发：以后有人实现真实 `PrivateStore` 适配器时，把 `storeKind` 写成（或复制粘贴成）`'isolated-test-double'`，再以 `isolated-publish-drill` 模式注入｜影响：空库初始化、发布、转移、停发这几条写路径全部放行，`REAL_PUBLISH_VERIFIED_FLAG=false` 不参与任何放行判断，真实远端可能在独占授权未经验证的情况下被写入（RF5）**
   - 问题：`getInjectedStoreForIsolatedWrite` 只核对存储自报的字符串，而 `PrivateStore.storeKind`（`github.ts:241`）只是一个普通的接口字段。Serena 查引用显示，它是 `initializeEmptyRepo`、`publish`、`verifyOwnerFromRemote`、`transferOwner`、`suspendPublishing` 这五处写路径唯一的闸门；`REAL_PUBLISH_VERIFIED_FLAG` 的所有引用都只用来回显状态。
   - 为什么重要：现在没有真实适配器，也没有网络代码，今天无法被利用。但这是 RF5“真实发布禁用”的唯一闸门，靠的却是一个自报标签，与规格 §3 G“仅靠客户端开关……不能保证单发布者”的原则相悖。
   - 修复建议：`createSimulatedPrivateStore` 产出的对象登记进模块私有的 `WeakSet`，闸门只认这个集合；对没登记的存储，额外要求 `REAL_PUBLISH_VERIFIED_FLAG === true`，否则固定返回 `real-publish-unverified`。改动很小，建议本轮就改。

## Minor（10）

### M1 README.md:14

[quality · 原判 Minor]

7. **`README.md:14`｜触发：使用者通过 README 了解项目｜影响：“当前状态”一节只描述了旧 CLI，没有提到独立工作台、`pnpm workbench:package`、`pnpm workbench:release-check`，也没说明“本地测试包不可分发、大部分能力是隔离演练”这条边界。**
   建议加一节，指向 `docs/workbench/acceptance.md` 和 `serena-handoff.md`。

### M2 src/workbench/execution/coordinator.ts:1280

[quality · 原判 Minor]

2. **`src/workbench/execution/coordinator.ts:1280`｜触发：执行器回执为 `delivered`｜影响：协调器直接 return，不把 `delivered` 写进调度器，运行视图在第一个状态帧到达前一直显示 `starting`；规格 §3 A 要求“启动中、已送达……分别表示”。**
   建议在 delivered 时写一次不推进序号的 `delivered` 观测，或者在视图层把回执状态投影出来。

### M3 src/workbench/execution/coordinator.ts:192

[quality · 原判 Minor]

3. **`src/workbench/execution/coordinator.ts:192`、`src/workbench/execution/handoff.ts:100`，对照 `src/workbench/contracts.ts:13`、`src/workbench/execution/status-channel.ts:24`、`src/workbench/schedule/scheduler.ts:40`｜触发：传入含 `.`、`:` 或超过 128 个字符的 ID｜影响：同一个 ID 在协调器层通过，到调度器或状态通道被拒（或者反过来），错误码不一致。**
   计划的全局约束要求“枚举和跨模块常量有唯一来源”，`desktop/ui/commands.js` 里却还有第三种写法。建议由 `contracts.ts` 导出唯一的 `ID_PATTERN`（带长度上限），各处引用。同类重复还有 `canonicalJson`、`sha256*`、`CONTROL_CHAR_PATTERN`、`MACOS_SYSTEM_ROOT_SYMLINKS`、`UTF8_STRICT_DECODER`，在 sync 和 knowledge 的多个文件里各自定义。

### M4 src/workbench/execution/tmux.ts:473

[quality · 原判 Minor]

1. **`src/workbench/execution/tmux.ts:473`、`:489-501`｜触发：`new-session` 已经建出会话，但回执解析失败（`tmux-launch-unparseable`），或读取出生时间失败而且 `kill-session` 也失败（`:499` 吞掉了错误）｜影响：执行器返回 `failed/launch-failed`（`local.ts:1076`），协调器按 `coordinator.ts:1302` 的“明确未启动子进程”结算失败并释放写占用，允许重试；而原会话可能还在运行，就会出现第二个执行者。**
   这两条路径应该区分“确定未启动”和“会话已建但无法确认”：后者返回 `unknown` 并保留占用；kill 失败时不能返回 failed。触发概率低，但违反了代码自己在 `local.ts` 写下的原则：“不能把不确定的启动改判为失败”。

### M5 src/workbench/ipc.ts:106

[spec · 原判 Minor]

1. **`src/workbench/ipc.ts:106–111` — 触发：任务 26 在计划文件清单之外改了 ipc.ts，新增 6 个错误码（`secret-input-forbidden` 到 `recheck-required`），而账本第 374 行的放行只写了"6 个动作及严格 schema"；影响：代码本身没问题（只有追加，没有删除或通配，Go 侧已同步，没有放宽既有校验），但裁决记录和实际改动对不上，以后审计时会困惑。**
   - 修复建议：在账本补一条裁决，写明这 6 个错误码及各自对应的失败路径。代码不用改。

### M6 src/workbench/knowledge/magpie.ts:380

[quality · 原判 Minor]

5. **`src/workbench/knowledge/magpie.ts:380`、`:658`｜触发：以后接入真实的 Magpie 适配器｜影响：`isValidMergeProbeOutcome` 只是拿适配器自己返回的结果对象和预期常量比对，所以 `mergeContractVerified = true` 的真实含义是“适配器自报”，而不是 Baton 观察到的行为；这个名字会让后续代码把它当成已验证。**
   建议由 Baton 在临时库里实际跑四个场景、比对文件结果，或者把字段改名为 `mergeContractAttested`。

### M7 src/workbench/sync/auto.ts:121

[spec · 原判 Minor]

2. **`src/workbench/sync/auto.ts:121` — 触发：两个独立进程（比如以后另起的 CLI，或第二个服务 home）对同一个 stateDir 或同一个目标库执行 `syncOnce`；影响：`ACTIVE_SYNC_MUTEXES`（`auto.ts:119`）和 `restore.ts` 的 `RESTORE_STORE_LOCKS` 都只在进程内生效，跨进程时可能并发暂存或应用同一个来源。**
   - 依据：目前 src 中没有产品代码调用它们，服务又是单实例（账本第 367–368 行已经说明），所以在本次交付范围内可以接受。
   - 修复建议：接入真实同步前，在 stateDir 下加跨进程独占锁（用 O_EXCL 创建锁文件并记录 PID 和启动时间，或者用 flock）；写入目标根之前同样加锁。

### M8 src/workbench/sync/auto.ts:242

[quality · 原判 Minor]

4. **`src/workbench/sync/auto.ts:242`、`:260`，`src/workbench/sync/restore.ts:1006`｜触发：第二个进程用同一个 stateDir 调 `syncOnce` 或 `applyStagedRestore`，例如以后加的 CLI 入口，或误启动的第二个服务｜影响：`ACTIVE_SYNC_MUTEXES` 和 `RESTORE_STORE_LOCKS` 都只是进程内的 Map，两个进程对 `state.json` 的读改写会互相覆盖，基线或未解决冲突的记录可能丢失。**
   目前没有生产调用方，服务又是单实例，所以只是接入前必须补上的前提。建议接入前在 stateDir 加一个 `O_EXCL` 锁文件，或复用服务的单实例锁，并写进模块注释。

### M9 src/workbench/sync/github.ts:1130

[quality · 原判 Minor]

6. **`src/workbench/sync/github.ts:1130`、`:1515`｜触发：`pnpm build` 把 `src/` 全量编译进 `dist/`｜影响：测试替身 `createSimulatedPrivateStore`（约 400 行，带 `unsafeRevealSecretForTestOnly` 和注入失败的开关）和生产类 `GitHubStore` 在同一个模块里导出，会随 dist 一起分发；`OrcaExecutor` 的模拟端口也写在生产类里。服务四文件锁不包含这些模块，所以打包产物不受影响。**
   建议把替身挪到 `tests/` 或单独的 `testing/` 入口，并从构建中排除。

### M10 src/workbench/sync/restore.ts:707

[spec · 原判 Minor]

3. **`src/workbench/sync/restore.ts:707` — 触发：恢复到一个已绑定的大型 Obsidian 库（含视频等大附件，或者这次只选了其中一个子目录）；影响：`scanLocalDestinationManifest` 会递归整个绑定根，把每个普通文件全量读进内存来算摘要，不限类型和大小，也不限于本次选区。大库会长时间卡住或内存暴涨，与规格 G 对大附件"保留上一份完整快照、不把半成功报成完成"的稳健性预期不符。不会泄露数据，摘要只在本机计算。**
   - 修复建议：只扫描这个来源选区涉及的路径；改用流式哈希，并沿用任务 22 的大小和类型上限；超限的条目按"本地保留、不参与比较"处理。
