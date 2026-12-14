# 任务 16 · 通用工具准备隔离验收

**DONE_WITH_CONCERNS：通用项目检查、纯预览及受控图谱替身通过。未验证实际工具部署、真实项目建图或端到端。** 2026-12-13 UTC，`feature/v1.0`，第 6 段 `ctx_086d6ad5d26a` 依 `msg_a671e9dca8a5`、`msg_0369906548f1` 直接实施和验收，需独立终审。

- 简报 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-16-brief.md`，同目录 `progress.md:252,256–258`。[裁决](super-dev-phase2-task16-rulings-seg6.md)。`a38533685d1ae0f55d001e01b8917273e3790cbf..fe0577998867526065bab202a3c8dba657c909fb`，仅新增 `src/workbench/tools/{project,graphify,install}.ts` 与 `tests/workbench/project.test.ts`，+651 行。
- 无受信服务侧选定根和受控能力则待核验，不自动扫描、安装、联网或启停。临时目录下的合成主仓、linked 标记、同名项目、别名与非 Git 项目分别校验；按规范路径绑定和本机身份复核，不读取 linked 标记指向的其他目录。文件数和提交信息由严格元信息接口提供，测试以 30000/30001 夹具核界，未在用户项目做实际计量。未连接、未安装、只可执行、缺图、陈旧、查询失败等状态分离，可选项缺失不阻断无关能力。Serena 待核验，不宣称作者流程就绪。
- 只在批准后把固定 `extract . --code-only` 或 `update .` 参数交测试替身，验证新图和同根查询命中；并非执行产品命令。跨根、重放、失效、超限、索引软链、工具被换、缺查询入口、失败码与错误回执拒绝或保持未核验，不重试。服务进程内同根互斥不替代真实宿主的原子保护。模板、工具版本、授权和运行均不能由配置文本自证。开发门禁的图谱更新仅针对原代码 worktree。合成目录结束时移入废纸篓。

## 红绿及验收

- [12:18:18](test-runs/20261213T121818Z-task16-red.log) 17 项红，含 `perRoot` 实际状态未核验与预期已检查的差异，部分后续断言未达；[12:21:02](test-runs/20261213T122102Z-task16-iter.log) 17/17。首次严格类型检查提示 `TS18048: 'marker' is possibly 'undefined'`，改为直接收窄待校验的标记变量，未跳过类型检查。
- [12:22:24](test-runs/20261213T122224Z-task16-identity-red.log) 3 个失败：原地改写 linked 标记后仍能执行、未安装被误判为未知、额外状态原文泄漏。增加文件元信息校验、分开可用命令和缺少版本、固定状态枚举后[22/22](test-runs/20261213T122325Z-task16-guards-green.log)。[12:24:18](test-runs/20261213T122418Z-task16-approval-red.log) 与[12:24:37](test-runs/20261213T122437Z-task16-replaced-red.log) 分别复现缺核验入口和确认期间切换执行器仍可签发批准，补足完整入口及确认后复核，[24/24](test-runs/20261213T122502Z-task16-green.log)。
- 干净 `fe05779`：[八组关联 119/119](test-runs/20261213T122612Z-task16-clean-regression.log)，[原命令 24/24](test-runs/20261213T122759Z-task16.log) `pnpm exec vitest run tests/workbench/project.test.ts`，无失败、错误或跳过。离线构建、三项测试联合严格编译及全区间差异检查通过。`finish` 记录 S5、测试和计划写回，复验 `evidence-log.sh super-dev 2 16` 108 条通过，计划 3/3、整体 15/27。没有跑整套或提前进入任务 17。

## 📊 证据摘要

`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task16-hook-main.jsonl` 107 行，`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task16-s5.jsonl` 1 行。实际命中 G1、G2、G6、S1、S2（钩子兼标 S3）、S4、S5。

## ✅ 铁律合规性声明

- G1 → 1、3、27、52、68、82、85、89；G2 → 2、52；G6 → 22、51、88。复合命令按实际操作列出。
- S1 → 4–9、11、13–14、16、18–19、23–26、29–31、33–34、54、56–60、62、65、67、79、81、90–93、95–98、100–101。
- S2/S3 → 10、12、15、17、20–21、28、32、35–36、53、55、63–64、66、80、94、99、103、105。S4 → 38–39、41–43、45–46、61、78。
- S5 → 独立记录 1。全区间无删除改名，88–89 更新与影响，90–93、95–98、100–101 概览定义，94、99、103、105 引用，102、104、106–107 诊断均无错误警告。

## ⛔ 硬停标记

本次授权的隔离范围无未解决硬停。真实新机、物理故障、真实工具能力、项目建图、宿主接入和作者流程仍未通过验收。
