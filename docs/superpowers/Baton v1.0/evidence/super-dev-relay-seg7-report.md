# Baton 工作台 · 第 7 段交接报告

**任务 18、19 已按用户选择的隔离范围验收，2/2 完成，计划 17/27。** 两项首次交付各发现三组问题，各交原开发者返工一次后复验通过。用户只批准了一次官方受控释放；实际执行一次，确证同一进程退出、资源和终端已释放，账本第 285 行记录唯一释放，`inflight=[]`。本报告按要求在 `close` 前写入；最终关段事实以账本和 `relay.py status` 为准。

**范围不扩大**：任务 4（0/4）、17（0/3）仍暂缓，20（0/3）未开始。未把隔离通过当作作者工作流、真实 CLI/Orca、桌面实机交互、独立 Serena 发行来源、新机安装或迁移的验收。没有派下一段、执行整仓 `pnpm test`、推送、合并、改动主仓源码、读取或恢复用户搁置文件、改动临时排除块或归档活账本。

## 工作区与交接点

- 本机运行 `run_88dc288a93d7`，段任务 `task_db03992c071d`，`relay-dev` 段 7 `ctx_b8423f0118e2`，原协调者 `term_2f2a8581-a1b5-49ae-8a2f-7711c20ecb2d`。段模型 `claude/codex/gpt-6.3-astra[1m]`，实际匹配。开发者按账本第 153 行最新 Route 使用 `antigravity/gemini-4-neon-xhigh`。
- 工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`。活账本 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md`，原简报同目录。唯一原基线 `pnpm test`、`d09ab486e7da74110366d639380c73274c6f6dec` 与第 1 项原始派发基点一致，未在本段重建。沿用第 260–261 行隔离范围与第 5 行原恢复约束。
- 文档根 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0`。见[计划](../plans/baton-workbench-plan.md)、[规格](../specs/baton-workbench-spec.md)、[原始测试流水](super-dev-test-runs.jsonl)、[原始 Orca 回执](super-dev-orca-receipts.jsonl)。回执、日志文件名与下文时间均按 UTC。额度恢复消息 `msg_caeff23690cb` 位于回执 4101–4128 行，恢复前 18 已写回、19 最后返工已提交但尚未写回；复核原租约和现有证据后续做 19 的独立验收，未重派、未重做 18。

## 📊 阶段结束汇总

| 阶段 ID | 本阶段做了什么 | 关键产出 / 证据 | 结果 | 备注 |
|---|---|---|---|---|
| super-dev Phase 2 Task 18 | 首页、团队、资源、待办及隔离交互；受限桥接和服务 | `task-18-brief.md`，[限定范围](super-dev-phase2-task18-brief-seg7.md)，`fe05779..934e61a`，[最终桌面 10/10](test-runs/20261213T135232Z-task18.log)，账本 264–275 | ✅ 通过 | 仅隔离；作者流程入口明确未接入、不可执行。计划 3/3。 |
| super-dev Phase 2 Task 19 | 临时样例只读核查、安装指引、可选项目检查 | `task-19-brief.md`，[限定范围](super-dev-phase2-task19-brief-seg7.md)，`934e61a..4fcdf32`，[最终只读 8/8](test-runs/20261213T170628Z-task19.log)，账本 276–284 | ✅ 通过 | 无来源分支，仅指引，不可安装。计划 4/4。 |

两项 `task-step.py finish` 皆为 `task_done=recorded evidence=PASS plan=updated s5=recorded`，各自执行原简报聚焦命令，脚本复验证据分别为 526、205 条。最终两个 `test-run.py` 记录均为 `exit=0 dirty=false failures=0 errors=0 skipped=0`。计划仍将暂缓的 4 列为首个未完成项，不自行改动。

### 任务 18 · 桌面隔离交互

- [初交](super-dev-phase2-task18-report.md) → [D3 要求](super-dev-phase2-task18-rework.md) → [返工报告](super-dev-phase2-task18-report-rework.md) → [裁决](super-dev-phase2-task18-rulings-seg7.md)。首次[行为红灯 7 败](test-runs/20261213T130101Z-task18-red.log)后通过 7 项；独立核查仍发现切项目沿用旧快照、手动定位/图谱失败误报成功、旧勾选跨预览和刷新后焦点丢失。[返工红灯 4 败](test-runs/20261213T133358Z-task18-rework-red.log)，[转绿 10/10](test-runs/20261213T134635Z-task18-rework-green.log)。
- 切换按项目和根绑定清理旧数据，慢回包按代次核对；团队、资源、建图的确认绑定原预览或修订，键盘焦点恢复至新树；按完整运行、任务、尝试和定位引用核验回包。演练与真实状态分离，无可信绑定不下发看板行。准确边界：Go 可解析 `demo` 参数，但不放行其成功投影；Node 拒绝非 `real` 状态请求，前端演练留在本地。工作台未装配真实外部适配器时保守报告不可用。保留单次健康握手、显式静态资源清单、CSP 和四文件编译锁，不开放任意命令或路径。
- `934e61a`：[壳与本地隔离打包 3/3](test-runs/20261213T134641Z-task18-rework-shell.log)，[八组关联 190/190](test-runs/20261213T134653Z-task18-rework-regression.log)。[Go 无缓存具名验证 14/14 子测试](test-runs/20261213T134626Z-task18-rework-go-verbose.log)，含 `TestDetached` 4、`TestWindowBoundary` 5、`TestActionScope` 5；[默认目标无缓存 Go 测试](test-runs/20261213T134626Z-task18-rework-go-raw.log)退出 0，保留 SDK 27.2/默认 11.0 的链接提示，指定部署目标 13.5 的具名验证通过。实跑 Go 子进程、临时 Unix socket 和无 GUI 交互夹具，**没有**实机可视性、窗口缩放和点击、实际调度/原位跳转、新机或已配机、签名分发结论。

### 任务 19 · 只读与无来源分支

- [初交](super-dev-phase2-task19-report.md) → [D3 要求](super-dev-phase2-task19-rework.md) → [返工报告](super-dev-phase2-task19-report-rework.md) → [裁决](super-dev-phase2-task19-rulings-seg7.md)。首次模块缺失不是有效行为红灯；后有[实际断言 5 败](test-runs/20261213T135935Z-task19-assert-red.log)和[绿灯 5/5](test-runs/20261213T140347Z-task19-green.log)。复核发现同路径不同项目编号可能串用结果、宽权限登记与异常白名单可能误判、可从外部锁路径读入指引。[返工红灯 3 败](test-runs/20261213T141054Z-task19-rework-red.log)后[转绿 8/8](test-runs/20261213T141454Z-task19-rework-green.log)。
- `probeProject` 对照项目编号、规范根、返回绑定和核验期身份；无可选输入保持旧行为。只读登记和豁免核查属主、0600、单链接及祖先路径，并对照读后印记；白名单整份验证，不对任意外部路径做存在性探测。准入、进程、宿主连接、语义能力分别报告，缺来源不假定未登记，停用意图冲突不报就绪。RF4 临时 ENOENT、离线卷、目录/文件无权限、半登记、重复端口、停用和正常对照采用临时合成目录，读前后比对文件散列、权限及目录结构。产品检查未读取真实注册、个人配置、密钥，未执行会写入的旧检查或真实启停/修复。测试夹具按测试代码约定在结束时移入废纸篓，未动用户恢复点。
- 计划第 251 行所需管理源、可合法分发的 Python 3.13、固定 Serena 与证书、真实散列、arm64 依赖和宿主适配未获完整证据。只读内置 `resources/workbench/serena/runtime.lock.json`，`guidance-only`、`installable=false`、`artifacts=[]`，六类前提全为未核验；外部锁路径和安装预留已移除。不安装、不迁移、不交接；真实来源、真实宿主、物理故障和无 Proxy RS 新机实装仍需另行获准后验证。
- `4fcdf32`：[项目检查 24/24](test-runs/20261213T141455Z-task19-rework-project.log)，[段内独立复跑 24/24](test-runs/20261213T170551Z-task19-seg7-project.log)，[五组关联回归 84/84](test-runs/20261213T141456Z-task19-rework-regression.log)，后者为桌面 10、壳与打包 3、契约 37、配置 16、Magpie 18。加上 8 个聚焦测试，最终提交上共 **116 个不同 Vitest 用例**，不把复跑、前一提交或嵌套 Go 测试重复累加。两个任务终态分别独立执行离线 `pnpm build` 及针对性严格 `tsc`，均退出 0；Node 26.5.0 arm64、pnpm 10.23.0。

## 提交范围与原开发者

整段 `fe0577998867526065bab202a3c8dba657c909fb..4fcdf3211c6fe4e5a862e461260fe135117ea417`，5 个中文本地提交、21 个文件（+8904/−98）。整段 `git diff --check` 退出 0，释放后分支与 HEAD 一致，`git status --porcelain` 为空。

| 提交 | 范围 |
|---|---|
| `0c1d2f9e1b8314a232fe4c0c5f2d50d98a62db2f` | 桌面交互、桥接、协议和测试 |
| `29b36b94c59a64d5dac8e87faf61a4bc60e702f8` | 桌面状态读取的严格类型修正 |
| `934e61a3ca3b765cc59b20985c959bdbf957dd46` | 任务 18 返工，项目隔离、回执、确认与焦点 |
| `27fc523365f708435c954f5bcee9c7d2b4ecd80c` | 只读检查、项目接入和新机准备指引 |
| `4fcdf3211c6fe4e5a862e461260fe135117ea417` | 任务 19 返工，身份、文件与固定内置锁边界 |

任务 18 共 16 文件：`desktop/{bridge.go,bridge_test.go,main.go,runtime.lock.json}`、`desktop/ui/{index.html,app.css,app.js,board.js,commands.js,flow.js,onboarding.js,resources.js,team.js}`、`src/workbench/{ipc,service}.ts`、`tests/workbench/desktop.test.ts`。任务 19 共 5 文件：`resources/workbench/serena/runtime.lock.json`、`src/workbench/serena/{inventory,runtime}.ts`、`src/workbench/tools/project.ts`、`tests/workbench/serena-inventory.test.ts`。

## 唯一释放与静止状态

1. [原始回执](super-dev-orca-receipts.jsonl) 3611–3708 为段首发；开发首发 `task_80947d640a27 / ctx_d7e4014785c7`（3709–3806，保留，MATCH），18 返工 `task_b3b540ae1ea6 / ctx_6dc350116222`（3807–3904），19 初交 `task_4e6822900e02 / ctx_865ba431450e`（3905–4002），19 返工 `task_b7123c0e1e17 / ctx_c3aa06524c2a`（4003–4100）。后三跳均 `follow_up`、同进程 `INHERITED`，无重发和另起。四跳完成不等于进程已退出。
2. 额度恢复后 `worker-show` 的精确观察仍在线，但投影 `unverifiable/stale_status` 且 `retained/user_requested`。通过 `msg_b7a1c0a2a691` 暂停询问；`msg_2398b84000e3`（4129–4174）要求等待。原协调者 `msg_a6d8490f3fc8`（4175–4202）正式转达用户选择「授权一次受控释放」，仅此原资源，不准强制关闭、重试或再次释放。
3. 释放前自验 `active`、唯一在途为 19 返工、原身份、无转交、权限已于 14:16:48.097Z 撤回、四项 `completed`。原资源 `wtr_38aa15700672`、句柄 `term_2f3eaacd-fdb2-4777-b787-57e9cbe72cab`、标签 `worker-task_80947d640a27`、进程代次 `@@10fcd077:ae7ba499-4ba9-4d75-933e-c5a0e9176ee7` 均一致。会话最后 `done` 时间仍为 `1797171426414`，不当作退出证据；未见接管、新回合或既往释放请求。
4. 依 D1 第 5 项等价官方单步，启用 `pipefail`，仅对 `ctx_c3aa06524c2a` 执行一次 `worker-release`，命令和 `tee` 均退出 0。原始回执 **4203–4222 行**，ID `138afa3a-8c1f-40dc-aadb-a48171f114d4`，requestId `b6892ac2-9048-42dc-8bbb-2570ace06b69`，`replayed=false`、`released / closed_agent_terminal`、`archive.status=unavailable`。完整回执中该派发的释放记录恰好一条。未用 `task-step.py release` 重放，未 stop、abandon、操作界面或手动关终端。
5. 17:25:13Z 官方释放完成。复核 `worker-show`：原进程 `liveness=exited` 来源 `resource_release`、`exactWorker=true / observation=exited`，资源的 `state`、`releaseState`、`terminalState` 均为 `released`，未转交、无错误、恢复次数 0，历史句柄 disconnected、不可写。未截断本地工作区布局剩 2 个终端，原标签、句柄、代次均已消失。`worker-list` 全 28 跳中原开发者四跳全部 `succeeded/exited`，末跳终端 `released`，其余只有本段活跃；28 个任务中 23 completed、3 failed、1 blocked、1 dispatched（本段），既有失败未改。按真实回执经 `relay.py append` 记唯一释放行 285，复核 `inflight=[]`、终点 `4fcdf32`、工作区干净。

## 📊 证据摘要

段内真实命中 G1、G2、G6、S1、S2、S4、S5。S2 查询由 hook 同时标 S3，不作为额外调用。原生 Serena `initial_instructions` 明确激活本 worktree；`get_current_config` 未暴露，精确 `/parseFrame` 命中，未返回可选 Source URI，绑定以原生返回绝对根为准。未使用其他 LSP 或文本检索代替语义核验。

| JSONL 绝对路径 | 行数 | 用途 |
|---|---:|---|
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-hook-main.jsonl` | 197 | 段检查与验收 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-dev-worker.jsonl` | 134 | 初交 1–99，返工 100–134 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-s5.jsonl` | 1 | 任务 18 正式 S5 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task19-hook-main.jsonl` | 84 | 段检查与验收 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task19-dev-worker.jsonl` | 51 | 初交 1–28，返工 29–51 |
| `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task19-s5.jsonl` | 1 | 任务 19 正式 S5 |

以上按文件计 468 行。另有 `super-dev-phase2-task18-hook-conv-4d76f272.jsonl` 194 行、`super-dev-phase2-task19-hook-conv-4d76f272.jsonl` 69 行，是开发者自动记录镜像，仅供复查，已包含在证据门的原始行数，不重复统计。行数不等于调用数。

## ✅ 铁律合规性声明

下列数字是对应任务上表文件的物理行号。复合命令按所含实际子命令说明，手记标签差异不改历史。

- **任务 18 段 hook**：G1 → 4、11、32–33、57、61、130；G2 → 4、32–33、61、130。首次 `graphify-ready affected bridge.go --depth 2` 退出 4 `No unique node match for bridge.go`，失败未形成成功钩子行；4、32–33 经 explain、Bridge、完整节点 `desktop_bridge` 及 `restrictWindow` 定位，`windowAssets` 变量由 Serena 精确核实。S1 → 3、5–10、12–19、27、29–31、34–37、39–41、46、52–54、56、59、62–118、127–129、131–160、170、172–174、176、178、180、184、190、194、196；S2/S3 → 20–26、28、38、42、44–45、47、49–51、55、58、60、119–126、161–169、171、175、177、197。S5 → 独立文件 1，底层 130–197，13 个源码文件全部概览、定义和诊断，诊断无错误警告；HTML/CSS/JSON 按非语义资源核对。
- **任务 18 开发手记**：G1 → 9、11、25–26、96–98、103–105、133；G2 → 10、27、99、134；G6 → 95、132（132 原标签 G1，实际为 update）。S1 → 4–8、12–21、28–36、45–49、53–58、67–79、81–90、100–102、111–115、128–129；S2 → 22–24、91–94、130–131；S4 → 37–44、50–52、59–66、80、106–110、116–127。
- **任务 19 段 hook**：G1 → 1、8、43–44、49；G2 → 1、8、44、49。S1 → 2–4、6、9–21、23–25、27、29–31、33、35–38、45–48、50–63、77–84；S2/S3 → 5、7、22、26、28、32、34、39–42、64–66、68–72、74。S5 → 独立文件 1，恢复后完整区间 49–84，4 个 TS 文件概览、定义和诊断，67、73、75、76 诊断无错误警告，内置 JSON 单独校验。
- **任务 19 开发手记**：G1 → 4、6、26–27、33–34、49–50；G2 → 5、28、51；G6 → 25、48（25 原标签 G1，实际为 update）。S1 → 7、9–14、20–22、24、29–32、41、44、47；S2 → 8、23、45–46；S4 → 15–19、35–40、42–43。

## 自测问题表

| 序号 | 问题现象 | 根因/类型 | 解决办法 | 复验方式/结果 |
|---|---|---|---|---|
| 1 | 首页切项目残留、动作误报、旧勾选和失焦 | 缺少完整作用域、状态和预览复核 | 原开发者一次返工，重置快照、核验回执和确认、恢复有效焦点 | 红 4 → 10/10，Go 与打包通过 |
| 2 | 同根不同编号、宽权限与伪造指引可被采信 | 项目身份与数据来源约束不足 | 原开发者一次返工，核对双重身份、文件可信度、整份豁免和固定内置锁 | 红 3 → 8/8，24+84 关联通过 |
| 3 | 开发者结算后保留、投影过期 | 保留策略与进程退出是不同事实 | 暂停询问，用户仅准一次官方释放 | 原资源已释放、进程退出、无在途 |

## ⛔ 硬停标记

本段限定范围内已无未解决硬停。仅将本段结果交还原协调者，不启动任务 20 或下一接力段。真实来源、实机、发行与作者流程等前提仍未满足，不自动扩大授权。
