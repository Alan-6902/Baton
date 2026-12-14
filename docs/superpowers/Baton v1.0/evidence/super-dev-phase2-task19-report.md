# super-dev Phase 2 Task 19（第 7 段隔离限定范围）交付报告

## 结论

**`DONE_WITH_CONCERNS`**

本次按用户选定的第 7 段隔离范围（无来源分支）在 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`）完成 Task 19 全部约定产物：完全只读的 Serena 检查（`inspectReadOnly`）、无来源安全安装指引与锁声明（`prepareRuntime` + `resources/workbench/serena/runtime.lock.json`）、`probeProject` 按 Task 16 可选能力约定的最小只读接入，以及覆盖 RF4 `offlineVolume` 全场景与边界对抗的隔离测试套件。所有聚焦测试、项目检查回归、受影响关联回归、离线构建、严格类型检查、差异检查及提交后 Serena/graphify 语义回图均在干净工作树（`dirty=false`）下全通过。

标记 `DONE_WITH_CONCERNS` 的原因：计划第 251 行所需的独立管理源版本、可合法分发的 Python 3.13、固定 Serena 与证书资源、真实 SHA-256 哈希、宿主适配与 arm64 依赖目前均无获准来源，本次严格遵循无来源指引分支，不虚构锁值、不复制本机运行时、不执行任何真实安装或无 Proxy RS 环境的新机实装验证；上述真实来源与实装验收仍须另行获准后补验。

---

## 提交与变更范围

- **起点提交**：`934e61a3ca3b765cc59b20985c959bdbf957dd46`（`934e61a`）
- **本次提交**：`27fc523365f708435c954f5bcee9c7d2b4ecd80c`（短 hash `27fc523`，`feat: 实现完全只读的 Serena 检查和新机准备指引`）
- **提交区间**：`934e61a..27fc523`（1 次提交，恰好 5 文件，`+1896 / -2`）
- **工作区状态**：干净（`git status --short` 无输出）；未触碰 Task 18 交付、桌面协议、`service.ts` 四文件编译锁、任务 4/17/20 及后续内容、搁置路径 `src/tui/workspace.ts`、账本、计划、规格、旧证据或任何本机真实 Serena 注册/宿主配置。

变更文件清单（严格限定为 Task 19 简报所列 5 个文件）：
1. 新增 `resources/workbench/serena/runtime.lock.json`
2. 新增 `src/workbench/serena/inventory.ts`（`inspectReadOnly`）
3. 新增 `src/workbench/serena/runtime.ts`（`prepareRuntime`、`loadRuntimeLock`、`describeSerenaRuntimeGuidance`）
4. 修改 `src/workbench/tools/project.ts`（`probeProject` 可选接入只读 Serena 能力）
5. 新增 `tests/workbench/serena-inventory.test.ts`（`offlineVolume` 及完整边界测试）

---

## 核心实现与隔离边界核对

### 1. 完全只读的 Serena 检查（`src/workbench/serena/inventory.ts#inspectReadOnly`）

- **物理只读约束**：仅导入 `node:fs` 的 `O_RDONLY` / `O_NOFOLLOW` 与 `node:fs/promises` 的 `lstat`、`open`、`realpath`；不导入任何写、删、改权限、建目录或子进程执行原语；不调用任何会写入的旧 `snapshot`/`inspect`、真实 Serena CLI 或真实 `~/.local/share/serena-native/`。
- **无受信输入保守待核验**：`inspectReadOnly(root)` 不传入受信 `access` 时直接返回 `overall: 'unverified'`、`rootState: 'unverified'`、`reasonCode: 'no-trusted-source'`，绝不扫描本机目录或宿主配置。
- **规范根与防越界保护**：拒绝相对路径、`\0`、系统根 `/`、家目录、`Desktop`/`Downloads`/`cache`、软链项目根、软链父目录冒充 `ENOENT` 离线卷、软链登记/白名单文件、越出隔离 `stateDir` 的文件路径、硬链接或超过 1 MiB 的登记文件；读后复核项目根身份、访问回调句柄与登记文件印记，防止读期间漂移误判就绪。
- **四维度严格分离（绝不以一项推断全部）**：
  - `admission`（准入/登记）：区分 `registered`、`unregistered`、`exempted`、`partial`、`duplicate-port`、`duplicate-root`、`invalid-registry`、`permission-denied`、`unverified`，全局检查重复端口/重复根（不当作空登记），保留原始记录与 `desiredState: 'stopped'` 停用意图，过滤一切多余私密字段（如 `token`/`cookie`）。
  - `process`（进程）、`hostConnection`（宿主连接，核验预期端口一致性，错配自动降格为 `mismatched`）、`semantics`（语义可用，核验同根匹配，错根报 `root-mismatch`）各自独立校验受限投影；探针缺失报 `unverified`，探针报错或异常报 `unknown` 且不回显原始异常文本。
  - `overall` 仅在根有效 + 登记完整 + 进程运行 + 宿主全部同端口连接 + 语义同根可用五项同时实证通过时才为 `ready`；主动停用且进程已停返回 `stopped`，不唤起不注销。

### 2. 无来源锁文件与安全安装指引（`resources/workbench/serena/runtime.lock.json` + `src/workbench/serena/runtime.ts#prepareRuntime`）

- **`resources/workbench/serena/runtime.lock.json`**：明确声明 `schemaVersion: 1`、`status: "guidance-only"`、`installable: false`、`architecture: "arm64"`、`artifacts: []`，将计划第 251 行所需的 6 类来源前提（`managementSource`、`python313`、`serena`、`certificates`、`arm64Dependencies`、`hostCompatibility`）全部如实标为 `"unverified"`，政策三项 `allowLocalRuntimeCopy`、`allowPlaceholderHashes`、`allowImplicitInstall` 全锁为 `false`；零占位哈希、零伪造版本、零本机路径。
- **`prepareRuntime(preview, approval, options)`**：
  - 严格校验 `InstallPreview`（须为 `id: 'serena'`、`requiresApproval: true`、`state: 'preview'`）与 `Approval` 格式；
  - 用 `O_NOFOLLOW` 只读加载并校验锁文件，拒绝软链锁、占位/全同十六进制哈希、含 `/Users/`/`~/`/`placeholder`/`TODO` 文本或自相矛盾的锁文件；
  - 默认内置锁返回 `state: 'guidance-only'`、`installable: false`、`installed: false`、`preservedPreviousVersion: true`、`reasonCode: 'unverified-runtime-source'`、`executedSteps: []` 及 6 项缺失来源与中文指引；
  - 即使传入外部构造的形式合法 `verified` 锁文件与伪造 `Approval`，仍因无受信进程级 `WeakSet` 安装授权句柄而阻断为 `state: 'blocked'`（`reasonCode: 'unapproved-or-unverified-source'`、`installed: false`、`executedSteps: []`），彻底杜绝输入或伪批准启用安装。

### 3. `probeProject` 最小可选接入（`src/workbench/tools/project.ts`）

- 在 `ProjectAccess` 新增完全可选字段 `readonly serena?: SerenaReadOnlyAccess`，在 `ProjectReadiness` 新增完全可选字段 `readonly serena?: SerenaFacts`。
- 未传入 `access.serena` 时，返回对象键集合与值与 Task 16 逐字节保持一致（`serena` 工具状态维持 `'unverified'`，不附带多余属性），对 `project.test.ts` 与 `desktop.test.ts` 零破坏。
- 传入 `access.serena` 时，经 `current()` 与 `validate()` 双重保护调用 `inspectReadOnly(selected, serenaAccess)`，防止跨根串联（`selectedRoot !== selected` 直接返回 `wrong-root` / `'unverified'`），仅在四维全通（`overall === 'ready'`）时将 `serena` 工具状态映射为 `'available'`，未登记映射为 `'missing'`，停用/离线卷/端口错配或宿主断连映射为 `'disconnected'`，其余保守映射为 `'unverified'`。

---

## RED → GREEN 对照

| 阶段 | 标签 / 命令 | 结果 | 原始日志路径 |
|---|---|---|---|
| **RED（缺模块）** | `task19-red`：`pnpm exec vitest run tests/workbench/serena-inventory.test.ts` | `FAIL exit=1`（模块尚未实现，`ERR_MODULE_NOT_FOUND`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T135907Z-task19-red.log` |
| **RED（业务断言）** | `task19-assert-red`：`pnpm exec vitest run tests/workbench/serena-inventory.test.ts` | `FAIL focused tests=5 failures=5 errors=0 skipped=0 exit=1`（全部 5 组具名业务测试真实进入断言并精准失败） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T135935Z-task19-assert-red.log` |
| **ITER（首次实现与加固）** | `task19-iter`：`pnpm exec vitest run tests/workbench/serena-inventory.test.ts` | 首跑 3/5 过（发现测试夹具快照基点与键名正则两处误匹配，顺带加固软链祖先 `ENOENT`、全局重复端口/根与目录 `0o000` 测试）；修后 `PASS focused tests=5 failures=0 exit=0` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T140135Z-task19-iter.log`、`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T140234Z-task19-iter.log` |
| **GREEN（干净树终验）** | `task19-green`：`pnpm exec vitest run tests/workbench/serena-inventory.test.ts` | `PASS focused tests=5 failures=0 errors=0 skipped=0 exit=0 0.8s dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T140347Z-task19-green.log` |

---

## 干净树全量验收汇总（全部 `exit=0`、`dirty=false`）

| 验收项 | 命令摘要 | 结果与计数 | 原始日志路径 |
|---|---|---|---|
| 离线构建 | `pnpm build` | `exit=0` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T140344Z-task19-build.log` |
| 严格类型检查 | `pnpm exec tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck src/workbench/serena/{inventory,runtime}.ts src/workbench/tools/project.ts tests/workbench/{serena-inventory,project}.test.ts` | `exit=0`（0 errors） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T140344Z-task19-typecheck.log` |
| 区间差异检查 | `git diff --check 934e61a3ca3b765cc59b20985c959bdbf957dd46..HEAD` | `exit=0`（5 文件零格式问题） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T140344Z-task19-diff-check.log` |
| Task 19 聚焦测试 | `test-run.py ... --label task19-green -- pnpm exec vitest run tests/workbench/serena-inventory.test.ts` | `PASS 5/5`（`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T140347Z-task19-green.log` |
| Task 16 项目检查回归 | `test-run.py ... --label task19-project -- pnpm exec vitest run tests/workbench/project.test.ts` | `PASS 24/24`（`dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T140348Z-task19-project.log` |
| 受影响隔离关联回归 | `test-run.py ... --label task19-regression -- pnpm exec vitest run tests/workbench/{desktop,shell,contracts,config,magpie}.test.ts` | `PASS 84/84`（`dirty=false`，含桌面 10 + 原壳与四文件编译锁 3 + 契约 37 + 配置 16 + Magpie 18） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T140349Z-task19-regression.log` |
| 提交后 Serena 语义复核 | `find_symbol`、`find_referencing_symbols`、`get_diagnostics_for_file(min_severity=2)`（4 文件） | 符号与直接引用准确，4 文件全部返回 `{}`（0 告警/错误） | 见证据手记 L21–L24 |
| 提交后 graphify 回图 | `graphify update .`、`graphify affected inspectReadOnly/prepareRuntime --depth 2`、`graphify explain probeProject` | `exit=0`（1752 nodes / 4776 edges / 68 communities，调用链一致） | 见证据手记 L25–L28 |

---

## Expected 逐项核对

1. **RF4 `offlineVolume` 读前读后零变更**：临时 `ENOENT`、显式离线卷、登记文件 `0o000` 无权限、项目根目录 `0o000` 无权限、半登记、重复端口及正常停用/就绪对照 6 类场景全部逐项比对 `snapshotTree(sandbox)` 字节级 SHA-256、权限位与目录结构完全一致；零注销、零停服、零清理修复、零镜像写入、保留停用意图 `desiredState: 'stopped'`。
2. **四维度严格分离与防泄露**：登记、进程、宿主连接（含端口一致性）、语义可用（含规范根一致性）互不推断；外部探针缺失或失败只报 `unverified`/`unknown` 且不泄露私密哨兵 `SERENA_SECRET_CANARY_DO_NOT_LEAK_19`。
3. **无来源锁与防伪批准安装**：`resources/workbench/serena/runtime.lock.json` 明确 `status: "guidance-only"`、`installable: false`、`artifacts: []`，不含任何占位哈希或本机路径；`prepareRuntime` 拒绝伪造锁、软链锁、错误预览及任意伪造 `Approval`，绝不执行安装、下载或复制本机运行时。
4. **`probeProject` 最小可选接入**：不传 `access.serena` 时保持 Task 16 原样兼容；传入时严格按当前规范根只读检查并保守映射工具状态，绝不跨根串联或误报就绪；桌面协议与原壳四文件编译锁零变化。

---

## 未验事项与保留顾虑

- **真实独立管理源与可合法分发制品**：计划第 251 行所需的独立管理源版本、可合法分发的 Python 3.13、固定 Serena 与证书资源、真实 SHA-256 哈希、宿主适配及 arm64 依赖仍缺获准来源证据，当前仅交付指引分支与只读锁声明，**不可视为已具备真实新机自动安装能力**。
- **无 Proxy RS 的新机实装与真实 Serena 运行时**：严格遵守隔离停点，未在无 Proxy RS 环境中执行真实安装、版本/完整性复查、真实注册、启停、进程观测或真实宿主配置接入；未触碰本机 `~/.local/share/serena-native/` 与真实 Serena CLI。
- **整套仓库测试与后续任务**：按段指令未提前跑整套 `pnpm test`，未触碰任务 4/17/20 及后续任务。

---

## Ruling

- `Task 19: Ruling: 依据用户第 7 段无来源分支决定与账本第 276 行裁决，resources/workbench/serena/runtime.lock.json 固定为 status="guidance-only"、installable=false、artifacts=[] 且六类来源前提全标 unverified，不填占位哈希或伪造版本；prepareRuntime 拒绝任意输入或伪造 Approval 触发安装，只返回安全指引或阻断结果；inspectReadOnly 仅接受显式传入的隔离只读投影并物理禁写，不默认读取本机真实注册/配置；probeProject 以可选字段 serena?: SerenaReadOnlyAccess 最小接入，未传入时完全保留 Task 16/18 既有返回形态与协议兼容。真实独立来源、分阶段安装及无 Proxy RS 新机验证留待另行获准后补验。`

---

## 四件套 4.5 自检清单

### 📊 证据摘要

- **实际命中铁律行（去重）**：`G1`、`G2`、`S1`、`S2`、`S4`（另含 P.3 开局 `NA` 探测 3 条）
- **证据日志绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task19-dev-worker.jsonl`
- **总行数**：**28 行**（全部归属 Task 19）

### ✅ 铁律合规性声明（逐行映射）

- **`NA`（P.3 开局绑定与活体探测）** → L1, L2, L3
- **`G1`（影响面评估与提交后回图）** → L4, L6, L25, L26, L27
- **`G2`（节点邻域与结构解释）** → L5, L28
- **`S1`（符号定位、概览与语义诊断）** → L7, L9, L10, L11, L12, L13, L14, L20, L21, L22, L24
- **`S2`（直接引用查询）** → L8, L23
- **`S4`（符号体与内容编辑）** → L15, L16, L17, L18, L19

### ⛔ 硬停标记

无（全部隔离门禁、先红后绿测试、构建、类型检查、差异检查与提交后语义/图谱复核均通过；未获准的真实来源与新机实装已如实标为 `DONE_WITH_CONCERNS` 未验事项）。
