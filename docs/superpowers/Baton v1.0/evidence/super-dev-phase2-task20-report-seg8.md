# 第 8 段 · Task 20 隔离预览与确认一致性验收

**DONE_WITH_CONCERNS · D3 降级完成，仅限用户选择的隔离演练。** `task-step.py finish` 返回 `task_done=recorded evidence=PASS plan=updated s5=recorded`，本项 3/3，计划 18/27；重复核验 P.6 共 669 行通过。**计划标题所述的真实管理核心没有迁入。** 未获授权的独立核心、运行时及旧方停写证明，资源锁仍为 `guidance-only / installable=false / artifacts=[]`。不把本段工作区已接入的 Serena、graphify 或 Orca 当作产品能力。

## 交付与责任

- 工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`；原始基线 `d09ab486e7da74110366d639380c73274c6f6dec`，沿用不重录。简报 `.superpowers/sdd/baton-workbench-plan/task-20-brief.md` 与[用户限定](super-dev-phase2-task20-brief-seg8.md)，活账本同目录 `progress.md:287–301`，完成行 301；见[执行裁决](super-dev-phase2-task20-rulings-seg8.md)。任务 4、17 暂缓，未执行任务 22、整仓回归或真实环境操作。
- [初交报告](super-dev-phase2-task20-report.md)：原开发者 `antigravity/gemini-4-neon-xhigh`，`ctx_3836be2e0db9`，`MATCH`，[回执](super-dev-orca-receipts.jsonl) 4356–4453；`4fcdf3211c6fe4e5a862e461260fe135117ea417..c7f87ea30a1272b1e1313e825b58647ba70a3b88`。原聚焦 6 红 → 6 绿。D2 发现未登记演练可误批、共用策略只在测试接线、原生桥接必选核验与重放问题、根探测及来源/指纹缺口。
- [唯一 D3 返工](super-dev-phase2-task20-rework.md)及[开发者返工报告](super-dev-phase2-task20-report-rework.md)：`ctx_e5ef8d849528`，`follow_up / INHERITED`，回执 4454–4551，同进程。`c7f87ea..7b0e2d0f94156d97b10f3bae3206aef0ef257419`，12 文件。4/9 失败转 9/9 通过，实际桌面适配器和 CLI 共用管理器，一次签发 ID 与事实指纹分离，Go 桥接校验全部必选项，断线清除桥接预览。独立[合成诊断](test-runs/20261213T184145Z-task20-seg8-exact-acks.log) 2/4 失败：重复项三入口误收，额外项 CLI 与桌面适配误收。无第二次返工，不为原交付记 accepted。
- 原段 `ctx_b6cd1947fe42`（`claude/codex/gpt-6.3-astra[1m]`）按原协调者 `msg_13fe00b91e37` 和 D3 接手。接手前核对 31 跳：仅本段在执行，原开发者于 `2026-12-13T18:37:31.847Z` 结算撤权、原进程保留 `wtr_fa0a3719b08d`，未释放、未另派。`7b0e2d0..9adaddff40a331bee5134f1ca3185081062c0ecf`，仅 `src/workbench/serena/manager.ts`、`desktop/ui/serena.js`、`tests/workbench/serena-manager.test.ts`（+69/−12）。**修复与验收同一执行者，终审需独立复核。**
- 完整区间 `4fcdf32..9adaddf` 三个中文本地提交，共 14 文件（+6876/−61），无删除或改名。其余文件为 `src/workbench/{ipc,service,serena/cli,serena/hosts}.ts`、`desktop/{bridge,confirm,confirm_test,main}.go`、`desktop/ui/{app,commands}.js`、`desktop/runtime.lock.json`。原打包代码、原桥接测试和 Serena 资源锁逐项核对未改，服务四文件、唯一桥接和打包限制保留；工作树干净。

## 失败原因与回归验证

`SerenaManager.confirm` 以前只看必选项是否都在去重集合中，演练页仅比较去重后大小；适配器和演练函数还会把非取消的未知决策视为批准。按 Go `exactChecksMatch`，校验原始数组长度相等，非空必选集合自身无重复且每项都出现，因此恰好一次、顺序不限；桌面只有 `approve` 才批准。没有放宽 Go 或已有 IPC、指纹、项目/物理身份、并发和重放约束；取消不批准。新增 11 项正式表驱动用例，用临时隔离样例调用真实函数，核对目录内容和权限无变化、同一预览不可重放，未使用个人配置。测试样例按原测试组件移入废纸篓。

| 验证 | 结果与日志 |
|---|---|
| 先测后修 | [20 项中 4 败](test-runs/20261213T184744Z-task20-seg8-red.log)：重复、额外、非法元素、未知决策；完整、乱序、取消、缺项等对照通过。修复后 [20/20](test-runs/20261213T184836Z-task20-seg8-iter.log)，[关联和壳 162/162](test-runs/20261213T184912Z-task20-seg8-iter-related.log)。 |
| 干净 `9adaddf` | [聚焦 20/20](test-runs/20261213T185002Z-task20-seg8-green.log)、[八组 159/159](test-runs/20261213T185006Z-task20-seg8-regression.log)、[壳 3/3](test-runs/20261213T185012Z-task20-seg8-shell.log)，182 个不同 Vitest 用例；[finish 原命令 20/20](test-runs/20261213T185338Z-task20.log) 不重复计数。均为 `focused, dirty=false, exit=0`，无失败、错误或跳过。 |
| Go 与离线包 | 原返工 `task20-rework-go-all`、`task20-rework-go-verbose` 两条直接包装都为 `exit=4 tests=None`，不能作为通过记录。干净提交的壳测试分别在开发布局与本地离线包中真实执行 `go -C desktop test -count=1 -v ./...`，两次子进程退出 0，逐名核对 26 个不同子测试各过两次（Detached 4、WindowBoundary 5、ActionScope 5、StalePreview 12），无失败或跳过。聚焦用例还独立启动 Go 并核对 12 个 StalePreview 子例。没有启动真实 GUI。 |
| 离线静态验证 | [原始命令与结果](test-runs/20261213T185024Z-task20-seg8-static.log)：Node 26.5.0 arm64、pnpm 10.23.0、Go 1.27.1，`pnpm build`、TS/JS 严格检查、`node --check`、`gofmt`、总区间 `git diff --check`、工作树检查通过。 |

任务验收涵盖 30000/30001、软链与换根、实时事实漂移、跨根与并发、不停不能注销、白名单受权 UI 范围、外部 Hook 与五类宿主、默认服务拒绝和隔离正反例。**未做**：安装和真实 CLI 接管、服务启停/注销/符号重连实证、真实用户登记、白名单及宿主写入、旧方停写/切换/退役、登录恢复、实机交互、新机、签名或发行。后续必须另获合法来源、独立验证与授权。

## 📊 证据摘要与 ✅ 铁律合规性声明

实际 G1、G2、G6、S1、S2、S4、S5；S2 由钩子兼标 S3，不另算。`initial_instructions` 明确本工作区绝对根，`get_current_config` 未暴露；精确 `src/workbench/contracts.ts` 的 `/parseFrame` 返回函数签名，无可选 Source URI，未虚构 URI。日志物理行数截至 finish：

- `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-hook-main.jsonl` 314 行。开局及两轮验收 1–202；203–220 为等待期间共享的只读复核，不作本段独立调用；本段接手 221–314。G1 → 2、4、8、15、32、40、48、53–54、108、131–132、197、221、239、253–254，G2 → 5、8、15、40、54、108、132、197、221、239、254（复合命令按实际子命令，钩子自动标签仅取首个）。G6 → 252。S1 → 3、6–7、9、12–14、16、18–20、22–27、30、33–36、38、42–44、46–47、49、55–89、91、96、100–102、104–107、109–116、133–161、163–165、172–173、176、180–181、199–202、222、224–226、229–231、233–236、238、249–250、255–284、298、312、314。S2 → 10–11、17、21、28–29、31、37、39、41、45、50–52、90、92–95、97–99、103、117、162、166–171、174–175、177–179、182–183、198、223、227–228、232、237、251、285–297、299。局部编辑 `replace_content` → 240–241、243–245（钩子未自动归 S4）；诊断 → 118–130、184–196、242、246–248、300–311、313。
- `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-dev-worker.jsonl` 180 行。G1 → 4–6、8–9、11–12、95–96、100–101、170–171；G2 → 7、10、97、102、172；G6 → 94、169；S1 → 13–24、29、72–89、103–106、154–165、167–168、173–176；S2 → 25–28、30、90–93、177–180；S4 → 31–71、107–153、166。另 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-hook-conv-c362f74a.jsonl` 174 行是自动镜像，不重复认领。
- `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task20-s5.jsonl` 1 行，S5 → 1；总区间依据 hook 252–314，13 份源码逐文件概览、定义与低至警告的诊断，均无错误或警告；非源码桌面 JSON 单独复核。部分 JS/测试跨文件引用列表为空，使用具体调用方符号体核实，未把空引用当作无调用。

## ⛔ 硬停标记

Task 20 隔离验收无未解决硬停。保留原开发资源不等于当前可收任务 21，续派须另核本人、原会话和当前就绪状态。此文件不是段末关段报告。
