# super-dev Phase 2 Task 26 开发报告：将知识、同步及设备切换接入独立桌面

## 结论

- **状态**：`DONE_WITH_CONCERNS`（第 11 段限定的隔离替身桌面接入、知识/同步/设备三页渲染、6 个显式受控动作五层白名单同步、零密码持久化与零泄露防线、恢复后重做环境检查、无私库离线可用及 Go/Vitest 聚焦与回归测试全部通过；真实私有仓库、真实设备身份、真实系统钥匙串、真实 GUI 窗口目视操作及真实发布仍属**未授权、未验证且默认禁用**，不以替身测试替代实机验收）
- **范围核对**：依据原协调者对 `msg_16f354e56bda` 的正式裁决（`msg_a05072b04b8b`，选 A 放行 4 个伴随文件），本次严格仅变更以下 **12 个文件**（原计划 8 个 + 裁决放行 4 个伴随文件）；未触碰 `desktop/ui/app.css`、`desktop/ui/index.html`、`desktop/confirm.go`、`scripts/workbench/package.mjs`、Task 4、17、27、搁置文件（含 `src/tui/workspace.ts`）、stash、排除块、宿主配置、计划或账本。

## 提交与变更范围

- **分支**：`feature/v1.0`
- **提交区间**：`0898cc2..ab42eea`（共 2 次提交：`30e7cda` `feat: 将知识、同步及设备切换接入独立桌面`、`ab42eea` `fix: 补齐桌面同步动作可选参数 JSDoc 类型标注`）
- **原计划 8 个文件**：
  1. `desktop/ui/knowledge.js`（新建，`renderKnowledge`：展示来源、绑定状态、阻塞原因与范围/绑定先预览再确认，零 `innerHTML` 与零前端存储）
  2. `desktop/ui/sync.js`（新建，`renderSync`：展示仅接收模式、本机密钥句柄、未解密不应用、按来源分别呈现恢复/冲突/中断与按来源重试/冲突处理、暂停/恢复、同步后强提示重做环境检查）
  3. `desktop/ui/devices.js`（新建，`renderDevices`：展示远端独占证明状态、转移中与旧设备丢失提示、先预览再交接、停止发布至无发布者，明示不迁移 Serena/本机授权且真实发布禁用）
  4. `desktop/ui/app.js`（修改，`mount`：在 `VIEWS` 末尾追加知识/同步/设备三页，保留单次 `health` 极简壳挂载与 Task 18 切项目清空/焦点保持，接入 `sync.state` 及五类动作与恢复后重做 `project.check`）
  5. `desktop/ui/commands.js`（修改，`dispatchAction`：显式追加 6 个受控动作、递归阻断任何含密码/口令/凭据键或 URL 凭据的输入并返回 `secret-input-forbidden`、强白名单校验响应投影与递归零敏感/零路径过滤）
  6. `src/workbench/service.ts`（修改，`serveWorkbench`：显式增加 6 个动作强投影 schema 与默认 `action-unavailable` 处理器，严守四文件编译锁，零新增跨子目录导入）
  7. `desktop/bridge.go`（修改，`Bridge.Call`：显式加入 6 个动作到 `allowedActions`、逐字段白名单解析窗口请求并拒绝密码/口令/多余字段、逐字段重构核验服务端响应投影与递归零密码/零路径检查）
  8. `tests/workbench/private-setup.test.ts`（新建，`newMac`：完整隔离集成、密码持久化哨兵、静态边界审计与离线 Go Bridge 测试）
- **裁决选 A 放行的 4 个伴随文件（逐一说明最小白名单同步改动）**：
  9. `desktop/main.go`：**仅**在 L36 `//go:embed` 与 L40–57 `windowAssets` 白名单中显式加入 `ui/knowledge.js`、`ui/sync.js`、`ui/devices.js`；未改动 CSP、窗口参数或其他逻辑。
  10. `desktop/runtime.lock.json`：**仅**在 `protocol.actions` 中显式追加与 `bridge.go` `allowedActions` 完全一致的 6 个动作（`sync.state`、`knowledge.preview`、`knowledge.confirm`、`sync.connect`、`sync.action`、`devices.action`）；未改版本、哈希、来源或其他任何字段。
  11. `src/workbench/ipc.ts`：**仅**在 `DESKTOP_ACTIONS`、`DESKTOP_ERROR_CODES` 与 `request` `z.discriminatedUnion` 中逐个显式登记 6 个新动作与严格 `z.strictObject` 参数校验；无通配、无前缀匹配，不放宽既有校验，保持默认 `action-unavailable` 与四文件编译锁。
  12. `desktop/bridge_test.go`：**仅**在文件末尾新增 `TestPrivateSetupBridgeScope`（覆盖未登记动作拦截、窗口密码/口令/URL 凭据请求拦截、合法最小投影放行、以及服务端夹带 `password`/未解密伪应用/伪造 `realPublishVerified=true` 拦截）；未删改或放宽任何既有断言（含 `TestWindowBoundary`、`TestDetached`、`TestActionScope`）。
- **工作区状态**：干净（`git status --short` 为空）。

## 测试运行摘要与日志路径

环境前提：进程内 `export PATH="/usr/local/bin:$PATH"`、`export COREPACK_ENABLE_NETWORK=0`，Node `v26.5.0`、pnpm `10.23.0`，零网络、零启动应用、零 `wails dev/build` 或 `open`、零窗口操作。

| 阶段 | 标签 | 命令 | 结果 | 日志路径 |
|---|---|---|---|---|
| 初次 RED | `task26-red` | `pnpm exec vitest run tests/workbench/private-setup.test.ts` | `FAIL`（缺 `knowledge.js` 等模块，`exit=1`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T062425Z-task26-red.log` |
| 迭代排错 | `task26-iter` | `pnpm exec vitest run tests/workbench/private-setup.test.ts` | 暴露 Go `strings` import / socket 握手协议 / `mount` 三参 / 103B socket 路径上限并逐一修复 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T063114Z-task26-iter.log`、`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T063212Z-task26-iter.log`、`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T063335Z-task26-iter.log` |
| 干净树最终 GREEN | `task26-green` | `pnpm exec vitest run tests/workbench/private-setup.test.ts` | `PASS`（`tests=5 failures=0 errors=0 skipped=0 exit=0 dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T063601Z-task26-green.log` |
| 干净树离线 Go 包装 | `task26-go` | `env GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly go -C desktop test -count=1 ./...` | Go 原生 `ok baton.local/desktop 1.689s`（`test-run.py` 不解析 Go 汇总返回 `exit=4`，同 Task 23 已知现象，原始日志留存） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T063605Z-task26-go.log` |
| 干净树离线 Go 详单 | — | `GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly MACOSX_DEPLOYMENT_TARGET=13.5 ... go -C desktop test -count=1 -v ./...` | `exit=0`，**43 条 PASS、0 FAIL、0 SKIP**（含 `TestWindowBoundary`、`TestActionScope`、`TestPrivateSetupBridgeScope`、`TestDetached`、`TestLocalOnly`、`TestStalePreview`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T063600Z-task26-go-verbose.log` |
| 干净树关联回归 | `task26-regression` | `pnpm exec vitest run tests/workbench/{desktop,serena-manager,takeover,restore,publisher,ipc}.test.ts` | `PASS`（`tests=92 failures=0 errors=0 skipped=0 exit=0 dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T063610Z-task26-regression.log` |
| 干净树构建与编译锁 | — | `pnpm build` + 独立 `service.ts` 四文件锁编译检查 + 严格 `tsc --allowJs --checkJs` | 全部 `exit=0`；独立编译产出严格为 `contracts.js,ipc.js,service.js,storage.js`；11 符号文件 Serena 诊断全空 `{}` | 同会话实证 |

## RED → GREEN 对照

1. **初次 RED**：在创建任何生产文件前编写 `tests/workbench/private-setup.test.ts`（`newMac` 套件），运行 `task26-red` 明确因缺少 `desktop/ui/knowledge.js` 失败（`exit=1`）。
2. **分层实现与迭代修复**：
   - 先核实并请示范围边界（`msg_16f354e56bda` → 裁决 `msg_a05072b04b8b` 选 A），按五层显式白名单实现 `ipc.ts` → `service.ts` → `bridge.go` / `main.go` / `runtime.lock.json` / `bridge_test.go` → `commands.js` / `knowledge.js` / `sync.js` / `devices.js` / `app.js`；
   - 修复迭代中暴露的 Go `strings` import、测试 socket 握手协议（`baton:1:<challenge>` + 二进制密钥）、`mount` 三参调用、macOS 103 字节 Unix socket 路径长度以及 `desktop/ui/app.js` 中 3 处可选参数 JSDoc 默认值类型诊断（Serena `get_diagnostics_for_file` 发现并清零）。
3. **干净树终验**：提交 `ab42eea` 后在干净工作树（`dirty=false`）完成 `task26-green` 5/5 PASS、`task26-go` + 离线 Go 详单 43 PASS / 0 FAIL / 0 SKIP、`task26-regression` 92/92 PASS、离线 `pnpm build`、四文件编译锁与严格 `checkJs`，以及提交后 `graphify` 和 Serena 全文件语义与零诊断核验。

## Expected 对照（分列模拟通过与真实待验）

### 隔离模拟已验证（全部 PASS）

1. **无私库可用与 Task 18 流程入口保持未接入**：不连接私库时内置流程说明页、开始引导、团队、资源与看板完全可用；`flow.start` 等入口双端保持 `workflow-not-connected` 阻断；零引入 Task 17 模块（静态扫描验证零匹配 `flows/(gates|progress|actions)`）。
2. **知识来源、范围与绑定先预览再确认（`renderKnowledge`）**：按来源展示就绪/阻塞与绑定状态（含同名/多检出提示），跳过预览或伪造指纹调用 `knowledge.confirm` 被拒绝，先 `knowledge.preview` 后 `knowledge.confirm` 生效；被阻塞来源（`magpie-unsplittable`）明确标明阻断原因并禁用确认按钮。
3. **首次仅接收、未解密不应用、双端替身恢复零远端写（`renderSync`）**：通过真实 `serveWorkbench` Unix socket 衔接 Task 22–25 隔离替身，首次 `sync.connect` 固定返回 `mode: 'receive-only'`、`decrypted: false`、`applied: false`；未解密时调用 `restore` 被拒（`decryption-required`）且目标目录零写入、恢复按钮保持禁用；经本机不透明密钥句柄解锁后恢复成功，新文件落地、本地新增与双改原文件完整保留，独立模拟私库 `harness.getWriteCallCounts().total === 0`。
4. **按来源分别呈现恢复/冲突/中断与恢复后重做环境检查**：同步页按来源分别展示已恢复、冲突项（本地保留 + 冲突副本 + 处理按钮）与中断来源（错误码 + 按来源重试按钮）；恢复后固定返回 `postRestoreRecheckRequired: true`、`agentConfiguredBySync: false`、`serenaAdmissionMigrated: false`，页面显式提示「同步成功不代表 Agent 已配置」并提供「重做环境检查」触发真实 `project.check`。
5. **发布权只认远端独占证明、明确提示转移中与旧设备丢失、不迁移 Serena/本机授权（`renderDevices`）**：`remoteProofVerified: false` 时强制 `clientToggleIgnored: true` 禁止伪造发布者角色；界面明确提示「发布权转移中」「旧设备丢失」「不迁移 Serena 登记或本机授权」「真实发布未验证」；支持 `preview-transfer` → `confirm-transfer`（缺预览拒绝）、`revoke-lost-device` 与 `suspend-publishing` 至 `suspended`，全程 `willAutoPublishLocalDiffs: false`、`realPublishVerified: false`。
6. **密码零持久化、零 URL/错误/诊断泄露与静态红线**：测试安装 `localStorage`、`sessionStorage`、`indexedDB`、`document.cookie`、`location.href` 哨兵并向四类动作注入密码哨兵（含 URL 凭据），全部在 `commands.js` / `bridge.go` / `ipc.ts` 拦截，写入次数均为 `0` 且错误消息、DOM、URL 与回包零出现密码哨兵；5 个前端文件零 `innerHTML`、零存储 API、零外链字体；`service.ts` 独立编译产物严格保持四文件锁 `contracts.js,ipc.js,service.js,storage.js`。
7. **Go Bridge 五层白名单与既有壳边界零回归**：`TestWindowBoundary`（内嵌清单 == `windowAssets`、版本锁动作 == `allowedActions`）、`TestActionScope`、`TestPrivateSetupBridgeScope`（正反白名单 + 密码/未解密/伪发布拦截）与关联回归 92/92 全部通过。

### 真实环境待验（本轮未授权、未验证）

- **真实 GUI 窗口渲染与人工操作**：遵守本段隔离停点，未启动应用、未运行 `wails dev/build` 或 `open`、未点击系统窗口；窗口渲染与交互仅在无 GUI 轻 DOM 与真实 Go/Unix socket 测试中验证。
- **真实私库、真实钥匙串、真实设备身份与跨机切换**：未连接真实 GitHub 私库、未访问系统 Keychain、未执行真实设备交接或真实发布，继续保持 `realPublishVerified = false` 默认禁用，留待独立获准后实机验收。

## Ruling

- `Task 26: Ruling:` 依据原协调者正式裁决 `msg_a05072b04b8b`（选 A，对标账本 L296/L308 Task 20/21 先例），在计划 8 文件之外最小白名单同步 `desktop/main.go`（显式追加 `ui/{knowledge,sync,devices}.js` 至 `//go:embed` 与 `windowAssets`）、`desktop/runtime.lock.json`（仅同步 `protocol.actions`）、`src/workbench/ipc.ts`（显式登记 6 个动作 `sync.state`/`knowledge.preview`/`knowledge.confirm`/`sync.connect`/`sync.action`/`devices.action` 及严格 schema）与 `desktop/bridge_test.go`（新增 `TestPrivateSetupBridgeScope`）；同时保持 `src/workbench/service.ts` 仅依赖四文件编译锁、6 个新动作默认 `action-unavailable`（仅由隔离替身经 `ServeWorkbenchOptions.desktop` 注入）、零引入 Task 17 模块且不改动既有壳单次 `health` 挂载 — 避免内嵌资产缺失、版本锁断言失败或破坏打包四文件锁 — 未来若获准接入真实私库与真实系统钥匙串，须由经审核的独立后端模块通过受控句柄接入，绝不把口令经前端、URL、Bridge 或错误详情传递。

## 四件套 4.5 自检清单

### 📊 证据摘要

- **实际命中行（去重）**：`S1`, `S2`, `G1`, `G2`（另含 `NA` 前置探针与 11 符号文件零诊断）
- **JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task26-dev-worker.jsonl`
- **总行数**：`55`

### ✅ 铁律合规性声明

- `S1`（符号定位与总览，覆盖 TS/Go/JS 及 4 个伴随文件） → 日志行 `9–21, 24–29, 37–41`
- `S2`（直接引用查询，含锚点 `App`/`EventLog.onAppend` 与新增三页渲染导出） → 日志行 `22, 23, 42, 43, 44`
- `G1`（graphify 影响面查询 `affected --depth 2`） → 日志行 `7, 8, 33, 34, 35, 36`
- `G2`（graphify 节点邻域查询 `explain`） → 日志行 `4, 5, 6, 30, 31, 32`
- `NA`（P.3 活体探针 + 提交后 11 个符号文件 `get_diagnostics_for_file` 全空） → 日志行 `1, 2, 3, 45–55`

### ⛔ 硬停标记

- 无硬停（P.1/P.3/P.5 独立核验、超出 8 文件先 ask 并按正式裁决选 A 实施、图谱与语义核验、先红后绿、干净树聚焦/Go/回归与隔离边界全部满足）。
