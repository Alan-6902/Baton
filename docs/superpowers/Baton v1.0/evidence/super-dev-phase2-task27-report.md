# Task 27：验收本机测试包，独立核验新手发行条件

## 结论

**`DONE_WITH_CONCERNS`**（本机测试包只读核验结论：**「本地可运行、真机验收未完成」**，明确阻断分发，绝不自动发布）。

本任务严格限定在计划列出的 6 个文件内完成，本地离线构建与只读核验全部通过预期门禁；但按第 11 段边界，真实 Apple Developer ID 签名、Hardened Runtime、Apple 公证、票据装订（本段未运行 `xcrun stapler validate`）、Task 4（Super-X 授权资产）、Task 17（流程入口与审批接线）以及全部 7 项独立实机验收均尚未完成或未获授权，因此 `verifyRelease` 与 `pnpm workbench:release-check` 对当前本机测试包均失败即阻断（`distributable: false`、`autoPublished: false`，CLI 退出码 `2`）。

---

## 提交与文件范围

- **分支**：`feature/v1.0`
- **提交区间**：`ab42eea..4f5d070`
- **提交主题**：`feat: 验收本机测试包并核验发行条件`
- **改动文件（严格 6 文件，与计划完全一致，0 越界）**：
  - 新建：`scripts/workbench/release-check.mjs`（`verifyRelease`、`createDefaultLocalEvidence`、`RELEASE_STATUS`、`REQUIRED_REAL_DEVICE_CHECKS` 及 CLI 入口）
  - 新建：`docs/workbench/acceptance.md`（`# 验收矩阵`，7 项实机场景全部如实标为「待验」，零敏感信息）
  - 新建：`tests/workbench/release.test.ts`（`describe('failClosed', ...)`，10 个用例覆盖所有失败即阻断路径、三态区分、真实本地包只读核验与文档/许可核验）
  - 修改：`scripts/workbench/package.mjs`（导出共享常量与 `verifyNode`/`verifyNotices`，强化 `stagePlist` 敏感路径检查，并在 `packageLocal` 保持 `Baton.app/Contents` 与 `Contents/Resources` 既有布局零变动的前提下，于同级输出目录原子生成无作者路径的固定构建输入与产物指纹清单 `Baton.app.manifest.json`）
  - 修改：`desktop/NOTICE.md`（仅在文件末尾第 3190 行之后追加 `## 来源` 节 +8 行 / 1361 字节；经逐字节校验，前 168964 字节及第 605 行空白和全部 8 节许可原文 SHA-256 均 100% 零改动）
  - 修改：`package.json`（仅在 `scripts` 追加 `"workbench:release-check": "node scripts/workbench/release-check.mjs"`，其余字段与脚本零改动）
- **锚点保护**：`tests/e2e/final-regressions.test.ts#runtime` 与 `src/cli.ts#createRuntime.close` 仅做只读导航与回归验证，零改动。
- **边界守卫**：未触碰 Task 4、Task 17，未读取搁置文件（含 `src/tui/workspace.ts`），未改动 stash/排除块、主仓计划/规格/账本，未安装至 `/Applications` 或 `~/Applications`，未启动/open/点窗口，未签名、未公证、未运行 `stapler`、未联网、未发布、未提前跑交付整套 `pnpm test`。提交后 `git status --short --branch --untracked-files=all` 干净（`## feature/v1.0`），构建产物仅落于已被 `.gitignore` 忽略的 `build/workbench/`。

---

## 测试运行摘要与日志路径

全部命令均在进程内设置 `export PATH="/usr/local/bin:$PATH"`（`/usr/local/bin/node` v26.5.0 arm64、pnpm 10.23.0）与 `export COREPACK_ENABLE_NETWORK=0`。日志目录：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/`。

| 运行项 | 标签/命令 | 结果与摘要 | 原始日志路径 |
|---|---|---|---|
| RED（模块缺失） | `task27-red` · `pnpm exec vitest run tests/workbench/release.test.ts` | `FAIL`（`exit=1`），零生产代码下报 `ERR_MODULE_NOT_FOUND` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T065038Z-task27-red.log` |
| RED（断言红灯） | `task27-red` · 最小空骨架下 `pnpm exec vitest run tests/workbench/release.test.ts` | `FAIL focused tests=10 failures=10 errors=0 skipped=0 exit=1`（全部 10 条 `failClosed` 业务断言失败） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T065049Z-task27-red.log` |
| 实现迭代 | `task27-green`（首次）/ `task27-iter` | 首次 7/10 通过（发现合成夹具 `dev.baton.workbench` 命中 `dev` 调试标识拦截），修正夹具并加固 `manifest-missing` 后 `task27-iter` 10/10 PASS | `20261214T065323Z-task27-green.log`、`20261214T065500Z-task27-green.log`、`20261214T065722Z-task27-iter.log` |
| **终验 GREEN（干净树）** | `task27-green` · `pnpm exec vitest run tests/workbench/release.test.ts` | **`PASS focused tests=10 failures=0 errors=0 skipped=0 exit=0 4.9s dirty=false`** | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T065757Z-task27-green.log` |
| **终验构建（干净树）** | `pnpm build` | `exit=0` | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T065756Z-task27-build.log` |
| **终验离线打包（干净树）** | `pnpm workbench:package` | `exit=0`，产出 `build/workbench/Baton.app` 与 `build/workbench/Baton.app.manifest.json`（12 项文件 SHA-256 指纹、`distributable: false`、零用户路径） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T065756Z-task27-package.log` |
| **终验本机只读核验（干净树）** | `codesign --verify --deep --strict`、`spctl --assess --type execute --verbose=2`、`codesign --verify --strict Helpers/node`、`pnpm workbench:release-check` | `Helpers/node` 验签 `exit=0`；整包 `codesign` `exit=1`、`spctl` `exit=1`；`release-check` `exit=2`（`status="local-runnable"`、`summary="本地可运行、真机验收未完成"`、`localRunnable=true`、`distributable=false`、`autoPublished=false`） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T065827Z-task27-readonly-verify.log` |
| **终验 Go（包装）** | `task27-go` · `GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly go -C desktop test -count=1 ./...` | `test-run.py` 返回 `exit=4`（不解析 Go `ok baton.local/desktop 1.707s` 汇总，属已知现象） | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T065828Z-task27-go.log` |
| **终验 Go（原生离线 `-v`）** | `GOTOOLCHAIN=local GOWORK=off GOPROXY=off GOFLAGS=-mod=readonly MACOSX_DEPLOYMENT_TARGET=13.5 CGO_CFLAGS=-mmacosx-version-min=13.5 CGO_LDFLAGS=-mmacosx-version-min=13.5 go -C desktop test -count=1 -v ./...` | `exit=0`，**43 PASS / 0 FAIL / 0 SKIP**，零链接告警 | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T065827Z-task27-go-verbose.log` |
| **终验聚焦关联回归（干净树）** | `task27-regression` · `pnpm exec vitest run tests/workbench/shell.test.ts tests/workbench/private-setup.test.ts tests/workbench/restore.test.ts tests/e2e/final-regressions.test.ts` | **`PASS focused tests=33 failures=0 errors=0 skipped=0 exit=0 12.6s dirty=false`** | `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261214T065833Z-task27-regression.log` |

---

## RED → GREEN 对照

| 用例 / 场景 | RED 证据（`20261214T065049Z-task27-red.log`） | GREEN 证据（`20261214T065757Z-task27-green.log`） |
|---|---|---|
| 完整正式发行夹具三态判定与 `autoPublished: false` | 失败（`status` 为 `'unimplemented'`、`autoPublished` 为 `true`） | PASS（`status='distributable'`、`distributable=true`、`autoPublished=false`，且零调用 `--sign`/`xcrun`） |
| 漏签嵌套子组件（`Helpers/node` 或额外未签辅助二进制） | 失败（`distributable` 误返回 `true`） | PASS（`localRunnable=false`、`distributable=false`、`blockers` 命中 `nested-component-unsigned`） |
| 调试标识（`-tags=debug`、`-race`、`build.debug=true`、`dev.` Bundle ID） | 失败（`distributable` 误返回 `true`） | PASS（`distributable=false`、`blockers` 命中 `debug-flag-detected`） |
| 缺版本、缺 `NOTICE.md`、篡改许可原文 | 失败（`distributable` 误返回 `true`） | PASS（分别命中 `missing-version`、`license-missing`、`license-altered`） |
| 捆绑作者路径（`homedir()`、`/Users/...`）或 `magpie://` | 失败（`distributable` 误返回 `true`） | PASS（分别命中 `author-path-bundled`、`magpie-claim-detected`） |
| 缺公证、未装订或未验证 `stapler` | 失败（`distributable` 误返回 `true`） | PASS（`releaseSigningVerified=false`、`distributable=false`、`blockers` 命中 `notarization-missing`） |
| 模拟数据顶替实测、缺实机项、实机证据夹带敏感路径 | 失败（`distributable` 误返回 `true`） | PASS（`status='real-device-unverified'`、`summary='本地可运行、真机验收未完成'`，分别命中 `simulated-evidence-rejected:*`、`real-device-evidence-missing:*`、`evidence-contains-sensitive-data:*`） |
| Task 4 / Task 17 未完成、清单指纹漂移、清单缺失 | 失败（`distributable` 误返回 `true`） | PASS（分别命中 `task4-incomplete`、`task17-incomplete`、`manifest-mismatch`、`manifest-missing`） |
| 真实离线 `packageLocal` 产物只读核验 | 失败（`pkg.manifest` 为 `undefined`） | PASS（`localRunnable=true`、`realDeviceVerified=false`、`distributable=false`、`autoPublished=false`、`summary='本地可运行、真机验收未完成'`，输出零用户路径） |
| `docs/workbench/acceptance.md` 与 `desktop/NOTICE.md` 完整性 | 失败（`ENOENT` 缺少 `acceptance.md`） | PASS（7 项实机全标「待验」且无敏感信息；`NOTICE.md` 含 `## 来源` 且 L605 原文空白与 8 节许可完整未改） |

---

## Expected 对照

- **RED（`failClosed`）**：已覆盖漏签子组件、调试标识、缺版本/许可证/篡改许可、捆绑作者路径与 `magpie://`、缺公证、用模拟数据顶替实测、Task 4/17 未完成与清单缺失/漂移，先红（两轮 RED 日志）后绿。✅
- **GREEN（固定构建输入、签名校验、产物指纹、只读核验边界）**：`packageLocal` 产出零作者路径的 `Baton.app.manifest.json`（含 Go/Wails/xdg/Node/zod 构建输入与 12 项包内文件 SHA-256）；`verifyRelease` 仅调用白名单只读命令（`lipo -archs`、`go version -m`、`plutil`、`codesign --verify`/`-dv`、`spctl --assess`），默认禁止调用 `xcrun stapler validate`、`notarytool` 或任何签名/发布命令。✅
- **文档与声明**：`docs/workbench/acceptance.md#验收矩阵` 逐项如实记录 7 项实机场景（Apple Silicon 新机、已有配置机、原服务停用与重登、四种 CLI、无 Orca 双审和直接 Orca、知识恢复、旧 CLI/TUI 兼容）均为「待验」，排除作者路径/账号/密钥/正文；`desktop/NOTICE.md` 仅在末尾追加 `## 来源` 节，许可原文逐字节无改动。✅
- **验证命令与锚点回归**：`release.test.ts`（10/10）、`pnpm build`（0）、`go -C desktop test`（原生离线 `-v` 43 PASS / 0 FAIL / 0 SKIP）、`pnpm workbench:package`（0）、聚焦回归含 `shell.test.ts` / `private-setup.test.ts` / `restore.test.ts` / `final-regressions.test.ts`（33/33）全部通过。✅

---

## 模拟与本地只读通过 vs 真实待验分列

### 已在本地隔离/只读环境下证实的项
1. 本机离线 `pnpm workbench:package` 产出的 `build/workbench/Baton.app` 为 `arm64`、`go1.27.1`、`-tags=production`、`-trimpath=true`，链接 Go 模块与 `desktop/runtime.lock.json` 逐条一致，服务四文件编译锁与 `zod` 3.25.76 完好。
2. 嵌套 `Contents/Helpers/node`（Node.js 26.5.0 `arm64`）SHA-256 一致、原 Node.js Foundation（`HX7739G8FX`）签名经只读 `codesign --verify --strict` 通过。
3. 包内自研产物、配置、服务、指纹清单及 `docs/workbench/acceptance.md` 零宿主用户路径、零 `magpie://`、零私密凭据；`desktop/NOTICE.md` 8 节许可原文散列与 L605 空白逐字节保持不变。
4. `verifyRelease` 对所有失败分支（合成夹具单点破坏）以及真实本地测试包均严格 fail-closed，对本机包稳定返回「本地可运行、真机验收未完成」与 `distributable: false`、`autoPublished: false`。
5. 旧壳测试 `shell.test.ts`、同步/恢复测试 `restore.test.ts`/`private-setup.test.ts` 与旧 CLI 回归锚点 `final-regressions.test.ts` 共 33/33 零回归，Go 测试 43/43 零回归。

### 尚未验证与明确阻断发行的真实项（全部待验）
1. **Task 4（暂缓未完成）**：未获作者可分发的 Super-X 发行版本、许可与脱敏清单，包内不含作者工作流资产。
2. **Task 17（暂缓未完成）**：依赖 Task 4，Super-X 流程入口与审批未接入桌面。
3. **正式签名、Hardened Runtime、公证与装订（未授权）**：本机产物仍是 `local.baton.workbench` 未签名测试包（`codesign --verify --deep --strict` `exit=1`、`spctl --assess` `exit=1`），未执行签名、公证提交、票据装订或 `xcrun stapler validate`。
4. **7 项独立实机验收全部待验**：Apple Silicon 新机（含干净机首次打开）、已有配置机、原服务停用与重登（含独立 Serena 核心与旧管理方 Proxy RS 真实停写/跨仓退役）、四种 CLI（Claude Code/Codex/Pi/agy）、无 Orca 双审和直接 Orca、知识恢复（含真实系统钥匙串与真实私库独占发布）、旧 CLI/TUI 实机综合兼容。
5. **交付整套回归 `pnpm test`**：按简报未由本 worker 提前运行，留待原协调者/终审统一执行。

---

## Ruling

- **Task 27: Ruling:** 在不破坏 `tests/workbench/shell.test.ts` 对 `Baton.app/Contents`（4 项）与 `Contents/Resources`（3 项）精确目录清单断言的前提下，`scripts/workbench/package.mjs#packageLocal` 将无作者路径的固定构建输入与 12 项包内文件指纹清单原子写入与 `Baton.app` 同级的已忽略文件 `Baton.app.manifest.json`（默认 `build/workbench/Baton.app.manifest.json`），同时保留原有全部返回字段与 `distributable: false`；`desktop/NOTICE.md` 仅在文件末尾第 3190 行之后追加 `## 来源` 节，确保前 3190 行（含第 605 行原文空白与 8 节许可 SHA-256 块）逐字节零变动；`scripts/workbench/release-check.mjs#verifyRelease` 对自研产物/配置/服务/清单严格拦截任意 `/Users/<name>/` 与当前宿主路径，而对官方签名的 `Contents/Helpers/node`（其官方二进制内置构建路径 `/Users/admin/`）通过锁定 SHA-256 + 原官方 `TeamIdentifier` + 不含当前宿主 `homedir()` 联合核验，避免误报同时防篡改；默认只读命令白名单物理禁止 `codesign --sign`、`notarytool` 与 `xcrun stapler validate`（仅在显式授权 `allowStaplerCheck: true` 面向正式产物时开放 `stapler validate`） — 依据简报第 5–7 行、账本第 152/358–359 行与 `tests/workbench/shell.test.ts` 第 91/118 行既有契约 — 若未来授权正式发行需把清单迁入包内或启用真机 `stapler validate`，须同步调整 `shell.test.ts` 布局断言并在授权发行流水线中显式传参复核。

- **Phase 3 兼容边界 / 兼容用例 / final-suite**：不适用（本次为 Phase 2 Task 27，按简报不提前跑交付整套 `pnpm test`）。

---

## 📊 证据摘要

- **P.1 / P.3 / P.5 门禁**：已在任务开头独立完成（Serena session `c29565ae`，绑定 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，激活语言 `typescript, markdown, go`；`/parseFrame` 探针正常；`graphify query --help` 退出 0；`evidence_mode=manual(hook_absent)`；P.5 `declare 2 --serena ok --graphify ok --evidence 'manual(hook_absent)' --iron-law excerpt` 成功）。
- **实际命中行（去重）**：`S1`、`S2`、`S4`、`G1`、`G2`、`G6`
- **jsonl 绝对路径**：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task27-dev-worker.jsonl`
- **日志总行数**：`32`

## ✅ 铁律合规性声明

- `P.3`（前置门禁，`row=NA`）→ 第 1 行（`graphify query --help`）、第 2 行（`serena.initial_instructions`）、第 3 行（`serena.find_symbol /parseFrame`）
- `S1`（符号定位与概览）→ 第 8、9、10 行（`package.mjs`、`src/cli.ts`、`final-regressions.test.ts` 概览）、第 16、17 行（`createRuntime`、`runtime` 符号定义）、第 28、29、30 行（`release-check.mjs`、`release.test.ts` 概览与 `/verifyRelease` 定义）
- `S2`（直接引用查询）→ 第 13、14、15 行（`packageLocal`、`createRuntime`、`runtime` 引用）、第 31、32 行（`verifyRelease`、`verifyNotices` 提交后引用复核）
- `S4`（既有符号文件语义编辑）→ 第 18、19、20 行（`serena.replace_content` 精准修改 `scripts/workbench/package.mjs`）
- `诊断`（`get_diagnostics_for_file(min_severity=2)`，`row=NA`）→ 第 21、22、23 行（`package.mjs`、`release-check.mjs`、`release.test.ts` 均为 `{}`）
- `G1`（影响面评估）→ 第 11、12 行（改动前 `packageLocal`、`createRuntime` `--depth 2`）、第 26、27 行（提交后 `packageLocal`、`verifyRelease` `--depth 2`）
- `G2`（图谱解释/节点定位）→ 第 5、6、7 行（`explain packageLocal`、`explain createRuntime`、`query final-regressions`）、第 25 行（提交后 `explain verifyRelease`）
- `G6`（图谱增量更新）→ 第 4 行（开工前 `graphify update .`）、第 24 行（提交后 `graphify update .`，重建 3055 nodes / 7893 edges）
- 未用文本搜索冒充符号、引用或影响面结论；未调用任何其他类 LSP MCP server 或 `CallMcpTool(server="graphify", ...)`。

## ⛔ 硬停标记

无硬停。
