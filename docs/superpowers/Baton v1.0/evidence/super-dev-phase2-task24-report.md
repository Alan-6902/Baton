# super-dev Phase 2 Task 24 开发报告：实现私有仓库接收与唯一发布授权

## 结论

- **状态**：`DONE_WITH_CONCERNS`（第 10 段限定的隔离开发、仅接收/预览及隔离替身 RF5 验证全部通过；但【待验证】的真实私库远端权限在获准环境中无法证明，按计划与简报明确判为**真实发布未通过并默认禁用**，不另建远端中介、不放宽要求、不写也不调用任何真实网络或 git 远程传输）
- **范围核对**：严格仅创建任务 24 指定的 4 个文件；未改动任务 23 的 5 个文件，未触碰任务 4、17、25 及以后，未修改 `src/core/state.ts`、`src/core/paths.ts`、`src/workbench/contracts.ts`、stash、排除块、计划或账本。

## 提交

- **分支**：`feature/v1.0`
- **提交区间**：`f87dbaa..706456a`
- **提交信息**：`feat: 实现私有仓库接收与唯一发布授权`
- **变更文件（仅 4 个）**：
  1. `src/workbench/sync/github.ts`（`GitHubStore`、`PrivateStore` 契约、`createSimulatedPrivateStore` 独立服务端隔离替身、`SyncRepositoryError`、有界一次性 `Approval` 令牌及快照零凭据递归校验）
  2. `src/workbench/sync/publisher.ts`（`REAL_PUBLISH_VERIFIED`、`DEFAULT_SYNC_MODE`、`fetchHead`、`getPublishReadiness`、`verifyOwnerFromRemote`、`authorizePublish`、`publish`）
  3. `src/workbench/sync/transfer.ts`（`previewEmptyRepoInit`、`previewTransfer`、`transferOwner`、`suspendPublishing`）
  4. `tests/workbench/publisher.test.ts`（RF5 `stalePublisher` 完整隔离验证套件）
- **工作区状态**：干净（`git status --short` 为空）。

## 测试运行摘要与日志路径

环境前提：进程内 `export PATH="/usr/local/bin:$PATH"`，Node `v26.5.0`（`/usr/local/bin/node`）、pnpm `10.23.0` 离线，零网络与零真实远端操作。

| 阶段 | 标签 | 命令 | 结果 | 日志路径 |
|---|---|---|---|---|
| 初次 RED | `task24-red` | `pnpm exec vitest run tests/workbench/publisher.test.ts` | `FAIL`（缺 `github.ts` 模块，`exit=1`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T052506Z-task24-red.log` |
| 首次实现迭代发现缺陷 | `task24-green`（初次） | `pnpm exec vitest run tests/workbench/publisher.test.ts` | `FAIL`（5 项中 3 项暴露审批令牌重用、空库重放校验顺序、冲突提交记录缺写 3 处缺陷，`exit=1`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T052722Z-task24-green.log` |
| 干净树最终 GREEN | `task24-green` | `pnpm exec vitest run tests/workbench/publisher.test.ts` | `PASS`（`tests=5 failures=0 errors=0 skipped=0 exit=0 dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T053103Z-task24-green.log` |
| 干净树关联聚焦回归 | `task24-regression` | `pnpm exec vitest run tests/workbench/snapshot.test.ts tests/workbench/knowledge.test.ts tests/workbench/config.test.ts tests/workbench/contracts.test.ts tests/core/state.test.ts tests/core/paths.test.ts` | `PASS`（`tests=117 failures=0 errors=0 skipped=0 exit=0 dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T053104Z-task24-regression.log` |
| 干净树离线构建 | — | `pnpm build`（`tsc -p tsconfig.json`） | 退出 `0`，零类型错误；Serena 4 文件 `get_diagnostics_for_file` 全空 `{}` | 同会话实证 |

## RED → GREEN 对照

1. **初次 RED**：仅先编写 `tests/workbench/publisher.test.ts`（无任何生产文件），`task24-red` 报缺少 `src/workbench/sync/github.js` 失败。
2. **初次实现暴露 3 处缺陷并修复加固**：
   - 将一次性 `Approval` 的单次随机令牌与稳定远端事实摘要分离（有界待消费表 128 + 有界已消费环 256），解决「旧授权撤销失败后重新预览再转移被误当成重放」同时保持零重放与状态漂移失效；
   - 调整 `initializeEmptyRepo` 先核验审批防重放再判已初始化，并强制校验初始化操作主体与 `GitHubStore.deviceId` 一致；
   - 修复模拟私库 `conflict-other` 故障分支未落盘远端冲突快照记录的问题；
   - 补充红队加固：递归扫描快照任意嵌套键及 `encryptedManifest`/`chunks` 键白名单阻断凭据偷渡；验证含 URL 凭据的 Magpie 重叠检测零回显；验证停发后重新授回原设备时代次单调递增且旧凭据/旧证明彻底失效。
3. **干净树终验**：提交 `706456a` 后在干净工作树（`dirty=false`）上 `task24-green` 5/5 PASS、`task24-regression` 117/117 PASS、`pnpm build` 退出 0、Serena 4 文件诊断全空。

## Expected 对照（区分隔离通过与真实待验）

### 隔离开发已验证（全部 PASS）

1. **默认仅接收与预览、真实发布固定禁用**：`GitHubStore` 默认 `mode = 'receive-only'`，不内置任何真实网络/git 传输，未注入受控隔离替身或注入 `storeKind: 'unverified-real-remote'` 时 `publish` 固定拒绝 `real-publish-unverified`；`getStatus()`、`previewReceive()` 与 `getPublishReadiness()` 均明确标出 `realPublishVerified: false`、`realPublishEnabled: false` 及 `remote-permission-unverified`。
2. **接收端所有写方法调用次数严格为 0、无设备心跳**：接收端禁止携带 `DeviceWriteCredential` 构造，尝试调用 `publish`、`initializeEmptyRepo`、`transferOwner`、`suspendPublishing`、`verifyOwnerFromRemote` 均在调用底层前固定拒绝 `receiver-write-forbidden`，独立替身 `writeCallCounts`（`initialize`/`revoke`/`grant`/`suspend`/`publish`/`total`）全部严格为 `0`，且接口不提供任何设备心跳或接收端上报写方法。
3. **公共库、Magpie 目标重叠与空库单独确认**：`visibility === 'public'` 全操作拒绝 `public-repo-forbidden`；对不同大小写、`.git` 后缀、SSH/HTTPS 及含 URL 凭据形式的 Magpie 同步目标归一比对，重叠立即拒绝 `magpie-target-overlap` 且错误零回显 URL 凭据；空库在通过 `previewEmptyRepoInit` 取得一次性 `Approval` 确认前拒绝初始化与发布，审批单次消费不可重放。
4. **未授权、共享 PAT、不可撤销凭据、不可枚举权限与伪造证明/许可**：共享凭据、不可撤销凭据、不可枚举权限、伪造 `OwnerProof`/`WritePermit`、重放已消费 `WritePermit`、绕过客户端直调独立替身均被拒绝。
5. **先撤旧再授新与旧授权撤销失败阻断**：`transferOwner` 在按仓库串行锁内严格按「枚举并校验可撤销 → 逐一 `revokeDeviceWrite` → 远端只读复核活跃写者归零 → `grantDeviceWrite` 递增不可回退 `ownerEpoch` → 远端复核唯一写入者」顺序执行；注入撤销失败后 `grant` 调用数为 `0`，绝不产生双发布者。
6. **离线旧端回归、条件版本变化与双端并发竞争（RF5）**：离线旧机携旧 `WritePermit`、旧 `OwnerProof`、旧 `ownerEpoch` 或旧凭据返回均被服务端独立拒绝；`expectedHeadOid` 过时返回 `head-mismatch`；双端并发转移竞争与同发布端并发双发仅允许唯一胜出者，历史提交无双写。
7. **响应不确定先读回不盲重试**：模拟断连丢失回包（已落盘 / 未落盘 / 已被他人推进）均不二次调用 `conditionalPublish`（写计数严格为 1），只读回 `fetchHead()` 区分已生效确认、`uncertain-write-not-applied` 与 `uncertain-write-conflict`。
8. **停发至无发布者与历史快照零设备写凭据**：`suspendPublishing` 撤清活跃写者并推进代次至 `suspended`、`ownerDeviceId = null`，此后任何发布被拒而接收端仍可零写拉取历史快照，重新授回原设备时旧代次与旧凭据仍失效；顶层与嵌套（如 `chunks[0]`）夹带写凭据的快照均被客户端与独立服务端双重拒绝（`credential-leak-in-snapshot`）且零回显，全量 `listHistory()` 零凭据残留。
9. **上游与锚点零回归**：完整消费 Task 23 `sealSnapshot`/`openSnapshot` 往返通过，未改动 Task 23 的 5 个文件与旧核心锚点 `src/core/state.ts#BatonState.startAssignment`、`src/core/paths.ts#resolvePaths`，关联回归 117/117 PASS。

### 真实环境待验（本轮未授权、未验证、默认禁用）

- **【待验证】真实私有 GitHub 仓库远端权限与条件提交**：未连接真实 GitHub API 或远端 git 仓库，尚未在获准真实测试私库中验证独立设备凭据可撤销、权限可枚举性、不可回退所有者标记与 `expectedHeadOid` 条件更新；因此**真实发布明确判为未通过并默认禁用**，不宣称已具备真实远端发布能力。
- **真实账号、真实设备身份与跨机实测**：未触碰真实账号、系统钥匙串或外部仓库，留待后续独立获准后实测。

## Ruling

- `Task 24: Ruling:` 依据计划【待验证】条与第 10 段账本第 332–333 行，因获准环境无法证明真实私有仓库的独立可撤销设备写权、权限可枚举性与条件更新能力，本任务明确将**真实发布判为未通过并默认禁用**（`REAL_PUBLISH_VERIFIED = false`、`DEFAULT_SYNC_MODE = 'receive-only'`，`GitHubStore` 不内置真实网络/git 传输，未注入受控隔离 `PrivateStore` 替身时固定返回 `real-publish-unverified`），仅交付接收、预览与独立服务端隔离替身验证的单发布端协议 — 若未来获准接入真实私库，必须在获准测试环境逐项实证凭据撤销、权限枚举与条件更新后，另行实现经审核的真实 `PrivateStore` 适配器并保持接收端零写不变量。
- `Task 24: Ruling:` 复用 `src/workbench/contracts.ts#Approval` 承载空库初始化、发布权转移与停发的显式一次性确认，并在 `src/workbench/sync/github.ts` 将单次随机 `Approval.fingerprint` 令牌与远端稳定事实摘要分离（有界待消费表 128 + 有界已消费环 256） — 依据 Task 20 已验证的一次性预览令牌经验，避免前一次因远端撤销失败而中止的转移阻塞重新预览后的合法重试，同时确保旧批准零重放且远端状态任一变化即刻失效 — 代价是单次预览令牌仅在当前受控服务进程内存有效，服务重启后须重新预览确认。
- `Task 24: Ruling:` 隔离模拟私库 `createSimulatedPrivateStore` 作为独立服务端边界自行维护私有性、权限可枚举性、设备凭据撤销表、不可回退 `ownerEpoch`、原子条件更新 `expectedHeadOid` 与历史快照零凭据检查，不依赖客户端开关或客户端校验 — 依据 RF5 要求「测试替身必须独立于客户端校验写入身份和有效代次」 — 隔离替身验证仅证明单发布端协议与故障处理正确，绝不替代真实远端权限实证。

## 四件套 4.5 自检清单

### 📊 证据摘要

- **实际命中行（去重）**：`S1`, `S2`, `G1`, `G2`（另含 `NA` 前置探针与提交前后零诊断）
- **JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task24-dev-worker.jsonl`
- **总行数**：`34`

### ✅ 铁律合规性声明

- `S1`（符号定位与总览） → 日志行 `10, 11, 12, 13, 14, 29, 30, 31`
- `S2`（直接引用查询，含锚点与新增符号） → 日志行 `15, 16, 32, 33, 34`
- `G1`（graphify 影响面查询 `affected`） → 日志行 `7, 8, 9, 22, 23, 24`
- `G2`（graphify 节点邻域查询 `explain`） → 日志行 `4, 5, 6, 21`
- `NA`（P.3 活体探针 + 提交前后 `get_diagnostics_for_file`） → 日志行 `1, 2, 3, 17, 18, 19, 20, 25, 26, 27, 28`

### ⛔ 硬停标记

- 无硬停（P.1/P.3/P.5、graphify 更新与查询、Serena 语义与零诊断、先红后绿、干净树验证与隔离边界全部满足）。
