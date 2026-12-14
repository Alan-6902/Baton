# super-dev Phase 2 Task 18（第 7 段唯一一次 D3 返工）交付报告

## 结论

**`DONE`**

本次返工在隔离工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）内完成任务 18 第 7 段 D3 指定的全部 3 项缺口修复与测试补强，未触碰任务 4/17/19/20、搁置路径 `src/tui/workspace.ts`、用户历史 stash、原报告 `super-dev-phase2-task18-report.md` 或任何外部/宿主配置。全部修复均经「先红后绿」并在干净工作树（`dirty=false`）下完成全量构建、类型检查、真实 Go 测试、桌面交互、原壳隔离打包与四文件编译锁、8 组关联回归及提交后 graphify / Serena 语义复核。

---

## 提交与变更范围

- **返工基点**：`29b36b94c59a64d5dac8e87faf61a4bc60e702f8`
- **返工提交**：`934e61a3ca3b765cc59b20985c959bdbf957dd46`（短 hash `934e61a`，`fix: 加固桌面工作台项目隔离、响应投影核验、确认绑定与焦点保持`）
- **返工提交区间**：`29b36b9..934e61a`（1 次提交，10 文件，`+1691 / -252`）
- **Task 18 总提交区间**：`fe05779..934e61a`（3 次提交：`0c1d2f9`、`29b36b9`、`934e61a`）
- **保留原报告**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-report.md` 未修改（保持原样）
- **工作区状态**：干净（`git status --short` 无输出）；无新增外部依赖，保持既有健康握手、原壳打包与 `service.ts` 四文件编译锁（`contracts.js`、`ipc.js`、`service.js`、`storage.js` + `zod 3.25.76`）。

涉及改动文件（共 10 个）：
1. `src/workbench/service.ts`
2. `desktop/bridge.go`
3. `desktop/bridge_test.go`
4. `desktop/ui/commands.js`
5. `desktop/ui/app.js`
6. `desktop/ui/onboarding.js`
7. `desktop/ui/team.js`
8. `desktop/ui/resources.js`
9. `desktop/ui/board.js`
10. `tests/workbench/desktop.test.ts`

---

## 三项 D3 返工缺口逐条对照

### 缺口 1：禁止串项目与过期显示

- **原问题**：`desktop/ui/app.js` 切到项目 B 时仅替换 `project` 与 `configured`，沿用项目 A 的团队、资源、图谱预览、运行与待办；B 加载前或失败后仍可操作 A 数据；共享裸锁键 `workbench.state` 导致慢 A 吞掉 B 刷新并遗留禁用态；同 `projectId` 不同 `rootBindingId` 被误判为同一工作区；未绑定项目用占位符发请求；`src/workbench/service.ts` 默认 `workbench.state` 在无受控绑定校验时把 `readBoard` 真实行下发给任意 `rootBindingId` 且放行 `mode: 'demo'`。
- **已落盘修复**：
  - `desktop/ui/app.js`：引入 `projectScopeKey(projectId, rootBindingId)` 与 `createUnverifiedProjectSnapshot(selected, projects)`；`selectProject` 按 `projectId + rootBindingId` 双字段比对，切换瞬间递增 `viewToken` 与 `teamPreviewToken`、清除旧工作区同步标记与一切待确认状态、立即用全新未核实空白快照替换 `realSnapshot`（清零团队/模板/资源/图谱预览/运行/待办并置 `configured=false`）；`refreshState` 失败时同样复位为未核实空白快照并标 `data-sync-state="failed"`；所有在途锁通过 `scopedLockKey` 绑定当前 `viewToken`（`workbench.state` 再叠加递增 `stateRefreshToken`），确保慢 A 绝不阻断 B 刷新、慢回包按完整 `(viewToken, mode, projectId, rootBindingId)` 校验后丢弃、绝不遗留禁用控件。
  - `desktop/ui/app.js` & `onboarding.js`/`team.js`/`resources.js`/`board.js`：新增 `hasAuthorizedProject` 守卫（`initialProjects` 为空时 `projects: []`，不将占位符 `proj-unselected` 视作已授权工作区），未绑定时全局禁用项目级操作并在入口拦截，绝不拿占位符向本机服务发请求；同步向根节点写入 `data-root-binding-id` 与 `data-sync-state`；工作区切换按钮同时携带 `data-select-project` 与 `data-root-binding`。
  - `src/workbench/service.ts`：将 `workbench.state` 返回投影 `mode` 收窄为 `z.literal('real')`，处理器入口直接拒绝 `params.mode !== 'real'`（返回 `action-unavailable`）；未注入受信 `desktop.workbenchState` 绑定验证器时不再调用 `readBoard`，保守返回空 `board: []`、`projects: []`、`configured: false`，彻底阻断无绑定越权读取与真/演练混用。
- **同类与回归排查**：一并检查并收紧 `demo` ↔ `real` 切换时 `selectedTemplateId`、`focusOutcome` 与 `teamPreview` 复位，验证不破坏原 Magpie 断连保留已选模板测试（`workbench.state` 成功返回 `inventory.state='disconnected'` 仍正常展示「原版 Magpie 未连接」）。

### 缺口 2：不误报成功

- **原问题**：`service.ts`、`desktop/bridge.go`、`desktop/ui/commands.js`、`desktop/ui/app.js` 未逐动作核验必需 `data`、`project`、同项目引用字段（`runId`/`taskId`/`attemptId`/`ownerEpoch`/`jumpRef`、`teamId`/`backend`/`isolated`）及嵌套私密字段；`board.focus` 返回 `manual-entry-required` 时误报「已定位至原会话」；`project.prepare-graph` 返回 `failed`/`unqueryable` 等仍无条件提示「图谱现已可查询」；项目状态/隔离评审可能被误解为流程已可用。
- **已落盘修复**：
  - `src/workbench/service.ts`：`runDesktop` 改用 `safeParse`（非法回包统一返回受控 `invalid-response` 而非泄露或盲放），逐动作补全 `board.focus` 全 5 字段匹配（`runId`/`taskId`/`attemptId`/`ownerEpoch`/`jumpRef`）、`review.start`（`teamId`/`backend`/`isolated === true`）、`team.preview`/`team.apply`（`source`/`templateId`）与 `workbench.state`（`mode === 'real'`）核验。
  - `desktop/bridge.go`：非 `health` 动作移除缺 `data` 伪成功放行路径；将 `verifyResponseScope` 升级为 `verifyAndProjectResponse`，在 `parseWindowRequest` 保留请求动作引用字段基础上，逐动作强制校验 `project` 存在且双字段匹配、`requestId` 一致、`mode == "real"`、`workflow` 必为 `not-integrated/actionable:false/workflow-not-connected`，并对全层嵌套对象（`projects[]`、`templates[]`、`team`/`activeTeam`、`roles[]`、`changes[]`、`inventory`/`resources[].ref`、`serena`、`readiness`/`tools[]`/`installGuides[]`、`run`/`tasks[]`、`board[]`/`instance`、`board.focus` 强类型重编码）实施严格白名单键校验，杜绝顶层及嵌套私密字段穿透至窗口。
  - `desktop/ui/commands.js`：新增 `verifyActionReplyData`，要求非 `health` 成功回包严格仅含 `{version, requestId, ok, data}` 且 `data.project`、动作必需字段、`mode === 'real'`、`workflow` 非伪可用与 `board.focus` 全引用一致，不符一律返 `invalid-response` 或 `project-mismatch`。
  - `desktop/ui/app.js`、`desktop/ui/board.js`、`desktop/ui/onboarding.js`：`prepareGraph` 仅在 `nextGraph === 'queryable'` 提示可查询，`failed` 提示准备失败，其余非 `queryable`（`unqueryable`/`unsafe-index`/`stale` 等）提示未通过同根查询校验；`focusOrigin` 与 `renderBoard` 区分三态 `data-focus-outcome="focused" | "manual" | "blocked"`，`manual-entry-required` 明确渲染「未自动跳转：需人工返回原协调会话」及安全说明（绝不出现「已定位至原会话」）；首页就绪徽章与隔离评审卡片显式标注「通用准备已就绪（流程未接入）」与「非真实 CLI 派发，不代表流程已接入」。
  - `desktop/bridge_test.go`：`TestActionScope` 新增子测试覆盖 9 类畸形/越权/嵌套私密/伪流程回包拦截（`missing-data`、`missing-project`、`focus-attempt-mismatch`、`focus-epoch-mismatch`、`focus-jumpref-mismatch`、`focus-extra-secret`、`nested-secret-in-project`、`state-demo-mode-leak`、`workflow-spoof`）及合法 `manual-entry-required` 正常对照。

### 缺口 3：确认必须绑定原预览 + 异步重渲染保留有效焦点

- **原问题**：资源勾选仅按 `kind:id:agent` 缓存，重取快照或修订/操作由 `distribute` 变 `restore` 后旧勾选仍生效；图谱勾选与团队勾选未绑定指纹与项目版本，刷新或换预览后可沿用旧确认；团队双入口异步换来源/换模板存在慢响应覆写竞态；`setView` 聚焦标签后异步 `renderApp()` 整树 `replaceChildren` 会令 `activeElement` 丢失或指向离树旧节点。
- **已落盘修复**：
  - `desktop/ui/app.js`、`desktop/ui/onboarding.js`、`desktop/ui/team.js`、`desktop/ui/resources.js`：
    - 图谱确认升级为令牌 `makeGraphConfirmToken(proj, readiness)`（绑定 `projectId::rootBindingId::graph::graphPreviewFingerprint`），每次 `project.check`、`refreshState` 或提交执行后强制清空并重新校验；
    - 资源确认升级为令牌 `makeResourceConfirmToken(proj, revision, entry, operation)`（绑定 `projectId::rootBindingId::r<revision>::<kind:id:agent>::<state>::<operation>`），`applyResource` 提交前基于实时快照重算令牌与修订一致性，任意刷新或修订/状态/操作变更立即失效并拒绝重放，执行前后清除令牌并配 `scopedLockKey('resource.apply', key)` 防重复执行；
    - 团队确认升级为令牌 `makeTeamConfirmToken(proj, preview, idx)`（绑定 `projectId::rootBindingId::source::teamId::version::previewFingerprint::idx`），拆分为按 `(sourceKind, templateId)` 隔离的预览在途锁 `isTeamPreviewBusy` 并叠加 `teamPreviewToken` 代次——发起慢 `package` 预览后允许立刻切换 `local` 预览或切换模板，旧慢回包到达时仅释放旧按钮忙态而不覆盖新预览或横幅，且刷新/重预览/执行前清空旧确认并防重复执行 `team.apply`。
  - `desktop/ui/app.js` 活 DOM 焦点保持：新增 `isWithinRoot` 与 `captureFocusSelector`，在 `renderApp()` 调用 `root.replaceChildren(...)` 前捕获当前活 DOM 内的聚焦控件选择器（或在 `setView(..., true)` 时接收目标 Tab 选择器），整树替换后立即在新活 DOM 中重新定位并调用 `.focus()`（原控件消失或被禁用时自动回退至当前激活标签 `[role="tab"][data-view="${state.view}"]`）。
  - `tests/workbench/desktop.test.ts`：升级轻 DOM `LightNode.replaceChildren()` 在移除子树时真实清空离树 `activeElement`，并补充 `isContainedIn(root, doc.activeElement)` 强断言验证键盘 `ArrowRight` 切页在异步 `workbench.state` 多次重绘后焦点仍稳落在当前活 DOM 的 `team` 标签上。

---

## RED → GREEN 对照

| 阶段 | 标签 / 命令 | 结果 | 关键证据日志 |
|---|---|---|---|
| **RED（先红）** | `task18-rework-red`：`pnpm exec vitest run tests/workbench/desktop.test.ts` | `FAIL focused tests=10 failures=4 errors=0 skipped=0 exit=1`（原 6 项通过，升级的 `TestActionScope` Go 子进程测试与新增缺口 1/2/3 三组强断言全部如期红灯） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T133358Z-task18-rework-red.log` |
| **ITER（修改验证）** | `task18-rework-iter`：`pnpm exec vitest run tests/workbench/desktop.test.ts` | 两次均 `PASS focused tests=10 failures=0 errors=0 skipped=0 exit=0`（首轮 7.2s、补强边界后 6.5s） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134210Z-task18-rework-iter.log`、`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134444Z-task18-rework-iter.log` |
| **GREEN（干净树终验）** | `task18-rework-green`：`pnpm exec vitest run tests/workbench/desktop.test.ts` | `PASS focused tests=10 failures=0 errors=0 skipped=0 exit=0 6.0s dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134635Z-task18-rework-green.log` |

---

## 干净树全量验收汇总（全部 `exit=0`、`dirty=false`）

| 验收项 | 命令摘要 | 结果与计数 | 日志路径 |
|---|---|---|---|
| 离线构建 | `pnpm build` | `exit=0` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134626Z-task18-rework-build.log` |
| 严格 JS/TS 检查 | `node --check desktop/ui/*.js` + `tsc --noEmit --allowJs --checkJs --target ES2023 --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck desktop/ui/*.js tests/workbench/desktop.test.ts` | `exit=0`（0 errors） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134626Z-task18-rework-typecheck.log` |
| 真实 Go 测试（无缓存详单） | `GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly MACOSX_DEPLOYMENT_TARGET=13.5 CGO_CFLAGS=-mmacosx-version-min=13.5 CGO_LDFLAGS=-mmacosx-version-min=13.5 go -C desktop test -count=1 -v ./...` | `exit=0`（3 顶层 / **14 子测试全通**：`TestDetached` 4 + `TestWindowBoundary` 5 + `TestActionScope` 5） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134626Z-task18-rework-go-verbose.log` |
| 真实 Go 测试（原样离线） | `GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly go -C desktop test -count=1 ./...` | `exit=0` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134626Z-task18-rework-go-raw.log` |
| 桌面交互与隔离集成 | `test-run.py ... --label task18-rework-green -- pnpm exec vitest run tests/workbench/desktop.test.ts` | `PASS 10/10`（`dirty=false`，含真 Go 子进程与 3 组 D3 返工回归） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134635Z-task18-rework-green.log` |
| 原壳隔离打包与四文件锁 | `test-run.py ... --label task18-rework-shell -- pnpm exec vitest run tests/workbench/shell.test.ts` | `PASS 3/3`（`dirty=false`，验证单次 `health` 握手、本地打包布局与 4 文件编译锁） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134641Z-task18-rework-shell.log` |
| 工作台关联回归（8 套件） | `test-run.py ... --label task18-rework-regression -- pnpm exec vitest run tests/workbench/{contracts,ipc,board,config,project,magpie,no-orca,orca}.test.ts` | `PASS 190/190`（`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T134653Z-task18-rework-regression.log` |
| Serena 语义诊断 | 10 个改动文件逐一 `get_diagnostics_for_file(min_severity=2)` | 全部返回 `{}`（0 告警 / 0 错误） | 见证据手记 L128 |
| 提交后回图与语义核对 | `graphify update .`、`graphify affected "verifyAndProjectResponse" --depth 2`、`graphify explain "Bridge"` + Serena `find_symbol` / `find_referencing_symbols` | `exit=0`（1673 nodes / 4617 edges / 68 communities，引用与结构一致） | 见证据手记 L129–L134 |

---

## Expected 逐项核对

1. **禁止串项目与过期显示**：已通过 `desktop.test.ts` 缺口 1 专项用例实测（A 同步保存→慢 A 刷新期间切 B→加载前同步清空→B 失败落地仅显示未核实→解除失败后慢 A 在途不阻塞 B 加载 `run-beta-1`→放行慢 A 不污染 B 且不留禁用态→同 `projectId` 不同 `rootBindingId` 独立切换并清空旧数据→未绑定项目不拿占位符发请求→默认 `service.ts` 不泄 `readBoard` 且拒绝 `demo` 模式）。
2. **不误报成功**：已通过 Go `TestActionScope` 第 5 子测试（9 类畸形/错配/嵌套私密/伪流程回包拦截 + 合法 `manual-entry-required` 放行）与 `desktop.test.ts` 缺口 2 专项用例实测（三端拦截缺 `data`、引用错配、伪流程；图谱 `failed` 不提示可查询；`manual-entry-required` 显示 `data-focus-outcome="manual"` 与「未自动跳转」且绝不含「已定位至原会话」）。
3. **确认绑定原预览与异步焦点保持**：已通过 `desktop.test.ts` 缺口 3 专项用例实测（键盘 `ArrowRight` 切页经异步 `workbench.state` 重绘后 `activeElement` 仍位于活 DOM 内且为 `team` 标签；慢 `package` 预览期间切换 `local` 预览不被慢包覆盖；勾选团队变更后重预览自动失效；图谱重新检查生成新指纹后旧勾选失效；资源修订由 `r1/distribute` 变 `r2/restore` 刷新后旧勾选失效）。
4. **既有契约与边界保留**：单次 `health` 极简壳挂载、原壳本地隔离打包、`service.ts` 四文件编译锁、CSP 与零 `innerHTML`、零外部网络/字体依赖、流程未接入双端阻断、190 项上游回归全部保持绿灯。

---

## 实际未验范围与隔离边界说明

- **真实 GUI 渲染与窗口目视**：遵循本段隔离停点，未启动桌面 GUI 应用或操作系统窗口，界面交互与活 DOM 焦点保持通过无 GUI 轻 DOM 环境与严格静态检查验证。
- **真实外部 CLI / Orca 调度 / Magpie 写入**：遵循隔离边界，所有后端能力通过临时目录、隔离替身与真实本机 Unix Socket + Go Bridge 子进程验证，未执行真实外部工具调度、安装、联网或宿主配置读写。
- **整套仓库测试与暂缓/后续任务**：按段指令未提前跑整套 `pnpm test`，未触碰任务 4/17/19/20、搁置路径 `src/tui/workspace.ts` 与 Serena 独立准入管理（留待任务 19）。
- **原样 Go 测试的系统 SDK 提示**：macOS 本机 SDK 27.2 与 Go 默认目标 11.0 存在版本差，原样 `go -C desktop test -count=1 ./...` 会有系统链接器提示但退出码为 `0`；补充固定 `MACOSX_DEPLOYMENT_TARGET=13.5` 的无缓存 `-v` 验证可零警告全通，两份原始日志均已留存。

---

## Ruling

- `Task 18: Ruling: service.ts 默认 workbench.state 在未注入受信项目绑定验证器时不再读取或下发 readBoard 真实看板行，且后端与 Go 桥接统一拒绝 mode !== 'real'；所有前端确认状态均改为绑定完整项目、动作、版本/修订与预览指纹的令牌，刷新或失败一律复位为未核实状态。`

---

## 四件套 4.5 自检清单

### 📊 证据摘要

- **实际命中铁律行（去重）**：`G1`、`G2`、`G6`、`S1`、`S2`、`S4`（另含开局 `NA` 绑定验证）
- **证据日志绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-dev-worker.jsonl`
- **累计总行数**：**134 行**（首轮 L1–L99 共 99 行；本次 D3 返工追加 L100–L134 共 35 行，全部归属任务 18）

### ✅ 铁律合规性声明（本次 D3 返工段 L100–L134 逐行映射）

- **`S1`（符号定位与语义诊断）** → L100, L101, L102, L111, L112, L113, L114, L115, L128, L129（全任务累计 68 行）
- **`S2`（直接引用查询）** → L130, L131（全任务累计 9 行）
- **`S4`（符号体与精确内容编辑）** → L106, L107, L108, L109, L110, L116, L117, L118, L119, L120, L121, L122, L123, L124, L125, L126, L127（全任务累计 37 行）
- **`G1`（影响面评估与提交后回图）** → L103, L104, L105, L132, L133（全任务累计 12 行）
- **`G2`（节点邻域与结构解释）** → L134（全任务累计 4 行）

### ⛔ 硬停标记

无（全部门禁、测试、类型检查、语义诊断与提交后回图均通过，无未解决阻塞项）。
