# 工作台调研：入口核验（非设计审批）

Route: ORCA，本机 Baton/.worktrees/v1.0，super-plan 最复杂档由主会话负责；跨区源码证据按目标独立核对。

- 2026-12-12，工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`，HEAD `d09ab486e7da74110366d639380c73274c6f6dec`。会话启动时已有未提交的界面、运行时、测试、配置等改动，本次不改动或提交它们。
- `gates-env.sh phase0`、三组件检查、Serena 绑定与 `src/tui/App.tsx` 概览、graphify 影响面、hook-seen 核验通过。根目录无 AGENTS.md；`package.json` 和 `tsconfig.json` 指向 Node >=26、pnpm、TypeScript、Ink、Vitest。
- 旧 `baton-v1.0-plan.md` 自报 12/12，`baton-v1.0-spec.md` 设计为不依赖 Orca 的终端产品，不把其审批沿用到工作台。新议题单独调研，不覆盖旧文档。本轮无外部需求文档，需调查公开参照项目与现有本机能力。
- 当前仅规划，尚未确认基座、复用边界、执行路径或同步内容；未授权修改配置、发送业务数据或远程写入。
