# 第 5 段 · 任务 11 接手与最终验收

**DONE_WITH_CONCERNS：D3 降级完成，仅隔离范围。** 2026-12-13 UTC；计划已写回 3/3，总进度 10/27。任务 4 仍 0/4。真实 CLI、真实无 Orca 团队联调、窗口切换、作者资产均未获准或未实证。该结果不能代替端到端、发行或整套交付回归。计划任务 12 是对接 Orca 原生协调会话，任务 13 是 Magpie 公共资源入口，以计划原文为准，非返工报告第 97 行的描述。

## 提交和授权

- `feature/v1.0`，`/Users/ma/cache/AI/Baton/.worktrees/v1.0`。原任务 `ba806fe2c9b3af9f93f0c51f9328cc1e08feee6d..7966f81cdbc07f5b7cae62cc13827a9ab4afec0d`，3 个中文本地提交，5 个 TS 文件，+5703/−3，`git diff --check` 通过，无删除或改名。计划原基线仍为 `d09ab486e7da74110366d639380c73274c6f6dec` / `pnpm test`；未改搁置点与排除规则。
- 初交 `83cf2e977eaa9c916fb001753154c9cae6b55894`，`task_13640fd5726a / ctx_b535d51f3773`，实核 `MATCH`。见[原报告](super-dev-phase2-task11-report.md)。6 次搭建夹具后，01:09:44 的 8 个失败主要是待实现接口，未逐一证明业务；初交 24/24 及 151/151 仍漏清理、显式转派、授权内容和并发控制。01:20:13 构建曾报 TS2724，独立复核初交提交编译通过。
- 唯一返工 `3c3f15804923d9847eb9aa113f38a9fb67c9c017`，`task_794a97e767ab / ctx_21a1c903cae6`，同进程 `follow_up`，实核 `INHERITED antigravity/gemini-4-neon-xhigh`。见[返工报告](super-dev-phase2-task11-report-rework.md)。01:32:04 和 01:34:26 分别有 2 个合成清理失败与 4 个行为失败；01:47:48 原有 `closing during config preparation never spawns a runner` 曾得到 1 而非 0，之后重复通过，未改旧用例，不宣称已查明偶发原因。01:50:23、01:50:30 在返工提交上分别 30/30、151/151，但本段独立[冷恢复对照](test-runs/20261213T015558Z-task11-seg5-mode-recovery.log)在策略丢失时多启 dev，Node 原生 1 过 1 败，运行器未识别数量，故仅为诊断。两个自建诊断目录 `b11d2-lCycTE` 和 `b11d2-RFKmXR` 已移至废纸篓。
- `msg_dd77fe256593` 提问，按 `msg_3fa29f90fe60` 等待；`msg_b6a51706147d` 授权仅本段接手任务 11，`msg_8c32a4d336a8` 要求额度恢复后由断点继续。`relay.py check` 及状态核实原租约 `ctx_a77471889fa2`，仅原返工在保留清单；原跳 completed/succeeded/settled，撤权与完成同为 01:52:12.077Z。原工作区、paneKey `2e3ea415-3e63-4c7e-bd0e-ce0ac62e3939:e5a1aae8-6fad-49df-97e4-f03d97dcf9e5`、进程 `@@3921f813:4ef686d0-37c2-47a5-9cde-8eb745849685` 与最后一次 done `1797126758513` 一致，无转交。中断后投影 `stale_status` 不当成退出；完整清单 21 项中仅本段正在执行。复核账本 227 行、原两文件差异、初始红灯及接手证据后续做。开发者保留、未释放、未重复派出；未冒记 accepted。
- 本段 `claude/codex/gpt-6.3-astra[1m]` 接手 `3c3f158..7966f81` 只改 `src/workbench/execution/coordinator.ts` 和 `tests/workbench/no-orca.test.ts`，+288/−93。实施与复核不独立，须由终审复查。[裁决](super-dev-phase2-task11-rulings-seg5.md)与活账本 227–230 行。没有推送、合并、安装或修改真实配置。

## 接手测试与结论

所有用例均通过 `test-run.py --scope focused` 运行，Node 26.5.0 arm64，pnpm 10.23.0，离线。时间均为 UTC，实际命令、HEAD 和状态见[测试记录](super-dev-test-runs.jsonl)。

| 证据 | 复现与修复 | 复验 |
|---|---|---|
| [02:05:34](test-runs/20261213T020534Z-task11-seg5-cleanup-red.log) | 纯合成句柄的 error 使跟踪数变成 0；两次超时后错误返回已回收。只以句柄 exit/close 或明确退出状态判定，未证实时恢复 PATH、报错并保留句柄及目录。无裸 PID 信号。 | [02:06:15](test-runs/20261213T020615Z-task11-seg5-cleanup-green.log) 4/4，14 项过滤，之后才运行隔离集成；测试自建沙箱以随机后缀移入废纸篓。 |
| [02:08:53](test-runs/20261213T020853Z-task11-seg5-red.log) | 41 项 7 败。丢文件、丢单项、先到回报均能误放行；旧证明获批，失败发起方仍可批准，签名与验签跨等待分别观察到 changed 和 task-not-found。实施权限检查前保存不可变身份与签名载荷，统一核验原尝试是否失败或取消。未知运行策略无自动启动或授权，早到事件先加载原策略。 | 恢复断点后 [05:25:50](test-runs/20261213T052550Z-task11-seg5-iter.log) 41/41。 |
| [05:27:09](test-runs/20261213T052709Z-task11-seg5-compat-red.log) | 额外兼容测试复现首次签名被拒 `replay-detected`。仅存储可证为空才用默认代次；有存量或无法证实首建且文件缺失时换代，正常重启按原代次递增；无模式的旧运行即使用新证明也拒绝，损坏不覆写。 | [05:27:49](test-runs/20261213T052749Z-task11-seg5-compat-green.log) 10/10，18 项过滤。 |
| 提交前 | [05:28:21](test-runs/20261213T052821Z-task11-seg5-green.log) 原聚焦 42/42；[05:28:29](test-runs/20261213T052829Z-task11-seg5-regression.log) 8 组 148/148。 | 构建、严格 TS 与 diff 检查通过。 |
| 干净提交 `7966f81` | [05:29:29](test-runs/20261213T052929Z-task11-seg5-regression.log) 契约、IPC、调度图、认领、恢复、本机执行、四种适配共 148/148；[05:31:14](test-runs/20261213T053114Z-task11.log) `finish` 原聚焦 `pnpm exec vitest run tests/workbench/no-orca.test.ts tests/e2e/final-regressions.test.ts` 42/42。 | 合计 190，均 dirty=false、零失败/错误/跳过。独立 `pnpm build` 及 `pnpm exec tsc --noEmit --target ES2023 --module NodeNext --moduleResolution NodeNext --strict --esModuleInterop --skipLibCheck tests/workbench/no-orca.test.ts` 退出 0。未重跑原 151 中的 3 个桌面壳测试，不将原记录算到新提交。 |

**逐项对照**：无 Orca 合成主会话、开发、两条独立复核和唯一汇合正常；等待用户仅由原会话继续，失败或不明状态不越权放行。授权交接不凭自报 Ref 或权限；登记与解析限定真实根，签名绑定目标。取消、显式重试、并发限制、重连以及手动和自动路径均经用例覆盖。共享入口：推进、人工批准后、确认取消后、回报结算、重新关联均使用同一策略；六个证明入口在等待前取快照。排除“必须一律关闭自动推进”和“进程活着就是有效批准”；正常自动分支、合法完成规划的协调会话、首建默认签名和损坏拒绝路径均通过。未验证真实模型、原生 UI 返回、物理故障或实际发行资产；不能据此批准第三方接入。策略丢失的旧运行需要后续人工核实，并不自动重建权限。

## 📊 证据摘要

- `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task11-hook-main.jsonl` 共 326 行。本段用 16–205、216–326 共 301 行；216–268 接手至断点，269–326 恢复；排除 1–15 旧版、206–215 非本段。Serena 直接声明当前工作区，精确 `/parseFrame` 正常，无可选 Source URI；同名 attachCoordinator 依据候选 `[0]` 消歧。图谱更新仅 AST，无 LLM。
- `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task11-dev-worker.jsonl` 共 217 行，初交 1–151 和返工 152–217；开发者逐行映射见两份报告，自动镜像不重复统计。
- `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task11-s5.jsonl` 1 行。`git diff --name-status -z --find-renames ba806fe… HEAD`：新增协调器、交接与测试，修改本机执行及服务共 5 文件，未删除或改名；共享后端 5 个概览、9 个定义、7 个引用、5 个诊断全部吻合，诊断均 `{}`。`finish` 返回 `task_done=recorded evidence=PASS plan=updated s5=recorded`，再次执行证据门通过；脚本显示的 750 行包含旧记录和镜像，不等于本段行数。

## ✅ 铁律合规性声明

以下是本段 hook-main 物理行；复合图查询按实际命令归属。G6 为 graphify-ready 实际增量更新。S2 自动共标 S3，不作额外计数。

- G1 → 19、23、40、46–48、131、133–135、176–177、216、226、232、254、288、299–300；G2 → 20、23、40、48、132、136；G6 → 47、133、216、300。
- S1 → 18、21–22、24–28、31–34、37–38、41–42、44–45、49–109、111、121–127、137–175、178、189–191、193–205、218–223、227–228、234、236–237、239–242、244–253、256、258–259、262、284–285、287、298、301–314。
- S2 → 29–30、35–36、39、43、110、112–120、128–130、179–188、192、217、224、233、235、238、243、255、257、261、263–264、282–283、286、294–295、315–321。
- S4 → 225、229、231、260、265–266、269–270；NA（门禁、局部替换、诊断）→ 16–17、230、267–268、271–281、289–293、296–297、322–326。S5 → 独立文件 1，原始检查 300–326。

## ⛔ 硬停标记

本任务隔离验收的停点已解决。未关段，未释放保留中的原执行者，未将本次 Orca 调度当产品联调。后续工作按原路线和授权独立核实。