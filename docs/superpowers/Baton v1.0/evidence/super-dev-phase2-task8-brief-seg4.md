# 第 4 段开发交接：仅任务 8，本机原会话启动、状态回传和 tmux 定位

本单是原简报的边界补充，不替代原简报。先独立完成四件套门禁，再 Read 原简报 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-8-brief.md`，按四步原顺序执行。工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`，基点 `2141a4c46f572e7bce77e1d9945b5eeed4cba7c2`。仅限本任务，禁止转派。主检出只使用下列计划资料和本次报告、证据，不切目录。保留用户恢复点、旧证据和排除规则。

## 开工前必读

- 活账本 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md`，读实际最新 Boundary、Ruling 及关联 Pre-flight，尤其第 5–11、23–28、140、150–153、164–165、172–175、182–186、189–193 行。第 2、3 段的例外不沿用。
- 计划根 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0`：`plans/baton-workbench-plan.md` 全局约束、共同验收、RF2、任务 8；`specs/baton-workbench-spec.md` §2、§3 A/F。该根下 `evidence/super-dev-phase2-task2-report.md` 第 12–18 行，`evidence/super-dev-relay-seg3-report.md` 第 41–62 行，`evidence/super-dev-phase2-task7-report-rework.md` 第 17–38 行。按图及 Serena 自验真实依赖和锚点。新符号不假称存在。

## 执行与停点

- 仅编写原简报列出的 3 个 execution 文件、service.ts、local.test.ts；共同验收约定的 Receipt 如首次消费确需定义，限 contracts.ts 最小兼容新增、记录理由。旧 Runner 与 AskUser 仅作语义锚点。任务 4 一直暂缓，禁止读取、复制、打包作者资产，禁止查外仓、改宿主 Hook/配置、操作 stash、手动入口、推送或合并。不要做任务 9–11。
- 【待验证】在依赖该能力之前，先通过纳入测试的最小隔离探针实证：自建私有短路径、临时 HOME/工作区，清除继承 TMUX/TMUX_PANE 和无关环境，用显式专属绝对 socket 和空配置（tmux -S … -f /dev/null）、伪交互子程序；仅本次独立测试服务，所有命令含清理都不接触默认服务，绝不附着、控制、探查、读写或记录用户真实会话与终端。只取最小身份/状态，无录屏、日志、标题或正文推断。验证独立服务退出与重连、tmux 会话和窗格往返、断开订阅不停止原任务；区分测试服务、客户端、tmux 服务及受控进程。只收回自己证明拥有的临时资源，删除走废纸篓。不要运行真实 AI CLI 会话，不读用户凭据、配置或私密日志；无副作用的本机版本/帮助不是能力或授权。真实联调、联网、付费、安装、持久化通知、界面操作、超范围改动、实际工具拒绝或前置不能证明等须停下经 Orca ask 报本段协调者并结束当前轮等待，调查、无答复、超时或自动提示不能代替授权。
- 只允许服务端受控注册的程序和参数，不能接受 UI 任意命令或拼 Shell；认证只在当前尝试，秘密不进参数、日志、报告或仓库。尊重本机 backend、fresh 首次派发权和不可重发、原项目/运行/任务/尝试及 ownerEpoch、精确服务/会话/窗格和进程代次。不能用旧帧、先前实例、任意自报身份或进程存活当可信结果；显式取消缺停止证据不解锁。订阅与每尝试鉴别隔离，不放宽任务 2 协议或任务 7 的验证。无唯一证据不自动跳转，区分用户主动进入原会话、按 ID 恢复、无头回原协调会话与未定位。夹具只证实本机机制，不代表任一种真实用户 CLI 已接入。
- 按 dev-worker.md 和 TDD 组件执行，进程内 `export PATH="/usr/local/bin:$PATH"`，禁止自动下载。所有测试只走 `test-run.py run --scope focused`，标签 `task8-red`、`task8-green`、`task8-iter` 等；原命令 `pnpm exec vitest run tests/workbench/local.test.ts`。先见 paneReuse 等具名业务断言红灯，导入失败不算。验证误绑定、两个候选、未知进程、错误身份与重放、服务断线重连和原任务存活，补受影响的 IPC / 恢复聚焦回归、单独构建；不跑整套或 task-done。验证通过后仅提交本任务变更，中文本地提交，复核干净树、定义引用和诊断，按指定路径写中文报告并回报。报告分别列真实隔离实验、红绿日志及数目、未获准或未证实能力、裁决、四件套证据物理行号，只认本次派发之后的新证据。本段负责 D2、S5、finish 和放行，不改账本与计划。

Placement: this machine (local), 用户指定本机当前工作区。
