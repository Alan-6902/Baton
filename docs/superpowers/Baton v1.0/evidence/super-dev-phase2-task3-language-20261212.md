# 任务 3：原生语言核验和恢复边界

2026-12-12，原协调会话（第一段停止后的用户确认）。工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`，HEAD `809d0ca4b8cda94af8673980176e237e26189173`。这是环境准入记录，不是 Task 3 的完成记录。

## 本机确认和变更

1. 第一段报告为 stopped。账本 115、119 已完成，120 开发单元已释放，121–122 记录未派发任务 3 和关闭。实际 Orca 回报为 failed/exited，不能当全段已完成。当前没有活动旧段或写入者。用户选择「按原计划授权」，再明确选择「备份后仅加 Go」，许可通过后从任务 3 继续。无需也不得重发第 1、2 项或重新启用已关闭的段。
2. 真实根核验、Git 去重 lstat、原生 preview 结果一致：72 个文件，272732 字节，typescript,markdown,go。仅 loopback、无 Bearer 网关、其他本机进程可访问。原登记完整，serena-native register 返回 alreadyRegistered；已比对当次尝试未改变原有登记、配置和启动项。未注销、未修改 registry 或白名单。
3. 在用户单独授权下对已登记服务的外置 `project/project.yml:40` 备份并只给 `language_servers` 追加 `go`。实际位置由该服务 `home/serena_config.yml:107–112` 关联。服务目录 `~/.local/share/serena-native/services/1c7bbe6f307b5fbe4f8f520838e8be02903f1ae5b4cd7402abbb84e89eb1dc62/`，备份同项目目录 `project.yml.before-go-20261212-cc86bd3e`。备份 SHA256 `908b5ae070463416b359d664b3102e5fa277eee8abc293488367c29073366d18`，修改后 `c0c0cfd711ca7b0beae4814a8c39612a68273aa2f52c92597ee99e4f256d2ad7`，权限均 0600。通过 `serena-native restart --root <本工作区> --confirm` 仅重启该项目，state=running，登记文件哈希、端口、原有语言不变。
4. MCP 已在原协调者实际重连。`super-dev-phase2-task3-hook-main.jsonl`：18 变更前只有 typescript、markdown，28–33 变更前 JS/MJS 定义和引用；36 重启后 Active project 与当前根完全吻合，语言 typescript, markdown, go。38–42、44–51 为重启后各语言的语义结果，退出均 0：Go `probe.go/VerifyGoLanguage` → `VerifiedGo`，JS `window.js/verifyWindowLanguage` → `verifiedWindow`，MJS `package.mjs/verifyModuleLanguage` → `verifiedModule`，TS `src/workbench/contracts.ts/parseFrame` → `storage.ts` 与 `service.ts`，Markdown `README.md/Baton`；37、43 为 Go 的图查询。两个一次性探测目录共六个文件已分别移至 `~/.Trash/batonLanguageProbe20261212a.20261212-183726` 和 `~/.Trash/batonLanguageProbe20261212b.20261212-185545`。已更新图、复验 72 项、272732 字节、`git status` 干净。探针已不存在，不查询这些旧路径。

## 续跑约束

- 本证据只解决此前缺少语言能力和准入的停点。各执行者仍按 P.3 在自己的会话核对本项目和三种活动语言，使用 `src/workbench/contracts.ts` 的 `/parseFrame` 等已存在文件核验。实际创建 Go、JS、MJS 后须在相应真实文件独立做语义检查、引用和诊断，包括 S5；不要把之前的探针当业务验收，不许改本机配置。通过 `relay.py append` 按需追加本段裁决及证据，不覆盖以前的停止记录。
- 本机只读证据：Go 1.27.1、gopls 0.21.1、macOS SDK 27.2、darwin/arm64、CGO_ENABLED=1，WebKit、clang、xcrun 可见，`/usr/local/bin/node` 为 arm64。缓存有 Wails `v3.0.0-beta.24` 的 go.mod、pkg/application、LICENSE，PATH 无 wails3；不证明依赖完整、可打包或运行。先核对真实 Wails API、arm64 嵌套 Node/资源打包、签名布局、许可及重连前提；不得把不存在的 CLI 当作已安装。不以外部检出或作者私有环境充当发行物。只读来源线索见 `super-plan-workbench-upstream-20261212-052920.md:5–13`，服务协议见 `super-dev-phase2-task2-report.md:12–18`。以计划和规格为准，不要求复用受限或不必要的 Magpie 代码，不复制品牌、网关或更新器。
- 本次授权仅限语言变更、核验和原计划续跑，未授权安装、签名、付费调用、向外发送私有信息、远程写入、真实设备迁移或发行。确需这些操作、作者资产或其他外部变更时，先按原流程问原协调者。禁止使用或移动用户搁置记录。原始基线仍是 69/69，不重跑。第一段完整报告在同目录 `super-dev-relay-seg1-report.md`。
