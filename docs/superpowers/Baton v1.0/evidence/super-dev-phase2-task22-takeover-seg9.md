# 任务 22 · D3 段接手验收报告（第 9 段）

**结论：`DONE_WITH_CONCERNS`，降级完成。** 原开发者两次未通过验收：初交 `8b41e0e` 的独立诊断 11 组 10 败；唯一一次返工 `68e5500` 通过原 11 组，但同因的 5 组仍失败。按原协调者 `msg_69dff7895452` 对 `msg_080cd0efa10b` 的正式决定，由第 9 段 `ctx_b5a49934360f` 在干净 `68e5500` 上按 D3 接手这 5 组缺口及同因回归，提交 `bb879e2`。实施和验收由同一段完成，**不具备独立性，终审须独立复查选区与 RF3**。原先报告的 37+100 不作为接手终态证据。

## 范围与边界

- 工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`。任务完整区间 `cab250d74b1d513cb523be80af1e22530b1c9b1b..bb879e20bffef9ad12e1a38db420ae95e52cc127`，共 3 个中文本地提交，只涉及原简报点名的 4 个文件。本次接手增量 `68e5500..bb879e2`：4 个文件，+601/−186。
- 只使用测试专属临时目录、合成笔记、合成库和受控替身。未读取个人数据、真实 Magpie、实际 Vault、账号密钥、私有配置或日志；未唤起应用、联网、运行真实同步、安装或进行 GUI 操作；未修改共享 `storage.ts`；未推送或合并。
- 写入前核实：第 9 段租约 active；原开发者两跳均已结算撤权（`2026-12-13T23:44:16.380Z`），实例未变、未转交；完整 36 跳中只有本段在工作，同一工作区只有本段活跃；HEAD `68e5500` 干净。D3 依据已写入账本第 325 行。未追认 accepted，未再次返工，未提前释放，未修改 Route。

## 五组缺口：根因、修复与正式红绿

| # | 缺口 | 根因 | 修复 |
|---|---|---|---|
| 1 | 等待读取期间单文件被扩大成整库、追加未选库 | 每次异步读取都从调用方对象重新取值 | `collectSelection` 在首次 `await` 前一次性校验并复制全部选区（来源、库与项目绑定、模式、子路径、同步范围、限制、便携声明），之后只读快照；后置选区非法时，任何前序来源都还没开始读取；不冻结调用方对象 |
| 1b | 同一调用中前序来源读取期间替换 Magpie 适配器 | Magpie 快照在导出函数里才建立，此时已读到被替换的对象 | 新增 `lockMagpieSelection`，在计划阶段固定逻辑 ID、适配器和选区副本；导出开始时如与锁定值不一致，按 `magpie-adapter-mutated` 阻断；原有逐次等待复核保留 |
| 2 | 合并行为未证明仍返回 ready | `verifyMergeSemantics` 是可选项 | 改为必需。缺失、抛错或结果不匹配时，两个入口都在导出前阻断 `magpie-merge-semantics-unverified` |
| 3 | 重复 JSON 成员把非白名单字段留在原始字节里 | 只检查解析后的对象（后出现的值覆盖前一个） | 新增 `hasDuplicateJsonMembers`，按 JSON 语法扫描原文，解码成员名后发现同一对象重复即整份拒收，覆盖嵌套和转义同名，受深度和字节上限约束；合法输入保留原始字节，不重新序列化；便携配置文件同样适用 |
| 4 | 设置目录软链使库外标记影响选区 | `.obsidian/sync.json` 直接拼接后探测终点 | `hasDirectorySyncMarkerSync` 逐段确认中间目录存在且不是软链，遇到软链抛 `symlink-escape`；`sources.ts` 中由 `markerPresent`、`existingSyncOverlap` 转换为采集错误，选择和链接两个入口结果一致 |

- **正式红灯**：[`task22-d3-red`](test-runs/20261214T030150Z-task22-d3-red.log) 共 52 项，12 败、40 过；全部是目标断言失败，没有导入或编译错误。
- **迭代**：[`task22-d3-iter`](test-runs/20261214T030528Z-task22-d3-iter.log) 52 项 1 败，原因是 Magpie 锁定时机太晚，补 1b 后修复。
- **绿灯**：[`task22-d3-green`](test-runs/20261214T030632Z-task22-d3-green.log) 52/52，[关联回归](test-runs/20261214T030633Z-task22-d3-regression.log) 100/100。
- **干净提交复验**：[52/52](test-runs/20261214T030928Z-task22-d3-clean-green.log)、[100/100](test-runs/20261214T030929Z-task22-d3-clean-regression.log)；`finish` 收尾 [52/52](test-runs/20261214T031026Z-task22.log)，失败、错误、跳过均为 0。
- **变异验证**：逐项还原 4 处根因修复（选区改回读调用方对象、合并证明恢复为 `68e5500` 的可选探针、不检查重复成员、不逐段确认中间软链），每次对应的新用例都转红，exit=1。三个源文件按 SHA 原样恢复，临时目录已移入废纸篓。首次合并项变异写得不忠实，误报“未转红”；改成忠实还原旧行为后才确认测试有效。
- **独立诊断复跑**：上次失败的 16 组 Node 诊断，包括原 11 组和同因 5 组，现在 16/16 通过，退出 0。正常选择、显式用户动作和真实重叠拒绝正例保持不变。日志：[原始输出](test-runs/20261214T-task22-d3-node-diagnostic.log)。该格式包装器无法计数，仅作诊断，不算正式红绿。
- **离线构建与检查**：Node 26.5.0 arm64，pnpm 10.23.0，网络获取已关闭。`pnpm build`、含测试文件的严格 tsc、`git diff --check` 均通过；四个文件的 Serena 诊断均无错误或警告。

## 证据与收尾

- `task-step.py finish` 返回 `task_done=recorded evidence=PASS plan=updated s5=recorded`，账本第 326 行为完成行，计划进度 20/27。重新导出账本后，`evidence-log.sh super-dev 2 22` 通过，共 594 条。
- S5：对 `cab250d..bb879e2` 的 4 个文件核对了概览、三个公开签名、新增符号的定义与引用。`sources.ts` 直接调用 `hasDirectorySyncMarkerSync` 的地方只剩 `markerPresent`，旧调用无残留；没有删除或改名。三个公开入口暂无生产调用方，留给后续任务。
- 提交后回图：影响面限于 `knowledge/` 的三个模块和测试，没有模块外调用方。

## 裁决与限制

- `Task 22: Ruling:`（账本第 325 行）D3 段接手 — 理由见上 — 错了的代价：可能扩大私人选区，或携带未核验的原文，因此终审须独立复核选区和 RF3。
- 选区快照对调用方对象做深拷贝，不冻结调用方。Magpie 只固定身份和选区，不深冻结适配器；适配器撤权检查保持不变。JSON 扫描器只判断重复成员和语法完整性，不替代白名单。同步标记仍是固定清单，软链按拒绝处理，不会被静默跳过。
- **模拟通过**：全部基于合成夹具和受控替身。**真实待验**：真实个人数据、真实 Magpie 原生导入导出与合并、实机 Obsidian URI、真实同步和发行均未验证，默认阻断。

## 📊 证据摘要

- 实际命中：G1、G2、G6、S1、S2、S4、S5。
- 本段钩子日志：`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task22-hook-main.jsonl`，253 行；第 109–253 行为本次接手，无失败调用。
- S5 证据由 `finish` 写入 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task22-s5.jsonl`。

## ✅ 铁律合规性声明

- G1 → 109–112、174–176（提交前后两次 `affected --depth 2`）；G2 → 113–114（`explain`）；G6 → 174（`graphify-ready` 陈旧自动 update）。
- S1 → 概览、精确定义和签名查询（本次接手范围内 77 条）；S2 → 引用核对（24 条）；S4 → 测试与源码的符号级插入和替换（9 条）。
- S5 → 独立 S5 文件第 1 行；NA → 诊断和局部 `replace_content`（20 条）。

## ⛔ 硬停标记

任务 22 范围内无硬停。续派任务 23 时，原开发者 `ctx_9c66348a874b` 当前为 `exited / unverifiable`，终端已断开且不可写，因此没有可核实的就绪证据。按授权，已停止并询问原协调者，未续派、未重派、未释放。
