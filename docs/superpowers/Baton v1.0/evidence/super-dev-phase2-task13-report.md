# 任务 13 · 公共资源归属隔离验收

**DONE_WITH_CONCERNS：通用资源的隔离实现通过。真实 Magpie 资源操作、宿主挂载及应用入口没有启用或验证。** 2026-12-13 UTC，`feature/v1.0`，`8a6e6174d915529d07d9a10fda4cb1d03060a3cb..a2353c3d2b984f827cc01e79a9456be23bd3dd26`。第 5 段按用户点名执行与复核，独立终审仍需要。新增 `src/workbench/resources/{magpie,ownership}.ts`、`tests/workbench/magpie.test.ts`，并依计划第 44 行在 `src/workbench/contracts.ts` 首次定义共享 Approval（纯类型 7 行），4 文件 +382。账本 236–238，[原裁决](super-dev-phase2-task13-rulings-seg5.md)。

## 能力边界

- 从代码工作区运行 `/Applications/magpie.app/Contents/MacOS/magpie`，空环境、隔离 HOME、禁网、禁文件写入、禁用户目录读取、禁派生进程。只执行 `--version`、`--help`、`library help`，均成功。首次过滤漏掉带产品名前缀的版本输出，复核原文 `magpie 0.1.5560`。仅确认库、MCP 路由/本机策略、Skill 分发/共享、所有者操作等帮助。没有执行库清单、mcp show、sync、应用、恢复、安装、开关或接入作者工作流；未读取真实配置、凭据、会话及第三方源码。未找到足以证明安全统一预览、复核、恢复的真实接口，不能把说明当验证。
- `readInventory()` 无数据源时为未连接并提示安装/打开，非空库；只消费严格状态投影，区分登记、挂载、宿主独立确认、不支持，拒绝命令、配置正文、重复身份和 Serena 项目标识。`requestApproval` 绑定所有者、动作、引用、宿主、版本与状态，明确确认后发一次性审批；`applyResource` 消费原对象，前后复核同一所有者。分发和恢复分别授权，不改变 direct/Hub/共享、仅本机和逐项审批。失败不重试、不另写本地配置或自动回滚；未知不冒充成功。无支持时仅给原管理入口指引，不操作 UI。进程内同一所有者并发保护不替代跨进程原子操作。

## 红绿与复验

- [06:44:52](test-runs/20261213T064452Z-task13-red.log) 16 项中 14 失败，含离线误判、预览被拒等，非导入错误；部分后置断言尚未执行。实现后 [06:46:18](test-runs/20261213T064618Z-task13-iter.log) 16/16。
- [06:47:37](test-runs/20261213T064737Z-task13-concurrency-red.log) 18 项中 1 失败：同一预览两次独立批准并发提交均返回 applied；改为从写前复核到写后检查只允许同一所有者一次变更，另一份须重新预览。入口替换和路由漂移已被拒绝或标为未确认。[06:48:28](test-runs/20261213T064828Z-task13-green.log) 18/18、[关联](test-runs/20261213T064829Z-task13-regression.log) 134/134。
- 干净提交 [06:49:45](test-runs/20261213T064945Z-task13-regression.log) 六组 134/134，[06:51:26](test-runs/20261213T065126Z-task13.log) `pnpm exec vitest run tests/workbench/magpie.test.ts` 18/18，零失败、错误、跳过。离线 `pnpm build`、三项任务测试严格 tsc、diff 检查均通过。finish 返回 recorded / evidence PASS / plan updated / S5 recorded，复核通过，计划 4/4，整体 12/27。

## 📊 证据摘要

`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task13-hook-main.jsonl` 81 行，`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task13-s5.jsonl` 1 行。前置复合命令 `graphify explain capabilities.ts` 返回已有适配器；`graphify explain Approval` 在新建前退出 4（No exact match，提示 ManualApprovalRequest），hook 未单列该失败命令；随后精确核明是旧运行人工批准而非资源审批，不作为工具故障或已有类型。新建后精确命中。

## ✅ 铁律合规性声明

G1 → 1–3、19、36、54、61–62、81；G2 → 12、80；G6 → 62。S1 → 5–8、10–11、13、15–16、20–21、23、27–30、32–33、48、50–52、63–71。S2 → 4、9、14、17–18、22、24–25、31、34–35、44、47、49、53、59、72–73、75–76。S4 → 26、38、40–42、55–57。NA → 37、39、43、45–46、58、60、74、77–79。S5 → 独立文件 1，底层 62–81，4 个文件概览、5 个定义、4 个引用、诊断均空，无删除改名。

## ⛔ 硬停标记

本次隔离范围无未解决硬停；真实接口的授权、验证和宿主实际资源操作不在本段交付范围。