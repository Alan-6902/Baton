# Task 3：交付可启动且与 Magpie 隔离的本地 Mac 窗口

**结论：DONE_WITH_CONCERNS**。原始任务说明列出的文件已全部交付并本地提交。真实 Go 测试在开发布局和打包布局下各跑一遍，三项核心行为都已验证：两次启动只有一个窗口管理者；窗口重开复用同一服务；系统 PATH 里没有 Node 也能握手。四条验证命令都退出 0。经协调者同意（msg_bfd3b6caa71a），在锁屏状态下做了一次本机后台启动验证，前台没有被换走。保留的顾虑见「剩余限制」：窗口是否可见未经证实；生成 go.sum 的试验中 go 命令自动查询过公共校验库；按交接单原样运行 Go 测试会出现链接警告。这些都不影响已验证的结论。

## 提交与范围

- `feature/v1.0`：`809d0ca..6031d80`，HEAD `6031d803b96d2474e711911e6929f419c1ae089d`，主题 `feat: 交付可启动且与 Magpie 隔离的本地 Mac 窗口`；14 个文件，+5077/−1。
- 改动严格等于原始任务说明的清单：新建 `desktop/go.mod`、`desktop/go.sum`、`desktop/main.go`、`desktop/bridge.go`、`desktop/bridge_test.go`、`desktop/ui/index.html`、`desktop/ui/app.js`、`desktop/ui/app.css`、`desktop/Info.plist`、`desktop/NOTICE.md`、`desktop/runtime.lock.json`、`scripts/workbench/package.mjs`、`tests/workbench/shell.test.ts`；`package.json#scripts` 只加 `workbench:package` 一行。`git diff --quiet 809d0ca -- src/` 为真，旧 CLI（`src/cli.ts#createRuntime` 及 `close`）、任务 1/2 的服务与协议零改动。提交后 `git status --short --branch --untracked-files=all` 只有分支行。
- 未动用户搁置记录（stash `d17c2e87…` 与 info/exclude 标记块）、主仓源码、宿主配置、已装工具、计划、规格或账本；未安装、未签名、未公证、未发布、未推送。Magpie 只作架构参考，复用文件数为 0。

## 实现要点

- **独立身份与隔离**：Bundle ID `local.baton.workbench`，没有 `CFBundleURLTypes`、登录项、`LSUIElement` 或后台代理键，不注册 `magpie://`。服务只通过私有目录里的 Unix socket 通信，不开 TCP 端口，不碰 Magpie 网关。启动前清除 `WAILS_UPDATER_HELPER*` 与 `FRONTEND_DEVSERVER_URL`，关闭 Wails 内置的更新器辅助模式和开发服务器入口（`main.go#scrubLaunchEnvironment`）。菜单只保留应用、文件、编辑、窗口四项，去掉默认菜单里的重载、开发者工具，以及会把窗口导航到 wails.io 的帮助项（`main.go#appMenu`）。
- **私有目录与单实例**：私有目录是 `~/Library/Application Support/local.baton.workbench`，要求当前用户所有、权限恰为 0700，路径长度给服务的临时绑定名留了余量。启动分两层：Wails `SingleInstanceOptions` 以 Bundle ID 为标识，把第二次启动的激活转给已在运行的实例；Baton 自己再对私有目录里的 `window.lock` 加 flock，保证同一私有目录只有一个窗口管理者（`bridge.go#claimWindowManager`、`#openShell`）。
- **受限 Bridge**：`(*Bridge).Call(request []byte) ([]byte, error)` 逐字校验键名，只接受 `{version:1, requestId:<UUID>, action:"health", params:{}}`。转发给服务的是重新编码的规范请求，不是窗口原文；服务应答也要逐项核对，只认同一请求号的成功应答。交给窗口的错误只用固定代码。私有目录里没有服务地址时，Bridge 才用包内 Node 的绝对路径启动服务：空环境（不继承 NODE_OPTIONS 或 PATH）、新会话（Setsid）、凭据经 FD 3 交回。已有地址就按任务 2 的协议握手。地址残留时报告不可用，不删除也不另起服务。`ServiceShutdown` 只断开本窗口的连接。
- **固定资源清单**：页面只来自内嵌的 `ui/index.html`、`ui/app.js`、`ui/app.css`，另加 Wails 的 `/wails/runtime.js`，CSP 只放行同源。`restrictWindow` 拦截清单外的路径，以及打开网址、剪贴板、对话框、按编号调用、取消调用、查询参数形式和分块上传等运行时请求，只放行按名称调用 `main.Bridge.Call` 的请求。
- **本地包**：`pnpm workbench:package` 调用 `packageLocal`，逐项按 `desktop/runtime.lock.json` 核对。Go 工具链须为 `go1.27.1`，以 `-tags production` 离线构建，链接进来的模块须与锁逐条相同（只有 wails v3.0.0-beta.24 和 xdg v0.5.3）。主程序须为 arm64，且不含本机用户路径。Node 26.5.0 原样克隆进包，散列、架构和 Node.js Foundation 签名（团队 HX7739G8FX）都要一致，不重新签名。服务只编译 4 个锁定文件，导入只能来自 Node 内置模块和锁定的 zod 3.25.76；zod 的版本与许可散列也要核对。NOTICE 的 8 节许可原文逐节核对散列。布局按 Apple TN2206：主程序放 `Contents/MacOS/Baton`，嵌套工具放 `Contents/Helpers/node`，服务与声明放 `Contents/Resources/`。输出位置已有旧包时，确认是 Baton 自己的产物才移入废纸篓。包本身没有封印签名，主程序只有 Go 链接器自动加的 ad-hoc 签名；结果里写明 `distributable: false`。
- **许可声明**：`desktop/NOTICE.md` 逐字收录 8 份许可原文：Go（BSD-3-Clause）、Wails（MIT）、Wails 运行时内含的 nanoid（MIT）、is-callable（MIT）与 htmx 载入检测片段（BSD-2-Clause）、xdg（MIT）、zod（MIT）、Node.js 26.5.0 LICENSE（157,606 字节，SHA256 `148eacf7…` 与交接单一致）。每节都标了原文散列。Node 许可只读取公共文本，没有下载可执行文件。由于文件清单里没有单独的许可文件，原文全部写进 NOTICE。

## 测试运行与 RED → GREEN

每条命令都只在进程内设置 `export PATH="/usr/local/bin:$PATH"`；Go 命令都用 `GOTOOLCHAIN=local`、`GOWORK=off`，并只走本机文件代理（`GOPROXY=file://…`）或 `GOPROXY=off`。日志目录：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/`。聚焦命令统一是 `test-run.py run --scope focused -- pnpm exec vitest run tests/workbench/shell.test.ts`，没有基线豁免，测试运行器没有改动。

| 日志 | 结果与原因 |
| --- | --- |
| `20261212T125841Z-task3-red.log` | 先写测试，exit 1。第 19 行 `ERR_MODULE_NOT_FOUND`，第 27 行没有收集到用例。属于模块缺失，不算断言红灯。 |
| `20261212T130053Z-task3-red.log` | 补上可编译的骨架（行为全部留空）后，3/3 失败，属于可判别的任务 3 断言红灯。第 84 行开发布局用例失败，其中的真实 Go 测试：第 9 行"同一私有目录应只有一个窗口管理者，实际 2"，第 11、13 行后续步骤失败，第 15 行残留地址未报告不可用；第 23 行起 Bridge 没有拒绝非法请求；第 41–59 行资源和运行时请求没有被拦截；第 63 行内嵌资源与清单不一致；第 65–71 行更新器与开发服务器变量没有清除；第 73–78 行 TestWindowBoundary 5 个子测试 4 红。第 161 行和第 264 行打包未实现；第 163–164 行窗口脚本没有发请求。 |
| `20261212T131234Z-task3-green.log` | 3/3 通过，exit 0。第 33、62、63 行分别是三个用例的通过行。两轮真实 Go 测试分别从第 6 行（开发布局）和第 35 行（打包布局）开始，9 个子测试全部 PASS，都以 `ok baton.local/desktop` 结尾。 |
| `20261212T131800Z-task3-green.log` | 重构后（`app.js` 把运行时地址抽成常量）用同一命令复跑，仍是 3/3，exit 0。 |

如实说明：TestWindowBoundary 的"协议常量与包内布局符合版本锁"子测试在红灯日志第 78 行是 PASS。因为骨架里已经提供了正确的 `bundleRuntime` 路径映射，否则开发布局的夹具会先失败，测试走不到行为断言。所以这一项没有先观察到红灯。

### 四条验证命令

| 命令 | 原始日志 | 结果 |
| --- | --- | --- |
| `pnpm exec vitest run tests/workbench/shell.test.ts` | 上表两份 green 日志 | 3/3，exit 0；Vitest 启动了真实 Go 测试 |
| `pnpm build` | `20261212T131546Z-task3-verify-build.log` | 第 6 行 exit=0，生成 `dist/workbench/` |
| `go -C desktop test ./...` | `20261212T131555Z-task3-verify-gotest.log`（加 `-count=1 -v`）、`20261212T131616Z-task3-verify-gotest-literal.log`（逐字） | 前者第 27–43 行 9 个子测试 PASS，第 45–46 行 ok、exit=0。后者第 22–23 行 ok、exit=0，不是缓存结果。走的是开发默认路径：版本锁里的 Node 加上 `dist` 下的服务入口。 |
| `pnpm workbench:package` | `20261212T131623Z-task3-verify-package.log` | 第 14 行 exit=0，产出 `build/workbench/Baton.app`（162M，arm64，`distributable: false`） |
| 本机后台启动验证（锁屏状态） | `20261212T132401Z-task3-verify-gui-launch.log` | 见下节 |

### 本机后台启动验证（锁屏状态）

- **条件与过程**：严格按 msg_bfd3b6caa71a 的 7 条执行，脚本是 `/tmp/baton-gui-check-20261212/check.zsh`，只启动了一次，命令为 `open -g -j build/workbench/Baton.app`。启动前私有目录不存在，临时目录里也没有 `local.baton.workbench*`。前台应用的记录：启动前（第 6 行）、启动后（第 26 行）、收尾后（第 40 行）都是 `loginwindow`，没有变化。
- **证据链**：约 2 秒内出现 Baton 主进程 PID 8295，可执行文件在本工作区包内。随后出现服务进程 PID 8483，可执行文件是包内的 `Contents/Helpers/node`，父进程正是 8295（第 9–14 行）。服务只会在页面首次调用 Bridge 时才被拉起，所以它的出现说明：内嵌页面已加载、窗口脚本已运行、运行时请求通过了 `restrictWindow`、Bridge 已经启动了服务。独立客户端（`/tmp/baton-gui-check-20261212/client.mjs`）完成挑战应答，健康检查返回 `healthOk:true`（第 23 行）。
- **收尾**：只对 8295 和 8483 发了 SIGTERM，两者都已退出（第 29、31 行）；没有残留包内进程，套接字也已移除（第 32–33 行）。
- **清理与偏差**：本次新建的路径都已加时间戳移入废纸篓：`~/.Trash/local.baton.workbench.20261212-212405`（私有目录，含 window.lock 与本次凭据）、`~/.Trash/local.baton.workbench-tmpdir.20261212-212405`（临时目录里 WebKit 按 Bundle ID 建的缓存）、`~/.Trash/local.baton.workbench-caches.20261212-212405`（`~/Library/Caches/local.baton.workbench`）、`~/.Trash/local.baton.workbench-webkit.20261212-212405`（`~/Library/WebKit/local.baton.workbench`）。启动前已存在的路径一律没动。有两处偏差需要如实说明：第一，脚本给前两项用了同一个目标名，第 42 行的 `mv` 把临时目录项嵌进了第一个目录，我随后在废纸篓内把它挪到了独立名字下，内容没有丢失；第二，两个 WebKit 目录不在脚本的清单里，是收尾后只读排查（`find ~/Library -iname '*baton*' -newermt 21:23:59`）发现的，创建时间正是本次启动的 21:24:03，属于本次新建，已移走，复查后没有剩余。Wails 自己的锁文件在正常退出时已自行删除。
- **登记**：`open` 让 LaunchServices 登记了这个包（`lsappinfo` 显示 bundleID `local.baton.workbench`、pid 8295）。按要求没有调用 `lsregister`，所以登记数据库里的条目可能还在，我没有清理。
- **不能证明的事**：这只是锁屏状态下的后台启动，不能证明窗口确实可见、渲染正确、界面可用，也不能证明可以分发。会话处于锁屏，所以前台没变也不能证明解锁状态下 Wails 启动时调用的 `activateIgnoringOtherApps` 不会抢焦点。

## Expected 对照

- **RED（`separateApp` / `TestDetached`）**：两组测试都断言了三项行为——两次启动只有一个窗口管理者、窗口重开复用同一服务、系统 PATH 里没有 Node 仍能握手。红灯日志第 9–20 行证实断言因功能缺失而红，绿灯日志第 12–16 行和第 41–45 行转绿。✅
- **【待验证】Wails v3、固定资源、签名的嵌套 Node 26、依赖打包与声明**：Wails v3.0.0-beta.24 在本机离线完成了生产构建和测试构建；生产二进制只链入 wails 和 xdg（都是 MIT）。WebView 资源只来自内嵌的固定清单。嵌套的 Node 原样保留原签名，`codesign --verify --strict` 通过。已清点许可：Magpie 复用 0 个文件，8 份第三方许可原文都已收录。签名布局符合 TN2206，可以由内向外签名，本阶段按要求不签名。没有复制 Magpie 的进程、更新器或网关。✅
- **GREEN**：独立 Bundle ID、菜单、私有目录、单实例锁都已实现，由 `TestDetached` 和打包用例断言；资源只从包内固定清单加载，由"内嵌资源与固定清单一致"和"窗口只取固定清单资源"两个子测试覆盖；窗口只能调用受限 Bridge，由"Bridge 只接受固定的健康请求"和"只能调用 Bridge.Call"覆盖；服务进程独立托管，窗口退出后由系统接管，测试核对了 ppid=1。构建不从用户目录复制敏感信息：主程序不含 home 路径，只带入 `/usr/local/bin/node` 和仓库内文件。不抢占 `magpie://`、登录项或原网关，Info.plist 断言没有这类键，二进制里也没有 `magpie://`。构建依赖已锁定、架构已核对：链接模块、Go 版本、Node 和 zod 都按锁核对，主程序和 Node 都是 arm64。✅
- **验证**：四条命令全部通过；本地测试包在 arm64 上完成了"本机后台启动验证（锁屏状态）"，前提和局限见上节。既有 CLI 没有变化：`src/` 与基点无差异，`pnpm build` 通过。既有 Magpie 路径没有变化：新代码不引用、也不写入任何 Magpie 路径，启动后只出现 Baton 自己命名的新路径，且都已移走。产物是本地测试包，不是正式发行版。✅（窗口可见性见「剩余限制」）

**Task 3: Ruling:** 规格只要求 Baton 用自己的标识、目录和单实例锁，没有给出具体值；任务说明也只要求窗口调用受限 Bridge，并消费任务 2 的握手。据此做了以下取舍：Bundle ID 取 `local.baton.workbench`；Bridge 本任务只放行 `health`，`subscribe` 与状态事件推送留给首个消费状态帧的任务（T14/T18）；单实例用 Wails 转发加私有目录 flock 两层；服务入口固定在 `Contents/Resources/service/service.js`；许可原文写进 `NOTICE.md`；启动前清除 Wails 更新器和开发服务器变量。依据是计划第 84 行、规格 §2 第 33 行，以及段 2 裁决"Magpie 只作架构参考"。如果误判，可能出现以下风险：没有开放订阅时被误以为已经能推送状态；直接运行二进制时，第二次启动被 Wails 转发前先退出；把本地包当作可发行包。

**Phase 3 兼容边界 / 兼容用例 / final-suite**：不适用，本次是 Phase 2 Task 3；`pnpm test` 按要求没有提前跑。

## 剩余限制

1. 本机启动验证是在锁屏状态下做的，没有证明窗口可见、渲染正确、界面可用，也没有证明解锁时 Wails 的 `activateIgnoringOtherApps` 不会抢焦点。真实可见性需要用户在解锁状态下核对，或交给界面档另行安排。
2. 在仓库外的临时目录做依赖解析试验时，`go get` 自动向 sum.golang.org 查询了 dbus v5.2.2、websocket v1.8.14 两条公开校验记录：查询缓存的修改时间是 20:37:45，`latest` 是 20:37:46。模块内容全部来自本机文件代理，没有下载，也没有跳过完整性校验。之后在工作区生成 `desktop/go.sum` 时全部命中缓存，打包和测试都用 `GOPROXY=off`。
3. 按交接单原样运行 `go -C desktop test ./...` 会出现 19 条链接警告：没有设部署目标时，Wails 的 cgo 目标文件按 SDK 27.2 编译，Go 链接器按 11.0 链接。测试照样通过。打包和 Vitest 驱动的 Go 测试都设了 13.5（与 Node 的最低系统版本一致），警告为零。不改全局 go env。
4. 开发默认路径的 Go 测试依赖 `pnpm build` 生成的 `dist/workbench/service.js`；Vitest 自带开发布局和打包布局，不依赖 `dist`。
5. 是否可分发，要等到 T27 的 Developer ID 签名、Hardened Runtime、公证、装订和新机实测之后才能判断。当前 `local.` 前缀的 Bundle ID 只用于本地测试，发行前需要换成正式标识。
6. 本次产生的临时目录都已按仓库惯例移入废纸篓，仓库外的试验与脚本目录（`/tmp/baton-go-probe-20261212203727`、`/tmp/baton-license-dl-20261212204043`、`/tmp/baton-notice-gen-20261212`、`/tmp/baton-gui-check-20261212`）也一并移入。`build/workbench/Baton.app` 保留，供协调者查验（`build/` 已被忽略）。

## 📊 证据摘要

P.1 已重新核对并设置 `super-dev 2 3`。P.3 `probe=hook`；`initial_instructions` 返回的活动项目是 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，语言为 typescript、markdown、go，与工作区 canonical 根一致。`find_symbol(src/workbench/contracts.ts, /parseFrame)` 返回函数定义，语义健康。`graphify query --help` 退出 0，`hook-seen` 退出 0。P.5 `declare 2 --serena ok --graphify ok --iron-law excerpt` 成功。

实际命中行（去重）：S1、S2（hook 自动共标 S3）、S4、G1、G2、G6；S5 由段协调者独做，本代理没有执行。证据由 hook 自动记录在 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task3-hook-main.jsonl`，回报前共 135 行，本代理是第 80–135 行，共 56 条，没有另外手写事实。

## ✅ 铁律合规性声明

- P.3 门禁 → 80（initial_instructions）、81（graphify 探测）、82（`/parseFrame` 语义检查）。
- S1 → 82、84–94（任务 2 的服务与旧 CLI 锚点）、102–106（新文件符号概览）、116–121（新符号定义）。其中第 116 行 `/Bridge/Call` 为空，因为 gopls 把方法放在顶层，第 121 行用 `/Call` 重查后命中。
- S2 → 96–98（`serveWorkbench`、`createRuntime`、`IPC_VERSION`）、122–133（`openShell`、`restrictWindow`、`bundleRuntime`、`scrubLaunchEnvironment`、`mount`、`packageLocal`、`Call`、`ServiceShutdown`、`attach`、`spawnService`、`claimWindowManager`、`parseWindowRequest`）；hook 同行自动共标 S3，本代理没有做独立的多跳追踪。
- S4 → 99–101、113–114（Serena `replace_content` 改已有符号所在文件，hook 没有单列标签）。新文件用 Write 创建，按 S4 不受此约束。
- 诊断 → 107–112、115（`get_diagnostics_for_file(min_severity=2)`）：Go、MJS、TS 都是 `{}`；`app.js` 首次有一条 TS2307（`/wails/runtime.js` 由运行时提供），把地址抽成常量后第 115 行变为 `{}`。
- G1 → 83（`graphify-ready affected createRuntime --depth 2`）、95（`affected serveWorkbench --depth 2`，同一条记录里有 `explain Peer`）、135（回图校验：`affected Bridge`、`createRuntime`、`serveWorkbench`，均为 `--depth 2`）。
- G2 → 95（`explain Peer`）、134（`explain openShell`，同一条记录里有 `affected packageLocal --depth 2`）。
- G6 → 134（`graphify update .`，只更新代码图，没有用 LLM）。
- 没有用 Grep、`rg` 或文本搜索替代符号、引用或影响面结论；只用 grep 和 sed 读过第三方模块缓存里的 Wails 源码与日志文本，这些不在本项目的语义范围内。

## ⛔ 硬停标记

无硬停。
