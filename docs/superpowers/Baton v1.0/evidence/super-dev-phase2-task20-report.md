# super-dev Phase 2 Task 20（第 8 段隔离演练）交付报告

## 结论

**`DONE_WITH_CONCERNS`**

本次任务严格在工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`、基点 `4fcdf3211c6fe4e5a862e461260fe135117ea417`）内，按照第 8 段限定简报（用户选择「先做隔离演练」）实现 Serena 管理预览、原生逐项确认、拒绝边界、兼容 CLI 解析与隔离 UI，并在干净工作树（`dirty=false`）下完成聚焦测试、真实 Go 子进程与无缓存全量 Go 测试、受影响关联回归、原壳本地离线打包（含四文件编译锁）、离线构建、严格类型检查、`gofmt`、差异检查及提交后回图与 Serena 语义复核。

标注 **`DONE_WITH_CONCERNS`** 的原因：尚未取得原仓核验并授权提供的独立 Serena 管理核心及其运行时发布物、合法分发的 Python 3.13 / 固定 Serena / 证书 / arm64 依赖及旧管理方（Proxy RS）停写证明，因此**本次仅交付无副作用的隔离预览、确认与拒绝边界演练，未迁入真实管理核心，未启用真实管理执行器**；`resources/workbench/serena/runtime.lock.json` 原封不动保持 `guidance-only`、`installable: false`、`artifacts: []`。

---

## 前置检查与状态声明（P.1 / P.3 / P.5）

```text
📋 [Phase 2] 证据工具状态声明
- MAIN_REPO_ROOT = /Users/ma/cache/AI/Baton
- WORKSPACE      = /Users/ma/cache/AI/Baton/.worktrees/v1.0
- CURRENT_BRANCH = feature/v1.0
- serena   = ACTIVE
- graphify = ACTIVE
- evidence = manual(unknown_host)
- iron-law：命中行摘录 ✅
- 活体探测：serena ✅ / graphify ✅
本 Phase 将按 super-init/iron-law-graphify.md + super-init/iron-law-serena.md 执行。
```

- 诊断证据：Serena `initial_instructions` 返回 `<active-project>` 绝对路径 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`（`session=1952dbcb`，语言服务器 `typescript, markdown, go`），精确探针 `find_symbol(relative_path="src/workbench/contracts.ts", name_path_pattern="/parseFrame", include_info=true, max_matches=1)` 命中 `parseFrame`（L41–48）；`graphify query --help` 退出 0。
- 环境核实（进程内 `/usr/local/bin` 优先）：`/usr/local/bin/node v26.5.0 arm64`、`/usr/local/bin/pnpm 10.23.0`、`/opt/homebrew/bin/go go1.27.1 darwin/arm64`，全程离线、零网络安装。

---

## 提交与变更范围

- **基点**：`4fcdf3211c6fe4e5a862e461260fe135117ea417`（`4fcdf32`）
- **提交**：`c7f87ea30a1272b1e1313e825b58647ba70a3b88`（短 hash `c7f87ea`，`feat: 实现 Serena 管理隔离预览、兼容 CLI 解析与原生确认拒绝边界`）
- **提交区间**：`4fcdf32..c7f87ea`（1 次本地中文提交，14 文件，`+4810 / -61`）
- **工作区状态**：干净（`git status --short` 为空）；未修改 `resources/workbench/serena/runtime.lock.json`、`scripts/workbench/package.mjs`、`desktop/bridge_test.go`、旧 CLI 入口 `src/cli.ts`、SDD 账本、计划、规格或旧证据。

### 变更文件清单（共 14 个）

- **新建（7 个）**：
  1. `src/workbench/serena/hosts.ts`（`previewBindings`）
  2. `src/workbench/serena/manager.ts`（`SerenaManager`）
  3. `src/workbench/serena/cli.ts`（`runNative`）
  4. `desktop/confirm.go`（`ConfirmAction`、`ConfirmGate`、`ComputePreviewFingerprint`）
  5. `desktop/confirm_test.go`（`TestStalePreview`）
  6. `desktop/ui/serena.js`（`renderSerena`）
  7. `tests/workbench/serena-manager.test.ts`（`confirmedRoot`）
- **最小必要接线（7 个）**：
  8. `src/workbench/ipc.ts`（白名单增列 `serena.preview`、`serena.confirm` 及固定原因码）
  9. `src/workbench/service.ts`（新增可选 `previewSerena` / `confirmSerena` 处理器与严格 `z.strictObject` 投影；零新增跨目录导入，完整保持四文件编译锁；默认未注入一律返 `action-unavailable`）
  10. `desktop/main.go`（`//go:embed` 与 `windowAssets` 显式增列 `ui/serena.js` / `"/serena.js"`，禁用通配）
  11. `desktop/bridge.go`（白名单增列 `serena.preview` / `serena.confirm`、严格请求重编码与响应投影校验，并在 `Bridge.Call` 接入 `ConfirmGate` 的 `RegisterBridgePreview` / `ConsumeBridgePreview` 一次性核验）
  12. `desktop/runtime.lock.json`（仅 `protocol.actions` 同步增列 `"serena.preview"`、`"serena.confirm"`）
  13. `desktop/ui/commands.js`（同步白名单、人话错误字典、入参校验与回包强校验）
  14. `desktop/ui/app.js`（接入 `renderSerena`、在 `VIEWS` 末尾新增「Serena 管理」标签、确认令牌与慢响应代次防串用、焦点选择器恢复；保留极简壳首次挂载严格仅发 1 次 `health` 请求）

---

## RED → GREEN 对照

| 阶段 | 标签 / 命令 | 结果与失败/通过说明 | 原始日志路径 |
|---|---|---|---|
| **RED（先红）** | `task20-red`：`pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `FAIL focused tests=6 failures=6 errors=0 skipped=0 exit=1 2.7s`（零编译/导入错；6 项业务断言全部精准红灯，含真实 Go 子进程 `TestStalePreview` 全部 9 个子测试业务断言失败） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T175816Z-task20-red.log` |
| **ITER 1（实现初跑）** | `task20-iter`：`pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `FAIL focused tests=6 failures=1 errors=0 skipped=0 exit=1 3.0s`（5/6 通过含 Go 9/9；唯一失败因测试复用已取消预览，门禁正确拦截为 `stale-preview`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180405Z-task20-iter.log` |
| **ITER 2（补强并修测试）** | `task20-iter`：`pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `PASS focused tests=6 failures=0 errors=0 skipped=0 exit=0 3.2s`（同步补强三层投影防越界/防路径泄露校验与 8 动作全正反例） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180509Z-task20-iter.log` |
| **GREEN（干净树终验）** | `task20-green`：`pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `PASS focused tests=6 failures=0 errors=0 skipped=0 exit=0 2.6s dirty=false` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180813Z-task20-green.log` |

---

## Expected 逐条对照

1. **无真实管理执行器、禁止输入解锁与锁保持 `guidance-only`**：`hosts.ts`、`manager.ts`、`cli.ts` 物理上零 `fs` 写操作、零 `child_process`、零 test 开关/任意 handler；`service.ts`、`bridge.go`、`commands.js` 三层锁死 `isolatedDrill: true`、`realExecutionEnabled: false`、`realEffectApplied: false`、`mutations: 0`；`resources/workbench/serena/runtime.lock.json` 零修改且实测 `status="guidance-only", installable=false, artifacts=[]`。正例返回 `drill-validated` / `isolated-drill-only`，绝不回报已登记/已启停/已注销等真实成功。
2. **30000/30001、非法数、错误身份、软链与预览后换根**：TS `confirmedRoot` 与 Go `TestStalePreview` 双端实证 30000 文件可预览并通过逐项确认隔离演练，30001 拒绝 `over-limit`；负数/小数/NaN/字符串拒绝 `invalid-file-count`；非法 `projectId`/错根/禁止目录拒绝；软链项目根拒绝 `symlink-root-rejected`；预览确认后原地替换目录或变软链拒绝 `root-changed` / `symlink-root-rejected`；`snapshotTree` 证实隔离目录与状态文件零变更。
3. **默认未授权、只读事实不授权与冲突事实拒绝**：默认 `new SerenaManager()` 预览拒绝 `no-trusted-source`；默认 `serveWorkbench` 未注入处理器时 `serena.preview`/`serena.confirm` 返 `action-unavailable`；即使 `inspectReadOnly` 为 `ready`，外部伪造 `Approval` 对象一律拒 `forged-approval`；重复端口、`0644` 宽权限、停用意图冲突（`desired-state-conflict`）等均拒绝进入确认。
4. **一次性确认绑定与取消/拒绝/伪造/重放/陈旧/跨根/换动作**：内部 `WeakMap` 持有一次性批准，Go `ConfirmGate` 同时在原生门禁与 `Bridge.Call` 落锁；实测取消返 `cancelled` 且取消后复用原预览拒 `stale-preview`、拒绝与漏勾必填核对项（含 `java-memory-cost`）返 `permission-denied`、伪造返 `forged-approval`、二次重放返 `approval-replayed`、文件数或事实漂移返 `stale-preview`、跨根返 `cross-root-approval`、错项目身份返 `project-mismatch`、换动作返 `action-mismatch`。
5. **并发互斥、启停/重启/受控注销与停用意图保留**：异步只读元数据挂起模拟同根并发写，第二次并发调用立拒 `concurrent-write`；`running`/`unknown`/`unverified` 状态注销全部拒绝 `not-stopped`；明确停用（`desiredState=stopped && process=stopped`）后允许注销演练且 `desiredStatePreserved: true, realEffectApplied: false`；`register`/`start`/`stop`/`restart`/`reconcile-hosts`/`unregister`/`exempt-add(UI)`/`exempt-remove(UI)` 全 8 类动作正反分支均经实测。
6. **五类项目内配置 + Antigravity 外部 Hook + 保留无关 MCP**：`previewBindings` 明确分离 `claude`（`.mcp.json`）、`cursor`（`.cursor/mcp.json`）、`codex`（`.codex/config.toml`）、`kiro`（`.kiro/settings/mcp.json`）、`pi`（`.pi/mcp.json`）五类项目内配置（绑定本项目唯一 `http://127.0.0.1:<port>/mcp`、标示收敛旧 `stdio`）与 `agy`（`.agents/mcp_config.json`，`management="external-hook"`, `directWriteAllowed=false`, `action="external-hook-managed"`），跨宿主完整保留 `chrome-devtools`/`context7`/`fast-tools`/`github`/`magpie`/`postgres` 等无关 MCP，并对跨根快照与损坏配置标冲突阻断。
7. **CLI 与 UI 共用同一策略与白名单受权 UI 边界**：`runNative` 与桌面服务共用同一 `SerenaManager` 实例；CLI 对 `exempt-add`/`exempt-remove`/`whitelist` 统一拒绝 `ui-approval-required`，对仅传 `--confirm` 无逐项确认拒 `approval-missing`，对 `--force`/`--unlock` 危险参数直接拒绝；桌面 UI `renderSerena` 展示当前对象、隔离标记、`guidance-only` 缺来源原因、本机回环信任（`127.0.0.1`）、语言及 Java `JDTLS` 内存成本、白名单受权 UI 边界、批准/取消安全结果、键盘焦点保持、切项目与慢响应防串用，`demo` 模式明确标注合成样例且零触发真实服务调用。
8. **既有契约、桥接、壳打包与四文件编译锁零破坏**：`shell.test.ts`（含 `packageLocal` 离线打包）、`desktop/bridge_test.go` 原有全部断言与 `tests/workbench/desktop.test.ts` 等全部原样通过，未做任何弱化。

---

## 干净树全量验收汇总（全部 `exit=0`、`dirty=false`）

| 验收项 | 命令摘要 | 结果与计数 | 原始日志路径 |
|---|---|---|---|
| Task 20 聚焦测试 | `test-run.py ... --label task20-green -- pnpm exec vitest run tests/workbench/serena-manager.test.ts` | `PASS 6/6`（`dirty=false`，含真实 Go 子进程 `TestStalePreview` 9/9） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180813Z-task20-green.log` |
| 受影响关联回归（8 套件） | `test-run.py ... --label task20-regression -- pnpm exec vitest run tests/workbench/{serena-inventory,project,desktop,ipc,contracts,config,magpie,board}.test.ts` | `PASS 159/159`（`dirty=false`：库存 8 + 项目 24 + 桌面 10 + IPC 15 + 契约 37 + 配置 16 + Magpie 18 + 看板 31） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180815Z-task20-regression.log` |
| 原壳与本地离线打包 | `test-run.py ... --label task20-shell -- pnpm exec vitest run tests/workbench/shell.test.ts` | `PASS 3/3`（`dirty=false`，验证单次 `health` 握手、本地离线打包与四文件编译锁） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180822Z-task20-shell.log` |
| 真实 Go 测试（无缓存详单） | `GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly MACOSX_DEPLOYMENT_TARGET=13.5 CGO_CFLAGS=-mmacosx-version-min=13.5 CGO_LDFLAGS=-mmacosx-version-min=13.5 go -C desktop test -count=1 -v ./...` | `exit=0`（4 顶层 / **23 子测试全通**：`TestDetached` 4 + `TestWindowBoundary` 5 + `TestActionScope` 5 + `TestStalePreview` 9） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180805Z-task20-go-verbose.log` |
| 真实 Go 测试（原样离线） | `GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly go -C desktop test -count=1 ./...` | `exit=0`（本机 SDK 27.2 与默认 11.0 链接提示与前段一致） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180805Z-task20-go-raw.log` |
| 离线构建 | `pnpm build` | `exit=0` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180805Z-task20-build.log` |
| 严格 JS/TS 类型检查 | `node --check desktop/ui/*.js` + `tsc --noEmit --allowJs --checkJs --strict ...`（9 个改动/新增文件） | `exit=0`（0 errors） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180805Z-task20-typecheck.log` |
| gofmt、差异与干净树 | `gofmt -l ...` + `git diff --check 4fcdf32..HEAD` + `git status --short` | `exit=0`（输出 0 字节，工作树干净） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T180805Z-task20-diff-gofmt.log` |
| 提交后 Serena 语义复核 | 13 源码文件 `get_diagnostics_for_file(min_severity=2)` + `find_symbol` + `find_referencing_symbols` | 13 文件全返回 `{}`（0 告警/错误），定义与引用一致 | 见证据手记 L72–L93 |
| 提交后回图 | `graphify update .`（`G6`）、`affected SerenaManager/ConfirmAction --depth 2`（`G1`）、`explain previewBindings`（`G2`） | `exit=0`（1916 nodes / 5164 edges / 71 communities） | 见证据手记 L94–L97 |

> 最终干净提交 `c7f87ea` 上合计运行 **168 个不同 Vitest 用例**（6 + 159 + 3）及 **23 个无缓存 Go 子测试**（4 顶层），不重复累加复跑与嵌套 Go 测试，亦未执行整套 `pnpm test`。

---

## Ruling

- `Task 20: Ruling: 在无获准独立 Serena 管理核心与旧方停写证明的前提下，产品入口仅交付物理零写入的隔离预览、逐项确认与拒绝边界（SerenaManager/previewBindings/runNative/ConfirmAction/renderSerena），通过最小显式白名单接线同步 desktop/main.go（嵌入 ui/serena.js）、desktop/bridge.go 与 desktop/runtime.lock.json（增列 serena.preview/serena.confirm 与 Bridge 层 ConfirmGate 绑定消费）、src/workbench/{ipc,service}.ts（保持四文件编译锁与默认 action-unavailable）、desktop/ui/{commands,app}.js（在 VIEWS 末尾挂载「Serena 管理」标签并沿用首次单次 health 握手），并经核实无需改动 scripts/workbench/package.mjs 与 resources/workbench/serena/runtime.lock.json — 依据第 8 段限定简报与账本 287–288 行，防止未获准来源下的真实管理越权、双写、跨根串用或破坏已有壳打包四文件锁与 bridge_test.go — 若后续获准迁入真实管理核心，需另行引入经核验的独立执行模块、在独立无 Proxy RS 环境重验真实登记/启停/重连/符号查询，并同步扩展打包清单与真实执行协议，绝不能直接把本次隔离演练结果当作真实管理已交付。`

---

## 隔离验证与未做事项分列

### 已完成（仅限本次隔离演练范围）
- 基于合成项目夹具、测试自建 `/tmp` 隔离目录（测试后统一移入 `~/.Trash/`）与纯只读投影完成 `SerenaManager`、`previewBindings`、`runNative`、`ConfirmAction`/`ConfirmGate`、`renderSerena` 全正反分支验证；
- 真实 Go 子进程执行 `TestStalePreview` 及全部桌面 Go 套件（23 子测试）、真实本地 Unix Socket 独立服务与轻 DOM UI 集成、离线本地测试打包与四文件编译锁验证通过；
- 验证全过程隔离样本零写入、`runtime.lock.json` 保持 `guidance-only`、未触碰真实用户目录与本机环境。

### 明确未做（严禁声称已交付）
- **未迁入真实 Serena 管理核心**（缺原仓授权交付物与共享运行时）；
- **未执行真实运行时安装、Python 3.13 / 固定 Serena / 证书与 arm64 依赖下载或校验**；
- **未执行真实项目登记、服务启停/重启/注销、客户端重连或重连后真实产品符号查询**；
- **未执行真实白名单文件写入、真实宿主配置改写、凭据/登录项变更、旧管理方（Proxy RS）停写证明或接管/退役**（Task 21 及跨仓审批范围）；
- **未执行真实 GUI 窗口打开/目视交互、新机实装验证、开发者签名公证、正式发行或整套 `pnpm test`**。

---

## 四件套 4.5 自检清单

### 📊 证据摘要

- **实际命中铁律行（去重）**：`G1`、`G2`、`G6`、`S1`、`S2`、`S4`（另含 P.3 开局 `NA` 活体探测 3 条）
- **证据日志绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-dev-worker.jsonl`
- **总行数**：**97 行**

### ✅ 铁律合规性声明（逐行映射）

- **`NA`（P.3 开局活体探测）** → L1–L3（3 行）
- **`G1`（影响面评估）** → L4, L5, L6, L8, L9, L11, L12, L95, L96（9 行）
- **`G2`（节点邻域与结构解释）** → L7, L10, L97（3 行）
- **`G6`（提交后增量回图 `graphify update .`）** → L94（1 行）
- **`S1`（符号定位与语义诊断）** → L13–L24, L29, L72–L89（31 行）
- **`S2`（直接引用查询）** → L25–L28, L30, L90–L93（9 行）
- **`S4`（已有符号内容编辑）** → L31–L71（41 行）

### ⛔ 硬停标记

无（本次隔离演练范围内的全部门禁、先红后绿测试、真实 Go 测试、受影响回归、离线打包、构建与严格类型检查、差异检查及提交后语义/图谱复核均已通过；未获准的真实管理核心迁入与实机交付事项已如实标为 `DONE_WITH_CONCERNS` 并分列明示）。
