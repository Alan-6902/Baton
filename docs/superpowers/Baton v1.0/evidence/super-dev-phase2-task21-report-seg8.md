# 第 8 段 · Task 21 隔离交接与 RF4 验收

**DONE_WITH_CONCERNS · D3 降级完成，仅限隔离。** 原工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`、`feature/v1.0`，`9adaddff40a331bee5134f1ca3185081062c0ecf..cab250d74b1d513cb523be80af1e22530b1c9b1b`，16 文件，+6240/−34，干净。原简报 `.superpowers/sdd/baton-workbench-plan/task-21-brief.md` 和[限定简报](super-dev-phase2-task21-brief-seg8.md)，同目录 `progress.md:302–314`（完成行 314）、[裁决](super-dev-phase2-task21-rulings-seg8.md)。`finish` 返回 `task_done=recorded evidence=PASS plan=updated s5=recorded`，P.6 复验 659 条；计划本项 4/4、整体 19/27。4、17 暂缓，22 未开始。本文不是段末释放或关段证据。

## 责任与复现

原开发者 `antigravity/gemini-4-neon-xhigh` 两跳同终端同进程 `follow_up / INHERITED`，见[回执](super-dev-orca-receipts.jsonl) 4626–4723、4724–4821。均已交回，但不记 accepted。

- [初交](super-dev-phase2-task21-report.md) `ctx_7e7a22e20dae / fbc12b789b263db22f31cbd190df30dd0431ee3d`。首轮红灯含文档 ENOENT 和缺 Go 子例，并非全为独立业务断言。7 项转绿后[独立诊断](test-runs/20261213T191909Z-task21-seg8-owner-guards.log) 8 组 7 败：撤证、错项目、异常丢恢复点、错根回退、旧方反扑、停用误唤醒及预览误消费。
- [唯一 D3](super-dev-phase2-task21-rework.md)及[返工报告](super-dev-phase2-task21-report-rework.md) `ctx_b08eb3e9a473 / 2f38ec6277bfe77cc20eb78b27e5ca77229a8e6b`。4 组红转 10 绿，原 7 个问题修复，但[复验](test-runs/20261213T194100Z-task21-seg8-recheck.log) 13 组仍 5 败。两次 Node 诊断只作复现依据，不冒充可计数的正式绿灯。
- 原协调者 `msg_7821539a686b` 授权本段 `ctx_b6cd1947fe42` 接手。原 33 跳仅本段活动，开发者已于 `2026-12-13T19:37:54.575Z` 撤权，原 done 时间 `1797190692933`，未转交；过期不代表退出。接手提交 `cab250d` 只改 `src/workbench/serena/{takeover,resume,cli}.ts`、`tests/workbench/takeover.test.ts`、`docs/workbench/serena-handoff.md`，+337/−144。修复与验收为同一执行者，终审需独立复核 RF4。

## 修复与验证

同根新预览撤销旧待确认和未用批准；签发及消费均核对独立完整快照，异步结果不再引用外部可变计划。确认、回退及 CLI/桌面双向核实项目和唯一规范服务根。恢复按两份目录分别统计编号、根、标签和端口，停用记录也判重，冲突项不拟唤醒，独立正常项目仍通过。并发测试先让第一笔持锁，再生成第二笔批准，仍要求互斥拒绝。手册改为实际字段 `conflict: true`。

[正式首红 17/28 败](test-runs/20261213T220822Z-task21-seg8-red.log) → [28 过](test-runs/20261213T221207Z-task21-seg8-iter.log)；补充来源缺失、取消和异步篡改的[3/31 败](test-runs/20261213T221354Z-task21-seg8-grant-red.log) → [31 过](test-runs/20261213T221500Z-task21-seg8-iter2.log)。干净提交的 [31 项交接](test-runs/20261213T221641Z-task21-seg8-green.log)、[20 项管理确认](test-runs/20261213T221645Z-task21-seg8-task20.log)、[159 项关联](test-runs/20261213T221649Z-task21-seg8-regression.log)、[3 项壳](test-runs/20261213T221655Z-task21-seg8-shell.log) 共 213 个不同 Vitest 测试，均无失败、跳过。开发布局与本地包真实 Go 子进程各 28 个具名子测试（4+5+5+12+2），皆退出 0。[静态检查](test-runs/20261213T221709Z-task21-seg8-static.log)及[正式 finish 31/31](test-runs/20261213T222045Z-task21.log)通过。未执行整套 pnpm test。未改任务 20 管理器及其测试、原桥接测试、旧 CLI、原打包器、资源锁或用户搁置。

**真实范围未做**：模型仅在合成输入和测试专属临时目录中验证，资源锁仍 `guidance-only`、不可安装。未获独立管理核心及旧方真实停写证明；没有实际管理、启停、修改登记、宿主、白名单、旧方、CLI 或登录项，没有实际迁移、重登、退役、GUI 或发行验收。

## 📊 证据摘要及 ✅ 铁律合规性声明

证据根 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/`，实际 G1、G2、G6、S1、S2、S4、S5。S2 钩子兼标 S3，非另一次查询。

- `super-dev-phase2-task21-hook-main.jsonl` 352 行；122–140 为等待期间共享只读复核，不计本段。G1 → 1、6、13、59–60、121、141、181、205、283–284；G2 → 1、6、13、61、121、181、284；G6 → 282。S1 → 2–3、7–37、40、42–46、48、53–58、62–106、142–158、161–162、164–165、167–169、173–180、184–185、188、190、197、200–204、247–249、255、258、261、280、285–319；S2 → 4–5、38–39、41、47、49–52、107–120、159–160、163、166、170–172、182–183、186–187、189、194–195、198–199、250–254、259、262、277–279、281、320–337。S4 符号插入/替换 → 207、209、212、215、228；局部 replace_content → 191–193、206、208、210–211、213–214、216–227、229–242、256–257、263–272。诊断 → 196、243–246、260、273–276、338–352。同名 plan 用返回的 [0]/[1] 消歧，文档锚点按原引用行更正；无文本降级。
- `super-dev-phase2-task21-dev-worker.jsonl` 151 行。G1 → 4–7、79–80、97–98、145–146；G2 → 8–9、81、99、147；G6 → 78、144；S1 → 10–19、57–72、76–77、82–88、141、143、148、151；S2 → 20–21、89–93、149–150；S4 → 22–56、73–75、100–140、142。另 `super-dev-phase2-task21-hook-conv-c362f74a.jsonl` 155 行镜像，不重复认领。
- `super-dev-phase2-task21-s5.jsonl` 1 行，S5 → 1，依据 282–352。全区间无删除改名，14 份代码与 Markdown 各自概览、定义、诊断无错误警告。桌面 JSON 仅新增两个受限动作；四文件编译锁未改。

## ⛔ 硬停标记

本项隔离开发验收已过；原开发资源仍保留且状态过期，按指令需在首次释放前另问原协调者。未释放、未关段。
