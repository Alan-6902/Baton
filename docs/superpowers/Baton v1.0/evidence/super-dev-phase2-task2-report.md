# Task 2：让独立任务服务与窗口安全重连

**结论：DONE**。真实临时 Unix socket、独立 Node 进程、每连接握手、并发去重、重连订阅及快照恢复共 15/15 通过。四个文件严格类型检查通过，提交后均无错误或警告，工作区干净。窗口用真实套接字客户端模拟；未把这些结果当成 Go/Wails 或真实执行器验收。

## 提交与隔离

- `feature/v1.0`：`df797d6..809d0ca`，HEAD `809d0ca4b8cda94af8673980176e237e26189173`，主题 `feat: 让独立任务服务与窗口安全重连`。
- `git diff --name-status -z --find-renames df797d69a4015264ff1acaee588363e1f62634cd HEAD` 仅新增 `src/workbench/ipc.ts`、`src/workbench/service.ts`、`src/workbench/storage.ts`、`tests/workbench/ipc.test.ts`，共 655 行。`git diff --check` 通过，旧 `src/core`、`src/cli.ts`、任务 1 的 `contracts.ts` 无差异；提交后 `git status --short --branch --untracked-files=all` 只有分支行。
- 同一终端、工作区与 `follow_up` 派发，`task_f9332dacc396` / `ctx_5fefcc0a5b6e`；执行模型 `codex/gpt-6.3-astra[1m]`。Orca current/show 均为 local、`/Users/ma/cache/AI/Baton/.worktrees/v1.0`。
- 未操作用户 stash、排除规则、主检出源码、宿主配置、计划、规格或账本。恢复点 `d17c2e87d2f618fb0268669be6a4d7bcc80ac639` 按账本保留给原协调者。七轮实际测试创建的 89 个临时目录已按创建时间、文件构成和数量核对后整体移到 `/Users/ma/.Trash/baton-test-ipc-20261212T101731Z`。未推送，未运行真实库、整套回归、打包或 `task-done`。

## 给任务 3 的本机接口

- 入口：Node 26 启动编译后的 `dist/workbench/service.js <绝对私有目录> [--bootstrap-fd3]`。本轮用 Node 26 的 `--import tsx` 实跑对应 TS 入口，单独 import 不启动。目录须属当前用户、权限 0700；`workbench.sock` 和 32 字节原始随机 `workbench.key` 均为 0600。首次启动可由父进程专用管道 FD 3 读到原始 32 字节，服务写完即关闭该管道，不能用 stdout、命令行或前端参数递交密钥。重连应检查目录、socket 和凭据归属及类型，使用受限凭据，不因断线启动第二个服务。实际 macOS 路径需给同目录临时绑定名留空间（含分隔符 18 字节，完整地址最多 103 字节）。
- 线协议为每行一条 UTF-8 JSON，单条请求上限 4096 字节。连接后服务发送 `{version:1, challenge:<64位小写十六进制>}`。本机桥接端返回 `{version:1, action:'hello', proof:<小写十六进制>}`，证明是以原始密钥对 UTF-8 字节串 `baton:1:<challenge>` 计算 HMAC-SHA256。成功返回 `{version:1, ok:true}`，不能复用上一连接的证明。客户端不能声明身份或权限。
- 请求 `{version:1, requestId:<UUID>, action:'health'|'subscribe', params:{}}`；仅订阅可选 `params.runId`。成功返回 `{version:1, requestId, ok:true}`；失败仅返回 `{version:1, ok:false, error:'rejected'}` 并断开。订阅事件 `{version:1, event:'status', frame:<StatusFrame>}`。只传已验证的帧，窗口断开只撤销本连接的订阅；新连接重放相同订阅可重新绑定，不会重复执行原登记动作。
- 实例内共享进行中的操作与最近 1024 个已完成只读请求，按 ID 加操作和参数比对，冲突拒绝。这不是跨进程、永久的业务派发幂等；后续写操作仍须按计划持久化认领/尝试。服务只使用已有私有目录的用户信任边界，不声称隔离同一系统用户的其他进程。
- `replaceSnapshot(path, {version:1, generation, runId, frames})` 面向受信的服务端路径，非 IPC 的文件入口。单实例内按路径串行，代次为严格递增的正安全整数；受限临时文件同步后同目录换名、同步父目录，读取校验版本、代次、运行归属、任务 1 状态帧及 SHA-256。只读不建目录。失败后不从未提交临时文件恢复，已有损坏、换运行、软链均拒绝覆盖。

## 测试运行与 RED → GREEN

所有测试先在进程内 `export PATH="/usr/local/bin:$PATH"`。实测 pnpm `10.23.0`、`pnpm exec node` 为 `/usr/local/bin/node v26.5.0 arm64`。由 `test-run.py run --scope focused` 指定代码与计划根，执行 `pnpm exec vitest run tests/workbench/ipc.test.ts`，无基线豁免。

日志目录：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/`。

| 日志 | 结果与原因 |
| --- | --- |
| `20261212T100626Z-task2-red.log` | 测试先行，exit 1，`ERR_MODULE_NOT_FOUND`，未收集用例，不作为断言红灯。 |
| `20261212T100822Z-task2-red.log` | 10 项中 3 项失败。重复请求执行 3 次、订阅重登 2 次、旧代次覆盖成功。 |
| `20261212T101011Z-task2-iter.log` | 10 项中 1 项失败。共享进行中结果和最近结果后仅剩旧代次覆盖。 |
| `20261212T101106Z-task2-red.log` | 12 项中 3 项失败。补测证实同代次并发两次成功、损坏文件被覆盖，连同旧代次都由替换前缺少串行校验导致。 |
| `20261212T101156Z-task2-green.log` | 12/12 通过；已按路径串行校验和替换。 |
| `20261212T101432Z-task2-red.log` | 15 项中 1 项失败。读取不存在的状态时因共用建目录函数而写了目录；分片、导入和旧地址保护用例正常。 |
| `20261212T101459Z-task2-green.log` | 15/15 通过；已拆开检查和创建目录。 |
| `20261212T101730Z-task2-green.log` | 最终 15/15，失败、错误、跳过均为 0，exit 0。复核归属、收回异常连接、共用运行 ID 校验后仍通过。 |

静态检查：`pnpm exec tsc --noEmit --strict --target ES2023 --module NodeNext --moduleResolution NodeNext --skipLibCheck src/workbench/{service,ipc,storage}.ts tests/workbench/ipc.test.ts`。初次测试夹具使用 ES2024 `Promise.withResolvers`、子进程流未收窄，出现 TS2550、TS18047、TS2504。改用 ES2023 Promise、确定的管道和 Readable 检查，未修改编译配置；最终退出 0，`TypeScript: No errors found`。

## Expected 对照

- 真实并发启动仅一个监听者。当已有同名文件、活动 socket 或归属不明的失效 socket 时拒绝抢占；关闭仅收回本实例记录的设备号和 inode 对应的 socket，保留替换物。没有直接复用旧 `CoreServer` 的工具授权、过期地址处理或 CLI 生命周期。独占的公开地址承担单实例入口；异常退出后无归属证据时保守拒绝，不自动删除旧地址。
- 每条连接挑战不同，拒绝无握手、错版本、错凭据、证明重放、客户端身份字段、未知动作、命令和路径。隔离进程测试实际读 FD 3、对照受限文件、重连并核对标准输出及错误输出为空。仅导入不监听、不创建凭据。
- 同号并发、重连与不同动作冲突均验证；断线后服务仍可接受连接，订阅只收该运行的后续帧，污染帧被拒绝。回调异常及非协议内容不回显。实际执行器接入按后续任务单独验收。
- 快照文件读写为真实文件系统操作，仅在换名处注入一次中断，验证旧快照完整且后续写入能恢复；另验损坏、截断、非法代次、跨运行、同代次竞争、软链和嵌套正文。非实际断电演练。

**Task 2: Ruling:** 无计划或规格冲突。受限启动文件配合专用 FD 3，启动失败不猜旧地址归属。当前只注册只读健康检查与订阅，权限或业务派发不能由当前缓存替代。未提前接入 Go、JS、Wails 或外部执行方。

**Phase 3 兼容边界 / 兼容用例 / final-suite**：不适用，本次为 Phase 2 Task 2；旧 CLI 同名路径保留及源码无差异已核对。

## 📊 证据摘要

P.1 重新核对并设置 `super-dev 2 2`。P.3 `probe=hook`，`SINCE=2026-12-12T09:59:30Z`，`hook-seen` 与 `graphify query --help` 均退出 0。P.5 `declare 2 --serena ok --graphify ok --iron-law excerpt` 成功，两者 ACTIVE，证据 hook。

Serena 第 19 行 `initial_instructions` 明确返回激活项目 `v1.0`、绝对根 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，canonical 比对与 Git 根、当前目录一致，语言为 typescript、markdown。无 `get_current_config`。第 21 行 `find_symbol(relative_path=src/core/enums.ts, name_path_pattern=/NODE_STATES, include_info=true, max_matches=1)` 返回唯一六状态元组；非仅手册场景，已由激活元数据确认项目根，输出无 `Source` URI，不伪造 `file://`。

`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task2-hook-main.jsonl` 回报前共 134 行，本轮第 19–134 行共 116 条，未采用旧的 1–18 行。实质命中 S1、S2、S4、S5（提交后自检）、G1、G2、G6；S3 为 hook 对引用的自动共标。未另写 hook 事实。

## ✅ 铁律合规性声明

- G1 → 22、24–25、38、106–108；G2 → 23。G6 → 106 的 `output_excerpt` 自动更新 4 个新增文件，主标签 G1，未用 LLM。
- S1 → 21、26–28、31–32、34–36、40–47、49–50、53、57、63–65、76–78、81–82、84、92–94、109–110、115–124、129、134。
- S2 → 29–30、33、37、39、48、51–52、58、66–67、75、79–80、83、85–86、95–96、125–128、130–133。S3 同行自动共标，未独立进行多跳追踪。
- S4 → 54、68–69、87–88、90、97、102。另有行内 `replace_content` → 55–56、59–62、70、89、91、98–101、103–105，hook 未单列标签。
- S5 提交后自检 → 109–134。四个文件的概览齐全，`get_diagnostics_for_file(min_severity=2)` 第 111–114 行均 `{}`。第 117–124 行核心定义与目标签名一致。第 125–133 行可见 `main→serveWorkbench`、`receive→acceptRequest`、`commitSnapshot→readSnapshot`、订阅及存储共用运行 ID 校验与 `parseFrame`。`replaceSnapshot` 的生产引用正常为空，因 `tsconfig.json` 只含 `src`，第 129、134 行由测试 `find_declaration` 确认 `serveWorkbench` 和 `replaceSnapshot` 指向正确源码。正式 S5 由协调会话验收，不替代其任务完成记录。

## ⛔ 硬停标记

无硬停。未进入任务 3；依账本第 14 行，任务 3 前仍须由协调会话核实 Go、JS 的原生 Serena 能力。
