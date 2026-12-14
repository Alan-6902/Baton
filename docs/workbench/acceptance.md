# 验收矩阵

> **当前发行结论：本地可运行、真机验收未完成（不可分发，绝不自动发布）。**
>
> 本文仅记录本机离线测试包的只读核验事实与尚未完成的实机/发行门禁。所有实机场景均未在真实用户环境执行，统一标为**待验**，绝不使用模拟、替身或单元测试结果填充实机验收。本文排除作者路径、账号、密钥、凭据与会话正文。

## 1. 本机离线测试包只读核验范围

以下核验均在离线隔离环境下，仅对构建输出目录 `build/workbench/Baton.app` 与同级指纹清单 `build/workbench/Baton.app.manifest.json` 执行只读命令，**未执行**任何代码签名（含 ad-hoc 重签）、公证提交、票据装订（含 `xcrun stapler validate`）、应用安装、窗口启动、系统安全设置变更或发布上传：

| 核验项 | 验证手段（离线只读） | 本机包结果 | 发行判定说明 |
|---|---|---|---|
| 构建输入与架构 | `lipo -archs`、`go version -m`、版本锁比对 | 通过（`arm64`、`go1.27.1`、`-tags=production`、`-trimpath=true`、锁定 `wails` + `xdg`） | 仅证明本地测试包构建输入固定 |
| 嵌套运行时 | `Helpers/node` SHA-256、`lipo -archs`、`codesign --verify --strict`、`codesign -dv` | 通过（Node.js 26.5.0 `arm64`，保留 Node.js Foundation 团队 `HX7739G8FX` 原签名） | 嵌套组件未篡改、未重签 |
| 服务编译与许可 | 四文件编译锁、`zod` 3.25.76 版本与许可、`NOTICE.md` 8 节 SHA-256 | 通过（`contracts.js`/`ipc.js`/`service.js`/`storage.js` + 8 节原文逐字节一致） | 满足本地包许可与最小依赖边界 |
| 路径与隔离扫描 | 包内二进制、配置、服务脚本、清单只读字节扫描 | 通过（无宿主用户路径、无 `magpie://`、无系统入口声明、无私密凭据） | 与 Magpie 隔离且无作者路径残留 |
| 整包签名与 Gatekeeper | 只读 `codesign --verify --deep --strict`、`codesign -dv`、`spctl --assess --type execute` | **阻断发行**（仅 `local.baton.workbench` 测试包，主二进制为链接器 ad-hoc，无 Developer ID 签名与 Hardened Runtime，`spctl` 拒绝） | 符合预期：未授权签名，禁止分发 |
| 公证与装订 | 核对 `evidence.notarization`（本段禁止运行 `notarytool` 与 `stapler`） | **阻断发行**（未公证、未装订、未运行正式产物 `stapler validate`） | 需另行授权后对正式签名包执行 |

## 2. 未完成的前置任务与真实依赖阻塞

以下未完成任务与未获准前提均由 `verifyRelease` 自动阻断发行：

1. **Task 4（暂缓，未完成）**：未获得作者可分发的 Super-X 发布版本、许可证、再分发范围与脱敏清单，本地测试包不含作者工作流资产。
2. **Task 17（暂缓，未完成）**：依赖 Task 4，Super-X 流程入口与人工审批未接入桌面，桌面流程页保持双端阻断（`workflow-not-connected`）。
3. **独立 Serena 管理核心与新机运行时未获准**：`resources/workbench/serena/runtime.lock.json` 当前为 `guidance-only`（`installable: false`），Task 19–21 仅完成隔离预览与内存状态机演练，未接管本机真实服务或退役旧管理方。
4. **系统钥匙串与私有仓库发布未获准**：`RealKeychainVerified() == false`、`REAL_PUBLISH_VERIFIED == false`，Task 22–26 仅在隔离密钥替身与模拟私库下验证，真实发布默认禁用。

## 3. 独立实机验收矩阵（全部待验）

以下实机场景与正式发行核验项**均尚未在真实环境执行**，不得以隔离测试、模拟替身（如 `FakeRunner`、`createSimulatedPrivateStore`、`MemorySecretBackend`）或 DOM 测试结果冒充通过：

| 编号 | 验收场景 | 要求核验的真实行为与边界 | 当前状态 | 实机证据引用 |
|---|---|---|---|---|
| M1 | **Apple Silicon 新机** | 从未安装 Proxy RS 且无作者配置的干净 Apple Silicon Mac：授权正式包首次打开、Gatekeeper 放行、安装即见已授权流程、使用本人凭据独立跑完首次真实需求与待办 | **待验** | 待实机执行后填入脱敏引用 |
| M2 | **已有配置机** | 已配置既有工具、Magpie 与宿主配置的 Mac：安装与启动 Baton 不覆盖原配置、不抢占网关或 `magpie://`、不破坏既有工具 | **待验** | 待实机执行后填入脱敏引用 |
| M3 | **原服务停用与重登** | 无 Proxy RS 独立环境下完成 Serena 注册、真实符号查询、主动停用不被重登唤醒、注销、旧方停写证明与重启/重登恢复及逆序回退 | **待验** | 待实机执行后填入脱敏引用 |
| M4 | **四种 CLI** | 在真实宿主环境分别验证 Claude Code、Codex、Pi、Antigravity CLI（`agy`）的发现、受控启动、状态确认、等待与原位返回会话（含根角色权限边界） | **待验** | 待实机执行后填入脱敏引用 |
| M5 | **无 Orca 双审和直接 Orca** | 在完全无 Orca 环境完成真实开发→两独立复核→汇总且任一未完成不放行；在有 Orca 环境以合法协调身份完成真实交接、结果回传与原会话定位 | **待验** | 待实机执行后填入脱敏引用 |
| M6 | **知识恢复** | 在真实系统钥匙串与获准私有仓库上验证加密快照、首次仅接收、新机绑定恢复、本地新增/双改/远端删除冲突保留、唯一发布端交接与停发 | **待验** | 待实机执行后填入脱敏引用 |
| M7 | **旧 CLI/TUI 兼容** | 在实机验证既有 `baton` CLI 参数、TUI、工单、预设、事件与 `createRuntime.close` 向后兼容零退化（本机仅完成自动化隔离回归 `tests/e2e/final-regressions.test.ts`，不替代实机综合验证） | **待验** | 待实机执行后填入脱敏引用 |
| M8 | **授权正式产物签名、公证与装订** | 换用正式 Bundle ID、Developer ID Application 签名、Hardened Runtime、嵌套组件逐级签名、Apple 公证与 `stapler staple`，并逐项通过 `codesign --verify --deep --strict <app>`、`xcrun stapler validate <app>`、`spctl --assess --type execute <app>` | **待验（未授权）** | 待另行授权后记录脱敏提交号与核验摘要 |

## 4. 发行门禁与回退边界

- **失败即阻断（fail-closed）**：运行 `pnpm workbench:release-check` 调用 `scripts/workbench/release-check.mjs#verifyRelease`；凡存在漏签子组件、调试标识、缺版本、缺许可或篡改许可、捆绑作者路径、缺公证/装订、Task 4 或 Task 17 未完成、缺实机证据或以模拟数据顶替实测，一律返回 `distributable: false`、`autoPublished: false` 并以非零退出码阻断。外部证据文件只能追加阻断，不能替代 `xcrun stapler validate` 实测、前置任务（Task 4/17）独立核验与实机项对本次核对清单 `Baton.app.manifest.json` 的 SHA-256 指纹绑定。
- **绝不自动发布**：即使未来全部条件获准满足，`verifyRelease` 也仅输出判定结果，不执行任何上传、推送或发布动作。
- **回退保留原则**：任一验收失败时暂停后续依赖项，应用可回到上一已验证包；绝不回滚用户自有文件，绝不伪造迁移、安装或验收完成。
