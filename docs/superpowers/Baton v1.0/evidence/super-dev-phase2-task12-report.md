# 任务 12 · Orca 协调边界隔离验收

**DONE_WITH_CONCERNS：用户改定的隔离范围通过；真实接入未验证、未启用。** 2026-12-13 UTC，`feature/v1.0`，`7966f81cdbc07f5b7cae62cc13827a9ab4afec0d..8a6e6174d915529d07d9a10fda4cb1d03060a3cb`，4 个文件，+517/−4。新增 `src/workbench/execution/orca.ts`、`src/workbench/execution/orca-receipt.ts`、`tests/workbench/orca.test.ts`；修改 `src/workbench/execution/coordinator.ts`。

## 验收边界

- 原目标为非 Orca 桌面进程进入真实协调会话、交接、回传和点击返回原标签。本机为 1.4.306，旧调研为 1.4.304。当版指南和只读帮助说明工作区要取完整地址、启动可为 chat 或 terminal、监督依赖真实调用身份、默认 check 消费本人邮件、切换需用户要求；不证明外部进程可完成上述动作。未执行这些产品操作，也未以本次开发编排的身份或收据充当证据。
- `msg_c4a25715a570` 转达「先做隔离开发」，`msg_c36e5e9c272c` 授权受控释放和限定接手。实际复核旧跳已退出、资源释放且零在途后，第 5 段 `ctx_a77471889fa2`（claude/codex/gpt-6.3-astra[1m]）直接实施和验收，需独立终审。见账本 231–235 及[裁决](super-dev-phase2-task12-rulings-seg5.md)。
- 仅从测试注入隔离能力，默认拒绝，不实现真实启动、收信、切换或停止。编译计划与唯一安全入口、规范根、同机唯一地址和会话对象均要匹配。认领持久化后才交接；严格内部投影另核对外部运行、任务、派发、终端和进程代次。无真实 CLI 解析或网络入口，真实接入另批实证。

## 红绿与结果

- [06:30:09](test-runs/20261213T063009Z-task12-red.log) 旧入口把 Orca 计划交给本机协调器，出现 wrong-owner；非真实进程启动。[06:32:36](test-runs/20261213T063236Z-task12-isolated-red.log) 拒绝骨架 7/17 失败；[06:34:20](test-runs/20261213T063420Z-task12-iter.log) 17/17。
- [06:35:34](test-runs/20261213T063534Z-task12-guard-red.log) 3/21 失败：启动回执自称成功或失败均提前结算，发现错误回显原文。修复为启动至多送达，结果须独立查询，身份重核并屏蔽原始异常。[06:36:24](test-runs/20261213T063624Z-task12-green.log) 21/21、[关联](test-runs/20261213T063626Z-task12-regression.log) 110/110。
- 干净提交 [06:37:45](test-runs/20261213T063745Z-task12-regression.log) 110/110，[06:39:13](test-runs/20261213T063913Z-task12.log) 原命令 `pnpm exec vitest run tests/workbench/orca.test.ts` 21/21，无失败、错误或跳过。覆盖身份缺失、歧义、异机、未观测、丢回执、并发重复、冷恢复、等待、迟到与重复、错误归属、正文及指令拒绝，不改派本机。Node 26.5.0、pnpm 10.23.0 离线，构建、严格 tsc、diff 检查通过。合成目录已移入废纸篓。finish 返回 recorded / PASS / updated / s5=recorded，复验证据门通过，计划写回 4/4 仅指隔离范围，整体 11/27。

## 📊 证据摘要

`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task12-hook-main.jsonl` 159 行，本段 22–159 共 138 行；`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task12-s5.jsonl` 1 行。旧编号记录不作为本次验收。

## ✅ 铁律合规性声明

G1 → 22–26、63–64、86、95、103、131、142、159；G6 → 142。S1 → 27–29、31–32、34–45、48、50、52–59、61–62、65–68、70–81、83–84、87–91、94、96–97、99–102、108、110–111、113–114、123–124、127、130、143–150。S2 → 30、33、46–47、49、51、60、69、82、85、92–93、98、109、112、125–126、128–129、139–140、151–152、155–156。S4 → 105、107、116–117、119、132、135。S5 → 独立记录 1，底层 142–159 覆盖 4 文件概览、定义、引用及空诊断。NA → 104、106、115、118、120–122、133–134、136–138、141、153–154、157–158。

## ⛔ 硬停标记

本次隔离范围无未解决硬停。未授权的真实接入仍禁用，未操作用户终端、凭据、网络和宿主配置。