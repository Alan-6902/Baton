# Baton 工作台 · 第 11 段交接报告

**本段完成了任务 25、26、27，3/3，计划进度 25/27。** 三项都只做了隔离开发：合成清单、测试专属临时目录、Task 24 的独立模拟私库，以及桌面三页的替身。真实私库、新机、设备身份、系统钥匙串、真实窗口和真实发布都没有验证，保持默认禁用。三项结论都是 DONE_WITH_CONCERNS。任务 26 经原协调者裁决（选 A）在计划 8 个文件外多改了 4 个伴随文件。任务 27 对本机包的判定是“本地可运行、真机验收未完成”，不可分发，也没有自动发布。任务 4、17 仍未完成；本段没有派下一段，也没有进入 Phase 3。

## 范围、租约与授权

- 运行 `run_88dc288a93d7`，`relay-dev` 第 11 段 `ctx_120a795286e6`，范围 `TASKS 25 26 27`，启动记录 `claude/group/x[1m]`。工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`，起点 `706456a`，终点 `4f5d070`。
- 授权依据：账本第 358–359 行的 Ruling 与 Boundary，用户只批准“三项隔离开发”。第 10 段的补发、停止、释放和重试授权都没有沿用。
- 开工门禁：graphify 与 Serena 均 ACTIVE。Serena 手册返回的活动项目就是本工作区，`src/workbench/contracts.ts` 的 `/parseFrame` 精确命中；钩子证据模式已核实（`task25-hook-main` 第 1–3 行）。原始基线核对通过：活账本唯一，`Baseline scope: pnpm test` 只有一行，基线记录的 `head_sha` 为 `d09ab48`，与任务 1 的 base 一致。
- 每份开发者简报的开头都写入了本段限制：只改计划所列文件；不联网、不安装、不付费、不做真实同步、系统写入、GUI 或跨仓操作；不碰任务 4、17；不转派，也不自行重试、补发、停止或释放；报告分开列出模拟通过和真实待验。

## 📊 阶段结束汇总

| 阶段 ID | 本阶段做了什么 | 关键产出 / 证据 | 结果 | 备注 |
|---|---|---|---|---|
| super-dev Phase 2 Task 25 | 从新设备恢复并保留本地差异（仅隔离） | `706456a..0898cc2`，1 个提交 4 个文件；[收尾 11/11](test-runs/20261214T061224Z-task25.log)；账本 363–369 | 🟠 完成，有关注项 | 互斥只覆盖单个服务进程 |
| super-dev Phase 2 Task 26 | 用替身把知识、同步、设备三页接入桌面 | `0898cc2..ab42eea`，2 个提交 12 个文件；[收尾 5/5](test-runs/20261214T064233Z-task26.log)；账本 370–377 | 🟠 完成，有关注项 | 范围按裁决 A 扩到 4 个伴随文件；ipc.ts 新增条目须终审复核 |
| super-dev Phase 2 Task 27 | 本机测试包失败即阻断的发行核验 | `ab42eea..4f5d070`，1 个提交 6 个文件；[收尾 10/10](test-runs/20261214T070352Z-task27.log)；账本 378–384 | 🟠 完成，有关注项 | 判不可分发；证据文件的可信边界须终审复核 |

## 任务 25 验收

- 派发：`task-step.py dispatch` 起 `task_13a633ec8361` / `ctx_cde9040623ba`，`--keep-open`（回执 `keptOpen=true`），回执 `dfd6e3c4-62aa-476f-9a6e-b1c37d9d49b4`（requestId `dc223817-dea3-4cf1-9931-1510c1c1f9c4`），DELIVERED。
- D2：`verify-model` 为 MATCH（`antigravity/gemini-4-neon-xhigh`）；报告结论 DONE_WITH_CONCERNS，4.5 三项齐全；只有一条中文提交 `0898cc2 feat: 从新设备恢复并保留本地差异`，只新增计划的 4 个文件，工作树干净；先红（模块缺失）后绿 11/11，聚焦回归 121/121。
- 抽查：`syncOnce` 在暂停和没有账号时直接返回；互斥在第一个 `await` 之前同步检查并占用 `ACTIVE_SYNC_MUTEXES`；远端只调用只读的 `receiveSnapshot`；整份认证失败不落地。三份源码 Serena 诊断为空。
- 记账：账本第 364–369 行，含验收行和四条 Ruling（开发者三条，加一条段 worker 验收说明）；S5 见 `super-dev-phase2-task25-s5.jsonl`；证据门 PASS，计划已勾选。

## 任务 26：范围冲突、裁决与验收

| 环节 | 消息 / 回执 | 结论 |
|---|---|---|
| 续派 | `send` follow_up，`ctx_3c10e7c4732a`，回执 `78ca6762-156f-41ee-8063-af65b9c2a474`（requestId `a9713af9-30fb-4645-8913-1d953043f633`） | 派前确认开发者已结算、空闲、终端保留；DELIVERED |
| 开发者提问 | `msg_16f354e56bda` | 只改 8 个文件做不成：main.go 内嵌清单、runtime.lock.json 动作锁、ipc.ts 动作白名单。我用 Serena 与原文逐项核实属实 |
| 先回复等待 | `msg_63d22bb23920` | 让开发者不改文件、不自选方案 |
| 上报原协调者 | `msg_b3296bdbd33a`（选项 A/B/C） | 超出用户批准的 8 文件边界，段 worker 无权放宽 |
| 裁决 | `msg_a24ec78dd9da` | 选 A：放行 main.go、runtime.lock.json、ipc.ts、bridge_test.go，只做最小显式白名单同步；先记 Ruling（账本第 372 行） |
| 转达裁决 | 回复同一问题被拒：`answer_conflict`（requestId `95ff83b0-b733-41c6-8f09-1edde690698d`），一个问题只接受一个答复；按 Orca 升级提示改用 `send --to dispatch:ctx_3c10e7c4732a`，`msg_a05072b04b8b`（回执 `a2e2f564-6e45-4e10-8ada-5c322e210614`） | 原样转达，没有新建派发；开发者被唤醒后开工 |

开发者等待期间，Orca 曾提示“结束回合但没有 worker_done”（`msg_rest_e305ce946e98f156681d2afa`）。这是按指示等待的正常结果，没有停止或重派。

- D2：`verify-model` 为 INHERITED（follow_up 链回溯到 `ctx_cde9040623ba` 已核验的启动记录）；报告 DONE_WITH_CONCERNS，4.5 三项齐全；两条中文提交 `30e7cda`、`ab42eea`，共 12 个文件（计划 8 个加放行 4 个），工作树干净；先红（模块缺失）后绿 5/5，聚焦回归 92/92。
- 四个伴随文件逐一核对：main.go 只在 `//go:embed` 与 `windowAssets` 各加三项；runtime.lock.json 只追加 6 个动作，与 `allowedActions` 一致；bridge_test.go 0 行删除，只新增 `TestPrivateSetupBridgeScope`；ipc.ts 0 行删除，但除 `DESKTOP_ACTIONS` 外，还在 `request` 判别联合里给 6 个新动作加了严格条目，并新增 6 组枚举、3 个正则 schema 和 6 个错误码（见关注项）。
- 其余边界：service.ts 没有新增 import，四文件编译锁保持；任务 18 流程入口的 `workflow-not-connected` 双端阻断仍在；新增行里没有任务 17 路径、`innerHTML`、前端存储调用或外部链接。
- 段 worker 复跑：干净提交 `ab42eea` 上原生离线 Go 全量 exit 0，43 条 PASS，零失败、跳过和链接告警（[日志](test-runs/20261214T064047Z-task26-accept-go.log)）；离线 `pnpm build` exit 0（[日志](test-runs/20261214T064047Z-task26-accept-build.log)）。开发者自带的 `-verbose` 日志没有经 `test-run.py` 记账，不作计证。
- 记账：账本第 373–377 行，含验收行和三条 Ruling；S5 见 `super-dev-phase2-task26-s5.jsonl`；证据门 PASS，计划已勾选。

## 任务 27 验收

- 派发：任务 26 通过后，确认同一开发者已结算、空闲，再 follow_up 发送任务 27，`ctx_b8c7f3fee937`，回执 `346c289b-e657-490d-9e34-f00fe9c8969a`（requestId `bb07d6e2-6f45-4df9-ae88-b3514686956e`）。
- D2：`verify-model` 为 INHERITED；报告 DONE_WITH_CONCERNS，4.5 三项齐全；一条中文提交 `4f5d070 feat: 验收本机测试包并核验发行条件`，只改计划的 6 个文件，工作树干净；先红（模块缺失，再空骨架 10 条断言全红）后绿 10/10，聚焦回归 33/33。
- 抽查：NOTICE.md 原 3190 行逐字节不变（含第 605 行），原文没有来源标题，`## 来源` 追加在末尾；package.json 只加 `workbench:release-check` 脚本；package.mjs 删的 11 行是改为导出和加严 `stagePlist`，没有放宽；release-check.mjs 拒绝 `--sign`、`-s`、`--remove-signature`、`--force`，`stapler validate` 只在 `allowStaplerCheck` 时运行，本段没运行；默认证据把任务 4、17 记为未完成、实机全部待验、未公证，只有零阻断项才可能判可分发。
- 本机包只读核验（开发者[原始日志](test-runs/20261214T065827Z-task27-readonly-verify.log)）：整包 `codesign --verify --deep --strict` 与 `spctl --assess` 均 exit 1（未签名测试包，符合预期）；`Helpers/node` 验签 exit 0；`pnpm workbench:release-check` exit 2，`distributable=false`、`autoPublished=false`。打包日志见 [package](test-runs/20261214T065756Z-task27-package.log)。
- 段 worker 复跑：干净提交 `4f5d070` 上原生离线 Go 全量 exit 0，43 条 PASS，零失败、跳过和链接告警（[日志](test-runs/20261214T070148Z-task27-accept-go.log)）；离线 `pnpm build` exit 0（[日志](test-runs/20261214T070148Z-task27-accept-build.log)）。
- 记账：账本第 380–384 行，含验收行和三条 Ruling；S5 见 `super-dev-phase2-task27-s5.jsonl`；证据门 PASS，计划已勾选。

## 模拟通过与真实待验

**隔离环境已通过：**

- 任务 25：未改接收、本地新增、双改、远端删除、多检出、同名 Vault、下载中断都按规则处理，冲突保留两份或写删除标记，不静默覆盖；未绑定只暂存；目标改名、改根或同路径替换会阻断自动恢复；路径穿越、绝对路径、越界软链和准入配置路径都被拦截；部分失败按来源重试，失败来源不推进基线；切换发布端先预览，不自动发布本地差异；定时操作互斥、可暂停，没有账号不启动；模拟私库远端写入次数为 0。
- 任务 26：不连私库也能用内置流程说明和桌面工作台；首次只接收，未解密不应用；恢复、冲突、中断按来源分别呈现；恢复后要求重做环境检查，不把同步成功当作 Agent 已配置；发布权只认远端独占证明；切换设备不迁移 Serena 登记或本机授权；密码不进 localStorage、sessionStorage、IndexedDB、cookie、URL、错误详情或诊断，Go 侧也拦截密码投影。
- 任务 27：本机离线打包产物为 arm64，Go 模块、Node、zod 与版本锁一致；漏签子组件、调试标识、缺版本或许可证、捆绑作者路径、缺公证、模拟数据顶替实测、任务 4/17 未完成都会判不可分发。

**真实环境待验（未授权，未验证）：**

- 真实私有 GitHub 仓库、真实新机首次连接、真实设备身份切换、系统钥匙串与定时长跑。
- 真实窗口渲染与人工操作（本段没有启动应用或点击窗口）。
- Developer ID 签名、Hardened Runtime、公证、装订，以及 7 项独立实机验收：Apple Silicon 新机、已有配置机、原服务停用与重登、四种 CLI、无 Orca 双审和直接 Orca、知识恢复、旧 CLI/TUI 兼容。
- 任务 4、17 未完成；交付整套 `pnpm test` 由原协调者执行。

## 唯一释放与零在途

1. 段末三个任务都过了 2.5，开发者 `ctx_b8c7f3fee937` 已结算、空闲。
2. 执行一次 `task-step.py release`，回执 `ee0ab741-489f-4751-b856-fc6949394c72`（requestId `e229d8a2-5b50-4e6b-acb1-46df8c55a2f0`）：`released`、`closed_agent_terminal`。账本第 385 行记 `Dispatch: released dispatch:ctx_b8c7f3fee937`。
3. 释放后核实：`ctx_b8c7f3fee937` 为 `liveness=exited`、`terminalState=released`，`ctx_3c10e7c4732a`、`ctx_cde9040623ba` 均为 `exited`；`relay.py status` 显示 `inflight=[]`，HEAD `4f5d070`，工作树干净。

## 遗留与终审关注

- 🟠 任务 26 的 ipc.ts 超出放行原文“只在 DESKTOP_ACTIONS 里登记动作名”：`request` 判别联合不加条目，新动作就会在解析时被拒，所以另增了严格参数条目和 6 个错误码，全部为新增、0 行删除。段 worker 判为必需的显式登记并记 Ruling（账本第 375 行），终审须复核是否超出放行口径。
- 🟠 任务 27 的证据边界：未授权时，公证与装订状态直接取证据文件，不跑 stapler 实测；任务 4、17 完成度与实机结果也取自证据文件，只做形式校验。签名与 Gatekeeper 由真实只读命令核验，所以当前未签名包无论如何都被阻断；但“伪造证据文件 + 真实签名且通过 Gatekeeper 的应用”可能被判可分发（账本第 382 行）。
- 🟠 任务 25 的定时同步互斥只在单个服务进程内，跨进程靠任务 2 的单实例（账本第 367–368 行）。
- 🔹 ipc.ts 的导入方很多（图谱回查，`relay-seg11` 第 1 行）。本段聚焦回归覆盖了 desktop、shell、ipc、private-setup、serena-manager、takeover 等测试，board、local、no-orca、snapshot、project 这几份没有跑，留给原协调者的交付整套。
- 🔹 `go -C desktop test ./...` 无法由 `test-run.py` 计数（返回 4），任务 26、27 都由段 worker 原生复跑补证（账本第 376、383 行）。
- 🔹 打包按既有 `replaceBundle` 逻辑把旧的 `build/workbench/Baton.app` 移进了废纸篓（`~/.Trash/Baton.app.2026-12-14T065808399Z`），此外没有系统写入。
- 🔹 流程备注：用“等待”回复开发者的提问会占掉这个问题唯一的答复，之后的裁决只能改用 `send --to dispatch:<id>` 转达。
- 🔹 任务 4、17 仍未完成；本段没有派下一段，也没有启动其他手动入口或进入 Phase 3。

## 四件套 4.5 自检清单

### 📊 证据摘要

- 实际命中行（去重）：S1、S2、S5、G1、G2。本段只验收、不改代码，所以没有命中 S4（任务 27 的开发者命中了 S4，记在其证据日志）。
- 证据日志：
  - `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task25-hook-main.jsonl`：15 行（hook）
  - `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task26-hook-main.jsonl`：22 行（hook）
  - `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task27-hook-main.jsonl`：18 行（hook）
  - `super-dev-phase2-task25-s5.jsonl`、`super-dev-phase2-task26-s5.jsonl`、`super-dev-phase2-task27-s5.jsonl`：各 1 行
  - `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-relay-seg11.jsonl`：3 行（手写。段末图查询放在 bash 脚本里执行，钩子只看到包装命令，按 P.3 退回手写补记）
- 开发者证据：`super-dev-phase2-task25-dev-worker.jsonl`（83 行）、`task26`（55 行）、`task27`（32 行）。

### ✅ 铁律合规性声明

- S1 → `task25-hook-main` 第 3–10 行；`task26-hook-main` 第 1–15 行；`task27-hook-main` 第 1–12、14–16 行
- S2 → `task25-hook-main` 第 11–12 行；`task26-hook-main` 第 16–18 行；`task27-hook-main` 第 13 行
- S5 → `task25-s5`、`task26-s5`、`task27-s5` 各第 1 行
- G1 → `relay-seg11` 第 1–2 行（`graphify-ready affected ipc.ts --depth 2`、`restore.ts --depth 2`）
- G2 → `relay-seg11` 第 3 行（`graphify explain release-check.mjs`）
- NA（门禁与诊断）→ `task25-hook-main` 第 1–2、13–15 行；`task26-hook-main` 第 19–22 行；`task27-hook-main` 第 17–18 行

### ⛔ 硬停标记

- 无硬停。任务 26 需要超出 8 文件边界时停下上报，等原协调者裁决后才继续。
