# super-dev Phase 2 Task 25 开发报告：从新设备恢复并保留本地差异

## 结论

- **状态**：`DONE_WITH_CONCERNS`（第 11 段限定的隔离模拟开发、三方恢复规划、绑定防猜测与身份核验、越界与准入配置防护、按来源重试、冲突保留、发布端切换预览及定时互斥/暂停全部通过；真实私有 GitHub 仓库、真实新机、真实设备身份、系统钥匙串与真实发布仍属**未授权、未验证且默认禁用**，不以隔离模拟冒充真实联调通过）
- **范围核对**：严格仅创建任务 25 指定的 4 个文件；未修改 Task 22–24 任何源码，未改动锚点 `src/core/paths.ts` 与 `src/consensus/store.ts`，未触碰 Task 4、17、26、27、搁置文件（含 `src/tui/workspace.ts`）、stash、排除块、宿主配置、计划或账本。

## 提交

- **分支**：`feature/v1.0`
- **提交区间**：`706456a..0898cc2`
- **提交信息**：`feat: 从新设备恢复并保留本地差异`
- **变更文件（仅 4 个）**：
  1. `src/workbench/sync/bindings.ts`（`bindDestination`、`parseDestinationId`、`assertSafeDestinationRoot`、`assertSafeRestoreRelativePath`、`verifyBindingIdentity`、`resolveDestinationBinding`、`createBindingStore`、`BindingError`）
  2. `src/workbench/sync/restore.ts`（`planRestore`、`createRestoreStore`、`scanLocalDestinationManifest`、`emptyManifest`、`RestoreError`、受保护按来源暂存、按来源独立基线与重试、冲突副本/远端删除标记幂等落盘、`previewSwitchToPublisher`）
  3. `src/workbench/sync/auto.ts`（`syncOnce`、`createAutoSyncController`、进程内规范目录互斥锁、无账号不启动、暂停/恢复控制与发布前预览阻断门禁）
  4. `tests/workbench/restore.test.ts`（`preserveLocal` 11 项完整隔离验证套件）
- **工作区状态**：干净（`git status --short` 为空）。

## 测试运行摘要与日志路径

环境前提：进程内 `export PATH="/usr/local/bin:$PATH"`、`export COREPACK_ENABLE_NETWORK=0`，Node `v26.5.0`（`/usr/local/bin/node`）、pnpm `10.23.0` 离线，仅使用测试专属临时目录、合成清单与 Task 24 `createSimulatedPrivateStore`，零网络与零真实远端写入。

| 阶段 | 标签 | 命令 | 结果 | 日志路径 |
|---|---|---|---|---|
| 初次 RED | `task25-red` | `pnpm exec vitest run tests/workbench/restore.test.ts` | `FAIL`（缺 `bindings.ts` 模块，`exit=1`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T055500Z-task25-red.log` |
| 迭代验证 | `task25-iter` | `pnpm exec vitest run tests/workbench/restore.test.ts` | `FAIL`（10 项中 9 项 PASS，1 项暴露 `SealedChunk` 字段路径与截断归类差异，`exit=1`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T060018Z-task25-iter.log` |
| 加固复测 | `task25-green`（提交前） | `pnpm exec vitest run tests/workbench/restore.test.ts` | `PASS`（`tests=11 failures=0 errors=0 skipped=0 exit=0 dirty=true`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T060408Z-task25-green.log` |
| 干净树最终 GREEN | `task25-green` | `pnpm exec vitest run tests/workbench/restore.test.ts` | `PASS`（`tests=11 failures=0 errors=0 skipped=0 exit=0 dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T060619Z-task25-green.log` |
| 干净树关联聚焦回归 | `task25-regression` | `pnpm exec vitest run tests/workbench/publisher.test.ts tests/workbench/snapshot.test.ts tests/workbench/knowledge.test.ts tests/workbench/config.test.ts tests/workbench/contracts.test.ts tests/core/paths.test.ts tests/consensus/store.test.ts` | `PASS`（`tests=121 failures=0 errors=0 skipped=0 exit=0 dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T060621Z-task25-regression.log` |
| 干净树离线构建 | — | `pnpm build`（`tsc -p tsconfig.json`） | 退出 `0`，零类型错误；提交前后 4 文件 Serena `get_diagnostics_for_file` 全空 `{}` | 同会话实证 |

## RED → GREEN 对照

1. **初次 RED**：仅先编写 `tests/workbench/restore.test.ts`（`preserveLocal` 套件，尚无任何生产文件），`task25-red` 明确因缺少 `src/workbench/sync/bindings.js` 失败（`exit=1`）。
2. **实现与迭代排错加固**：
   - 修复 `auto.ts` 在 `receiveSnapshot()` 抛出 `invalid-snapshot` / `credential-leak-in-snapshot` 时准确归类到 `stage: 'verify-decrypt'`（区分于网络中断的 `stage: 'fetch'`）；
   - 修复 `restore.ts` 同 `snapshotId` 幂等复核时与 Task 23 `SnapshotStore` 相同的 `sha256:` 前缀摘要口径，拦截同 ID 偷换不同密文内容，同时支持合法同快照二次同步；
   - 加固 `restore.ts` 覆盖「远端删除某来源最后一个文件」场景（结合既有基线生成空远端暂存并排除阻塞来源，确保本地最后文件不被静默删除并写出删除标记）；
   - 加固 `planRestore` 检测同来源跨平台大小写/Unicode NFC 碰撞，配合 `writeArtifactIdempotent` 在 macOS APFS 实测不覆写本地 `Notes.md`；
   - 修复 `bindings.ts` / `restore.ts` 严格 `TextDecoder('utf-8', { fatal: true })` 解码 `readPrivateFile` 的 `Buffer`，`pnpm build` 零错误通过。
3. **干净树终验**：本地提交 `0898cc2` 后在干净工作树（`dirty=false`）执行 `task25-green` 11/11 PASS、`task25-regression` 121/121 PASS、离线 `pnpm build` 退出 0，提交后 `graphify update` + `explain`/`affected` 与 Serena `get_symbols_overview`/`find_referencing_symbols`/`get_diagnostics_for_file` 全部通过。

## Expected 对照（分列模拟通过与真实待验）

### 隔离模拟已验证（全部 PASS）

1. **三方差异规划与不静默覆盖（`planRestore`）**：完整覆盖未改直接接收（`accept-remote`）、远端新增、本地新增（`keep-local`）、仅本地修改、双方同改（`conflict-both-modified`）、远端删除（无论本地是否改动均保留本地并生成 `conflict-remote-deleted` 删除标记）、本地删除（远端未改 `keep-local-deletion`，远端已改 `conflict-local-deleted-remote-modified`）以及大小写/Unicode 碰撞（`conflict-path-collision`），不存在任何静默删除本地文件的动作。
2. **整份密文认证与下载中断保护**：错密钥解密失败、单字节密文块篡改、表层缺块（`chunks: []`）、深度 AAD 缺块（`chunkCount: 0`）、同 `snapshotId` 偷换密文、以及 `readSnapshotByOid` 下载中断均拒绝应用；既有目标文件、上一份有效快照与每来源接收基线均完整保留；断网恢复后再次 `syncOnce` 正常落地。
3. **未绑定只暂存、不猜同名 Vault 与同一仓多检出、接收端零远端写入**：针对同远端仓库两个检出（`checkout-a`、`checkout-b`）及两个同名 Obsidian Vault（`WorkNotes`），`resolveDestinationBinding` 分别返回 `ambiguous-multiple-checkouts` 与 `same-name-vault-not-guessed`，`syncOnce` 仅写入受保护暂存区，四个候选目录零写入；显式 `bindDestination` 确认其一后仅恢复该目标、另一目录零触碰；全流程独立模拟私库 `harness.getWriteCallCounts().total === 0`。
4. **目标改名、改根或同路径替换阻断**：把已绑定目录移走改名并在原路径创建新目录（inode 改变）后，`verifyBindingIdentity` 与 `syncOnce` 立即判 `blocked-identity-changed` 并阻断自动恢复，冒牌目录零写入、暂存不丢；用户显式重新绑定到改名目录后恢复成功且原本地文件完好。
5. **阻断路径穿越、绝对路径、越界软链及新机准入配置写入**：`planRestore` 拒绝 `../escape`、`/tmp/pwn.md`、`.serena/project.yml`、`.mcp.json`；`bindDestination` 拒绝准入目录（`.serena` 等）、私密祖先（`.ssh`）、云同步重叠（`Mobile Documents`）、原型污染键（`__proto__`/`constructor`）、软链根及嵌套重叠绑定；目标目录内预先埋设的越界子目录软链和指向模拟准入配置的软链均被全量预检阻断（`symlink-escape`），外部目录与模拟准入文件字节零变化。
6. **部分失败按来源重试、不推进失败基线与冲突重试幂等**：向 `obsidian:src-b` 注入写盘故障时，`personal-memory:src-a` 正常应用并推进基线，`obsidian:src-b` 标记 `failed` 且**不推进该基线**；故障解除后 `retrySource('obsidian:src-b')` 仅重试该来源成功并保留原本地与远端冲突副本；对冲突来源再次重试完全幂等、不丢文件、不重复刷出垃圾副本。
7. **切换发布端先预览、不自动发布旧私有差异**：`previewSwitchToPublisher` 复用 Task 24 `previewTransfer` 并扫描已绑定来源与接收基线差异，明确列出本地新增/修改及未解决冲突且全部固定 `autoPublish: false`、`willAutoPublishLocalDiffs: false`、`realPublishVerified: false`；`syncOnce` 未经显式预览确认拒绝自动发布并保持零远端写入。
8. **定时操作互斥、可暂停且无账号时不启动**：无账号时 `syncOnce` 返回 `skipped: no-account` 且 `createAutoSyncController.start()` 不注册定时器；有账号时模拟定时回调 tick、手动 `triggerNow` 与直接 `syncOnce` 并发进入，严格由进程内规范目录互斥锁保证最大并发为 `1`，并发竞争返回 `mutexContended: true`；`pause()` 立即清除定时器且触发返回 `paused`，`resume()` 后正常恢复。
9. **上游与锚点零回归**：完整消费 Task 22 `Manifest`/`PortableSet`、Task 23 `sealSnapshot`/`openSnapshot`/`SnapshotStore`/`parsePortableConfigBytes`、Task 24 `GitHubStore`/`createSimulatedPrivateStore`/`previewTransfer`，未改旧核心锚点，关联聚焦回归 121/121 PASS。

### 真实环境待验（本轮未授权、未验证）

- **真实私有仓库与跨机联调**：未连接真实 GitHub 私库或真实网络，未做真实新机首次连接、真实设备身份切换、真实系统钥匙串与真实定时长跑验证；真实发布继续沿用 Task 24 `REAL_PUBLISH_VERIFIED = false` 默认禁用状态，须待后续独立获准并实测。
- **桌面界面接线**：知识/同步/设备三页桌面组装留待 Task 26，不在本任务范围。

## Ruling

- `Task 25: Ruling:` 遵循规格 §3 G「双方同改或远端删除时保留本机版本及远端版本或删除标记并提示」，`planRestore` 对远端删除（不论本地未改还是已改）一律不输出静默删除本地文件的动作，而是统一归为 `conflict-remote-deleted`（附 `localModified` 区分）并保留原本地文件、写出受控 `.baton-remote-deleted-<snap>.json` 标记；冲突条目在未解决前保留该条目旧基线且冲突副本/标记按内容摘要幂等复用，避免冲突重试丢失文件或反复堆叠重复副本 — 依据规格 §3 G 第 127 行与计划第 317–319 行 — 代价是用户若希望同步远端删除，需在显式冲突处理步骤确认删除而非由后台自动清空本地文件。
- `Task 25: Ruling:` `bindDestination(id, root, options?)` 在兼容计划双参签名的同时，强制自顶向下逐级 `lstat` 核查祖先软链（仅允许 macOS 根下 `/var`/`/tmp`/`/etc` 系统软链）、阻断新机准入与宿主配置目录（`.serena`、`serena-native`、`.mcp.json`、`.cursor`、`.claude`、`.codex`、`.kiro`、`.pi`、`.gemini`、`.agents`、`Library/LaunchAgents` 等）及现有云同步重叠，并采集目录 `canonicalRoot + dev + ino + 可选 gitMarkerDigest/identityMarker` 作为物理身份，任何改名、改根或同路径替换新目录均被 `verifyBindingIdentity` 阻断；`resolveDestinationBinding` 绝不按目录同名、Vault 同名或同远端多检出自动猜测绑定 — 依据计划第 317–319 行与 Pre-flight T22→T25 — 代价是目录跨盘迁移或重建后即使路径字符串一致也须用户重新确认绑定。
- `Task 25: Ruling:` `createRestoreStore` 复用 Task 23 `openSnapshot` 与 `createSnapshotStore` 保障整份密文认证与前版快照保留，并在落盘前做全量逐级 `lstat` 软链预检与原子重命名；`syncOnce` 与 `createAutoSyncController` 共用进程内规范目录互斥集合，无账号不启动定时、支持暂停/恢复，且 `previewSwitchToPublisher` 与 `syncOnce` 均强制 `willAutoPublishLocalDiffs = false` 与 `realPublishVerified = false` — 依据第 11 段账本第 358–359 行与 Pre-flight T23/T24→T25 — 进程内互斥仅覆盖同服务单实例（跨进程互斥沿用 Task 2 单实例服务边界），真实远端发布与真实新机验证留待另行获准后实测。

## 四件套 4.5 自检清单

### 📊 证据摘要

- **实际命中行（去重）**：`S1`, `S2`, `G1`, `G2`（另含 `NA` 前置探针与提交前后零诊断）
- **JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task25-dev-worker.jsonl`
- **总行数**：`83`

### ✅ 铁律合规性声明

- `S1`（符号定位与总览） → 日志行 `12–18, 21–63, 74–76`
- `S2`（直接引用查询，含锚点与新增核心符号） → 日志行 `19, 20, 77, 78, 79`
- `G1`（graphify 影响面查询 `affected --depth 2`） → 日志行 `7, 8, 9, 10, 11, 71, 72, 73`
- `G2`（graphify 节点邻域查询 `explain`） → 日志行 `4, 5, 6, 68, 69, 70`
- `NA`（P.3 活体探针 + 提交前后 4 文件 `get_diagnostics_for_file`） → 日志行 `1, 2, 3, 64, 65, 66, 67, 80, 81, 82, 83`

### ⛔ 硬停标记

- 无硬停（P.1/P.3/P.5 独立核验、graphify 更新与查询、Serena 语义与零诊断、严格先红后绿、干净树聚焦与回归测试、四文件范围与隔离边界全部满足）。
