# super-dev Phase 2 Task 19（第 7 段唯一一次 D3 返工）交付报告

## 结论

**`DONE_WITH_CONCERNS`**

本次返工在 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）内严格限定在 Task 19 原有 5 个文件范围内，先经真实可判别的业务红灯逐项复现并修复 D2 指出的全部 3 项安全与语义缺口，在干净工作树（`dirty=false`）下通过全部聚焦测试、项目检查回归、关联回归、离线构建、严格类型检查、差异检查及提交后 Serena/graphify 语义回图。

保留 `DONE_WITH_CONCERNS` 的原因不变：计划第 251 行所需的独立管理源版本、可合法分发的 Python 3.13、固定 Serena 与证书、真实 SHA-256 哈希、宿主适配及 arm64 依赖仍无获准来源，本次坚持无来源指引分支，未虚构或填充来源、未预留未授权安装执行路径、未进行无 Proxy RS 环境的新机实装验证，也未触碰任何真实本机 Serena 注册/白名单/宿主配置。

---

## 提交与变更范围

- **返工起点**：`27fc523365f708435c954f5bcee9c7d2b4ecd80c`（`27fc523`）
- **返工提交**：`4fcdf3211c6fe4e5a862e461260fe135117ea417`（短 hash `4fcdf32`，`fix: 加固 Serena 只读检查权限白名单、项目身份核验与固定内置锁边界`）
- **返工提交区间**：`27fc523..4fcdf32`（1 次提交，4 文件，`+787 / -274`）
- **Task 19 总提交区间**：`934e61a..4fcdf32`（2 次提交：`27fc523`、`4fcdf32`，严格限定于原 5 文件）
- **保留原报告**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task19-report.md` 完好保留、未作任何修改
- **工作区状态**：干净（`git status --short` 无输出）；零新增依赖、零修改 Task 18/桌面协议/账本/计划/规格/旧证据。

返工改动文件（严格位于 Task 19 既有 5 文件边界内；`resources/workbench/serena/runtime.lock.json` 保持纯净不变）：
1. `src/workbench/tools/project.ts`
2. `src/workbench/serena/inventory.ts`
3. `src/workbench/serena/runtime.ts`
4. `tests/workbench/serena-inventory.test.ts`

---

## 三项 D2 返工缺口逐条对照与修复

### 缺口 1：`src/workbench/tools/project.ts` — 外层与内层项目身份一致性及核验期防篡改

- **原缺陷**：当外层 `ProjectAccess.projectId = A`、内层 `serena.projectId = B` 且共享同一 `selectedRoot` 时，`probeProject` 未在调用前和返回时校验完整 `ProjectRef` 与身份一致性，错误地将 B 的 `ready` 映射为 A 的 `available`，导致 `required: ['serena']` 未阻塞且返回了 B 的事实；且未检测核验期间篡改内层 `serena` 属性。
- **已落盘修复**：
  - 在 `probeProject` 入口捕获并快照 `serenaAccess` 全部关键身份与回调字段（`selectedRoot`、`projectId`、`stateDir`、`registryFile`、`exemptionsFile`、`volumeState`、`sandboxRoot`、`knownRoots` 与三个探针函数），纳入 `serenaUnchanged()` / `current()` 全程校验。
  - **调用前强核对**：仅当 `serenaSnapshot.selectedRoot === selected && serenaSnapshot.projectId === projectId` 时才调用 `inspectReadOnly`；错配时**零调用内层探针、不返回 B 的任何 `serena` 事实**，`tools` 中 `serena` 保持 `'unverified'`，设为 `required` 时必进入 `blockers` 阻塞。
  - **异步返回后双复核**：核验期间若外层或内层 `serena` 身份/回调任一被篡改，`current()` 立即返回 `blocked('unverified')`；返回后额外核对 `inspected.project.projectId === project.projectId && inspected.project.rootBindingId === project.rootBindingId`，不符则丢弃不采纳。未传 `access.serena` 仍逐字节保持 Task 16 兼容。

### 缺口 2：`src/workbench/serena/inventory.ts` — 属主/0600 强门禁、整份白名单校验、缺失来源与状态冲突

- **原缺陷**：`registry.json` 权限非 `0600`（如 `0644`）仅附注 `unsafePermissions`，未阻止就绪或阻断探针调用；`exemptions.json` 仅用 `some` 命中，未整份拒绝权限不合规、混有非法/重复/失效条目；缺失登记来源被冒充为已证实 `not-registered`；`desiredState = 'stopped'` 与观测 `process.state = 'running'` 冲突时误落入 `ready`；相对 `dataDir` 未作为畸形登记阻断。
- **已落盘修复**：
  - **物理、属主与 `0600` 先验再读门禁（`readIsolatedJsonFile`）**：先自顶向下逐段校验 `stateDir` 与目标文件的全部祖先链无软链（`checkChainNoSymlinks`），验证 `stateDir` 属主为当前用户，经 `O_RDONLY | O_NOFOLLOW` 打开后在调用 `readFile()` **之前**先检验固定单硬链物理文件、体积 `<= 1 MiB`、属主等于当前用户、权限严格等于 `0o600`；不合规（如 `0644`）直接关闭句柄且不读内容，归类 `invalid-registry`（`unsafePermissions: true`，`reasonCode: 'unsafe-registry-permissions'`），**绝不据以调用任何外部探针、绝不 `ready`、绝不自动 `chmod` 修复**（`0o000` 仍由 `open` 触发 `EACCES` 保留为 `permission-denied`）。
  - **整份白名单严校且绝不读隔离外任意路径（`evaluateExemptions`）**：对 `exemptions.json` 复用同一 `0600` + 属主 + 无软链祖先门禁，用 `z.strictObject({ schemaVersion: 1, roots: string[] })` 拒绝多余字段；遍历**每一个**条目校验规范绝对路径、非禁止目录、无重复；失效核验仅支持显式受信投影 `knownRoots`（零磁盘访问）或显式无软链隔离边界 `sandboxRoot` 内部核查（边界外路径经词法判定直接整份拒绝、零 syscall），未提供投影或边界时仅信任已核实的 `selectedRoot`；任一项不合规即整份不采信，返回 `admission.state = 'invalid-exemptions'`、`overall = 'degraded'`，绝不靠 `some` 命中返 `exempted`，也绝不冒充 `not-registered`。
  - **缺失来源不冒充已证实未登记**：当 `stateDir` 或 `registry.json` 缺失（且无合法豁免命中）时，返回 `admission.state = 'unverified'`、`overall = 'unverified'`、`reasonCode = 'missing-registry-source'`；仅当存在合法有效登记文件且未命中（且无失效白名单）才返回已证实的 `not-registered`。
  - **状态冲突与畸形登记拦截**：显式校验 `desiredState === 'stopped'` 时，仅 `processState === 'stopped'` 判 `stopped`，若观测 `processState === 'running'` 则判 `overall = 'degraded'`、`reasonCode = 'desired-state-conflict'`（绝不 `ready`），完整保留停用意图与实际观测且零启停/注销/写入；`dataDir` 强制要求规范化绝对路径且非禁止目录，相对路径 `./relative-data` 或非法 `desiredState` 判 `partial` 并禁止调用探针；读后同时复核 `stateDir`、`registryFile` 与 `exemptionsFile` 的完整印记（含权限与属主）及祖先链无漂移。
  - **RF4 全场景保留**：临时 `ENOENT`、离线卷、登记与目录 `0o000` 无权限、半登记、重复端口/重复根、停用对照与正常就绪对照全部保留并逐项验证 `snapshotTree` 读前读后零变更。

### 缺口 3：`src/workbench/serena/runtime.ts` 与祖先链防护 — 移除任意路径 `lockFile` 与未授权安装预留

- **原缺陷**：`loadRuntimeLock(lockFile)` 与 `prepareRuntime(..., { lockFile })` 允许传入任意绝对路径，读取后才校验，`O_NOFOLLOW` 不防父目录软链，且合法外形 `guidance-only` 可从外部文件注入任意伪造指引；代码中还留有未授权安装预留 `WeakSet` 与 `blocked` 分支。
- **已落盘修复**：
  - **彻底移除外部 `lockFile` 参数与任意路径读取**：`loadRuntimeLock()` 改为零参数，固定只读取仓库内置 `resources/workbench/serena/runtime.lock.json`，并在读前与读后自顶向下逐段校验全部祖先链无软链（`verifyBuiltinChainNoSymlinks`）、`O_NOFOLLOW`、单硬链普通文件与印记一致。
  - **纯内存数据验证函数 `validateRuntimeLock(raw: unknown)`**：在不触碰磁盘的前提下严格校验锁结构，拒绝占位/全同/`deadbeef` 哈希、`/Users/`/`~/`/`placeholder`/`TODO` 文本、矛盾的 `guidance-only` 制品以及在无来源分支中任何伪称 `status: 'verified'` / `installable: true` 的数据。
  - **`prepareRuntime(preview, approval)` 回归纯粹无来源指引两参签名**：彻底移除 `options.lockFile`、移除 `trustedInstallGrants` 与一切未授权安装预留执行分支；外部即使强行传入多余参数也无法注入指引，永远仅在校验预览与批准后返回内置固定指引。
  - 同步在 `inventory.ts` 以同一自顶向下逐段祖先链无软链检查加固 `stateDir`、`registryFile`、`exemptionsFile` 与项目根，并以隔离目录内软链父目录 + 安全哨兵 `SERENA_SECRET_CANARY_DO_NOT_LEAK_19` 实证零越界读取、零哨兵泄露、零写入。

---

## RED → GREEN 对照

| 阶段 | 标签 / 命令 | 结果 | 关键失败/通过证据日志 |
|---|---|---|---|
| **RED（返工先红）** | `task19-rework-red`：`pnpm exec vitest run tests/workbench/serena-inventory.test.ts` | `FAIL focused tests=8 failures=3 errors=0 skipped=0 exit=1`（原 5 项通过；新增 3 组 D3 缺口用例全部精准捕获缺陷：缺口 1 错项目返回 `available`、缺口 2 `0644` 返回 `ready`、缺口 3 外部 `lockFile` 注入哨兵指引） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T141054Z-task19-rework-red.log` |
| **ITER（修后验证）** | `task19-rework-iter`：`pnpm exec vitest run tests/workbench/serena-inventory.test.ts` | `PASS focused tests=8 failures=0 errors=0 skipped=0 exit=0 1.0s` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T141327Z-task19-rework-iter.log` |
| **GREEN（干净树终验）** | `task19-rework-green`：`pnpm exec vitest run tests/workbench/serena-inventory.test.ts` | `PASS focused tests=8 failures=0 errors=0 skipped=0 exit=0 0.9s dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T141454Z-task19-rework-green.log` |

---

## 干净树全量验收汇总（全部 `exit=0`、`dirty=false`）

| 验收项 | 命令摘要 | 结果与计数 | 原始日志路径 |
|---|---|---|---|
| 离线构建 | `pnpm build` | `exit=0` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T141450Z-task19-rework-build.log` |
| 严格类型检查 | `pnpm exec tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck src/workbench/serena/{inventory,runtime}.ts src/workbench/tools/project.ts tests/workbench/{serena-inventory,project}.test.ts` | `exit=0`（0 errors） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T141450Z-task19-rework-typecheck.log` |
| 全任务区间差异检查 | `git diff --check 934e61a3ca3b765cc59b20985c959bdbf957dd46..HEAD` | `exit=0`（恰好 5 文件，零空白/格式错） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T141450Z-task19-rework-diff-check.log` |
| Task 19 聚焦测试 | `test-run.py ... --label task19-rework-green -- pnpm exec vitest run tests/workbench/serena-inventory.test.ts` | `PASS 8/8`（`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T141454Z-task19-rework-green.log` |
| Task 16 项目检查回归 | `test-run.py ... --label task19-rework-project -- pnpm exec vitest run tests/workbench/project.test.ts` | `PASS 24/24`（`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T141455Z-task19-rework-project.log` |
| 受影响隔离关联回归 | `test-run.py ... --label task19-rework-regression -- pnpm exec vitest run tests/workbench/{desktop,shell,contracts,config,magpie}.test.ts` | `PASS 84/84`（`dirty=false`，含桌面 10 + 原壳与四文件编译锁 3 + 契约 37 + 配置 16 + Magpie 18） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T141456Z-task19-rework-regression.log` |
| 提交后共享语义复核 | Serena `find_symbol`、`find_referencing_symbols`、`get_diagnostics_for_file(min_severity=2)`（4 文件） | 符号与直接引用一致，4 文件全返回 `{}`（0 警告/错误） | 见证据手记 L44–L47 |
| 提交后回图 | `graphify update .`（`G6`）、`graphify affected validateRuntimeLock/inspectReadOnly --depth 2`（`G1`）、`graphify explain loadRuntimeLock`（`G2`） | `exit=0`（1758 nodes / 4798 edges / 72 communities） | 见证据手记 L48–L51 |

---

## Ruling

- `Task 19: Ruling: 决定 — (1) probeProject 仅在外层与内层 serena 的 selectedRoot、projectId 完全一致且核验期未篡改、返回 ProjectRef 精确匹配时采纳 Serena 状态，错配直接零调用内层探针且不返回错项目事实；(2) inspectReadOnly 对登记与白名单文件在读内容前强制校验自顶向下全祖先无软链、当前用户属主、严格 0600 权限与单硬链固定物理文件，不合规不读内容且不调探针；白名单整份校验且绝不访问隔离边界外的外部磁盘（仅接受受信 knownRoots 投影或显式无软链 sandboxRoot 内校验）；缺失登记来源不冒充已证实未登记；desiredState=stopped 与观测 running 冲突及相对 dataDir 均判 degraded/partial 且禁止宣称 ready；(3) runtime.ts 取消外部 lockFile 路径读取与未授权安装预留分支，loadRuntimeLock/prepareRuntime 固定只读内置 resources/workbench/serena/runtime.lock.json（含全链无软链与读前后印记核验），合成锁校验走纯内存函数 validateRuntimeLock。理由 — 消除同根不同 projectId 串状态、宽权限/半损坏白名单越权采信、停用意图被运行态误报 ready 以及外部路径任意读取/指引注入四类安全与正确性风险。错判代价 — 若上游测试或未来调用方在隔离样例中使用非 0600 登记文件、相对 dataDir 或跨目录白名单而未显式提供 knownRoots/sandboxRoot，将被保守拒判为不可信/降级而非就绪，后续真机实装接入获准来源时需在受信安装模块另行扩展并在无 Proxy RS 环境重新验证。`

---

## 未验事项与隔离边界说明

- **未获准真实独立来源与无 Proxy RS 新机安装**：计划第 251 行要求的独立管理源、可合法分发的 Python 3.13、固定 Serena 与证书、真实 SHA-256 哈希、宿主适配与 arm64 依赖仍无获准来源，未执行任何真实下载、安装、迁移或无 Proxy RS 环境实机验证。
- **真实本机 Serena 环境与全量仓测**：严格遵守隔离边界，未读取或操作真实 `~/.local/share/serena-native/`、真实宿主配置、真实 Serena CLI、旧 `snapshot`/`inspect`、GUI/用户终端或整套 `pnpm test`，也未触碰任务 4/17/18/20 与搁置锚点 `src/tui/workspace.ts`。

---

## 四件套 4.5 自检清单

### 📊 证据摘要

- **实际命中铁律行（去重）**：`G1`、`G2`、`G6`、`S1`、`S2`、`S4`（另含首轮 P.3 开局 `NA` 探测 3 条）
- **证据日志绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task19-dev-worker.jsonl`
- **累计总行数**：**51 行**（首轮 L1–L28 共 28 行；本次 D3 返工追加 L29–L51 共 23 行，全部归属 Task 19；注：首轮 L25 历史行原记 `G1` 保持未篡改，本次返工 L48 的 `graphify update .` 已严格归 `G6`）

### ✅ 铁律合规性声明（本次 D3 返工段 L29–L51 逐行映射）

- **`G1`（影响面评估）** → L33, L34, L49, L50（全任务累计 L4, L6, L26, L27, L33, L34, L49, L50；另首轮 L25 见上注）
- **`G2`（节点邻域与结构解释）** → L51（全任务累计 L5, L28, L51）
- **`G6`（提交后增量回图 `graphify update .`）** → L48
- **`S1`（符号定位与语义诊断）** → L29, L30, L31, L32, L41, L44, L47（全任务累计 18 行）
- **`S2`（直接引用查询）** → L45, L46（全任务累计 4 行）
- **`S4`（符号体与内容编辑）** → L35, L36, L37, L38, L39, L40, L42, L43（全任务累计 13 行）

### ⛔ 硬停标记

无（全部隔离门禁、先红后绿测试、构建、严格类型检查、差异检查与提交后语义/图谱复核均通过；未获准的真实来源与新机实装已如实标为 `DONE_WITH_CONCERNS` 未验事项）。
