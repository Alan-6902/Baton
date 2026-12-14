# super-dev Phase 2 Task 23 开发报告：生成可校验、可恢复的加密快照

## 结论

- **状态**：`DONE`（仅限第 10 段授权的隔离开发范围；真实 macOS 系统钥匙串、真实设备身份与远端发布均保持禁用与待验状态）
- **范围核对**：严格仅创建任务指定的 5 个文件，未触碰 Task 4、17、24、25 及以后，未修改 `desktop/main.go`、`desktop/bridge.go`、`desktop/runtime.lock.json`、`package.json`、`desktop/go.mod`、`src/core/events.ts`、`src/core/state.ts`、stash、排除块、计划或账本。

## 提交

- **分支**：`feature/v1.0`
- **提交区间**：`bb879e2..f87dbaa`
- **提交信息**：`feat: 生成可校验、可恢复的加密快照`
- **变更文件（仅 5 个）**：
  1. `src/workbench/sync/portable.ts`（`portableConfig`、`serializePortableConfig`、`parsePortableConfigBytes`、`PortableConfigError`）
  2. `src/workbench/sync/snapshot.ts`（`sealSnapshot`、`openSnapshot`、`createLocalKeyStore`、`createSnapshotStore`、`SnapshotError`）
  3. `desktop/secrets.go`（`KeyStore`、`KeyRef`、`MemorySecretBackend`、`NewIsolatedKeyStore`、`NewSystemKeyStore`、`RealKeychainVerified`、`AssertNotPortable`）
  4. `tests/workbench/snapshot.test.ts`（`sealedOnly` 套件及真实离线 Go 子进程执行 `TestLocalOnly`）
  5. `desktop/secrets_test.go`（`TestLocalOnly` 套件含 6 项子测试）
- **工作区状态**：干净（`git status --short` 为空）。

## 测试运行摘要与日志路径

环境前提：进程内 `export PATH="/usr/local/bin:$PATH"`，Node `v26.5.0`（`/usr/local/bin/node`）、pnpm `10.23.0` 离线，Go `go1.27.1 darwin/arm64` 禁用网络与工具链下载（`GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOSUMDB=off GOFLAGS=-mod=readonly MACOSX_DEPLOYMENT_TARGET=13.5 CGO_CFLAGS=-mmacosx-version-min=13.5 CGO_LDFLAGS=-mmacosx-version-min=13.5`）。

| 阶段 | 标签 | 命令 | 结果 | 日志路径 |
|---|---|---|---|---|
| 初次 RED（TS） | `task23-red` | `pnpm exec vitest run tests/workbench/snapshot.test.ts` | `FAIL`（缺 `portable.ts` 模块，`exit=1`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T045629Z-task23-red.log` |
| 初次 RED（Go） | `task23-go-red` | `env ... go -C desktop test ./...` | `FAIL`（缺 `KeyStore` 等符号，`[build failed]`，`exit=1`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T045630Z-task23-go-red.log` |
| 加固迭代 RED | `task23-iter` | `pnpm exec vitest run tests/workbench/snapshot.test.ts` | `FAIL`（6 项中 3 项精准复现红灯，见下节，`exit=1`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T050504Z-task23-iter.log` |
| 干净树 GREEN（TS + Go 子进程） | `task23-green` | `pnpm exec vitest run tests/workbench/snapshot.test.ts` | `PASS`（`tests=6 failures=0 errors=0 skipped=0 exit=0 dirty=false`，含真实离线 Go 子进程验证 `TestLocalOnly` 全部 6 子测试通过） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T050728Z-task23-green.log` |
| Go 全量包验证（经 `test-run.py` 留证） | `task23-go-green` | `env ... go -C desktop test -count=1 -v ./...` | 日志记录 Go 原生全部通过（`PASS` / `ok baton.local/desktop 1.362s`，覆盖 `TestDetached`、`TestWindowBoundary`、`TestActionScope`、`TestStalePreview`、`TestTakeoverBridgeConfirm`、`TestLocalOnly` 全部 34 子测试，零 FAIL/SKIP）；注：`test-run.py` 不解析 Go 汇总行，包装退出码为 `4`，按账本既有口径不将包装 `exit=4` 当作可计数通过，单独以干净树 Go 原生执行与 Vitest 子进程断言计证 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T050603Z-task23-go-green.log` |
| 干净树关联聚焦回归 | `task23-regression` | `pnpm exec vitest run tests/workbench/knowledge.test.ts tests/workbench/config.test.ts tests/workbench/contracts.test.ts tests/workbench/ipc.test.ts tests/core/events.test.ts tests/core/state.test.ts` | `PASS`（`tests=129 failures=0 errors=0 skipped=0 exit=0 dirty=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T050800Z-task23-regression.log` |
| 离线构建与 Go 额外校验 | — | `pnpm build`（`tsc -p tsconfig.json`）、`gofmt -l desktop/secrets.go desktop/secrets_test.go`、干净树 `env ... go -C desktop test -count=1 -v ./...`、`env ... go -C desktop test -count=1 -race -v -run TestLocalOnly ./...` | 全部退出 `0`；`gofmt -l` 输出空；Go `-race` 零数据竞争；干净树 Go 全量 6 组（34 子测试）`ok baton.local/desktop 2.057s` | 同会话输出实证 |

## RED → GREEN 对照

1. **初次 RED → GREEN**：
   - 先行仅创建 `tests/workbench/snapshot.test.ts` 与 `desktop/secrets_test.go`；`task23-red` 报缺少 `src/workbench/sync/portable.js`，`task23-go-red` 报缺少 `KeyStore`、`NewIsolatedKeyStore`、`NewSystemKeyStore` 等符号。
   - 实现 `desktop/secrets.go`、`src/workbench/sync/portable.ts`、`src/workbench/sync/snapshot.ts` 后修正两处测试夹具细节与未导出的 `PRIVATE_DIR_MODE` 引用，`task23-green` 转绿（6/6 PASS）且 Go `TestLocalOnly` 全部 6 子测试通过。
2. **红队自审安全加固 RED → GREEN（`task23-iter` → 最终 `task23-green`）**：
   - 先补充复现用例，经 `task23-iter` 实证 3 组安全缺口红灯：
     - `portableConfig`：`Object.defineProperty(..., { enumerable: false })` 不可枚举隐藏属性逃逸、`parallelRoles` 自环未拦截；
     - `snapshot.ts`：用户自建祖先软链目录逃逸、历史快照 `manifest.enc` 被替换为另一份同密钥快照时未比对历史摘要、分块目录夹带多余垃圾文件未拒绝；
     - `desktop/secrets.go`：结构体未导出字段嵌套 `KeyRef` 绕过 `AssertNotPortable`、形如 `sk-` / `ghp_` 密钥前缀的 `keyID` 未拦截。
   - 补齐 5 处加固代码后，在干净提交 `f87dbaa` 上 `task23-green` 6/6 PASS、`TestLocalOnly`（含 `-race`）6/6 PASS、关联回归 129/129 PASS、`pnpm build` 退出 0。

## Expected 对照（区分隔离通过与真实待验）

### 隔离开发已验证（全部 PASS）

1. **RF3 `sealedOnly` 可携带配置白名单与嵌套敏感数据拦截**：`portableConfig` 仅接受枚举允许字段（`schemaVersion`、`team`、`resources`、`preferences`），严格拒绝顶层/嵌套/不可枚举密钥与口令、绝对配置路径与路径穿越、旧 `EventLog`/`Ticket` 正文标记（`subject`/`mandate`/`reports`/`diagnostic` 等）、端口与回环地址、会话句柄、设备授权与发布许可、`localOnly: true` 资源、Serena 资源、重复 JSON 成员覆盖与原型污染键；所有错误消息只含固定枚举码，零回显 RF3 敏感标记。
2. **笔记内容与配置分离、二进制/Unicode 无损往返**：基于 Task 22 `collectSelection` 的合成个人记忆、项目记忆、Obsidian 笔记、含完整 `0x00..0xFF` 字节序列的跨多块二进制 PNG 附件与 `portable-config`，在 `SealedSnapshot` 中内容分块（`section: 'content'`）与配置分块（`section: 'config'`）严格分离；`openSnapshot` 还原后条目元数据与原始 `Uint8Array` 逐字节一致，且外层公开头与密文零明文泄露。
3. **成熟库认证加密、随机盐口令派生、独立随机数与版本/次序绑定**：使用 Node 内置 `node:crypto` 的 `aes-256-gcm`、每快照独立 16 字节随机盐 `scrypt`（含参数上下界校验防降级与 DoS）与 `hkdf-sha256` 域分离派生子密钥；清单与每个分块使用全局唯一 12 字节随机 nonce，AAD 绑定 `formatVersion`、`snapshotId`、`cipher`、`kdf`、`section`、`index`、`chunkCount`；错密钥、设备授权句柄误用、伪造/撤销句柄、篡改头/清单/分块密文/标签/nonce、缺块、重排（含伪改 index）、跨节互换、跨快照移植、重用 nonce 均被拒绝。
4. **解包资源上限保护**：解密分配内存前校验 `maxChunks`、`maxChunkBytes`、`maxManifestBytes`、`maxTotalPlaintextBytes`、`maxEntries` 与 KDF 计算参数上下限；非 `ready` 或携带脏配置的 `PortableSet` 在封存和解封两侧均拒绝。
5. **结构分离、篡改无落地、失败保留旧快照**：`createSnapshotStore` 在 `0700` 私有无软链目录（含自顶向下全祖先无软链核验）下将 `meta.json`（结构版本）、`manifest.enc`（加密清单）、`chunks/content-*.enc`、`chunks/config-*.enc`（认证分块）与上一份有效快照目录物理分离；提交前在内存先完成整份认证解密与 RF3 复核，错密钥/篡改/缺块/重排/超限均零文件落地并保留旧版；活跃快照磁盘分块被破坏时拒绝静默降级，并可通过 `loadPreviousSnapshot`（核验 `previousManifestDigest`）恢复上一份有效快照。
6. **Go `KeyStore` 隔离替身与零回显边界**：`TestLocalOnly` 真实离线执行（含 `-race` 零竞争），证实 `NewSystemKeyStore()` 默认返回 `ErrSystemKeychainUnverified`、`RealKeychainVerified() == false`；`KeyRef` 恒 `LocalOnly=true`、`Exportable=false`；`UseLocalSecret` 回调退出自动清零临时缓冲；`ExportForSync()`、`json.Marshal(KeyStore)`、`AssertNotPortable`（含未导出结构体字段）均返回 `ErrSecretNotPortable`；错误与诊断零回显敏感原文。
7. **旧锚点与既有模块零回归**：未修改 `src/core/events.ts#EventLog.append` 与 `src/core/state.ts#BatonState.createTicket`，关联回归 129/129 与 Go 全量 34 子测试均通过。

### 真实环境待验（本轮未授权、未验证）

- **真实 macOS 系统钥匙串（Keychain）**：未打开或读写本机 Keychain，真实 `Security.framework` / Keychain 存取、解锁提示与权限边界仍为未验证，默认禁用。
- **真实用户笔记、账号、设备身份与远端私库**：未读取任何个人数据或配置，未联网，未验证真实私库独占发布权限与跨机端到端同步（留待 Task 24/25/26/27 及后续实机授权）。

## Ruling

- `Task 23: Ruling:` 在未获真实 macOS 钥匙串授权的前提下，`desktop/secrets.go` 固定 `RealKeychainVerified() == false` 且 `NewSystemKeyStore()` 返回 `ErrSystemKeychainUnverified`，仅通过 `NewIsolatedKeyStore(SecretBackend)` 与内存替身 `MemorySecretBackend` 提供本地句柄隔离与清零能力；TS 侧以 `createLocalKeyStore()` 搭配进程内私有 `WeakMap<KeyRef, LocalSecretRecord>` 承载本机不透明句柄，既严格遵守 `sealSnapshot(set: PortableSet, key: KeyRef)` / `openSnapshot(blob: SealedSnapshot, key: KeyRef)` 双参签名，又阻止未注册伪造句柄与 `device-auth` 跨种类误用，且零秘密序列化进入快照或日志 — 依据第 10 段账本第 332–333 行与简报限制 — 若后续获准接入真实 macOS Keychain 或经 Bridge 传递句柄，须在独立授权任务中新增经实机验证的 Keychain 后端并保持 `Exportable=false` 与零回显不变量。
- `Task 23: Ruling:` 严格限定改动为计划所列 5 个文件，不修改 `desktop/main.go`、`desktop/bridge.go`、`desktop/runtime.lock.json` 或 `src/workbench/service.ts` — 依据简报「此跳只做 23 所列五文件」及账本四文件编译锁与窗口边界约定 — 桌面 UI/Bridge 对密钥句柄与同步的接线留待 Task 26 按明确协议统一装配。
- `Task 23: Ruling:` `SealedSnapshot` 采用「先分块加密（每块独立 12B nonce + HKDF 域分离分块密钥 + 版本/节/次序 AAD）→ 再加密清单（含完整 `Manifest`、条目区间与每块密文/明文 SHA-256 及 nonce/tag 承诺 + 公开头 AAD）」的无循环依赖认证结构，并在 `createSnapshotStore` 中将 `meta.json`、`manifest.enc`、`chunks/*.enc` 与上一份有效快照目录及 `previousManifestDigest` 物理分离，提交前先全量解封校验确保篡改零落地 — 依据计划第 294–298 行与规格 §3 G — 未引入无界压缩以避免解压炸弹，后续若需压缩须增加流式有界解压门禁。

## 四件套 4.5 自检清单

### 📊 证据摘要

- **实际命中行（去重）**：`S1`, `S2`, `G1`, `G2`（另含 `NA` 前置探针与提交后诊断）
- **JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task23-dev-worker.jsonl`
- **总行数**：`75`

### ✅ 铁律合规性声明

- `S1`（符号定位与总览，含 TypeScript 与 Go） → 日志行 `4, 5, 6, 7, 8, 9, 17, 18, 19, 20, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 61, 62, 63`
- `S2`（直接引用查询，含旧锚点与新增 TS/Go 符号） → 日志行 `21, 22, 23, 72, 73, 74, 75`
- `G1`（graphify 影响面查询 `affected`） → 日志行 `13, 14, 15, 16, 65, 66`
- `G2`（graphify 节点邻域查询 `explain`） → 日志行 `10, 11, 12, 64`
- `NA`（P.3 活体探针 + 提交前后 `get_diagnostics_for_file` 全零诊断） → 日志行 `1, 2, 3, 58, 59, 60, 67, 68, 69, 70, 71`

### ⛔ 硬停标记

- 无硬停（P.1/P.3/P.5 均通过，TS 与 Go 语义、graphify 图谱更新与查询、离线构建及测试全部符合铁律与隔离边界）。
