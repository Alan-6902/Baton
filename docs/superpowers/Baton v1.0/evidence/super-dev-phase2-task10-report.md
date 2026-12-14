# 任务 10 · Pi、Antigravity 与四种 CLI 能力边界

**DONE_WITH_CONCERNS：隔离开发及回归通过。真实 AI 会话未获授权，四种宿主的真实启动、等待、接续、跳转与退出能力均未据此验收。** 按用户点名和 `msg_3afb2d80264b`、`msg_fdee2c10f124`，由原第 4 段 `ctx_93a01be475f8` 的 `claude/codex/gpt-6.3-astra[1m]` 直接实现和验证，没有再派发。需保留后续独立终审。

## 提交与范围

工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`。任务 9 完成行和计划写回后才取 `task-10-brief.md`。基点 `67c2d075904898b285c68d4103c8280db988841a`，提交 `ba806fe2c9b3af9f93f0c51f9328cc1e08feee6d`，新增 `src/workbench/execution/{pi,agy,capabilities}.ts`、`tests/workbench/pi-agy.test.ts`，修改 `scripts/workbench/session-check.mjs`，5 个文件 +262/−12，未改旧 Runner、用户配置或宿主 Hook。`git diff --check` 通过，工作区干净。裁决见 [原文](super-dev-phase2-task10-rulings-seg4.md)，账本第 214–217 行。

## 离线探针与权限停点

- Antigravity CLI `agy --version` 为 `1.5.30`，`--help` 首次 exit=0 但参数在 stderr。按 `msg_81c06fec84c0` 仅再查一次帮助，合并两路只留参数行，确认 `--conversation` 按 ID、`--continue` 指向最近会话，后者不使用。没有重查版本。
- Pi 的自设额外隔离层先拒绝 `cli-runtime.js`，按 `msg_81c06fec84c0` 增加该单文件后再拒绝 `chunks/chunk-Q6QBNASS.js`。两次 `EPERM` 均停止并先报协调者，没有自行扩大读取范围。根据 `msg_fdf35219e44c`，逐一核实包名 `@earendil-works/pi-coding-agent`、版本 `1.7.0`、`bin.pi=dist/bundle/cli.js`，规范根及所用目录和文件无软链、属当前用户、无组或其他人写权限。只对 `package.json`、bundle 直属 4 个 JS 和 chunks 直属 85 个 JS 按非递归清单生成精确只读 literal。90 个相对路径以字典序和 LF 无尾换行的 SHA256 为 `0aa3bfe324ed74b1cd92b10c565c67bdeac1343541d886d2af880ab5a576b875`，是路径集合摘要，不是内容签名；未查看分块源码。
- 最终只执行一次 Pi `--version`、一次 `--help`，均 exit=0，版本 `1.7.0`。帮助明确 `--session <path|id>` 支持路径和完整或部分 ID，`--session-id` 会在缺失时新建，`--continue` 为最近会话，`--resume` 是选择器。仅使用 `--session` 和经原绑定校验的完整 ID 构造接续参数。
- 命令从原工作区发起，探针禁网、使用最小无凭据环境与临时 HOME、禁用户和项目文件内容、只许该临时根写入，不改宿主权限。专属临时根 `bt10probe-9vjqsvt5`、`bt10probe-mvwktjli`、`bt10probe-4vetobcx` 已分别核实并移入废纸篓。未触发真实模型、真实会话、外部写入、安装、UI 或签名发布。

## RED → GREEN 与 Expected 对照

以下均为 2026-12-13 UTC。测试运行器 Node 26.5.0 arm64、pnpm 10.23.0，`test-run.py run --scope focused`；主命令 `pnpm exec vitest run tests/workbench/pi-agy.test.ts tests/runners/lifecycle.test.ts`。

| 时间 | 场景与结果 |
|---|---|
| [00:37:11](test-runs/20261213T003711Z-task10-red.log) | 19 项中 16 项失败，3 项既有生命周期通过；拒绝式骨架未识别适配器或证明，诊断不支持两种新 CLI。多条负向用例此时在查找适配器处中止，不声称逐个复现了错误放行。 |
| [00:38:18](test-runs/20261213T003818Z-task10-iter.log) | 17 项通过，仅原诊断入口仍拒绝 Pi 和 agy 两项。短号/路径拒绝、未知版本、静默退出 0 不判成功已通过。 |
| [00:39:12](test-runs/20261213T003912Z-task10-green.log) | 统一使用适配器映射，19/19。关联回归 [00:39:14](test-runs/20261213T003914Z-task10-regression.log) 39/39。 |
| [00:41:08](test-runs/20261213T004108Z-task10-guard-red.log) | 新增 agy 开启新会话时无附加参数的路径保护测试。仅测试命令构造，1 项复现 `expected [Function] to throw an error`，16 项经过过滤，未执行合成路径。 |
| [00:41:34](test-runs/20261213T004134Z-task10-guard-green.log) | 加入无需转义的绝对路径约束，20/20 通过。 |
| [00:42:43](test-runs/20261213T004243Z-task10-regression.log) | 干净提交 `ba806fe`，本机执行器 19、Claude/Codex 16、旧 argv 4，39/39 通过。 |
| [00:44:33](test-runs/20261213T004433Z-task10.log) | `finish` 在同一干净提交完成能力矩阵 17、旧生命周期 3，共 20/20。无失败、错误或跳过。 |

- 单一不可变映射选择四个 ID 的适配器及版本，未知版本禁止操作；`capabilitiesFor(id, version)` 只承认已知参数形式。可信服务端可另传本次注册的 `SessionHost`，操作能力沿用任务 9 的严格版本、身份、权限和事件证明。未证实状态源则禁用待答与根能力，旧 `PiRunner.rootSafe` 不作为依据。诊断脚本仅调用固定 Node 伪程序，原生字段始终 `unverified`。
- 已测启动与按 ID 恢复分离、拒绝短 ID/路径/最近会话/跨尝试、两种无事件进程以 0 退出时只得 `unknown/unverified`、合成鉴别通道按序收到三帧。真实 `agy` 原生 ID 格式和两种宿主的生命周期来源仍待批准核实；保守只接收绑定中的完整 UUID。无头和原生身份不同，不读原始聊天日志。无参 agy 路径含空格或 Shell 特殊字符时拒绝注册，不去更改共享 tmux 行为。
- `pnpm build`、本段全部 TS/JS 严格 `tsc --noEmit --allowJs --checkJs`、`node --check` 和差异检查均通过。S5 全 5 文件零错误和警告，`finish` 为 `task_done=recorded evidence=PASS plan=updated s5=recorded`。计划任务 10 为 3/3，任务 4 仍 0/4，未运行整套回归。

## 📊 证据摘要

本任务实际命中 G1、G2、G6、S1、S2、S4、S5。`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task10-hook-main.jsonl` 共 144 行，本计划 17–144 共 128 行，旧计划 1–16 未计入；`/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task10-s5.jsonl` 共 1 行。初始工具返回当前工作区的绝对激活根，`/parseFrame` 唯一命中，未伪造可选 Source URI。

## ✅ 铁律合规性声明

- G1 → 18、19、72、112、115、120、126；G2 → 19、126（复合命令按实际子命令）；G6 → 120 更新 5 文件，无 LLM。
- S1 → 20–43、48、50、58–61、63、66–67、69、71、73–74、76–78、85–89、98–99、102–103、107–109、117、121–125、128、130、132–133、141、143。
- S2 → 44–47、49、51–57、62、64–65、68、70、75、79–80、100–101、104–106、110–111、119、127、134–137、142、144；S3 为自动共标。
- S4 → 82–84、90、92、113–114；NA → 17、81、91、93–97、116、118、129、131、138–140。
- S5 → `super-dev-phase2-task10-s5.jsonl` 1；底层事实 120–144，五文件最终诊断 129、131、138–140。

## ⛔ 硬停标记

本次隔离任务无未解决硬停。真实联调、付费、外部服务、持续通知和真实窗口定位仍需在实际依赖前分别报原协调者取得授权，不以本报告代替。
