# 任务 14 · 隔离状态看板验收

**DONE_WITH_CONCERNS：获准的隔离范围完成，真实宿主、桌面界面和同步包没有验证。** 2026-12-13 UTC。原第 6 段 `ctx_086d6ad5d26a` 按用户点名接手、实施并验收，实际 `claude/codex/gpt-6.3-astra[1m]`，终审须独立复核。工作树 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`。唯一中文本地提交 `a2353c3d2b984f827cc01e79a9456be23bd3dd26..979cb18a30ecf3fc1cbc66cbe13ebbe042eaf287`；新增 `src/workbench/board/{discovery,observe,view}.ts`、`tests/workbench/board.test.ts`，修改 `src/workbench/service.ts`，+577/−5，无删除改名。

## 责任与范围

- 原始简报 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-14-brief.md`，同目录 `progress.md:240–251`。原开发 `task_cc6bab5fdeae / ctx_1f2a3edb3678` 首轮未观测，后 lost，官方复查 `failed / process_exited / operator_close`，撤权于 `11:01:31.456Z`，无转交。原子任务仍 blocked，无业务交付，不声称未投递或验收通过。
- [原回执及授权](super-dev-orca-receipts.jsonl) 3246–3361、3454–3481；`msg_a671e9dca8a5` 转达用户选择。复核本段唯一在途、原资源 `wtr_e80363936931` 归属及退出、无既往释放后，仅一次执行官方释放，3482–3501 行 `172e9b47-6575-48ca-983a-074f5397d122`，`released / closed_exited_terminal`，未重放，命令及 tee 均 0。复核资源和终端已释放，无转交，23 次派发中仅本段活跃。租约记账后零在途、干净树才开始接手。无重发、无伪造 accepted，原 Route、任务 4 与搁置点未动。见[裁决](super-dev-phase2-task14-rulings-seg6.md)。

## 对照验收

1. RF3：受控适配器只能给出结构化身份与状态；无源默认不采集。测试把合成标记放入标题、报告正文、嵌套诊断、错误流和非法引用，禁止读取无能力来源及标题或命令行参数的访问器。检查内存观测及快照、窗口序列化、stderr；在测试专用 Unix socket 上实际完成握手、按运行订阅、受限错误响应；关闭后目录只有测试专用鉴权文件，没有看板日志和状态副本。首批 9 个本测试临时目录已移入废纸篓，之后同类夹具结束时移入废纸篓。未抓取用户终端或真实会话，未查询或取回搁置锚点，未使用作者发行资产。
2. 多来源：只在受信映射的完整 Ref、角色、阶段、所有者代次、实例及进程代次相同时合并。无可靠实例不合并。来源内按序号，跨来源按状态可信度及观测时间；重复序号不延长时效，冲突或过期不保留跳转。只知存活显示存在，等用户、等上游、送达、完成、失败、未知独立。单来源等待 2 秒，60 秒过期，只影响展示；超时不取消任务，不改变调度与派发权。绑定及能力在交付前复查，定位引用必须由原绑定授权；跨来源冲突不给出不确定跳转。
3. 服务注入可选看板读取器，未注入不改变原订阅。仅服务端的受限快照、真实隔离 IPC 往返和受控来源已验证，非实际应用窗口。`desktop/runtime.lock.json` 锁定的 `contracts.js / ipc.js / service.js / storage.js` 对应四个独立编译输入已核对，未修改打包或桥接。同步包 RF3 属任务 23，桌面集成属任务 18；未声明它们通过。

| CLI | 隔离覆盖 | 真实覆盖 |
|---|---|---|
| Claude Code | 仅版本能力与进程存活，未读取会话，不给跳转 | 启动、待答、完成及返回未获准，未实测 |
| Codex | 同样验证只显示存在 | 未实测 |
| Pi | 同样验证只显示存在 | 未实测 |
| Antigravity CLI | 同样验证只显示存在 | 未实测；本次编排不可代替产品验证 |

## 红绿与回归

- [11:12:56](test-runs/20261213T111256Z-task14-red.log) 旧订阅仅有确认而没有快照，1 项断言失败。[11:18:14](test-runs/20261213T111814Z-task14-board-red.log) 空入口初检含空值解引用，不以这些异常充当断言。改进断言后[11:18:53](test-runs/20261213T111853Z-task14-assertions-red.log) 24 项均为预期断言红灯；[11:21:49](test-runs/20261213T112149Z-task14-iter.log) 24/24。
- [11:25:07](test-runs/20261213T112507Z-task14-guards-red.log) 新增 5 项失败；[11:26:19](test-runs/20261213T112619Z-task14-batch-red.log) 另加慢来源期间更换实例共 6 项失败。根因是把读取前能力当成交付时仍有效，且缺少同刻跳转消歧和窗口端身份约束。修正后[30/30](test-runs/20261213T112742Z-task14-guards-green.log)。[11:29:28](test-runs/20261213T112928Z-task14-handle-red.log) 合法 ID 形态但非绑定定位引用仍被传出，增加原授权引用一致性后[31/31](test-runs/20261213T113018Z-task14-green.log)。[提交前九组 199/199](test-runs/20261213T113105Z-task14-final-regression.log)。
- 干净提交 `979cb18`：[八组关联 168/168](test-runs/20261213T113153Z-task14-clean-regression.log)，涵盖契约、IPC、恢复、隔离本机、两组 CLI 能力和两种执行方。[原聚焦 31/31](test-runs/20261213T113432Z-task14.log) `pnpm exec vitest run tests/workbench/board.test.ts`。两份互不重叠，均 `dirty=false`、退出 0、失败/错误/跳过均 0。Node 26.5.0 arm64、pnpm 10.23.0 离线 `pnpm build`、测试严格 `tsc --noEmit`、变更检查通过。未重建基线、未跑整套、未装依赖或执行真实联调。
- 独立编译清单第一次只统计绝对文件名，漏掉以相对路径返回的入口而断言失败；统一规范路径后与锁文件完全一致。测试文件未纳入主 tsconfig，编辑器不识别 `toReversed`，改为复制后反转并确认诊断清空。
- `task-step.py finish` 返回 `task_done=recorded evidence=PASS plan=updated s5=recorded`；再次 `evidence-log.sh super-dev 2 14` 通过 269 行。计划 14 为 3/3、整体 13/27；任务 4 仍 0/4，任务 15、16 尚未开始。租约 active、`inflight=[]`。

## 📊 证据摘要

实际命中 G1、G2、G6、S1、S2（钩子同时标记 S3）、S4、S5。`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task14-hook-main.jsonl` 268 行（1–12 为同段派发前，13–268 为本段接手后）；`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task14-s5.jsonl` 1 行。`initial_instructions` 明示当前 worktree 及 TypeScript，`find_symbol` 命中 `/parseFrame`；核对的规范文件 `file:///Users/ma/cache/AI/Baton/.worktrees/v1.0/src/workbench/contracts.ts`，不是缺少项目根时的 hover 补证。无替代 LSP。

## ✅ 铁律合规性声明

下列为 hook-main 的物理行号。复合命令钩子只标首条，实际查询按命令逐条核对。S5 为独立日志第 1 行。

- G1 → 3、6、13–15、21、44、77、90、115、192、199–201、224、235、237–240；G2 → 5、15、44、77、89–90、168；G6 → 198、236。193 是帮助而非图更新。
- S1 → 4、7–8、10–11、16–20、22–33、35、37–38、40–41、45–50、52–53、55–58、60、63–65、67–68、71–72、74–76、78–86、91–101、104–107、110–113、123–129、132、135、138、140、159、162–165、169–172、174–175、177–180、182–185、194、197、202、208、214–219、225–226、241–254、263。
- S2/S3 → 9、12、34、36、39、42–43、51、54、59、61–62、66、69–70、73、87–88、102–103、108–109、114、130–131、133–134、139、166–167、173、176、181、195–196、203–205、207、220、227–228、255–262。
- S4 → 116、121、142–143、148–149、151–152、154–155、190、206、209、211、222、229–232。钩子将局部 `replace_content` 与诊断等标为 NA。
- S5 → 独立记录 1；全区间 5 文件，236–240 图更新与影响，241–245 概览，246–254、263 精确定义与调用对照，255–262 引用，264–268 错误/警告为空。

## ⛔ 硬停标记

任务 14 的授权范围无未解决硬停。任务 15 需按计划 46–52 行、账本 241 行另核第二批前提，不能沿用本次接手授权。
