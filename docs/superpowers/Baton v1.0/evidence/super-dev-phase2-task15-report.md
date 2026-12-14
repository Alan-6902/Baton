# 任务 15 · 两入口配置隔离验收

**DONE_WITH_CONCERNS：用户授权的隔离范围通过，真实新机、宿主与端到端未验收。** 2026-12-13 UTC，第 6 段 `ctx_086d6ad5d26a` 按 `msg_a671e9dca8a5`、`msg_0369906548f1` 接手，同段实施验收，终审须独立复核。无重派或再次释放。任务 4 仍暂缓。

- 工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`；简报 `.superpowers/sdd/baton-workbench-plan/task-15-brief.md`，同目录 `progress.md:252–255`。[裁决](super-dev-phase2-task15-rulings-seg6.md)。本地 `979cb18a30ecf3fc1cbc66cbe13ebbe042eaf287..a38533685d1ae0f55d001e01b8917273e3790cbf`，新增 `src/workbench/config/{discover,import,team}.ts` 和 `tests/workbench/config.test.ts` 共 4 文件 +666 行。
- 包入口仅接收严格版本声明和资源引用；本机整理仅向选定宿主提交项目绑定，拒绝跨项目和错宿主输入。两个入口都实际调用 `compileRun`，不依赖另一入口。数量、角色、CLI、权限上限、并行组合、模型组与真实能力分离；实际模型不会由声明自证。缺资源、未核实、不可迁移和策略冲突阻止保存，原管理方的操作不代为批准。
- 冻结预览，审批绑定原对象、指纹和目标，先消费再复核权限、来源、资源修订、目录身份及旧版，单进程同路径互斥，只写专属临时目录的 `team.json`。并发批准、取消、软链、越权、旧版保护及新旧运行快照已验证。未扫描个人配置、访问账号或启动真实工具；临时测试目录按约定移入废纸篓。物理故障、跨进程并发和真实宿主状态不是本结论。

## 测试证据

- [12:04:10 红](test-runs/20261213T120410Z-task15-red.log)：缺省拒绝入口，10 项失败、旧预设 2 过，含 4 类显式拒绝原因断言；[初绿 12/12](test-runs/20261213T120647Z-task15-iter.log)。[12:07:58](test-runs/20261213T120758Z-task15-scope-red.log) 3 个独立业务断言失败，复现重读扩大范围、额外宿主验证、权限撤回仍保存。绑定原范围、只核验请求引用并复核后[16/16](test-runs/20261213T120930Z-task15-guards-green.log)。[12:10:48](test-runs/20261213T121048Z-task15-permission-red.log) 资源复核过程中宿主能力撤回，旧检查仍允许保存；改为异步读取后核实能力，[18/18](test-runs/20261213T121139Z-task15-green.log)。
- 干净提交 [115/115 关联](test-runs/20261213T121231Z-task15-clean-regression.log) 及 [18/18 原命令](test-runs/20261213T121403Z-task15.log) `pnpm exec vitest run tests/workbench/config.test.ts tests/core/preset.test.ts`，均无失败、错误和跳过。离线 `pnpm build`、严格类型检查、完整差异检查通过。`finish` 记录 S5、测试与写回，复验 `evidence-log.sh super-dev 2 15` 171 条通过；计划 3/3、整体 14/27。

## 📊 证据摘要

`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task15-hook-main.jsonl` 170 行，`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task15-s5.jsonl` 1 行。实际 G1、G2、G6、S1、S2（钩子兼标 S3）、S4、S5。

## ✅ 铁律合规性声明

- G1 → 1–3、5–7、44、64、73、79、113、141、151、153；G2 → 4、141；G6 → 78、111、152。复合命令按实际操作列出。
- S1 → 8–19、21–26、30–33、36、38–43、45–48、50–57、59、61–63、65–68、70–71、74–77、81、83–85、88、99、102–103、106–108、110、114–116、135–136、138、143、154–161、163。
- S2/S3 → 20、27–29、34–35、37、49、58、60、69、72、80、82、86–87、104–105、109、117、137、142、162、164–165、167。S4 → 90–91、93–94、96–98、112、118、122、140、146。
- S5 → 独立记录 1；152–153 图，154–161、163 概览和定义，162、164–165、167 引用，166、168–170 诊断无错误警告。未删除改名。保存的生产调用入口尚待桌面接入，不用空引用冒充已接入。

## ⛔ 硬停标记

隔离范围无未解决硬停。仅限用户明确改变的验证范围，不视为计划第 52 行的实机条件已满足。
