# 任务 22 · 个人记忆、项目记忆与 Obsidian 选择范围隔离交付报告

## 结论

**`DONE_WITH_CONCERNS`**：用户授权的第 9 段 Task 22 **三项隔离开发范围全部通过**，工作区干净且仅包含原简报点名的 4 个新文件；**真实个人数据、真实 Magpie 原生导入导出与合并、实机 Obsidian URI 唤起、真实同步与发行条件均未验证且未启用**，不得将隔离验收等同于实机条件通过。

## 依赖与边界

- **工作区与基点**：`/Users/ma/cache/AI/Baton/.worktrees/v1.0`（分支 `feature/v1.0`），基点 `cab250d74b1d513cb523be80af1e22530b1c9b1b`，未触碰主仓源码、旧 CLI、用户搁置点、排除块或任何既有文件。
- **环境与离线约束**：子进程实测 `/usr/local/bin/node` `v26.5.0` `arm64`、`pnpm` `10.23.0`，全程禁用网络（`COREPACK_ENABLE_NETWORK=0 npm_config_offline=true GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off`），零依赖改动，零既有规则或配置改动。
- **两处原锚点核实（只读、未改动、未调用为私人记忆来源）**：
  - `src/consensus/store.ts#ConsensusStore.query`：经 graphify 与 Serena 核实仅被 `src/core/socket-server.ts:58` 作为共识条目查询调用；`memoryExport` 显式拒绝携带 `query` 的对象，绝不把共识查询当作私人记忆导出。
  - `src/core/paths.ts#resolvePaths`：经 graphify 与 Serena 核实仅被 `src/cli.ts:27` 用于旧 CLI 默认状态/配置目录；`collectSelection` 显式拦截 `.local/state/baton`、`.config/baton` 及 `.claude`/`.codex`/`.cursor`/`.kiro`/`.pi`/`.gemini`/`.agents`/`.serena`/`.superpowers` 等 CLI 私有历史路径，绝不取默认目录或扫描用户目录。
- **Task 13 与 Task 15 边界分离**：
  - Task 13（`src/workbench/resources/magpie.ts#readInventory`）仅负责公共资源状态投影，`memoryExport` 显式拒绝含 `discover` 的公共资源源。
  - Task 15（`src/workbench/config/discover.ts#declaration`）的严格版本化便携声明仅用于 `portable-config` 校验，拒绝夹带 `project.rootBindingId`、本机路径、`localOnly: true` 资源、Serena、账号、端口、信任或任意未声明字段。
- **严格隔离 vs 真实待验拆分**：
  - **隔离已验**：专属临时目录、合成 Markdown/Vault/PNG/PDF、512 MiB 稀疏大附件、受控合成 Magpie 记忆能力替身、纯官方 URI 构造、离线构建、严格类型检查与关联隔离回归。测试临时目录全部于 `afterEach` 移入废纸篓。
  - **真实待验（未触碰、未启用）**：未读取任何真实用户笔记、个人/项目记忆、宿主配置、凭据、日志或 CLI 私有历史；未执行真实 Magpie 原生记忆导出/导入与合并；未在实机唤起 Obsidian 或验证实机 URI 处理；未执行任何真实同步、加密存储、远端仓库写入或发行验证；未提前实施 Task 23/24 或触碰 Task 4/17/25+。

## 提交

- **区间**：`cab250d..8b41e0e`（`cab250d74b1d513cb523be80af1e22530b1c9b1b..8b41e0e7a390487295929e4698c951077005e03d`）
- **提交信息**：`feat: 选择个人记忆、项目记忆和 Obsidian 内容`
- **文件范围（4 个新文件，+3653 / -0）**：
  - `src/workbench/knowledge/obsidian.ts`（`Binding`、`noteLink`、同步重叠与路径安全原语）
  - `src/workbench/knowledge/magpie.ts`（`memoryExport`、合成能力契约与载荷校验、`reconcileLogicalGroup`）
  - `src/workbench/knowledge/sources.ts`（`PortableSet`、`Manifest`、`Scope`、`collectSelection`）
  - `tests/workbench/knowledge.test.ts`（`scopedVault` 及 28 项正例、拒绝、冲突与对抗边界用例）
- **工作区状态**：干净（`git status --short` 为空，`git diff --check cab250d..HEAD` 零问题）。

## 测试运行摘要与可复验日志

全部测试经 `test-run.py` 运行（不带 `--baseline` 豁免，未提前跑整套 `pnpm test`）：

| 阶段 | 标签 | 命令 | 结果与计数 | 树状态 | 日志路径 |
|---|---|---|---|---|---|
| RED | `task22-red` | `pnpm exec vitest run tests/workbench/knowledge.test.ts` | `FAIL` 22/22 业务断言失败（errors=0, skipped=0, 0.9s） | dirty | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T231729Z-task22-red.log` |
| 初次实现 | `task22-iter` | `pnpm exec vitest run tests/workbench/knowledge.test.ts` | `FAIL` 21 过 / 1 败（锁整个 `.obsidian` 触发保守双同步阻断，0.8s） | dirty | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T232146Z-task22-iter.log` |
| 加固 RED | `task22-hardening-red` | `pnpm exec vitest run tests/workbench/knowledge.test.ts` | `FAIL` 24 过 / 4 败（新增硬链接别名、子目录同步标记、父目录别名、来源多余键与相对 `existingSyncRoots` 精准红灯，0.9s） | dirty | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T232244Z-task22-hardening-red.log` |
| 加固 GREEN | `task22-green` | `pnpm exec vitest run tests/workbench/knowledge.test.ts` | `PASS` 28/28（failures=0, errors=0, skipped=0, 0.8s） | dirty | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T232630Z-task22-green.log` |
| 关联回归 | `task22-regression` | `pnpm exec vitest run tests/workbench/{magpie,config,contracts,project}.test.ts tests/consensus/store.test.ts tests/core/paths.test.ts` | `PASS` 100/100（failures=0, errors=0, skipped=0, 0.9s） | dirty | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T232631Z-task22-regression.log` |
| 干净树聚焦复测 | `task22-clean-green` | `pnpm exec vitest run tests/workbench/knowledge.test.ts` | `PASS` 28/28（failures=0, errors=0, skipped=0, 0.8s） | **clean** | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T232648Z-task22-clean-green.log` |
| 干净树关联复测 | `task22-clean-regression` | `pnpm exec vitest run tests/workbench/{magpie,config,contracts,project}.test.ts tests/consensus/store.test.ts tests/core/paths.test.ts` | `PASS` 100/100（failures=0, errors=0, skipped=0, 0.9s） | **clean** | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T232649Z-task22-clean-regression.log` |

- **离线构建与严格类型**：干净树上 `pnpm build`（`tsc -p tsconfig.json`）退出 0；含新增测试文件的严格检查 `pnpm exec tsc --noEmit --strict --target ES2023 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop --types node tests/workbench/knowledge.test.ts` 退出 0（0 错误）。
- **提交后语义与诊断复核**：`graphify update .` 重建增量图并经 `explain` / `affected --depth 2` 验证依赖边；Serena 核实 4 个文件的符号概览、核心签名（`collectSelection`、`noteLink`、`memoryExport`）、跨模块引用（`reconcileLogicalGroup`、`detectExistingSyncOverlapSync`、`exportMagpieCandidates`；三个公开入口暂为下游 Task 23/25/26 预留，在 `src/` 内无生产调用方，由测试文件覆盖）及 `get_diagnostics_for_file(min_severity=2)` 全部为空 `{}`。

## RED → GREEN 对照

1. **首轮 RED（`task22-red`）**：先落三模块最小存根与 22 项业务断言测试，22/22 全部以真实业务断言失败（如 `expected 'blocked' to be 'ready'`、`expected 'not-implemented' to be 'magpie-payload-forbidden-fields'` 等），0 编译错、0 导入错、0 空值解引用异常。
2. **首轮实现与自审暴露真隐患（`task22-iter` → `task22-hardening-red`）**：
   - `task22-iter` 21/22 通过，发现将整个 `.obsidian` 锁 `0o000` 会触发 `detectExistingSyncOverlapSync` 对 `.obsidian/sync.json` 的保守阻断（证明不可用目录权限掩盖双同步标记）；测试调整为锁 `.obsidian/plugins` 与 `.obsidian/workspace.json` 以精确验证既能核对 `sync.json` 不存在、又物理零读取插件与机器配置。
   - 自审发现 4 类真实安全缺口并先写增量对抗测试，在 `task22-hardening-red` 观察到 4 项精准业务红灯：硬链接逃逸（`nlink !== 1`）、选中子目录内潜藏 `.stfolder`/`*.icloud` 同步标记、便携配置文件父目录软链别名、以及来源对象多余字段与相对路径 `existingSyncRoots`。
3. **加固 GREEN + 干净树复测（`task22-green` / `task22-clean-green`）**：用 Serena S4 符号编辑补齐上述 4 项防护并抽取公共 `reconcileLogicalGroup` 消除双端冲突算法重复，28/28 全绿，关联回归 100/100 全绿，干净树复测与离线构建全部通过。

## 逐项 Expected 对照

| # | Expected 要求 | 实现与验证核实 | 状态 |
|---|---|---|---|
| 1 | 先核验 Magpie 无密钥、无用量、无登录态合成能力契约及合并语义，不可拆分/夹带字段/未证实真实后端一律阻断，不读后再猜脱敏，不把共识查询或公共资源清单当来源 | `magpie.ts#exportMagpieCandidates` 先行严格校验 6 项能力字段与允许合并语义（`scoped-non-destructive` / `preserve-local-mark-conflict`），不通过时在调用 `exportMemories` 前即阻断（`exportMemories` spy 0 次调用）；拒绝带 `discover` / `query` 的伪适配器；导出载荷及 JSON 嵌套敏感键/绝对路径整体阻断 | 隔离通过（真实待验） |
| 2 | 按原签名实现 `collectSelection(scope: Scope): Promise<PortableSet>`、`noteLink(binding: Binding, relative: string): URL`、`memoryExport(scope: Scope): Promise<PortableSet>` 及 `PortableSet`/`Manifest` 契约 | 三个导出函数签名与类型均经严格 `tsc` 及 Serena `find_symbol(include_info=true)` 精确核实；输出冻结且不含本机路径、绑定标识、账号、凭据、端口、信任、历史或缓存 | 通过 |
| 3 | `scopedVault` 整库与选中子目录只计一次，不混淆不同逻辑来源，选择范围与真实读取范围一致（零扫描未选区域） | `reconcileLogicalGroup` 按 `(source, logicalId, relativePath, digest)` 去重并记录 `deduplicated` 与 `manifest.deduplicatedCount`；不同逻辑来源保留各自条目；以 OS `chmod 0o000` 锁死未选子目录与禁区目录实证零越界读取 | 通过 |
| 4 | 拒绝绝对路径、目录穿越、软链越界、硬链接与目录别名、私密目录、插件、缓存、CLI 私有历史、未选来源与双同步重叠 | 全链路覆盖 `absolute-path`、`path-traversal`、`symlink-escape`、`directory-alias`（含根软链、中间祖先软链、硬链接 `nlink !== 1`、便携配置父目录软链）、`forbidden-directory`、`cli-private-history`、`unselected-source`、`duplicate-sync-conflict`（含显式声明、`existingSyncRoots` 重叠、根及子目录 `.obsidian/sync.json`/`.stfolder`/`*.icloud` 标记） | 通过 |
| 5 | 同路径内容变化、大小写冲突、Unicode NFC/NFD 冲突、新机换根与特殊字符路径均有可核实结果，绝不静默覆盖 | 冲突条目全部剔出 `entries`、记入 `conflicts`（`content-mismatch` / `case-collision` / `unicode-collision`）并将 `status` 置为 `blocked`；新机换根双机测试验证 `Manifest` 深度相等且零本机路径泄露 | 通过 |
| 6 | 附件校验类型与大小，保留精确字节，超限明确列出且不读入无限数据 | 白名单扩展名校验，可执行脚本归 `excluded(unsupported-attachment-type)` 且不打开；`O_NOFOLLOW` + `fstat` 预检 + 有界分块读取，经 PNG 二进制字节往返与 512 MiB 稀疏 PDF 零读入实证，超限明确列入 `oversizedAttachments` 与 `manifest.oversizedAttachments` | 通过 |
| 7 | `noteLink` 仅在用户动作构造安全官方 `obsidian://open` URI，正确编码特殊字符，核验双同步冲突，绝不唤起应用 | 强制 `trigger` 为用户动作、百分号编码空格（`%20`）及中文/`#`/`&`/`+`/`%`/括号，绝不含 `rootPath`，拒绝双同步、绝对路径、穿越、插件与脚本路径，纯 URI 构造零外部进程调用 | 隔离通过（实机待验） |

## Ruling

- `Task 22: Ruling:` 将 `PortableSet` 划分为「显式越界/非法输入抛 `KnowledgeSelectionError`（如绝对路径、穿越、软链越界、硬链接与目录别名、显式禁区/CLI 私有历史、未选来源、双同步重叠、非法便携配置）」与「整库自然排除/附件超限/内容或大小写或 Unicode 冲突/单来源阻断记入冻结 `PortableSet`/`Manifest`（任一冲突或来源阻断时整体 `status='blocked'` 且违规条目不进入 `entries`）」两层语义，并在 `src/workbench/knowledge/magpie.ts` 抽出 `reconcileLogicalGroup` 供 `memoryExport` 与 `collectSelection` 共享 — 依据原简报与第 9 段限定简报第 1–2 条及规格 §3 G，整库天然包含 `.obsidian/`、大附件或混合多来源时需在不读取禁区和无限数据的前提下产出可核实清单，同时确保冲突、不可拆分来源与安全越界绝不静默污染 `entries` 或流入下游 Task 23 — 错判代价：若上游调用方忽略 `PortableSet.status === 'blocked'` 而仅读取混合来源中残留的 `entries`，可能误将部分阻断结果当作全量可发布快照，因此下游 Task 23（`sealSnapshot`）必须硬校验 `set.status === 'ready'`、`conflicts.length === 0` 与 `blockedSources.length === 0`；此外本任务仅验证隔离合成输入与受控替身，真实个人数据、真实 Magpie 导入导出与合并、实机 Obsidian URI 唤起、真实同步和发行均未验证，上线前须另行授权实测。

## 📊 证据摘要

- **实际命中行（去重）**：`G1`、`G2`、`G6`、`S1`、`S2`、`S4`（另含 `NA` 门禁探测、诊断与局部导入整理；`S5` 依契约留由主会话在 Task 验收阶段执行）
- **证据 JSONL 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task22-dev-worker.jsonl`
- **总行数**：`111` 行（本宿主 `evidence-hook.py probe` 返回 `manual reason=unknown_host`，全部工具调用经 `evidence-append.py tool` 逐次手写落盘）
- **P.3 独立核验**：`graphify query --help` 退出 0；Serena `initial_instructions` 明确返回 `The project with name 'v1.0' at /Users/ma/cache/AI/Baton/.worktrees/v1.0 is activated. Active language servers: typescript, markdown, go.`，与 canonical 工作区一致，且 `find_symbol(relative_path="src/workbench/contracts.ts", name_path_pattern="/parseFrame", include_info=true, max_matches=1)` 正常返回 `function parseFrame(raw: unknown): StatusFrame`（L41–48），无替代 LSP。

## ✅ 铁律合规性声明

以下行号对应 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task22-dev-worker.jsonl`（1–111）：

- `G1` → 10–13、92–94
- `G2` → 5–9、14–16、88–91
- `G6` → 4、87
- `S1` → 17–25、27、29–43、45–51、61–65、73–75、79–80、85–86、95–101
- `S2` → 26、28、44、102–105、110–111
- `S4` → 52–60、66–72、77–78、81、83
- `NA` → 1–3（P.3 活体探测）、76、82、84（局部 import/窄化 `replace_content`）、106–109（4 文件 `get_diagnostics_for_file` 均返回 `{}`）
- `S5` → 留由主会话在 Task 22 收尾阶段对 `cab250d..8b41e0e` 执行（非 dev-worker 职责）

## ⛔ 硬停标记

本次第 9 段 Task 22 隔离范围无未解决硬停；真实个人数据、真实 Magpie 原生导入导出与合并语义、实机 Obsidian URI 唤起、真实同步及发行能力均未获准且未验证，默认保持阻断。
