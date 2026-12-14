# 第 12 段终审修复报告（F1–F5）

## 结论

**DONE** — 按修复清单 `super-dev-phase3-seg12-fix-brief.md` 与协调者回复 `msg_39368de9568d` 一次完成 F1–F5 全部五组 Important 修复，每组均完成真实 RED → GREEN 与兼容用例验证，离线 `pnpm build` 退出 0，最终在干净树上对齐基线的整套 `final-suite`（`pnpm test`）530/530 全部 PASS，之后未再提交。

> 过程如实记录：首次整套 `final-suite`（`20261214T082304Z-final-suite.log`）在 45 个测试文件并发满载运行时出现 1 例与本轮改动无关的既有测试时序抖动（`tests/workbench/serena-manager.test.ts:1362`，该文件 `:291-293` 的 `flushUi()` 仅固定等待 `6 × 10ms`，高负载下未等完 Unix socket 重绘）；独立运行 `tests/workbench/serena-manager.test.ts` 20/20 通过，严守范围约束未改动该文件；在干净树重跑 `final-suite`（`20261214T082416Z-final-suite.log`）530/530 全绿通过。

## 提交与变更范围

- **基点与终点**：`4f5d070..c8e7ded`（完整 HEAD：`c8e7dedb92c91da229ba7253778ab058a59e934a`，分支 `feature/v1.0`，工作区干净）
- **提交清单**：
  1. `9a3f0eb` `fix: 本机执行器启动意图先落盘并加固崩溃重定位与不确定启动处理`（F1）
  2. `61c8138` `fix: 发行检查拒绝证据自报绕过实测、前置任务核验与产物清单绑定`（F2）
  3. `ad79361` `fix: 私库写入门禁改为模块私有 WeakSet 登记，不再采信自报 storeKind`（F3）
  4. `899c5a6` `fix: 只读句柄隔离写方法并为模拟私库管理操作补齐服务端权限核验`（F4）
  5. `c8e7ded` `fix: 修正桌面未连接私库时关于内置工作流的超前文案`（F5）
- **变更文件（13 个，零 `.go` 文件改动，未触碰任务 4/17、旧 CLI、`plan.md`、`spec.md` 与 SDD 账本）**：
  - 源码：`src/workbench/execution/tmux.ts`、`src/workbench/execution/local.ts`、`src/workbench/execution/coordinator.ts`、`src/workbench/sync/github.ts`、`src/workbench/sync/publisher.ts`、`scripts/workbench/release-check.mjs`、`desktop/ui/sync.js`、`desktop/ui/knowledge.js`、`docs/workbench/acceptance.md`
  - 测试：`tests/workbench/local.test.ts`、`tests/workbench/release.test.ts`、`tests/workbench/publisher.test.ts`、`tests/workbench/private-setup.test.ts`

## 测试运行与构建摘要

所有测试均在进程内 `export PATH="/usr/local/bin:$PATH"`（`/usr/local/bin/node` v26.5.0）下经 `test-run.py` 执行，聚焦测试不带 `--baseline`。

| 阶段 / 标签 | 结果 | 测试统计 | 日志路径 |
|---|---|---|---|
| F1 RED (`final-fix1-red`) | FAIL（6 条新增 F1 业务红灯，19 条既有全过） | tests=25 failures=6 exit=1 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T081303Z-final-fix1-red.log` |
| F1 GREEN (`final-fix1-green`) | PASS（含 `no-orca`/`claude-codex`/`pi-agy` 兼容回归） | tests=86 failures=0 exit=0 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T081454Z-final-fix1-green.log` |
| F2 RED (`final-fix2-red`) | FAIL（4 条新增 F2 业务红灯，10 条既有全过） | tests=14 failures=4 exit=1 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T081603Z-final-fix2-red.log` |
| F2 GREEN (`final-fix2-green`) | PASS | tests=14 failures=0 exit=0 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T081739Z-final-fix2-green.log` |
| F3 RED (`final-fix3-red`) | FAIL（1 条新增 F3 红灯，5 条既有全过） | tests=6 failures=1 exit=1 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T081823Z-final-fix3-red.log` |
| F3 GREEN (`final-fix3-green`) | PASS（含 `restore`/`private-setup` 兼容回归） | tests=22 failures=0 exit=0 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T081946Z-final-fix3-green.log` |
| F4 RED (`final-fix4-red`) | FAIL（2 条新增 F4 红灯，6 条既有全过） | tests=8 failures=2 exit=1 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T082023Z-final-fix4-red.log` |
| F4 GREEN (`final-fix4-green`) | PASS（含 `restore`/`private-setup` 兼容回归） | tests=24 failures=0 exit=0 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T082124Z-final-fix4-green.log` |
| F5 RED (`final-fix5-red`) | FAIL（1 条新增 F5 红灯，5 条既有全过） | tests=6 failures=1 exit=1 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T082212Z-final-fix5-red.log` |
| F5 GREEN (`final-fix5-green`) | PASS（含 Go Bridge `TestWindowBoundary`/`TestPrivateSetupBridgeScope`） | tests=6 failures=0 exit=0 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T082228Z-final-fix5-green.log` |
| 离线构建 (`pnpm build`) | PASS（`tsc -p tsconfig.json` exit 0） | exit=0 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T082249Z-final-fix-build.log` |
| `final-suite` 首次运行 | FAIL（1 例范围外既有 `serena-manager.test.ts:1362` 并发 60ms 抖动） | tests=530 failures=1 dirty=false | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T082304Z-final-suite.log` |
| `final-suite` 最终干净树 | **PASS**（对齐 `baseline`，`known=0 new=0`，之后零提交） | **tests=530 failures=0 errors=0 skipped=0 exit=0 20.6s dirty=false** | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T082416Z-final-suite.log` |

> 说明：F1 前两次试跑（`20261214T081103Z`、`20261214T081132Z`、`20261214T081211Z`、`20261214T081239Z`）因 RED④ 新增夹具选项未对齐 `compileRun`/`createLocalCoordinator` 签名而修正，正式 RED 以 6 条全因业务缺失失败的 `20261214T081303Z-final-fix1-red.log` 为准；F3 的 `20261214T081905Z-final-fix3-green.log` 因并发编辑未写入而重跑，正式 GREEN 为 `20261214T081946Z-final-fix3-green.log`。

## 逐组修复、RED → GREEN 与 Expected 对照

### F1：本机执行器启动后、绑定落盘前崩溃（`9a3f0eb`）

- **根因与修复**：
  1. `src/workbench/execution/local.ts`：`bindAttempt` 包入 `try/catch`，抛错直接返回 `failed/launch-failed`、不抛异常、不拉起进程；拉起任意进程之前，先原子落盘启动意图（含 `key`、`ref`、`roleId`、`phase`、`ownerEpoch`、`workspaceBindingId`、`workspaceKey`、`bindingId`、`configuredModelRef`、`sessionId`、`instanceId`、`processEpoch`、`jumpRef`、`interactive`、`tmuxSessionName`、`intentCreatedAt`、`intentServer` 与 `receipt=unknown/source-unavailable`）；意图落盘失败立即撤销绑定并移除内存记录，返回 `failed/launch-failed`，不拉起进程。
  2. `src/workbench/execution/tmux.ts`：新增 `TmuxLaunchError(code, uncertain)`、`probeTmuxServerIdentity`、`relocateTmuxSessionByName`。`startTmuxSession` 在 `new-session` 返回后若输出不可解析（`tmux-launch-unparseable`）或出生时间缺失且 `kill-session` 未确认成功，一律抛 `uncertain=true`；仅 `new-session` 之前错误或 `kill-session` 确认成功抛 `uncertain=false`。`LocalExecutor.start` 捕获 `uncertain=true` 后立即按精确会话名 `=baton-<sessionId>` 重定位：成功且经 `#verifyLiveTarget` 有效则按 `delivered` 落盘，否则保留意图记录并返回 `unknown/source-unavailable`。
  3. 重启恢复（`LocalExecutor.#ensureLoaded`）：对仅有启动意图的交互记录，用 `list-panes -s -t =baton-<sessionId>` 校验恰好一个窗格、会话名精确相等、窗格出生秒 `paneStartedSec >= intentSec`，并按协调者 `msg_39368de9568d` 细化校验服务器身份（有 `intentServer` 时活着的服务器 `pid` 与 `startedAt` 须完全一致；冷启动无 `intentServer` 时须 `serverStartedSec <= paneStartedSec`），通过后再走 `#verifyLiveTarget` 与 `restoreAttemptBinding` 并补全落盘；找不到或核验不过时保留 `unknown/source-unavailable`、不恢复通道绑定；headless 仅意图记录同理保留 `unknown/source-unavailable`、不恢复绑定。
  4. `src/workbench/execution/coordinator.ts`：`reattachRun` 对缺失/已撤销/已替换绑定且 `task.state === 'running'` 的尝试，不再直接跳过，而是同步向调度器提交 `unverified` 观测，使重连后视图转为 `unknown` 而非滞留 `starting`，同时保持写占用、撤销产物交接授权、不重派。
- **同类问题排查与防回归**：排查了 `tmux.ts` 内 `list-panes -t '=name'` 在无 `-s` 时可能前缀匹配及漏检多窗口的问题，改为 `list-panes -s -t =<name>` 并叠加 `lines.length === 1 && row.sessionName === sessionName` 双重防线；排查了 `LocalExecutor` 内部读取出生时间与既有 `vi.spyOn(tmux, 'readProcessStartTime')` 测试的兼容性，未注入自定义读取器时直调导入的 `readProcessStartTime`。
- **兼容边界落实**：新增持久化字段全部设为可选，旧格式绑定文件照旧加载；任一条目损坏/错配整份拒绝绝不覆写策略不变；不新增回执 `reasonCode`；未把不确定启动改判失败；禁止按最近会话猜测。
- **RED → GREEN 与 Expected 对照**：
  - RED①（冷启动拉起后最终落盘前崩溃重启收迟到回报一次）：`ENOENT` 失败 → GREEN 通过。
  - RED②（`bindAttempt` 抛错返回 `failed/launch-failed` 不抛异常）：`EEXIST` 抛出 → GREEN 通过。
  - RED③（意图落盘失败撤销绑定不建会话）：异常穿透且已拉起进程 → GREEN 通过。
  - RED④（只有意图会话不存在重启保留 `unknown`、协调器视图为 `unknown` 不重派；headless 同理）：视图停在 `starting` → GREEN 通过。
  - RED⑤（`tmux-launch-unparseable` 与出生时间缺失且 `kill-session` 失败返回 `unknown` 或重定位 `delivered`，仅 `kill-session` 成功返回 `failed`）：误判 `failed` → GREEN 通过。
  - 细化单测（依据 `msg_39368de9568d`）：已记录服务器 `pid`/`startedAt` 不符拒收、窗格早于意图时间拒收、冷启动分支正常接受、旧格式绑定文件加载兼容 → 全部 GREEN。
  - 兼容回归：`local.test.ts` 原 19 条 + `no-orca.test.ts` + `claude-codex.test.ts` + `pi-agy.test.ts` 全部通过（86/86）。

### F2：发行检查证据自报绕过核验与产物绑定（`61c8138`）

- **根因与修复**：
  1. `scripts/workbench/release-check.mjs`：`checks.notarization` 仅在 `allowStaplerCheck === true` 且真实运行 `/usr/bin/xcrun stapler validate` 退出码为 0 时通过，否则一律加 `stapler-unvalidated`；新增可注入 `verifyPrerequisites`（默认返回未核实，CLI 使用默认值），不再凭证据布尔值放行 Task 4/17，证据仍可追加 `incompleteTasks` 阻断；期望版本固定仅取 `package.json`，证据 `projectVersion` 不符时加 `version-mismatch`；清单固定读取 `join(dirname(app), MANIFEST)`，证据 `manifestPath` 不存在加 `manifest-missing`、解析后非同一真实路径加 `manifest-mismatch`；单次读取清单原字节完成安全扫描与指纹核对后计算 `verifiedManifestDigest`，7 项实机证据均须携带 `artifactDigest` 且与该 SHA-256 一致，否则按项加 `real-device` 类阻断。
  2. `docs/workbench/acceptance.md:46`：明确补充“外部证据文件只能追加阻断，不能替代 `xcrun stapler validate` 实测、前置任务独立核验与实机项对本次核对清单 `Baton.app.manifest.json` 的 SHA-256 指纹绑定”。
- **兼容边界落实**：保留全部既有阻断码与分类；`autoPublished` 恒 `false`；CLI 仍仅 `--app`/`--evidence`；`createDefaultLocalEvidence` 仍判不可分发；`assertReadOnlyCommand` 白名单不变。
- **RED → GREEN 与兼容用例调整说明（依据 `msg_39368de9568d`）**：
  - RED①–RED④（未开 `allowStaplerCheck`、证据自报 Task 4/17、覆盖 `projectVersion`/重定向 `manifestPath`、缺/错 `artifactDigest` 与 `acceptance.md` 边界）4/4 由 `distributable: true` 红灯转为全部阻断绿灯。
  - 既有测试输入调整（仅改输入，**断言除 `:362` 核验 stapler 实际执行外零改动、零删除**）：
    1. `tests/workbench/release.test.ts:349-363`（原全通过用例）：按清单改为传 `allowStaplerCheck: true`、注入 `verifyPrerequisites`、合成 `xcrun stapler validate` exec 与真实清单 `artifactDigest` 才判可分发。
    2. `tests/workbench/release.test.ts:495-530`（模拟/缺项/泄密实机证据用例）：按协调者回复 `msg_39368de9568d` 仅补齐输入（`allowStaplerCheck: true`、`verifyPrerequisites`、合成 stapler exec、其余实机项的 `artifactDigest`），保留原缺陷注入与 `REAL_DEVICE_UNVERIFIED` 等全部断言不变。
  - 其余 8 条既有 `release.test.ts` 用例一字未改原样通过（14/14）。

### F3：私库写入门禁改为模块私有登记（`ad79361`）

- **根因与修复**：`src/workbench/sync/github.ts` 引入模块私有 `VERIFIED_SIMULATED_STORES = new WeakSet<PrivateStore>()`，仅由 `createSimulatedPrivateStore` 注册；`GitHubStore.getInjectedStoreForIsolatedWrite()` 改为校验该 `WeakSet` 与 `Boolean(REAL_PUBLISH_VERIFIED_FLAG)`，未登记存储在未开启真实发布验证时固定抛 `real-publish-unverified`；`src/workbench/sync/publisher.ts` 移除冗余的 `storeKind` 字符串判断，`storeKind` 仅作展示与诊断用。
- **兼容边界与 RED → GREEN**：保留 `PrivateStore.storeKind` 与全部状态回显；RED 手工拼装自报 `isolated-test-double` 的普通对象注入演练模式，初始化、发布、转移、停发及 `verifyOwnerFromRemote` 在修复前穿入门禁（报 `invalid-approval`），修复后全部被 `real-publish-unverified` 拒绝且写调用计数为 0；`publisher`/`restore`/`private-setup` 兼容用例 22/22 全部原样通过。

### F4：只读句柄隔离写方法与模拟私库管理权限服务端核验（`899c5a6`）

- **根因与修复**：
  1. `src/workbench/sync/github.ts` 新增 `ReadOnlyPrivateStore` 只读接口，`GitHubStore.getInjectedStoreForReadOnly()` 仅返回 `Object.freeze` 冻结的只读视图（`storeKind`、`getRepoMeta`、`readSnapshotByOid`、`listHistory`），不含任何写方法。
  2. `createSimulatedPrivateStore` 为每个模拟私库生成独立账户级管理凭据（不绑定设备，覆盖旧机丢失场景），登记在模块私有 `SIMULATED_STORE_ADMIN_CREDENTIALS = new WeakMap<PrivateStore, string>()` 并纳入防泄漏秘密列表与正则；`revokeDeviceWrite`、`grantDeviceWrite`、`suspendPublishing` 在服务端入口以 `constantTimeStringEqual` 核验 `adminCredential`，缺失或错误立即抛 `unauthorized-writer` 且不改任何状态或计数。仅演练模式 `GitHubStore.getInjectedStoreForIsolatedWrite()` 通过冻结写代理从私有登记注入该凭据，`receive-only` 与原始 `store` 持有方均无法取得。
- **兼容边界与 RED → GREEN**：不新增 `SyncRepositoryError` 代码、不改 `PrivateStore` 方法名、不改任何既有测试夹具调用方式；RED①（只读视图冻结且无 5 个写方法）与 RED②（无/错管理凭据直调原始 `sim.store` 撤销/授权/停发均被 `unauthorized-writer` 拒绝且 `getRepoMeta` 前后一致，同时经演练模式 `GitHubStore` 转移与停发照常成功）由 2 败转为全部通过；关联兼容用例 24/24 全绿。

### F5：桌面未连接私库文案不再夸大内置工作流（`c8e7ded`）

- **根因与修复**：仅修改未连接分支两句文案——`desktop/ui/sync.js:95` 改为「无需配置私人同步即可使用本地工作台与团队协作；内置流程入口尚未接入。连接私库后默认只做仅接收恢复。」；`desktop/ui/knowledge.js:70` 改为「当前未连接个人私库：不影响本地工作台使用与内置流程说明浏览，可随时预览各来源边界。」连接后分支与其他文案一字未动。
- **RED → GREEN 与兼容边界**：RED 断言两页未连接文案不含「正常使用内置工作流」与「不影响内置流程浏览」且明确写明「内置流程入口尚未接入」/「内置流程说明浏览」，由失败转通过；既有 `private-setup.test.ts:413` 等 5 条兼容用例（含 Go Bridge 测试）原样通过（6/6）。

## Ruling

- `Final: Ruling:` 依据协调者回复 `msg_39368de9568d` 细化 F1 重启重定位的服务器校验规则：写启动意图前先只读探测 Baton 私有 tmux 服务器，若运行中则记录 `intentServer{pid, startedAt}`，未运行或探测出错记为无且不阻断启动；恢复时有 `intentServer` 则要求活着的服务器 `pid` 与 `startedAt` 完全一致且 `paneStartedSec >= intentSec`，冷启动无 `intentServer` 则要求秒精度 `serverStartedSec <= paneStartedSec` 且 `paneStartedSec >= intentSec`（不增设秒数容差），两分支均须满足精确会话名 `=baton-<sessionId>`、恰好一个窗格并走 `#verifyLiveTarget` 与 `restoreAttemptBinding`。理由：`ps -o lstart=` 为整秒精度，首次冷启动私有服务器跨整秒时若硬套 `serverStartedSec <= intentSec` 会使约一成合法崩溃退回 `unknown`，违背 spec 第 56 行迟到回报要求；而随机 `sessionId` + 重启前 `#ensureLoaded` 先行保障冷启动分支无冒名路径。
- `Final: Ruling:` 依据协调者回复 `msg_39368de9568d`，除清单点名的 `tests/workbench/release.test.ts:349-363` 外，同步仅调整同文件 `tests/workbench/release.test.ts:495-530` 的输入参数（补充 `allowStaplerCheck: true`、`verifyPrerequisites`、合成 stapler 成功 exec 与有效 `artifactDigest`），以在 F2 阻断证据自报后继续满足其原前提并保持 `REAL_DEVICE_UNVERIFIED` 等全部断言一字不改、不删。

## 子代理返回自检清单（四件套 4.5）

- **📊 证据摘要**：
  - 实际命中行（去重）：`G1`、`G2`、`S1`、`S2`（另有 3 条 P.3 门禁探测 `NA`）
  - 证据模式：`manual(hook_absent)`（`evidence-hook.py probe` 返回 `manual reason=unknown_host`）
  - jsonl 绝对路径：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-seg12-fix.jsonl`
  - 总行数：25 行（全部 `exit=0`）
- **✅ 铁律合规性声明**（逐行「命中行 → 日志行号」）：
  - `NA`（P.3 门禁探测：`graphify query --help`、`serena initial_instructions` 明确返回 `active-project: /Users/ma/cache/AI/Baton/.worktrees/v1.0`、`serena find_symbol /parseFrame` 语义探针）→ 第 1、2、3 行
  - `G1`（`graphify affected`：`local.ts`、`tmux.ts`、`github.ts`、`release-check.mjs` 定范围，及 `coordinator.ts`、`publisher.ts` 改后回图核验）→ 第 4、5、6、7、24、25 行
  - `G2`（`graphify explain`：`sync.js`、`knowledge.js`）→ 第 8、9 行
  - `S1`（`serena get_symbols_overview` / `find_symbol`：`local.ts`、`tmux.ts`、`github.ts`、`release-check.mjs`、`LocalExecutor`、`Scheduler/reconcile`、`Scheduler/claim`、`RunTaskView`、`LocalCoordinator/reattachRun`、`compileOptionsSchema`）→ 第 10、11、12、13、18、19、20、21、22、23 行
  - `S2`（`serena find_referencing_symbols`：`startTmuxSession`、`getInjectedStoreForReadOnly`、`getInjectedStoreForIsolatedWrite`、`createSimulatedPrivateStore`）→ 第 14、15、16、17 行
- **⛔ 硬停标记**：无。
