# Task 21 交付报告（第 8 段 · Serena 交接预览、登录恢复及逆序回退隔离演练）

## 1. 结论

- **结论**：`DONE_WITH_CONCERNS`
- **摘要**：按第 8 段限定与 `task-21-brief.md` 完成了无真实副作用的交接模型（`planTakeover`、`applyTakeover`、`rollbackTakeover`）、RF4 登录恢复模型（`resumeDesired`）、受控 CLI/桌面服务/Go Bridge/UI 最小兼容接线与中文交接回退手册（`docs/workbench/serena-handoff.md`）。严格沿用 Task 20 `9adaddf` 精确逐项确认语义（拒重复、多余、缺项、非法元素与未知决策，重复预览/取消/断线重连绝不复活旧批准），未还原或削弱 Task 20 任何既有门禁。
- **保留关注点（Concerns）**：依第 8 段限定与账本第 5、66–68、101–102、287–301 行，尚无获准独立管理核心发布物与真实旧方停写证明；**当前仅完成合成前态与隔离临时目录下的演练验证，未迁入独立核心、未执行真实切换/登录项接管、未跨仓改动或退役 Proxy RS**，`resources/workbench/serena/runtime.lock.json` 保持 `guidance-only`（`installable: false`、`artifacts: []`）。

## 2. 提交与改动范围

- **基点（保留不动）**：`9adaddff40a331bee5134f1ca3185081062c0ecf`
- **本次提交**：`fbc12b789b263db22f31cbd190df30dd0431ee3d`（`feat: 实现 Task 21 Serena 交接预览、登录恢复及逆序回退隔离演练`）
- **提交区间**：`9adaddf..fbc12b7`
- **分支与工作树**：`feature/v1.0`，工作区干净（`git status --short` 为空，`dirty=false`），未 push、未 merge 主干。
- **改动文件清单（16 个，+4263 / -34）**：
  - 新建（5 个）：`src/workbench/serena/takeover.ts`、`src/workbench/serena/resume.ts`、`desktop/ui/takeover.js`、`docs/workbench/serena-handoff.md`、`tests/workbench/takeover.test.ts`
  - 原简报指定修改（3 个）：`desktop/ui/serena.js`、`src/workbench/serena/cli.ts`、`src/workbench/service.ts`
  - 最小必要兼容接线（8 个）：`src/workbench/ipc.ts`、`desktop/main.go`、`desktop/runtime.lock.json`、`desktop/confirm.go`、`desktop/bridge.go`、`desktop/confirm_test.go`、`desktop/ui/commands.js`、`desktop/ui/app.js`
  - 受保护且核验零改动：`resources/workbench/serena/runtime.lock.json`、`scripts/workbench/package.mjs`、`desktop/bridge_test.go`、`src/cli.ts`、`src/core/paths.ts`、`src/workbench/contracts.ts`。

## 3. RED → GREEN 对照与 Expected 核验

### RED → GREEN 实证过程

1. **RED（`task21-red`，`20261213T190255Z-task21-red.log`）**：先建立最小未实现骨架并编写完整 7 组 RF4 `oneManager` 测试套件 `tests/workbench/takeover.test.ts`，通过 `test-run.py` 实证 `FAIL focused tests=7 failures=7 errors=0 skipped=0 exit=1 3.4s`（7/7 全部进入用例并因目标业务断言未实现精准红灯，0 编译/加载错）。
2. **GREEN & REFACTOR（`task21-iter` → `task21-green`）**：实现 `takeover.ts` 逐步单管理权状态机/逆序回退/后续合法改动保护/有界一次性门禁、`resume.ts` RF4 分类与幂等拦截、`cli.ts`/`service.ts`/`ipc.ts` 最小接线、Go `main.go`/`confirm.go`/`bridge.go`/`runtime.lock.json`/`confirm_test.go` 显式清单与 Bridge 确认门禁、前端 `takeover.js`/`serena.js`/`commands.js`/`app.js` 及 `docs/workbench/serena-handoff.md`；修清并发测试钩子单次阻滞、`takeover.js` 忙态调用、`cli.ts` 错 `--root` 零探测词法校验及 `SerenaRootState`/`SerenaOverallState` 严格类型对齐后，在干净提交 `fbc12b7` 上取得 7/7 聚焦全绿、Task 20 20/20、关联 8 组 159/159、原壳离线打包 3/3、全量 Go 27 子测试全绿。

### Expected 逐条对照

| 预期要求 | 实现与验证证据 |
|---|---|
| 缺停写证明、伪造/导入/UI/CLI/环境变量证明、旧版重启更新可覆写、双管理、双恢复、服务标识冲突、旧 App 包依赖、未验证快照与尝试解锁真实执行均阻断或仅预览 | `planTakeover` 逐一返回 `missing-stop-write-proof`、`unverified-stop-write-proof`、`legacy-reassert-risk`、`dual-manager-detected`、`dual-resume-items-detected`、`service-label-collision`、`legacy-app-bundle-dependency`、`unverified-prestate-snapshot`、`real-management-disabled`（`previewOnly: true, confirmable: false`），阻断计划无法签发确认且 `applyTakeover` 拒绝伪造 `Approval` |
| 隔离正例逐步模拟单管理权与唯一恢复项、保留原登记/端口/期望状态/索引/锁/白名单、隔离目录零实际写入 | `applyTakeover` 按 5 步正序执行并在 `stepTrace` 逐一核验 `activeWriters <= 1 && enabledResumeCount <= 1`，沿用全部 `preservedState`，实测隔离临时目录操作前后 `snapshotTree` 完全一致（`mutations=0, realEffectApplied=false`），`runtime.lock.json` 保持 `guidance-only` |
| 任一步中断或旧版反扑立即暂停保快照、逆序回退先撤新权再复旧方、不覆盖后续合法更改、回退中途失败停在零双写安全态并可再恢复 | 5 个步骤逐一注入中断与旧版反扑 `legacy-reassert-risk` 均返回 `paused-for-rollback`（`singleOwnerInvariantHeld=true, dualWriteDetected=false, dualResumeDetected=false`）；`rollbackTakeover` 先执行 `revoke-baton-owner` 再依次恢复恢复项与 CLI，完整保留 `preservedPostChanges`，冲突变更拒为 `post-handoff-change-conflict`，中途失败停在 `rollback-failed-paused`（`retryable=true`）并支持重新确认后二次完成恢复 |
| 错归属、过期/伪造/重放凭据、精确逐项确认（拒重复/多余/非法/未知决策）与并发互斥全部拒绝 | `confirmTakeoverPlan` / `confirmTakeoverRollback` / `createTakeoverDesktopHandlers` / `validateDemoTakeoverConfirm` / Go `ConfirmGate` 五处统一 `exactChecksMatch` 与显式 `approve/cancel` 决策；实证拒重复项、多余项、未知决策、取消复活、重复预览旧 ID、伪造/重放 `Approval`、错归属回退（`wrong-owner`）及同目标并发（`concurrent-takeover`） |
| RF4 登录恢复仅恢复已核实运行项，主动停用不唤醒，外置盘离线/临时缺失/无权限/未知态不注销不清空，防双恢复与重复登录 | `resumeDesired()` 无参默认拒 `no-trusted-source`；双恢复项/旧 App 包/真实执行请求全拒 0 唤醒；混合 6 类项目仅已核实 `running` 入 `wokenProjects`（`realStarted=false`），`stopped` 入 `skippedProjects`（`intentionally-stopped`），离线/缺失/无权限/未知全部入 `preservedProjects`（`unregistered=false, cleared=false` 保留端口/索引/锁/白名单）；同 `loginSessionId` 重复调用幂等拒为 `duplicate-login-resume` |
| CLI/UI/交付适配服务行为一致，默认未绑定双拒，演练 UI 零真实调用，守护嵌入清单、Go Bridge、CSP、首屏 health 与四文件编译锁 | 默认 `serveWorkbench(home, {})` 对 `serena.takeover.preview` 与 `serena.takeover.confirm` 双拒 `action-unavailable`；CLI `runNative`、交付适配 `createTakeoverDesktopHandlers` 与挂载 UI 在缺证阻断、错 `--root`、正例演练与回退完全一致；`demo` 模式零真实服务调用；`shell.test.ts` 与 Go `TestWindowBoundary` / `TestActionScope` / `TestTakeoverBridgeConfirm` 全绿 |
| 中文交接回退文档完整、不自称已迁入或退役 | `docs/workbench/serena-handoff.md#交接及回退` 写清前置条件、5 步顺序、独占边界、RF4 恢复、失败暂停与逆序回退、后续改动保护、Proxy RS 独立授权退役与 `isSerenaSender` 拆分条件，以及未做的真实动作清单 |

## 4. 干净树（`dirty=false`）可复验日志清单

全部终验均在提交 `fbc12b7` 后的干净工作树与原离线工具链（`/usr/local/bin/node v26.5.0 arm64`、`pnpm 10.23.0`、`/opt/homebrew/bin/go go1.27.1 darwin/arm64`，`GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly`）上运行；未执行整仓 `pnpm test`，未使用无计数 `exit=4` 包装记录作为通过凭证。

| 阶段 / 标签 | 命令摘要 | 结果与计数 | 原始日志路径 |
|---|---|---|---|
| 红灯实证 `task21-red` | `test-run.py ... --scope focused --label task21-red -- pnpm exec vitest run tests/workbench/takeover.test.ts` | `FAIL focused tests=7 failures=7 errors=0 skipped=0 exit=1 3.4s` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T190255Z-task21-red.log` |
| 迭代通过 `task21-iter` | `test-run.py ... --scope focused --label task21-iter -- pnpm exec vitest run tests/workbench/takeover.test.ts` | `PASS focused tests=7 failures=0 errors=0 skipped=0 exit=0 3.7s`（提交前 `dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T191050Z-task21-iter.log` |
| 干净树聚焦绿灯 `task21-green` | `test-run.py ... --scope focused --label task21-green -- pnpm exec vitest run tests/workbench/takeover.test.ts` | `PASS focused tests=7 failures=0 errors=0 skipped=0 exit=0 3.9s dirty=false`（含真实 Go 无缓存全量 27 子测试子进程校验） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T191407Z-task21-green.log` |
| 干净树 Task 20 回归 `task21-task20` | `test-run.py ... --scope focused --label task21-task20 -- pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `PASS focused tests=20 failures=0 errors=0 skipped=0 exit=0 4.3s dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T191411Z-task21-task20.log` |
| 干净树关联回归 `task21-regression` | `test-run.py ... --scope focused --label task21-regression -- pnpm exec vitest run tests/workbench/{serena-inventory,project,desktop,ipc,contracts,config,magpie,board}.test.ts` | `PASS focused tests=159 failures=0 errors=0 skipped=0 exit=0 6.2s dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T191415Z-task21-regression.log` |
| 干净树原壳离线包 `task21-shell` | `test-run.py ... --scope focused --label task21-shell -- pnpm exec vitest run tests/workbench/shell.test.ts` | `PASS focused tests=3 failures=0 errors=0 skipped=0 exit=0 11.5s dirty=false`（含四文件编译锁与开发/离线包双轮 27 项 Go 实测） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T191421Z-task21-shell.log` |
| 干净树 Go 详单 + 离线构建 + 严格类型 + 格式 + diff | `go -C desktop test -count=1 -v ./...`、`pnpm build`、`tsc --noEmit --strict`、`tsc --noEmit --allowJs --checkJs --strict desktop/ui/{app,commands,serena,takeover}.js`、`node --check`、`gofmt -l`、`git diff --check 9adaddf..HEAD`、`git status --short` | 全部 `exit 0`：Go 5 顶层 / 27 子测试（`Detached` 4、`WindowBoundary` 5、`ActionScope` 5、`StalePreview` 12、`TakeoverBridgeConfirm` 1）全绿，`ok baton.local/desktop 1.604s`；TS/JS 严格类型 0 错误；`gofmt_diff_count=0`；工作树干净 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T191407Z-task21-static-and-go.log` |
| 提交后图更新与语义复核 | `graphify update .`、`graphify affected/explain` + Serena `find_symbol` / `find_referencing_symbols` / `get_symbols_overview` / 14 文件 `get_diagnostics_for_file(min_severity=2)` | 图增量重提取 16/145 文件（2092 节点 / 5560 边 / 81 社区）；14 源码/测试文件 LSP 诊断全部 `{}`；TS/Go/JS/Markdown 符号与调用方逐一坐实 | 见 `super-dev-phase2-task21-dev-worker.jsonl` L57–L93 |

## 5. 本跳 Ruling（决定 — 依据 — 错判代价）

- `Task 21: Ruling: 细分隔离交接与登录恢复返回类型（TakeoverReceipt、TakeoverRollbackResult、ResumeDesiredResult），而不强行复用 src/workbench/contracts.ts#Receipt 或向 SerenaManagementOperation 塞入不相干动作 — 依据是 contracts.ts#Receipt 强绑定运行尝试 Ref 与 delivered/failed/unknown 状态，SerenaManagementOperation 固定为 Task 20 的八类项目管理动作；细分类型可显式固化 isolatedDrill=true、realExecutionEnabled=false、realEffectApplied=false、mutations=0、stepTrace 与单管理权不变量且零改动 contracts.ts — 错判代价是若强行复用 Receipt 的 delivered 状态，会把无副作用隔离演练伪装成已送达真实切换，或破坏 Task 20/Task 11/12 既有协议契约。`
- `Task 21: Ruling: 将交付层受控交接桌面适配器 createTakeoverDesktopHandlers 放在 src/workbench/serena/takeover.ts（以 import type 对齐 DesktopActionHandlers，保持 service.ts 零新增跨目录导入和默认 action-unavailable），并同步 desktop/main.go 显式嵌入 ui/takeover.js、desktop/runtime.lock.json、desktop/confirm.go、desktop/bridge.go、src/workbench/{ipc,service}.ts 与 desktop/ui/{commands,app}.js 的最小显式白名单兼容接线 — 依据是简报明确要求核对嵌入静态清单、Go Bridge、CSP、首次单次 health、四文件编译锁与原用例，且 desktop/bridge_test.go#TestWindowBoundary 严格比对 embed 文件、windowAssets 与 runtime.lock.json 动作列表 — 错判代价是若省略任一侧显式白名单同步，会导致离线打包/窗口边界测试失败，或使交接确认绕过 Go ConfirmGate 的精确必勾与断线清空保护。`
- `Task 21: Ruling: 保持隔离演练边界（仅消费合成前态与临时测试目录，零真实读写），不接入真实切换/登录项写入/Proxy RS 修改，保留 resources/workbench/serena/runtime.lock.json 为 guidance-only — 依据是第 8 段限定与账本第 5、66–68、101–102、287–301 行确认未取得独立核心发布物与真实旧方停写证明，用户仅授权隔离演练 — 错判代价是越权改写本机 CLI/登录恢复项/宿主配置或引发新旧管理方双写覆盖。`

## 6. 已验证隔离范围 vs 未做的真实范围

- **已验证（合成隔离演练范围）**：
  - 合成 `SerenaFacts` / `OwnerFacts` 与测试自有 `/tmp/baton-t21-*` 临时目录（`afterAll` 移入 `~/.Trash/`）上的 `planTakeover`、`confirmTakeoverPlan`、`applyTakeover`、`confirmTakeoverRollback`、`rollbackTakeover`、`resumeDesired`、`createTakeoverDesktopHandlers`、`runNative`、真实 Unix socket IPC、轻 DOM UI（真实模式与 `demo` 模式）以及真实无缓存 Go 子进程全量 27 子测试。
  - 原壳与离线打包（`shell.test.ts`）、Task 20 全部 20 项、8 组关联回归 159 项、离线 `pnpm build`、严格 TS/JS 类型检查与提交后图/语义复核。
- **未做（按限定禁止触碰的真实范围）**：
  - 未安装或迁入真实独立 Serena 管理核心与运行时，未启用真实管理或切换开关；
  - 未触碰本机真实 CLI 入口、macOS 登录项、`~/.local/share/serena-native/` 注册/白名单、项目索引或宿主配置；
  - 未访问或修改 Proxy RS 仓库、未拆出 `isSerenaSender`、未宣称旧管理方停写或退役；
  - 未执行真实重登、旧版真实重启/升级验证、真实 Wails GUI 交互、签名公证、新机实机验证或整仓 `pnpm test`；未执行 S5 / finish / release。

## 7. 四件套 4.5 返回自检清单

### 📊 证据摘要

- **本跳实际命中行（去重）**：`G1, G2, G6, S1, S2, S4`（未执行 S5 / finish / release）
- **证据 JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task21-dev-worker.jsonl`
- **总行数**：`93` 行（`L1–L93`）

### ✅ 铁律合规性声明

- **NA（开局 P.3 活体探测与绑定补证）**：`L1–L3`（`initial_instructions` 返回激活项目 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`；`find_symbol` 精确命中 `src/workbench/contracts.ts` `/parseFrame` L41–48；`graphify query --help` 退出 0）
- **G1（graphify 影响面评估）**：`L4–L7, L79–L80`
- **G2（graphify 节点邻域/锚点概览）**：`L8–L9, L81`
- **G6（graphify 提交后增量更新）**：`L78`
- **S1（Serena 符号定位、文件概览与 14 文件 LSP 诊断）**：`L10–L19, L57–L72, L76–L77, L82–L88`
- **S2（Serena 直接引用查询）**：`L20–L21, L89–L93`
- **S4（Serena 符号体与内容编辑）**：`L22–L56, L73–L75`

### ⛔ 硬停标记

- 无硬停触发（未降级文本搜索、未破坏 Task 20 确认一致性与四文件编译锁、未触碰真实环境或他仓、工作树干净且全部验证通过；因无真实迁入与旧方停写实证，按要求标为 `DONE_WITH_CONCERNS`）。
