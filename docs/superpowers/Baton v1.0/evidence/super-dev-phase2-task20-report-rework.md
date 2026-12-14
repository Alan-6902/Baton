# Task 20 返工报告（第 8 段 D3 · 隔离演练加固）

## 1. 结论

- **结论**：`DONE_WITH_CONCERNS`
- **摘要**：D2 核查指出的 3 组缺口（交付层 CLI/UI 共用策略与演练 UI 策略遵循、真实 Bridge 逐项确认/投影一致/真正一次性与有界记录、先验根零探测/来源冻结/完整指纹与 CLI 加固）均已按「先红灯实证 → 最小必要修复 → 干净树全量验证」闭环完成；改动严格限定在原 14 文件范围内（本次返工改动 12 个文件，受保护文件零改动），且保留了 30000/30001 边界、正常批准演练、取消、未知拒绝与零副作用对照。
- **保留关注点（Concerns）**：依第 8 段限定与账本第 5、66–68、287–288 行，仍无独立管理核心来源、无旧方停写证明，产品默认无真实管理执行后端，`resources/workbench/serena/runtime.lock.json` 保持 `guidance-only`（`installable: false`、`artifacts: []`），真实管理未启用且未验证真实运行环境。

## 2. 提交与工作区范围

- **任务原基点**：`4fcdf3211c6fe4e5a862e461260fe135117ea417`
- **本次返工起点（首交）**：`c7f87ea30a1272b1e1313e825b58647ba70a3b88`
- **本次返工提交**：`7b0e2d0f94156d97b10f3bae3206aef0ef257419`（`fix: 加固 Task 20 交付层共用策略、Bridge 逐项确认一次性、先验根边界与完整指纹`）
- **提交区间**：返工 `c7f87ea..7b0e2d0`；Task 20 总区间 `4fcdf32..7b0e2d0`
- **分支与工作树**：`feature/v1.0`，工作区干净（`git status --short` 为空，`dirty=false`），未 push、未 merge 主干。
- **本次返工修改文件（12 个，均属于原 14 文件）**：
  - 交付源码（10 个）：`src/workbench/serena/hosts.ts`、`src/workbench/serena/cli.ts`、`src/workbench/serena/manager.ts`、`src/workbench/ipc.ts`、`src/workbench/service.ts`、`desktop/confirm.go`、`desktop/bridge.go`、`desktop/ui/commands.js`、`desktop/ui/serena.js`、`desktop/ui/app.js`
  - 测试文件（2 个）：`desktop/confirm_test.go`、`tests/workbench/serena-manager.test.ts`
  - 首交已有且本跳无需改动的 2 个原文件：`desktop/main.go`、`desktop/runtime.lock.json`
  - 受保护且零改动确认：`resources/workbench/serena/runtime.lock.json`、`scripts/workbench/package.mjs`、`desktop/bridge_test.go`

## 3. 三组 D2 缺口：红灯 → 修复 → 绿灯对照

### 缺口 1：CLI / UI 共用策略在交付代码成立，演练 UI 严格遵循策略

- **红灯实证（`task20-rework-red`，`20261213T181852Z-task20-rework-red.log`）**：
  - 原 `desktop/ui/app.js` 在 `demo` 模式下对所有动作无条件填充 `unregistered` + `processState: unverified` + 固定 `a` 指纹 + `confirmable: true`，导致点 `unregister` / `start` / `stop` / `exempt-remove` 均出现批准按钮并可勾选自报通过，`exempt-add` 缺失 `whitelist-ui-boundary`；红灯用例 `D3缺口1红灯` 在 `demoRoot.querySelector('[data-serena-confirmable="false"]')` 精准失败。
  - 原 `tests/workbench/serena-manager.test.ts` 在测试内手写 `projectToServicePreview` 与 `previewSerena`/`confirmSerena` 业务实现，交付代码缺少受控桌面适配层。
- **修复内容**：
  - `src/workbench/serena/manager.ts`：导出交付层适配器 `createSerenaDesktopHandlers(bindings: readonly SerenaProjectBinding[])`，与 CLI `runNative` 实际复用同一个 `SerenaManager` 策略与一次性确认签发；采用 `import type { DesktopActionHandlers } from '../service.js'`，保持 `src/workbench/service.ts` 零新增跨目录导入（四文件编译锁完好），且默认 `serveWorkbench(home, {})` 仍不绑定任何 Serena 处理器、保持 `action-unavailable`。
  - `desktop/ui/serena.js`：导出与 `SerenaManager`/`ConfirmAction` 同口径的 `evaluateDemoSerenaPreview` 与 `validateDemoSerenaConfirm`，按操作-状态矩阵、文件数上限、Java JDTLS 成本与白名单 UI 边界实时求值；未登记态对 `unregister`/`start`/`stop` 阻断为 `not-registered`、`exempt-remove` 阻断为 `not-exempted`，不渲染批准按钮且绝不自报通过；`exempt-add` 带 `whitelist-ui-boundary` 与 `java-memory-cost`；保留可操作合成正例（`register`/`exempt-add`）与取消，且全程零真实服务调用。
  - `desktop/ui/app.js`：`demo` 模式切换为调用 `evaluateDemoSerenaPreview` / `validateDemoSerenaConfirm`，真实模式通过受控服务透传 `previewId` 并展示服务端阻断原因。
  - `tests/workbench/serena-manager.test.ts`：删除测试内自写 `projectToServicePreview` 与手写 `previewSerena`/`confirmSerena` 业务逻辑，改为直接调用交付函数 `createSerenaDesktopHandlers`，并补充同一隔离项目在「未登记」「已登记运行中」「已登记已停用」三态下 CLI (`runNative`) / 交付桌面服务 / 真实挂载 UI 的同事实对照。
- **绿灯验证**：`task20-rework-green` 中 `D3缺口1` 与原共享策略用例全部通过，`shell.test.ts` 确认四文件编译锁完好。

### 缺口 2：真实桥接路径的逐项确认、三端投影一致与真正的一次性

- **红灯实证（`task20-rework-red`，`20261213T181852Z-task20-rework-red.log`）**：
  - Go 红灯子测试（通过真实 Go 子进程执行）：原 `ConfirmGate.RegisterPreview` 放行未登记 `start` 与未知登记态 `mystery-state`；相同事实再次 `RegisterPreview` 覆写 `used: false` 复活旧确认；原 `Bridge.Call` 转发 `approve` 空数组 `[]` 触达服务端，且放行缺 `fileCount`、未停 `unregister`、`hasJava` 矛盾与 `desiredStatePreserved: false` 伪成功。
  - TS 红灯用例 `D3缺口2红灯`：服务端放行了缺 `fileCount`/未停 `unregister`/`hasJava` 矛盾预览与 `desiredStatePreserved: false` 的伪成功确认回包（返回 `ok: true` 而非 `invalid-response`）。
- **修复内容**：
  - **独立签发身份 vs 稳定事实指纹**：在 `src/workbench/ipc.ts`、`src/workbench/service.ts`、`src/workbench/serena/manager.ts`、`desktop/confirm.go`、`desktop/bridge.go`、`desktop/ui/commands.js`、`desktop/ui/app.js` 全链路引入每次独立签发的 `previewId`（`prv-<32 hex>`），与稳定事实摘要 `previewFingerprint` 分离。
  - **有界一次性与不复活机制**：在 Go `ConfirmGate`（原生门禁 + Bridge 门禁）与 TS `createSerenaDesktopHandlers` 均维护有界活跃表（上限 128）与有界已消费环（上限 256）；相同事实重复预览只生成全新 `previewId` 并立即淘汰同作用域旧活跃记录入环，取消、拒绝、重放、重复预览与断线重连（`Bridge.drop()` → `ResetBridgePreviews()`）均绝不复活旧批准，且已消费记录不会无限增长。
  - **Bridge 转发前逐项核验**：`desktop/bridge.go` 在 `parseWindowRequest` 解析并规范化 `previewId` 与 `acknowledgedChecks`，`Bridge.Call` 转发 `serena.confirm` 前调用 `ConfirmGate.VerifyAndConsumeBridgeConfirm` 依据受信预览校验决策、四字段绑定与 `exactChecksMatch`（空数组、漏勾、重复或多余未知项一律在 Bridge 层拒为 `errBridgeRejected`，零触达服务端）。
  - **三端投影一致性强校验**：`src/workbench/service.ts`（`isConsistentConfirmableSerenaPreview` + `runDesktop`）、`desktop/confirm.go`（`validateOperationStateMatrix` + `validateSerenaPreviewSpec`）、`desktop/bridge.go`（`verifyAndProjectResponse`）与 `desktop/ui/commands.js` 统一拒绝：`confirmable=true` 时缺 `fileCount`/超 30000、未知登记/期望/进程态、动作-状态矩阵冲突（未登记 `start`、未停 `unregister` 等）、`languages` 与 `hasJava`/`javaCostNotice` 矛盾、不精确的 `requiredChecks` 集合、不足完整 5 类项目配置 + `agy` 外部 Hook 或含 `blocked` 的 `hostBindings`，以及 `confirm` 中 `desiredStatePreserved !== true` 或 `reasonCode !== 'isolated-drill-only'` 的伪成功。
  - **默认未绑定双拒**：实证默认 `serveWorkbench(home, {})` 对 `serena.preview` **和** `serena.confirm` 均返回 `action-unavailable`，且缺 `previewId` 在 IPC 校验层拒为 `rejected`。
- **绿灯验证**：Go 真实子进程 `TestStalePreview` 全部 12 项子测试（含 3 项 D3 返工子测试：原生校验、重复预览不复活+300 次有界环、Bridge 精确必勾+矛盾投影/假成功+重复预览/断线重连不复活）与 TS `D3缺口2` 全绿。

### 缺口 3：先验根零探测、冻结来源防篡改、完整指纹与 CLI 加固

- **红灯实证（`task20-rework-red`，`20261213T181852Z-task20-rework-red.log`）**：
  - 原 `inspectCanonicalProjectRoot` 在未确认 `input === selectedRoot` 前对外部软链执行 `lstat`/`realpath` 返回 `symlink-root-rejected` 而非零探测 `wrong-root`；元数据回调篡改可变 `serena.registryFile` 后直接读了篡改路径；非法 `proposedPort: 99999` 静默降级默认值并批准；宿主 `stdio` 换 `http`/改端口后指纹未变；非回环入口未被阻断；`--languages typescript` 隐藏了原项目 Java 成本提示；CLI 放行矛盾 `--action` / 重复 `--root` 且回显了不受信参数。
- **修复内容**：
  - `src/workbench/serena/manager.ts`：
    - `inspectCanonicalProjectRoot` 顶部先执行词法边界校验：若 `input !== selectedRoot`，仅当路径严格位于显式 `sandboxRoot` 内才检查相对软链（保留沙盒内软链测试语义），对外部未授权路径零 `lstat`/`realpath` 探测直接拒绝 `wrong-root`；`#evaluateState` 顶部零探测直拒 CLI 白名单。
    - 冻结不可变 `frozenSerena` 并在元数据回调后、调用 `inspectReadOnly` 前先核验 `accessUnchanged()` 与所有属性快照未篡改，一旦漂移立即拒为 `facts-drifted`，绝不读取变更后路径。
    - 校验 `proposedPort` 必须为 `1..65535` 安全整数，非法直接拒为 `invalid-port`，不静默降级默认端口。
    - `parseProjectMeta` 始终先校验原 `obj.languages` 产出 `detectedLanguages`，`--languages` 不可省略任何已检测语言（特别是 `java`），否则拒为 `language-mismatch`。
    - `computePreviewFingerprint` 升级为 v2，纳入 `detectedLanguages` 以及每个宿主的 `observedTransport`、`observedPort`、`observedEntryDigest` 与 `replacesLegacyStdio`（不回显敏感原始文本）。
  - `src/workbench/serena/hosts.ts`：新增 `LOOPBACK_SERENA_URL_PATTERN` 与 `inspectSerenaEntry`，对 `transport=unknown`、非 `127.0.0.1` 回环 URL、URL 与端口矛盾、缺端口或 `agy` 为 `stdio` 均标记 `untrusted-serena-entry` 冲突阻断，并向指纹提供 `observedTransport`/`observedPort`/`observedEntryDigest`。
  - `src/workbench/serena/cli.ts`：拒绝重复 flag（`duplicate-flag`）、具体动作子命令传 `--action` 或 `preview` 传 `--confirm`（`conflicting-action`），全部错误消息不回显任何不受信参数文本；白名单子命令删除同分支三元式，直接调用 `manager.preview('', { action: mappedOp, origin: 'cli' })` 零探测拒绝。
- **绿灯验证**：`task20-rework-green` 中 `D3缺口3` 全部 3a–3g（含外部路径零探测 `metaCalls === 0`、CLI 白名单无 `--root` / 外部根零探测、可变 `serena` 防篡改、非法端口 `invalid-port`、宿主传输/端口漂移 `stale-preview`、不可信入口 `untrusted-serena-entry`、隐藏 Java `language-mismatch`、超集 `--languages` 下原语言漂移 `stale-preview`、新未覆盖语言 `language-mismatch`、矛盾动作/重复目标/金丝雀零回显）全绿。

## 4. 干净树（`dirty=false`）测试、构建与静态验证清单

全部终验均在提交 `7b0e2d0` 后的干净工作树（`git status --short` 为空、`dirty=false`）与原离线工具链（Node v26.5.0 arm64 / pnpm 10.23.0 / Go go1.27.1 darwin/arm64，`GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly`）上运行；未执行整仓 `pnpm test`。

| 阶段 / 标签 | 命令摘要 | 结果与计数 | 原始日志路径 |
|---|---|---|---|
| 红灯实证 `task20-rework-red` | `test-run.py ... -- pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `FAIL focused tests=9 failures=4 errors=0 skipped=0 exit=1 3.4s`（原 5 项 PASS，Go+TS 新增 4 组 D3 红灯精准失败） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T181852Z-task20-rework-red.log` |
| 迭代通过 `task20-rework-iter` | `test-run.py ... -- pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `PASS focused tests=9 failures=0 errors=0 skipped=0 exit=0 4.1s`（提交前 `dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T183103Z-task20-rework-iter.log` |
| 干净树聚焦绿灯 `task20-rework-green` | `test-run.py ... -- pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `PASS focused tests=9 failures=0 errors=0 skipped=0 exit=0 4.8s dirty=false`（含真实 Go `TestStalePreview` 全部 12 项） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T183437Z-task20-rework-green.log` |
| 干净树关联回归 `task20-rework-regression` | `test-run.py ... -- pnpm exec vitest run tests/workbench/{serena-inventory,project,desktop,ipc,contracts,config,magpie,board}.test.ts` | `PASS focused tests=159 failures=0 errors=0 skipped=0 exit=0 6.0s dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T183442Z-task20-rework-regression.log` |
| 干净树原壳与离线打包 `task20-rework-shell` | `test-run.py ... -- pnpm exec vitest run tests/workbench/shell.test.ts` | `PASS focused tests=3 failures=0 errors=0 skipped=0 exit=0 11.2s dirty=false`（含四文件编译锁） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T183448Z-task20-rework-shell.log` |
| 干净树 Go 无缓存具名详单 | `MACOSX_DEPLOYMENT_TARGET=13.5 CGO_CFLAGS=... CGO_LDFLAGS=... go -C desktop test -count=1 -v ./...` | `PASS`：4 个顶层测试 / 26 个子测试（`TestDetached` 4、`TestWindowBoundary` 5、`TestActionScope` 5、`TestStalePreview` 12）全绿，`ok baton.local/desktop 1.384s` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T183514Z-task20-rework-go-verbose.log` |
| 干净树离线 Go + 构建 + 严格类型 + 格式 + diff | `go -C desktop test -count=1 ./...`、`pnpm build`、`tsc --noEmit --strict`、`tsc --noEmit --allowJs --checkJs --strict desktop/ui/{app,commands,serena}.js`、`node --check`、`gofmt -l`、`git diff --check 4fcdf32..HEAD`、`git status --short` | 全部 `exit 0`：`ok baton.local/desktop 1.364s`、`gofmt_diff_count=0`、TS/JS 严格类型 0 错误、diff 空白 0 问题、工作树干净 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T183528Z-task20-rework-static-and-go.log` |
| 提交后图更新与语义复核 | `graphify update .`、`graphify affected/explain` + Serena `find_symbol` / `find_referencing_symbols` / 12 文件 `get_diagnostics_for_file(min_severity=2)` | 图增量重提取 12/140 文件（1938 节点 / 5233 边 / 70 社区）；12 改动文件 LSP 诊断全部 `{}`；核心引用逐一坐实 | 见 `super-dev-phase2-task20-dev-worker.jsonl` L154–L180 |

## 5. Expected 对照与本跳 Ruling

### Expected 对照

| 验收项 | 现状与证据 |
|---|---|
| 交付层 CLI/UI 共用策略、默认未绑定拒绝、保持四文件编译锁 | `createSerenaDesktopHandlers` 在 `src/workbench/serena/manager.ts` 与 CLI 复用 `SerenaManager`；默认 `serveWorkbench` 对 `preview` 与 `confirm` 双拒 `action-unavailable`；`shell.test.ts` 验证四文件编译锁完好 |
| 演练 UI 遵循策略（阻断不适用动作、白名单带专属核对项、保留合成正例与取消、零真实连接） | `desktop/ui/serena.js` + `desktop/ui/app.js` 实测未登记态 `unregister`/`start`/`stop`/`exempt-remove` 全阻断，`exempt-add` 含 `whitelist-ui-boundary` 与 `java-memory-cost`，`register` 与取消正例通过且 `demoRealCalls === 0` |
| 真实 Bridge 逐项确认、三端投影一致、独立签发 ID 一次性与有界记录、重复预览/断线不复活 | `Bridge.Call` 经 `VerifyAndConsumeBridgeConfirm` 拦截空数组/漏勾/多余项/未预览/跨项目/换动作/重放，`ResetBridgePreviews` 清理断线前未消费 ID；300 次压测证实有界表 ≤128、有界环 ≤256 且淘汰 ID 仍拒 |
| 先验根零探测、冻结来源防篡改、完整宿主/语言指纹、非法端口与不可信入口阻断、CLI 加固 | 外部路径 `metaCalls === 0` 且不 lstat 直接 `wrong-root`；篡改 `serena` 拒 `facts-drifted`；`proposedPort: 99999` 拒 `invalid-port`；宿主 `stdio→http`/改端口与原语言漂移拒 `stale-preview`；非回环入口拒 `untrusted-serena-entry`；CLI 白名单零探测直拒、禁矛盾/重复参数且不回显敏感文本 |
| 保留 30000 边界、正常批准演练、取消、未知拒绝、零副作用与 `guidance-only` 锁 | 原 5 组用例与原 9 项 Go 子测试全部未放宽且通过，状态目录前后快照零写入，`runtime.lock.json` 保持 `guidance-only` |

### 本跳 Ruling（决定 — 依据 — 错判代价）

- `Task 20: Ruling: 将交付层受控桌面适配器 createSerenaDesktopHandlers 放在 src/workbench/serena/manager.ts 而非直接并入 src/workbench/service.ts — 依据是 scripts/workbench/package.mjs 与 tests/workbench/shell.test.ts 锁定服务独立编译产物严格为四文件（contracts/ipc/service/storage + zod 3.25.76），且产品默认无真实管理后端；manager.ts 仅通过 import type 对齐 DesktopActionHandlers，即可让交付代码与 CLI 复用同一策略又保持默认未绑定拒绝 — 错判代价是若在 service.ts 直接导入 serena/*，会破坏四文件编译锁导致离线打包与 shell.test.ts 失败，或把隔离演练适配误暴露为默认可调用后端。`
- `Task 20: Ruling: 将单次签发身份 previewId 与稳定事实指纹 previewFingerprint 分离，并在 Go 原生门禁、Go Bridge 与 TS 桌面适配器三层统一采用有界活跃表（上限 128）与有界已消费环（上限 256） — 依据是仅以稳定指纹作键会在相同事实重复预览时覆写使用标记从而复活已消费或已取消的旧确认，且无界消费集合会导致长驻进程内存持续增长；同作用域重复预览、取消、拒绝与断线重连立即淘汰旧 ID 入环，且即使早期 ID 滑出环外亦因不在活跃表而被拒绝 — 错判代价是旧批准可在相同事实二次预览或断线重连后被重放绕过一次性门禁，或造成已消费状态表无限膨胀。`
- `Task 20: Ruling: 维持隔离演练边界（isolatedDrill=true、realExecutionEnabled=false、mutations=0），不引入任何真实执行后端或解锁开关 — 依据是第 8 段账本（L5、L66–68、L287–288）明确没有独立管理核心来源、没有旧方停写证明且用户仅授权合成夹具与测试临时目录演练 — 错判代价是越权触碰本机真实项目/注册表/白名单/宿主配置/launchd 服务或引入未经批准的外部依赖。`

## 6. 已验证隔离范围 vs 未验证真实范围

- **已验证（隔离演练范围）**：
  - 合成夹具与测试自有 `/tmp/baton-t20-*` 临时目录（`afterAll` 统一移入 `~/.Trash/`）上的 `SerenaManager`、`createSerenaDesktopHandlers`、`runNative`、`previewBindings`、`serveWorkbench` 真实 Unix socket IPC、轻 DOM UI（真实模式与 `demo` 模式）、以及真实 Go 子进程执行的 `ConfirmGate` / `Bridge.Call` / 模拟 socket 全链路验证。
  - 原壳与离线打包（`shell.test.ts`）、库存/项目/桌面/IPC/契约/配置/Magpie/看板回归（159 项）、离线 `pnpm build`、严格 TS/JS 类型检查与全量 Go 测试（26 子测试）。
- **未验证（按限定禁止触碰的真实范围）**：
  - 未启动真实 Wails 桌面 GUI 窗口，未连接真实本机 Serena HTTP/launchd 服务、未读写 `~/.local/share/serena-native/registry.json` 或 `exemptions.json`，未触碰本机五类宿主配置或 Antigravity 外部 Hook，未执行真实 `serena-native` CLI、未碰 Proxy RS/登录项/用户凭据/会话、未访问网络或跨仓取材、未跑整仓 `pnpm test`。

## 7. 四件套 4.5 返回自检清单

### 📊 证据摘要

- **本跳返工实际命中行（去重）**：`G1, G2, G6, S1, S2, S4`（Task 20 全程合并去重亦为 `G1, G2, G6, S1, S2, S4`；未执行 S5/finish/release）
- **证据 JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-dev-worker.jsonl`
- **总行数**：`180` 行（首交 `L1–L97` 完整保留；本跳返工追加 `L98–L180`，共 83 行）

### ✅ 铁律合规性声明

- **NA（本跳前置探测与自检）**：`L98–L99`（首交 `L1–L3`）
- **G1（graphify 影响面评估）**：本跳 `L100–L101, L170–L171`（全量 `L4–L6, L8–L9, L11–L12, L95–L96, L100–L101, L170–L171`）
- **G2（graphify 节点邻域/架构概览）**：本跳 `L102, L172`（全量 `L7, L10, L97, L102, L172`）
- **G6（graphify 提交后增量更新）**：本跳 `L169`（全量 `L94, L169`）
- **S1（Serena 符号定位与 LSP 诊断）**：本跳 `L103–L106, L154–L165, L167–L168, L173–L176`（全量 `L13–L24, L29, L72–L89, L103–L106, L154–L165, L167–L168, L173–L176`）
- **S2（Serena 直接引用查询）**：本跳 `L177–L180`（全量 `L25–L28, L30, L90–L93, L177–L180`）
- **S4（Serena 符号体与内容编辑）**：本跳 `L107–L153, L166`（全量 `L31–L71, L107–L153, L166`）

### ⛔ 硬停标记

- 无硬停触发（未发生工具降级、未越界修改、未触碰真实管理后端，工作区干净且全部返工验证通过；因真实管理核心按第 8 段限定未授权，维持 `DONE_WITH_CONCERNS`）。
