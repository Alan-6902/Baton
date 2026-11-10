# Baton

终端里的 agent 调度管理层：根节点只负责路由与用户对话，职能节点执行任务，组织共识通过 MCP tool 按需查询。

Baton 不实现 agent 本体，不依赖 Orca；复用本地 Claude、Codex、Pi CLI，适配器只负责参数与事件流。

## 核心约束

1. 用户只面对根节点，下级待决问题用 Report attention 沿链上抛。
2. 共识不进入身份 prompt，只通过 `consensus_query` 查询。
3. 根节点移除执行工具，职能节点按 preset 获得执行权限。
4. 本地优先：core Unix socket + stdio MCP shim，事件日志仅追加。

## 当前状态

v0.1 骨架：TypeScript + Ink，协作协议、工单、共识库、三种 Runner 与 FakeRunner 回归已实现。
真实 CLI 续话与模型兼容性仍需人工验收，不以参数快照冒充实际运行通过。

## 启动与测试

需要 Node >= 26、pnpm 10：

```bash
pnpm install
pnpm test
pnpm build
pnpm dev --max-depth 2 --root-runner claude
node dist/cli.js --help
```

根 Runner 支持 Claude/Pi；Codex 因普通 CLI 无法严格移除全部执行工具，首版仅作职能节点。
根只在收到用户输入时开始一轮，TUI 输入数字选择待答问题；空回答不提交。

可覆盖 `--cwd`、`--state-dir`、`--config-dir`、`--presets-dir`、`--consensus-dir`、`--max-depth`、`--root-runner`。
用户配置不存在时使用仓库 `examples/`；本程序不自动写入用户 preset/共识目录。

消息与结果到达时，空闲上级自动开始下一轮；活跃轮次用 `wait_agent` 等待后，以 `inbox_claim` 领取正文。
所有 MCP 返回文本超过 600 字符时提供 `字段名_spill` 指针；用 `read_more({id, offset})` 分页读取，每页最多 600 字符。
工单按 `output_schema` 校验 ready 的 structured 结果，拒绝缺失或类型错误的结果；完整报告保留在事件与 Assignment 中。
关闭会取消等待请求；崩溃残留 socket 经存活检查后移入废纸篓，运行中的实例不会被替换。

```bash
bash scripts/live-check.sh                         # 只提示，不调用真实 CLI
BATON_LIVE=1 bash scripts/live-check.sh claude       # 人工验收，会消耗所选 CLI 的模型额度
```

本机 Unix socket 不构成多用户隔离；执行体是用户授权的本地 CLI，业务任务权限仍由各 CLI 控制。

## 文档与目录

- [立项书](docs/01-立项书.md)
- [技术方案](docs/02-技术方案.md)

```text
src/core/       状态、事件、协议、工单、socket
src/shim/       stdio MCP 转发与工具 schema
src/runners/    CLI 参数、事件流、FakeRunner
src/consensus/  只读共识查询
src/tui/        树、状态、日志、输入
examples/       preset 与共识样例
tests/          正式回归测试
scripts/        人工真实 CLI 验收
```
