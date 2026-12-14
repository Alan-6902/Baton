# 第 8 段 · 仅 Task 20：管理预览与确认拒绝边界（用户选择「先做隔离演练」）

先读原始简报 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-20-brief.md`，以本限定为准。仅在 `CODE_ROOT=/Users/ma/cache/AI/Baton/.worktrees/v1.0` 的 `feature/v1.0` 执行，基点 `4fcdf3211c6fe4e5a862e461260fe135117ea417`。只读同简报目录 `progress.md` 的 Isolation 行 5、Pre-flight 行 66–68、101–102、最新 Ruling 和 Boundary 行 287–288、相关任务裁决；主仓只用 `PLAN_ROOT=/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0` 下的计划公共约定、规格 §2、§3 B、§5、§6 和 `evidence/super-dev-relay-seg7-report.md`、`super-dev-phase2-task{16-report,18-report-rework,19-report-rework}.md`。原始简报是最终产品目标，最新界限优先；不要改旧证据。

## 本次权限

- **仅任务 20**。未取得获准的独立管理核心及其运行时发布物、旧方停写证明，不能迁入、安装或接管。管理和确认只作无真实副作用的隔离预览与拒绝验证。资源锁必须保持 `guidance-only`、不可安装、无制品，不虚构来源或哈希。不得从别仓、本机管理方、已装包或个人目录取材，不读取或操作真实用户配置、注册、白名单、宿主、凭据、会话、日志、索引、CLI 或登录项；不运行原生 Serena 管理命令及旧检查，不动 Proxy RS。禁止真实服务启停、迁移、GUI、安装、下载、联网、付费、修改系统/宿主/外部项目、签名发布。产品输入只用合成夹具、测试自建临时目录和假能力；隔离 Go 测试与已有离线本地测试打包允许，禁止实际打开应用、管理真实实例。工作区正常开发门禁与产品验证分开，绝不能把门禁服务器或本轮 Orca 当作产品实证。
- 任务 4、17 暂缓，不做 21、22 或后续，不碰 Super-X 作者资产、搁置内容、排除块、旧 CLI、用户原有文件或主仓代码。不向主干合并，不推送，不转派，不启其他手动入口，不写 SDD 账本、计划和规格，不执行 S5、finish、release。出现边界冲突、权限/依赖不明、工具故障、需要真实操作时，用本次 Orca preamble 的 `orchestration ask` 问本段后结束回合并等明确答复；自动通知、沉默、超时和旧段许可一概不能用于推定同意。

## 实现及验收

- 依原简报创建隔离的 `SerenaManager`、`runNative`、`previewBindings`、`renderSerena`、Go `ConfirmAction` 和测试。仅实现管理预览、逐项确认、拒绝与无副作用演练，**产品没有真实管理执行器，不允许任何输入解锁**。CLI 和界面走同一受控策略，验证实际路径而非几套相似的模拟函数。默认未授权、缺失/未知/冲突事实、未绑定目标及批准缺失均拒绝；拒绝不能只靠 UI 禁用。既有只读事实不授权操作。无真实能力时不得回报已启停、已登记、已注销等成功。测试替身与可变状态留在测试边界，不给产品增加 test 开关、任意文件读取、原始命令、任意路径、任意 handler 或可伪造批准的入口。不得新增能操作真实数据的回调。兼容命令仅做解析、预览、安全拒绝，不修改原命令入口和路径。
- 原 `confirmedRoot`、`TestStalePreview` 必须实际验证：30000/30001，非法数与错误身份、软链及预览后换根；一次性确认绑定规范根、项目身份、动作、预览指纹和当前事实，取消/拒绝/伪造/重放/陈旧/跨根或换动作不通过；并发互斥、未停或状态未知禁止注销，停用意图保留。可在测试专属数据上演练正反分支，不能用“全部拒绝”替代正例。区分项目内五类配置与外部 Hook 管理的 Antigravity，保留无关 MCP；白名单只能展示受权 UI 逐项确认边界，命令不可越权，不真实写入。提示本机回环信任、语言及 Java 内存成本；显示当前对象、隔离标记、缺来源原因、取消及安全结果。沿用现有界面，键盘可操作、焦点可见、切项目/过期返回防串用，状态有文字。不得将测试样例冒充实际状态。
- 范围为原简报任务 20 的必要文件和直接相关的最小兼容接线。按需核实 `desktop/main.go` 的嵌入与静态资源白名单、`desktop/bridge.go`、`desktop/ui/commands.js`、`src/workbench/{ipc,service}.ts`、`desktop/runtime.lock.json` 与 `scripts/workbench/package.mjs`。仅在确有必要时最小同步显式资源/协议校验并在 Ruling 写明，保留首次固定健康握手、唯一 `Bridge.Call`、请求/响应白名单、身份和指纹复核、CSP、原有服务四文件编译锁和 zod；不打包测试替身、不放开通配或任意导入。不要为了满足文件列表无意义改动。不得弱化/删改已有 Go 桥接和壳用例或绕过打包校验。对照任务 18、19 的拒绝边界。若必须扩大或放松这些限制，先 ask 并等待。
- 独立 P.1/P.3/P.5 和铁律证据，先 graphify 定范围和 Serena 项目、TS/Go/JS 语义核实，已有符号用 Serena 编辑，提交后回图，核实变更定义、引用和诊断。按 TDD 组件先写测试并观察有区分力的业务断言失败，再写实现，不能只拿缺文件、导入、编译错误当红灯。所有测试走 `test-run.py` focused，`task20-red`、`task20-green` 等，原命令 `pnpm exec vitest run tests/workbench/serena-manager.test.ts`，Vitest 中真实子进程断言 Go 的具名用例，另留 `go -C desktop test ./...` 及无缓存 `-count=1 -v` 原始证据。回归受影响的库存、项目、桌面、壳和 IPC 等（含既有离线打包、无 GUI）；离线 `pnpm build`、严格类型、gofmt、差异与干净树检查。用进程内 `/usr/local/bin` 优先，确认 Node 26.5.0 arm64、pnpm 10.23.0、Go 1.27.1；只用既有离线缓存，关闭网络获取，不安装，绝不跑整套 `pnpm test`。任何删除走废纸篓。验证通过后仅本次相关文件中文本地提交，提交主题准确说明是隔离预览而非真实迁入。
- 按派发定义的报告路径交付中文报告，准确列出 `DONE_WITH_CONCERNS` 或硬停、提交范围、红绿与逐条 Expected 对照、可复验命令/计数/日志、`Task 20: Ruling: … — … — …` 和四件套 4.5。分列隔离验证与未做的真实核心迁入、重连、安装、启停、白名单、凭据、旧方停写、接管、登录、真实 GUI 和发行；禁止声称真实管理已交付。只回报本次派发，之后保持空闲等待同段续派。
