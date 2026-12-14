# 任务 22（D3 返工）· 个人记忆、项目记忆与 Obsidian 选择范围隔离交付报告

## 结论

**`DONE_WITH_CONCERNS`**：仅针对第 9 段 **Task 22** 的本次 D3 返工已完成，D2 独立诊断报告的全部 **10 组失败场景**及同类安全分支均已通过正式 Vitest 先红后绿、离线构建、含测试严格类型检查、6 组关联回归及干净树复测，且不触碰 Task 23/24 或称三任务都通过。**真实个人数据、真实 Magpie 原生导入导出与合并、实机 Obsidian URI 唤起、真实同步及发行能力均未验证且未启用**，不得将本次隔离验收当作实机或发行条件通过。

## 提交与文件范围

- **工作区与分支**：`/Users/ma/cache/AI/Baton/.worktrees/v1.0`（`feature/v1.0`），工作区干净（`git status --short` 为空，`git diff --check cab250d..HEAD` 退出 0）。
- **返工增量提交**：`8b41e0e..68e5500`（`8b41e0e7a390487295929e4698c951077005e03d..68e5500b1698a691ea1eee0d557c8cab82537524`），未重写既有提交 `8b41e0e`。
- **任务完整提交范围**：`cab250d..68e5500`（`cab250d74b1d513cb523be80af1e22530b1c9b1b..68e5500b1698a691ea1eee0d557c8cab82537524`）。
- **改动文件（严格限定原简报点名的 4 个文件，未改动共享 `storage.ts`、依赖、规则或配置）**：
  - `src/workbench/knowledge/obsidian.ts`（+173/-?）
  - `src/workbench/knowledge/magpie.ts`（+459/-?）
  - `src/workbench/knowledge/sources.ts`（+303/-?）
  - `tests/workbench/knowledge.test.ts`（+514/-?，累计 37 项用例，全部使用自有临时夹具，原虚构路径 `/synthetic/...` 与 `/etc/passwd` 已替换为自有临时路径）
  - 增量总计：4 files changed, 1275 insertions(+), 174 deletions(-)；完整任务总计：4 files changed, 4754 insertions(+)。

## 10 组 D2 失败场景逐项正式红绿与兼容正例对照

定位来源：只读查看 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T233232Z-task22-seg9-isolation.log`（第 35–54 行，未执行其命令）；全部红绿均由正式 Vitest 通过 `test-run.py` 独立复现与验证。

| # | D2 失败场景 | 根因 | 修复与同类分支覆盖 | 正式 RED（`task22-rework-red`） | 正式 GREEN（`task22-rework-clean-green`） | 保留的兼容正例 |
|---|---|---|---|---|---|---|
| 1 | 显式指定私密父目录下的普通叶目录（`临时根/.private/notes`） | `validateRootDirectory` 只查末段叶名，未查祖先链 | 在 `obsidian.ts` 统一 `findForbiddenAncestorKind`，放行合法系统临时前缀 `/tmp`、`/private/tmp`，读前拦截任意位置私密/插件/缓存/版本库/CLI 祖先；全来源（obsidian、personal-memory、project-memory、portable-config）与 `noteLink` 一致 | `D2-1/2` 断言拒绝失败（红） | 全部返回 `forbidden-directory` / `forbidden-path`，叶目录锁 `0o000` 实证读前拦截（绿） | 合法临时目录 `/private/var/folders/...` 与正常 Unicode 目录均通过 |
| 2 | 显式指定插件父目录下的普通叶目录（`临时根/.obsidian/plugins/demo`） | 同上 | 同上（`.obsidian`、`plugins` 任意祖先段读前拒绝，并在 `realpath` 后二次复核） | 同 `D2-1/2` 红灯 | 同上（绿） | 正常 Vault 整库跳过 `.obsidian` 且保留正常笔记 |
| 3 | `sub/` 存在 `.stfolder` 时仅选单文件 `sub/a.md` 仍通过 | `collectScopedFilesystem` 逐段只查软链未查中间目录同步标记 | 在 `collectScopedFilesystem` 和 `obsidian.ts#detectRelativeChainSyncOverlapSync` 逐段确认非软链目录后以 `hasDirectorySyncMarkerSync` 固定 `lstat` 查同步标记，并对单文件检查 `.filename.icloud`，绝不穿越软链或 `readdir` 未选兄弟 | `D2-3` 单文件选择未拒绝（红） | obsidian、project-memory 与 `noteLink` 均抛 `duplicate-sync-conflict`；未选兄弟锁 `0o000` 零触碰；中间软链先按 `symlink-escape` 拒绝（绿） | 正常单文件/子目录无同步标记时精准收录 |
| 4 | 整库遍历接受含反斜线的实际文件名 `a\b.md` | `walkDirectoryTree` 仅校验显式 `subpaths`，未对枚举条目校验不可移植路径名 | 新增 `assertPortableEntryName`，在 `walkDirectoryTree` 与 `collectRegularFile` 读文件前统一拦截 `\`、控制字符、`.`/`..` 与盘符前缀（抛 `path-traversal`），覆盖整库/子目录与全来源 | `D2-4` 整库未拒绝 `a\b.md`（红） | obsidian 与 personal-memory 均抛 `path-traversal`（绿） | 中文、空格、`#`、`&`、`+`、`%`、括号及 NFC/NFD 合法路径全部保留 |
| 5 | 附件类型与实际字节不一致（文本写入 `test.png` 入包） | `collectRegularFile` 仅查扩展名未核验内容依据；同类排查发现 `collectPortableConfigItem` 调 `readPrivateFile` 无大小上限 | 零外部依赖新增 `matchesDeclaredMediaType`（PNG/JPEG/GIF/WebP/PDF/MP3/M4A/WAV 魔数 + Markdown/TXT/CSV 严格 UTF-8 无 NUL 校验），不匹配归 `excluded('attachment-type-mismatch')`；内置 `readBoundedPrivateConfigFile`（0600/nlink=1/O_NOFOLLOW + 256 KiB 有界预检），不改共享 `storage.ts` | `D2-5` 伪装 PNG/PDF/MD 被收入且超限配置无拦截（红） | `fake.png`/`fake.pdf`/`binary.md` 均拒收并列 `attachment-type-mismatch`，512 MiB 稀疏 `0600` 配置预检拒收（绿） | 真实 PNG/PDF/MD 字节精确往返与 512 MiB 稀疏大附件 `oversizedAttachments` 均保持通过 |
| 6 | `noteLink` 省略 `trigger` 时仍返回 URI | `obsidian.ts:319` 仅在 `trigger !== undefined` 时检查 | 改为强制 `data.trigger !== 'user-action'` 即抛 `ObsidianLinkError('user-action-required')`；所有其余拒绝用例均补齐 `trigger: 'user-action'` 防止更早拒绝假绿，绝不唤起应用 | `noteLink` 缺失 `trigger` 未抛错（红） | 缺失、`background`、`auto` 均抛 `user-action-required`；双同步/绝对/穿越/禁区各自按原原因码精准拒绝（绿） | 显式 `trigger: 'user-action'` 特殊字符百分号编码 URI 正例通过 |
| 7 | Magpie 合成 JSON 嵌套 `accessToken`/`refreshToken` 布尔占位仍入包 | `FORBIDDEN_FIELD_KEYS` 有限黑名单无法覆盖未知/变体敏感字段 | 废弃黑名单，改用纯白名单 `ALLOWED_SAFE_MEMORY_JSON_KEYS` + 绝对路径与凭据前缀值检验，未知/混合敏感字段双入口整体阻断 `magpie-payload-forbidden-fields`，不猜测脱敏 | `D2-7` 双入口放行 `accessToken`/`refreshToken`（红） | `memoryExport` 与 `collectSelection` 双入口均整体阻断，混合合法键也整份拒收（绿） | `{ lang: 'zh-CN', preferences: { style: '简洁', tone: 'direct' }, tags: ['isolated'] }` 白名单偏好正例通过 |
| 8 | `requestedScopes=['facts']` 却接收 `notes/a.md` | 未核验能力契约是否支持子范围，未校验返回条目归属，原样转发未验证选区 | 能力契约新增可选 `supportedScopes`；传 `requestedScopes` 时若能力未证明支持或未覆盖，则在 `exportMemories` 前直接阻断 `magpie-scope-unsupported`；支持时逐条核对返回路径前缀归属，越界整体阻断 `magpie-payload-scope-violation` | `D2-8` 未阻断且调用了导出（红） | 未证支持时导出 0 次调用并报 `magpie-scope-unsupported`；声明支持但越界返回报 `magpie-payload-scope-violation`（绿） | 无 `requestedScopes` 既有正例兼容通过；能力声明 `supportedScopes: ['facts']` 且返回 `facts/team.json` 正例通过 |
| 9 | `describeCapabilities` 异步期间换掉 `selection.adapter`（或方法/选区）后调用未核验新对象 | 异步 `await` 后重新读取可变引用 `selection.adapter` / `selection.requestedScopes` | 异步前固定 `selection`、`logicalId`、`rawAdapter`、`describeFn`、`exportFn`、`verifyMergeFn` 与冻结 `requestedScopes` 快照；每次 `await` 后核验 `isSnapshotIntact()`（含顶层 `scope.magpie` 同一性），漂移即阻断 `magpie-adapter-mutated`，新旧未核验导出均 0 次调用 | `D2-9` 替换适配器与方法/扩大选区未阻断（红） | 双入口均阻断 `magpie-adapter-mutated`，未核验导出调用严格为 0（绿） | 稳定不变的受控替身正常通过 |
| 10 | 缺失 `logicalId` 时因正则隐式转换仍调用导出 | `LOGICAL_ID_PATTERN.test(undefined)` 将 `undefined` 隐式转成 `"undefined"` 匹配通过 | 抽出严格类型守卫 `isValidLogicalId(value): value is string` 全仓复用；`exportMagpieCandidates` 在调用 `describeCapabilities`/`exportMemories` 前先验字符串身份；`memoryExport` 补齐与 `collectSelection` 一致的顶层/magpie 键白名单校验 | `D2-10` 缺 `logicalId` 时 `describeCapabilities` 被调用 2 次（红） | 双入口均在调用前阻断 `magpie-payload-invalid`，`describeCapabilities` 与 `exportMemories` 均 0 次调用；多余键抛 `invalid-scope`（绿） | 合法字符串 `logicalId` 正例全部通过 |
| 附 | Magpie 合成合并语义行为证据 | 此前仅断言 `importMergeSemantics` 声明文字 | 新增可选受控行为探针 `verifyMergeSemantics`（验证 `unchanged` / `localOnly` / `bothModified` / `remoteDeleted` 四类非破坏合并行为），在 `exportMemories` 前执行并锁定句柄；行为破坏本地数据时阻断 `magpie-merge-semantics-unverified`，并在 `SourceSummary.mergeContractVerified` 如实区分声明与行为已证 | 合并探针用例红灯（`verifyMergeSemantics` 0 次调用） | 破坏性替身在导出前阻断（导出 0 次）；合规替身通过并标 `mergeContractVerified: true`（绿） | 不提供可选探针的既有受控替身仍兼容工作，诚实标 `mergeContractVerified: false` |

## 测试运行摘要、日志与计数

环境实测：`/usr/local/bin/node` `v26.5.0` `arm64`、`pnpm` `10.23.0`，全程离线禁用网络，全部通过 `test-run.py` 执行（未提前跑整套 `pnpm test`）：

| 阶段 | 标签 | 命令 | 结果与计数 | 树状态 | 日志路径 |
|---|---|---|---|---|---|
| 返工 RED | `task22-rework-red` | `pnpm exec vitest run tests/workbench/knowledge.test.ts` | `FAIL` tests=37, failures=10, passed=27, errors=0, skipped=0 (0.9s) | dirty | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T233734Z-task22-rework-red.log` |
| 返工 GREEN | `task22-rework-green` | `pnpm exec vitest run tests/workbench/knowledge.test.ts` | `PASS` tests=37, failures=0, errors=0, skipped=0 (0.8s) | dirty | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T234116Z-task22-rework-green.log` |
| 返工关联回归 | `task22-rework-regression` | `pnpm exec vitest run tests/workbench/{magpie,config,contracts,project}.test.ts tests/consensus/store.test.ts tests/core/paths.test.ts` | `PASS` tests=100, failures=0, errors=0, skipped=0 (0.9s) | dirty | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T234117Z-task22-rework-regression.log` |
| 干净树原始聚焦 | `task22-rework-clean-green` | `pnpm exec vitest run tests/workbench/knowledge.test.ts` | `PASS` tests=37, failures=0, errors=0, skipped=0 (0.8s) | **clean** | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T234207Z-task22-rework-clean-green.log` |
| 干净树关联回归 | `task22-rework-clean-regression` | `pnpm exec vitest run tests/workbench/{magpie,config,contracts,project}.test.ts tests/consensus/store.test.ts tests/core/paths.test.ts` | `PASS` tests=100, failures=0, errors=0, skipped=0 (0.9s) | **clean** | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T234208Z-task22-rework-clean-regression.log` |

- **离线构建与严格类型**：干净树上 `pnpm build` 退出 0；含测试文件的严格检查 `pnpm exec tsc --noEmit --strict --target ES2023 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop --types node tests/workbench/knowledge.test.ts` 退出 0（0 错误）。
- **提交后回图与语义诊断**：`graphify update .` 重建增量图（2299 nodes / 6004 edges），4 文件 `explain` 与 3 模块 `affected --depth 2` 依赖边吻合；Serena 核验 4 文件概览、3 公开函数签名、`findForbiddenAncestorKind`/`hasDirectorySyncMarkerSync`/`isValidLogicalId`/`exportMagpieCandidates` 跨模块引用及 `get_diagnostics_for_file(min_severity=2)` 全空 `{}`。

## 裁决与实际限制

- `Task 22: Ruling:` 本次 D3 返工在 `8b41e0e` 之上追加 `68e5500`，统一了四类边界：(1) 所有来源与 `noteLink` 共用 `findForbiddenAncestorKind`（放行合法 `/tmp`、`/private/tmp` 临时前缀并拦截任意位置禁区/CLI 祖先）、`hasDirectorySyncMarkerSync`（沿选中非软链目录链检测同步标记而不穿越软链或扫描未选兄弟）与 `assertPortableEntryName`（枚举条目同显式路径拒反斜杠与控制字符）；(2) 附件按零依赖魔数与严格 UTF-8 校验，不匹配归入 `excluded('attachment-type-mismatch')`，便携配置文件在 `sources.ts` 内做 256 KiB 有界私有读取（保留 `0600`/`nlink=1`/`O_NOFOLLOW`）且不改共享 `storage.ts`；(3) `noteLink` 强制显式 `trigger === 'user-action'`，省略即拒绝；(4) Magpie 双入口共享纯白名单合成 JSON 字段集 `ALLOWED_SAFE_MEMORY_JSON_KEYS`、`requestedScopes` 能力前置证明与返回归属核对、异步全快照锁定（覆盖 `scope.magpie`、`adapter`、方法句柄与选区数组）、前置字符串 `isValidLogicalId` 校验及可选合并行为探针 `verifyMergeSemantics` — 依据 D2 独立诊断 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T233232Z-task22-seg9-isolation.log` 的 10 组真实失败与第 9 段限定简报第 1–2 条、规格 §3 G — 错判代价与实际限制：白名单键集只放行已知安全的合成记忆/偏好字段，若未来真实 Magpie 记忆格式包含新合法无敏键需先审定再扩充白名单而不可回退黑名单；附件魔数校验基于标准文件头而非完整解析器，复杂畸形多态文件仍需下游隔离；所有验证均基于专属临时夹具与受控替身，真实个人数据、真实 Magpie 原生导出导入与合并、实机 Obsidian URI 唤起、真实同步与发行均未验证且默认保持阻断。

## 📊 证据摘要

- **实际命中行（去重）**：`G1`、`G2`、`G6`、`S1`、`S2`、`S4`（另含 `NA` 门禁探测、诊断与局部 `replace_content`；`S5` 留由主会话收尾执行）
- **证据 JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task22-dev-worker.jsonl`
- **总行数**：`182` 行（1–111 为初交原记录未改动，112–182 为本次返工逐次追加的 71 条新记录，manual 模式）
- **返工独立 P.3 核验**：`graphify query --help` 退出 0（行 112）；Serena `initial_instructions` 明确返回 `The project with name 'v1.0' at /Users/ma/cache/AI/Baton/.worktrees/v1.0 is activated. Active language servers: typescript, markdown, go.`（行 113）；探针 `src/workbench/contracts.ts#/parseFrame` 返回 `function parseFrame(raw: unknown): StatusFrame`（行 114）。

## ✅ 铁律合规性声明

对应 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task22-dev-worker.jsonl`（全量 1–182，括号内标注本次返工追加 112–182）：

- `G1` → 10–13、92–94、**115–117、165–167**
- `G2` → 5–9、14–16、88–91、**161–164**
- `G6` → 4、87、**160**
- `S1` → 17–25、27、29–43、45–51、61–65、73–75、79–80、85–86、95–101、**118–129、141、168–174**
- `S2` → 26、28、44、102–105、110–111、**175–178**
- `S4` → 52–60、66–72、77–78、81、83、**130–133、135–140、145–154**
- `NA` → 1–3、76、82、84、106–109、**112–114（返工 P.3 探针）、134、142–144、155–159（局部 `replace_content`）、179–182（4 文件诊断均返回 `{}`）**
- `S5` → 留由主会话在 Task 22 收尾阶段对 `cab250d..68e5500` 执行（非 dev-worker 职责）

## ⛔ 硬停标记

本次第 9 段 Task 22 D3 返工隔离范围无未解决硬停；真实个人数据、真实 Magpie 原生导入导出及合并语义、实机 Obsidian URI 唤起、真实同步和发行能力均未获准且未验证，默认保持阻断。
