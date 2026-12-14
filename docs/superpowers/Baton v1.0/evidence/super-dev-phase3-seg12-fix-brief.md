# 第 12 段终审修复清单（一次修完，不复审）

范围：只修下列 F1–F5 五组 Important，改动逐行能追溯到本清单。基点 4f5d070，分支 feature/v1.0，只在本 worktree 提交，中文提交信息，回报前工作区干净。

## 全局约束

- 禁止联网、安装（含 pnpm install）、付费、真实同步、系统写入、真实钥匙串、GUI 操作、用户默认 tmux 服务器、跨仓操作；测试只用现有隔离夹具（私有 tmux socket、临时 HOME、合成数据、模拟私库）。
- 不碰任务 4、17 的实现，不接任务 18 流程入口，不改 plan、spec、SDD 账本，不在 worktree 建 docs/superpowers/。
- 不新增 IPC 动作、桌面错误码或 Go 侧改动（若确需改 Go，先 orca orchestration ask）。不新增无出处的数值阈值。
- 每组先写有区分力的复现用例：`test-run.py run --scope focused --label final-fix<k>-red` 看着失败，再修到 `final-fix<k>-green` 通过（k=1..5 对应 F1..F5，不带 --baseline）。适用的兼容用例修复前后都要通过。
- TypeScript 类型改动后离线跑 `pnpm build`（tsc）确认 exit 0，日志写进报告；改了 desktop Go 文件才需要离线跑 `go -C desktop test ./...`。

## F1 本机执行器：启动后、绑定落盘前崩溃（Important，RF1）

- 位置：`src/workbench/execution/local.ts:904`（bindAttempt 不在 try 内）、`:1036`/`:1053`（拉起 tmux/子进程）、`:1133`（拉起后才 `#persistBindings`）、`:616`（`#ensureLoaded` 只按落盘记录恢复）；`src/workbench/execution/coordinator.ts:925-928`（无绑定即跳过）；同根因 `src/workbench/execution/tmux.ts:473`、`:489-501`。
- 问题：拉起成功到绑定落盘之间崩溃，重启后找不到这次尝试，原持有者的合法迟到回报被拒（status-channel 只在身份核验为 valid 时放行），任务停在 starting、写占用无法结算。bindAttempt 抛错时 start 直接抛异常而不是返回回执。tmux 会话可能已建却因输出解析失败或 kill 失败返回 failed，会放行重试，出现第二个执行者。
- 期望：
  1. 拉起任何进程之前先把启动意图原子落盘（复用 `#persistBindings` 队列与现有文件），至少含 key、ref、roleId、phase、ownerEpoch、workspaceBindingId、workspaceKey、bindingId、configuredModelRef、sessionId、instanceId、processEpoch、jumpRef、interactive、确定的 tmux 会话名 `baton-<sessionId>`、意图时间。意图落盘失败：撤销绑定，返回 `failed/launch-failed`，不拉起。
  2. bindAttempt 抛错：返回 `failed/launch-failed`（确定未启动），不抛异常。
  3. 重启恢复只有意图的记录（interactive）：在 Baton 私有 tmux 服务器里按精确会话名（`=baton-<sessionId>`）查找；恰好一个窗格、服务器出生时间不晚于意图时间、窗格出生时间不早于意图时间，才重建 tmuxBinding，走现有 `#verifyLiveTarget` 与 `restoreAttemptBinding`，原持有者的迟到回报被接收一次，并把补全后的记录落盘。找不到或核验不过：保留记录，回执为 `unknown/source-unavailable`，不恢复通道绑定、不自动失败、不重派；协调器重连后任务显示未知而不是 starting。
  4. 只有意图的 headless 记录重启后同样保留为 `unknown/source-unavailable`，不恢复绑定（产品四个 CLI 适配器都走 interactive，见 claude.ts:93 的 NativeSession#command）。
  5. 同根因：startTmuxSession 已执行 new-session 后的不确定结果（`tmux-launch-unparseable`；出生时间缺失且 kill-session 失败），start 不得返回 failed。应当按精确会话名立即重定位：成功按已送达处理，否则返回 `unknown`，保留意图并维持占用。只有 new-session 之前的错误，或 kill 确认成功，才算确定未启动、返回 failed。
- 兼容边界：旧格式的绑定文件（没有新字段）必须照旧加载和恢复，新字段一律可选（local.ts `persistedEntrySchema`/`#validatePersistedEntry`）。任一条目不可信时整份拒绝、绝不覆写的策略不变（local.ts:626-664）。不能把不确定的启动改判为失败（local.ts:853 注释、coordinator.ts:1302）。重定位禁止按“最近一个会话”猜（spec 第 56 行）。替换或复用旧窗格仍判 replaced（RF2，Task 8 用例）。不新增回执 reasonCode，复用 `launch-failed`/`source-unavailable`。依据 spec 第 56、58、141 行（发起前落下最小待确认状态，未知只核对、不盲目重跑，暂时未知仍接受合法迟到回报）。
- 回归用例：RED① 用真实 LocalExecutor 和私有 tmux 夹具，在拉起之后、最终落盘之前模拟崩溃（例如注入最终持久化失败后弃用实例），在同一 home 上新建实例：启动次数为 1，原 bindingId 和密钥的迟到回报被接收恰好一次。RED② bindAttempt 抛错时 start 返回 failed，且不拉起进程。RED③ 意图落盘失败时返回 failed，且不建会话。RED④ 只有意图、会话不存在时，重启后回执为 unknown，协调器视图为 unknown，不会第二次启动。RED⑤ tmux 会话已建但解析失败（或出生时间缺失且 kill 失败）时返回 unknown，而不是 failed。兼容：现有 local、no-orca、claude-codex、pi-agy 测试中重启、重连、取消、RF2 的用例全部原样通过；旧格式绑定文件能加载。

## F2 发行检查：证据自报可让伪造产物判为可分发（Important，任务 27）

- 位置：`scripts/workbench/release-check.mjs:637-638`（未跑 stapler 也凭证据判公证通过）、`:648-656`（任务 4/17 只看自报布尔）、`:684-694`（实机项只查格式）、`:305`（证据覆盖期望版本）、`:465`（证据指定清单路径）；`docs/workbench/acceptance.md:46`。
- 问题：一份声称已公证、已装订、任务 4 和 17 已完成、7 项实机全部通过的证据，配上真实签名的包，`verifyRelease` 就输出 `distributable: true`。装订、任务完成度和实机结果都没有经过工具核验，也没和本次产物绑定。
- 期望（原则：证据只能增加阻断，不能解除工具未核实的项）：
  1. 只有真实运行 `xcrun stapler validate`（`allowStaplerCheck: true`）且退出码为 0，`checks.notarization` 才通过；其余情况一律加阻断项 `stapler-unvalidated`（沿用现有代码）。
  2. 任务 4、17 的完成度不再接受证据自报：新增注入项 `verifyPrerequisites`，默认返回“无法核实”，继续加 `task4-incomplete`、`task17-incomplete`（沿用现有代码）。CLI 使用默认值。证据里的 `incompleteTasks` 仍可追加阻断。
  3. 期望版本只取 package.json；证据带 `projectVersion` 且与之不符时阻断。清单路径固定为 `join(dirname(app), MANIFEST)`；证据带 `manifestPath` 且解析后不是同一真实路径时阻断。
  4. 每个实机项必须带 `artifactDigest`，取值等于工具读取并通过指纹核对的那份清单文件的 SHA-256；缺失或不一致时，按项加 real-device 类阻断。
  5. 修正 acceptance.md:46 的表述：证据自报不能替代 stapler 实测、前置任务核验和产物指纹绑定。
- 兼容边界：现有阻断代码和分类全部保留；`autoPublished` 恒为 false；CLI 参数仍只有 `--app`、`--evidence`，不可分发时照旧以非零退出；`createDefaultLocalEvidence` 仍判不可分发；`assertReadOnlyCommand` 的只读命令白名单不变；模拟、敏感、缺项证据的拒绝照旧（release.test.ts 现有用例）。不加新的 CLI 开关。
- 回归用例：RED① 伪造的全通过证据配合成功的合成 exec、不开 allowStaplerCheck，结果不可分发并含 `stapler-unvalidated`。RED② 证据自报任务 4、17 已完成，仍含两条 incomplete 阻断。RED③ 证据覆盖 projectVersion 被阻断；manifestPath 指向别处被阻断。RED④ 实机项缺 artifactDigest 或摘要不符被阻断。兼容：原来的全通过用例（release.test.ts:349-358）改为经 `allowStaplerCheck: true`、注入 `verifyPrerequisites` 和正确的 artifactDigest 才判可分发，证明可分发路径只能经由工具核实的输入达到；其余现有用例原样通过。

## F3 私库写入门禁只认自报 storeKind（Important，任务 24、RF5）

- 位置：`src/workbench/sync/github.ts:894`（`getInjectedStoreForIsolatedWrite`），调用方 github.ts:960、:999，publisher.ts:68，transfer.ts:166、:274。
- 问题：任何注入的存储只要自报 `storeKind: 'isolated-test-double'`，演练模式就会交出全部写路径；`REAL_PUBLISH_VERIFIED_FLAG`（github.ts:9，恒 false）不参与放行。
- 期望：`createSimulatedPrivateStore` 产出的 store 登记进模块私有的 WeakSet，写入门禁只认这个集合；没登记的存储在 `REAL_PUBLISH_VERIFIED_FLAG` 不为 true 时固定抛 `real-publish-unverified`。`storeKind` 只作展示和诊断用。
- 兼容边界：`PrivateStore.storeKind` 字段保留；所有经 `createSimulatedPrivateStore` 创建的演练存储行为不变；`unverified-real-remote` 照旧被拒（publisher.test.ts:233）；receive-only 照旧报 `receiver-write-forbidden`；状态回显不变。
- 回归用例：RED 手工拼装一个自报 `isolated-test-double` 的普通对象（方法齐全）注入演练模式，初始化、发布、转移、停发都被 `real-publish-unverified` 拒绝。兼容：现有 publisher、restore、private-setup 演练用例原样通过。

## F4 接收端经“只读”句柄可改设备清单（Important，任务 24、RF5）

- 位置：`src/workbench/sync/github.ts:882-887`（`getInjectedStoreForReadOnly` 原样返回带写方法的 store）、`:1309-1382`（模拟私库的 revokeDeviceWrite、grantDeviceWrite、suspendPublishing 不核验调用方）、`:200-218`（请求不带调用方凭据），`buildMeta`（:1209）对外暴露 credentialId。
- 问题：接收端拿到“只读”句柄后，能读出写者的 credentialId，撤销合法发布端，随后给任意设备授权或停发。RF5“接收端连设备清单都不能写”只靠客户端约定，和计划任务 24“测试替身必须独立于客户端校验写入身份和有效代次”不符。
- 期望：
  1. `getInjectedStoreForReadOnly` 只返回冻结的只读视图（storeKind、getRepoMeta、readSnapshotByOid、listHistory），类型为新的只读接口，不含任何写方法；内部调用方 fetchRawMeta、receiveSnapshot 的行为不变。
  2. 模拟私库的撤销、授权、停发要在服务端核验仓库管理权限：每个模拟私库生成一份账户级管理凭据，不绑定任何设备（旧机丢失时仍能转移）。凭据只能由演练模式的 GitHubStore 经模块私有登记取得；receive-only 取不到；只持有原始 store 对象的调用方也取不到。用 `constantTimeStringEqual` 核验，缺失或错误时抛现有的 `unauthorized-writer`，设备清单、所有者和代次保持不变。优先采用不改动现有测试夹具调用方式的实现。
- 兼容边界：现有转移、停发、发布、RF5 用例全部原样通过，包括旧设备离线、撤权失败、双端竞争、旧版本返回；“先撤后授”和代次、HEAD 条件更新不变；不新增 SyncRepositoryError 代码；PrivateStore 方法名不变。
- 回归用例：RED① receive-only GitHubStore 的 `getInjectedStoreForReadOnly()` 返回值上没有 revokeDeviceWrite、grantDeviceWrite、suspendPublishing、initializeRepository、conditionalPublish。RED② 不带管理权限直接调用原始模拟 store 的撤销、授权、停发，被 `unauthorized-writer` 拒绝，`getRepoMeta` 前后一致。兼容：经演练模式 GitHubStore 的 transferOwner、suspendPublishing 照常成功。

## F5 桌面文案声称内置工作流可正常使用（Important，任务 4/17 能力夸大）

- 位置：`desktop/ui/sync.js:94`、`desktop/ui/knowledge.js:69`。
- 问题：未连接私库时，页面固定显示“无需配置私人同步即可正常使用内置工作流”“不影响内置流程浏览”。任务 4、17 未实现，流程页自己写的是“未接入 · 不可执行”，和 spec §3 C“没有准备好时不得报告可运行”冲突。
- 期望：sync.js 改为“无需配置私人同步即可使用本地工作台与团队协作；内置流程入口尚未接入。连接私库后默认只做仅接收恢复。”knowledge.js 改为“当前未连接个人私库：不影响本地工作台使用与内置流程说明浏览，可随时预览各来源边界。”（意思一致即可，不得暗示流程可执行。）
- 兼容边界：只改这两句文案，连接后的分支和其他文案不动；private-setup.test.ts:413 现有用例继续通过。
- 回归用例：RED 在 private-setup 测试中断言未连接时两页文案不含“正常使用内置工作流”，同时明确写出入口尚未接入。

## 收尾

- 全部修完并提交后，在干净树上跑与基线一致的整套：
  `python3 "$SUPER_DEV_ROOT/scripts/test-run.py" run --root /Users/ma/cache/AI/Baton/.worktrees/v1.0 --plan-root "/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0" --scope full --baseline baseline --label final-suite -- pnpm test`
  必须 PASS，之后不再提交。
- Baseline scope: pnpm test
- 报告逐组写：兼容边界的落实、RED→GREEN 标签与日志、兼容用例、提交范围、`pnpm build` 结果、final-suite 摘要；无法按清单完成的项写 `Final: Ruling:` 草稿说明理由，并用 orca orchestration ask 先问，不擅自缩小范围。
