# Baton 工作台 · 第 10 段交接报告

**本段完成了任务 23、24，2/2，计划进度 22/27。** 两项都只做了隔离开发，用的是测试密钥、存储替身和模拟私库。真实系统钥匙串、设备身份和远端私库都没有验证，真实发布明确判为未通过，默认禁用。任务 24 的结论是 DONE_WITH_CONCERNS：演练发布的放行只认存储自报的标记，不是安全边界，终审须复核。任务 4、17 仍未完成，任务 25 及以后未开始，本段没有派下一段。

## 范围、租约与授权

- 运行 `run_88dc288a93d7`，`relay-dev` 第 10 段 `ctx_2d4cfa50491e`，范围 `TASKS 23 24`，启动记录 `claude/group/x[1m]`。工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`，起点 `bb879e2`，终点 `706456a`。
- 授权依据：账本第 332–333 行的 Ruling 与 Boundary，用户只批准隔离开发。第 9 段的接手、单次释放和等待授权都没有沿用。
- 开工门禁：graphify 与 Serena 均 ACTIVE。Serena 手册返回的项目根就是本工作区，`src/workbench/contracts.ts` 的 `/parseFrame` 精确命中；钩子证据模式已核实。原始基线核对通过：活账本唯一，`Baseline scope: pnpm test` 只有一行，基线记录的 `head_sha` 为 `d09ab48`，与任务 1 的 base 一致。
- 两个开发者简报的开头都写入了本段限制：只做所列文件；不联网、不安装、不付费、不做 GUI、系统写入、真实同步或远程操作；不碰真实账号、设备、凭据或钥匙串；不记录或提交秘密；报告分开列出隔离通过和真实待验。

## 📊 阶段结束汇总

| 阶段 ID | 本阶段做了什么 | 关键产出 / 证据 | 结果 | 备注 |
|---|---|---|---|---|
| super-dev Phase 2 Task 23 | 生成可校验、可恢复的加密快照（仅隔离） | `bb879e2..f87dbaa`，1 个提交 5 个文件；[收尾 6/6](test-runs/20261214T051926Z-task23.log)；账本 336–347 | ✅ 完成 | 首次派发未启动，经用户两次决定停止后重试 |
| super-dev Phase 2 Task 24 | 私有仓库接收与唯一发布授权（只接收与预览） | `f87dbaa..706456a`，1 个提交 4 个文件；[收尾 5/5](test-runs/20261214T053603Z-task24.log)；账本 348–356 | 🟠 完成，有关注项 | 真实发布未通过、默认禁用；storeKind 放行须终审复核 |

## 任务 23：启动未确认、补发被拒、停止后重试

| 环节 | 回执 / 依据 | 结论 |
|---|---|---|
| 首次派发 | `task-step.py dispatch` 起 `task_eebb3dc0a9cf` / `ctx_e932064d8749`，`--keep-open`，回执 `a0102c12-35ec-46b6-a1a4-6be610c9cb2a`（requestId `f70317ee-de89-4bc2-ab07-27c5dc9cebd5`） | UNCONFIRMED：已输入并回车，但 30 秒内没观察到开始执行；画面输入框为空、Context 0% |
| 第一次询问 | `msg_d2b5bd245ddc` → 等待 `msg_1b366d4a753b` → 用户选「补发一次」`msg_ab5ce1e3c66a` | 补发前复核全部满足，任务说明写于派发前 3 秒，之后没有改动 |
| 唯一补发 | `send --delivery immediate`，回执 `b7d91144-779a-4ff7-a061-ec6e84c3efaf` | 被拒：`recipient_busy`、`hold=unsettled`、`effectsApplied=false`，没有发出；未再补发 |
| 第二次询问 | `msg_b11bf16c70f7` → 等待 `msg_19eea7471bfe` → 用户选「停掉后重试」`msg_c402a17e4079` | 授权一次停止、至多一次释放、一次重试 |
| 唯一停止 | `worker-stop`，回执 `08773f38-eb7c-4348-b344-3b48cde62717` | `stopped`、`closed_agent_terminal`、`ptyKilled=true`；随后 `liveness=exited` |
| 唯一释放 | `worker-release`，回执 `e85a20fc-c9cc-4ec5-b27a-3c63046f9351` | `released`；账本第 338–339 行记释放与 Ruling |
| 唯一重试 | `worker-start --task task_eebb3dc0a9cf --retry-of ctx_e932064d8749 --keep-open`，回执 `d41d01e8-5886-4dd0-a29a-c23ba1a4be8f`（request_id `54b81022-6123-478f-bd45-e2200272fe91`，收据第 5906–6003 行） | DELIVERED，`ctx_75509c6656b8` 开始工作；账本第 340–341 行 |

旧开发者从没收到任务说明，没有产生改动。每一步都只执行一次，每一步之前都复核了租约、在途、基点和画面。

## 任务 23 验收

- D2：`task-step.py check` 通过；`verify-model` 为 MATCH（`antigravity/gemini-4-neon-xhigh`）；报告结论 DONE，4.5 三项齐全；只有一条中文提交 `f87dbaa feat: 生成可校验、可恢复的加密快照`，工作树干净；有先红后绿记录，测试与 Go 各有红灯，加固时另有一轮 3 项红灯再转绿。
- 抽查：加密用 Node 内置 `aes-256-gcm`，带 `setAAD`、认证标签，解密失败统一报 `decryption-failed`；分块 AAD 绑定格式版本、快照 ID、算法、KDF、分区、序号和块数；`NewSystemKeyStore` 固定返回 `ErrSystemKeychainUnverified`，`RealKeychainVerified` 固定为 false；Vitest 用例以真实 Go 子进程离线运行 `TestLocalOnly`，逐条断言六个子测试通过，且没有 FAIL 或 SKIP。
- 段 worker 复跑：在干净提交上离线跑 Go 全量测试，exit 0，40 条 PASS，零失败和跳过（[日志](test-runs/20261214T051644Z-task23-accept-go.log)）；离线 `pnpm build` exit 0（[日志](test-runs/20261214T051644Z-task23-accept-build.log)）。
- 记账：账本第 342–347 行，含验收行、四条 Ruling（开发者三条，加一条说明 Go 结果的计证方式：`test-run.py` 不解析 Go 汇总，返回码是 4）。[Ruling 文件](super-dev-phase2-task23-rulings-seg10.md)；S5 见 `super-dev-phase2-task23-s5.jsonl`；证据门 PASS，计划已勾选。

## 任务 24 验收

- 派发：任务 23 通过后，确认同一开发者已结算、空闲、输入框为空，再用 follow_up 发送任务 24，派发 `ctx_a91a7a50c13d`，回执 `c5a70d80-5210-49bf-bf68-b852f50c0176`（requestId `ea4fda89-6cf8-4dd1-95f1-784587e19ddb`）。
- D2：`verify-model` 为 INHERITED，follow_up 链回溯到 `ctx_75509c6656b8` 已核验的启动记录；报告结论 DONE_WITH_CONCERNS，4.5 三项齐全；只有一条中文提交 `706456a feat: 实现私有仓库接收与唯一发布授权`；任务 23 的五个文件和锚点 `state.ts`、`paths.ts`、`contracts.ts` 都没被改动；工作树干净，有先红后绿记录。
- 抽查：四个文件不含任何网络或 git 远端传输；`REAL_PUBLISH_VERIFIED_FLAG` 固定为 false，默认模式 `receive-only`；接收端写操作在调用存储前就被拒绝。服务端替身 `verifyWriterAuthOnServer` 用自己的设备表校验写入身份：凭据做常量时间比较，查撤销，要求唯一活跃写者。`conditionalPublish` 独立比对 `ownerEpoch` 与 `expectedHeadOid`，不依赖客户端登记表。
- 段 worker 复跑：干净提交上离线 `pnpm build` exit 0（[日志](test-runs/20261214T053528Z-task24-accept-build.log)）。
- 记账：账本第 350–355 行，含验收行、四条 Ruling（开发者三条，加一条关注项，见下文）。[Ruling 文件](super-dev-phase2-task24-rulings-seg10.md)；S5 见 `super-dev-phase2-task24-s5.jsonl`；证据门 PASS，计划已勾选。

## 模拟通过与真实待验

**隔离环境已通过：**

- 任务 23：可携带配置只接受白名单字段，拒绝密钥、绝对路径、正文标记、端口、会话、设备授权和嵌套敏感数据，报错不回显原文；内容与配置分块分开，二进制和 Unicode 往返逐字节一致；错密钥、篡改、缺块、重排和跨快照拼接都会被拒绝；解包有资源上限；失败不落地，保留上一份有效快照；Go KeyStore 只用内存替身，句柄不可导出。
- 任务 24：默认只接收与预览，接收端所有写方法调用次数为 0，不写设备心跳；公共库、与 Magpie 同步目标重叠、空库未单独确认、共享凭据、不可撤销凭据、权限不可枚举、伪造证明或许可都会被拒绝；转移权限时先撤旧再授新，撤销失败就不授新；离线旧端带旧版本返回、版本已变化、双端竞争，都不能误写；响应不确定时先读回，不盲目重试；可以停发到没有发布者；历史快照不含设备写凭据。

**真实环境待验（未授权，未验证）：**

- 真实 macOS 系统钥匙串的存取、解锁和权限边界。
- 【待验证】真实私有 GitHub 仓库：独立设备凭据可撤销、权限可枚举、不可回退的所有者标记，以及 `expectedHeadOid` 条件更新。因此真实发布判为未通过，默认禁用。
- 真实账号、设备身份、跨机端到端同步。

## 唯一释放与零在途

1. 段末两个任务都过了 2.5，开发者 `ctx_a91a7a50c13d` 已结算、空闲，没有待处理消息。
2. 执行一次 `task-step.py release`，回执 `024bd6ba-0e38-4ca5-975b-cc2f77a8dcd1`（requestId `19ae877a-3a2a-41e6-ac23-ce4ad1c0ff9c`，收据第 6102–6121 行）：`released`、`closed_agent_terminal`。账本第 356 行记 `Dispatch: released dispatch:ctx_a91a7a50c13d`。
3. 释放后核实：`ctx_a91a7a50c13d` 为 `liveness=exited`、`terminalState=released`，`ctx_75509c6656b8` 为 `exited`；旧派发 `ctx_e932064d8749` 早已停止并释放。`relay.py status` 显示 `inflight=[]`，HEAD `706456a`，工作树干净。

## 遗留与终审关注

- 🟠 RF5：演练发布只认注入存储自报的 `storeKind === 'isolated-test-double'`（`GitHubStore#getInjectedStoreForIsolatedWrite`）。这只是防误用的开关，挡不住将来贴错标签的真实适配器。现在没有任何真实传输，所以真实发布无路可走；接入任何真实 `PrivateStore` 前，须改为不可伪造的替身登记，并另行获准实测（账本第 354 行）。
- 🟠 RF3：真实钥匙串、句柄经 Bridge 传递和桌面接线都留给任务 26 或另行授权；终审须独立复核快照 RF3 与发布 RF5。
- 🔹 同一开发者连做两项，回报时 Context 约 67%，两次验收都没发现上下文问题。
- 🔹 计划的 `go -C desktop test ./...` 无法由 `test-run.py` 计数，由段 worker 原生复跑补证（账本第 346 行）。
- 🔹 任务 4、17 仍未完成，任务 25–27 未开始；本段没有派下一段，也没有启动其他手动入口。

## 四件套 4.5 自检清单

### 📊 证据摘要

- 实际命中行（去重）：S1、S2、S5、G1。本段只验收、不改代码，所以没有命中 S4；G2 由开发者命中，记在其证据日志。
- 证据日志（hook 模式，`subagent=main`）：
  - `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-hook-main.jsonl`：本段第 11–13 行
  - `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task23-hook-main.jsonl`：25 行
  - `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task24-hook-main.jsonl`：27 行
  - `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task23-s5.jsonl`、`super-dev-phase2-task24-s5.jsonl`：各 1 行
- 开发者证据：`super-dev-phase2-task23-dev-worker.jsonl`（75 行）、`super-dev-phase2-task24-dev-worker.jsonl`（34 行）。

### ✅ 铁律合规性声明

- G1 → `super-dev-phase2-hook-main.jsonl` 第 12 行（`graphify-ready affected contracts.ts --depth 2`）
- S1 → `super-dev-phase2-hook-main.jsonl` 第 13 行；`task23-hook-main` 第 1–23 行中 18 条；`task24-hook-main` 第 1–24 行中 16 条
- S2 → `super-dev-phase2-task24-hook-main.jsonl` 第 11–23 行中 3 条（`find_referencing_symbols`）
- S5 → `super-dev-phase2-task23-s5.jsonl` 第 1 行、`super-dev-phase2-task24-s5.jsonl` 第 1 行
- NA（门禁与诊断）→ `super-dev-phase2-hook-main.jsonl` 第 11 行；`task23-hook-main` 7 条；`task24-hook-main` 8 条

### ⛔ 硬停标记

- 无硬停。任务 23 启动未确认期间按规定停下并两次询问，用户作出决定后才继续。
