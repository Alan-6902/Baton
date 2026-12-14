# 终审追加修复 F6：Serena 管理界面测试在整套并发下不稳定

严重度：Important。交付回归不稳定，阻断收尾。用户已通过结构化表单授权这一次追加的定向修复（终审单轮修复规则的例外），见活账本最新的 `Final: Ruling:`。

## 问题

在 HEAD c8e7ded 的干净树上，`pnpm test` 整套跑了 3 次，有 2 次失败，失败都集中在 `tests/workbench/serena-manager.test.ts`：

1. `confirmedRoot > CLI 与桌面 UI 共用同一 SerenaManager 策略、白名单仅受权 UI 展示边界且防切项目串用与慢回包污染`：第 1126–1128 行先 `prevBtn!.click(); await flushUi();`，再断言 `expect(rootEl.textContent).toContain('127.0.0.1')`，结果失败，界面仍停在「隔离演练预览开始…」。
2. `confirmedRoot > D3缺口1：交付适配与演练 UI/CLI/真实隔离服务同事实对照（不适用动作阻断、白名单带专属核对项）`：在 `assertParity` 第 1362 行（调用点第 1380 行），`uiRoot.querySelector('[data-serena-confirmable=…]')` 返回 null。

证据日志都在 `$PLAN_ROOT/evidence/test-runs/`：`20261214T082304Z-final-suite.log`（1 败）、`20261214T083609Z-final-suite-recheck.log`（2 败）、`20261214T082416Z-final-suite.log`（530/530 通过）。单独重跑这个文件能通过。

## 期望

找到根因，按根因修复，让整套在并发负载下稳定全绿。

- 先判断属于哪一类：
  (a) 测试只用固定次数的 `flushUi()` 等待，而界面更新依赖耗时随负载变化的异步工作，比如真实隔离服务进程、文件 I/O、多个视图挂载时的初始请求；
  (b) 产品界面存在真实竞态，比如旧的慢回包覆盖了新状态、切换项目后迟到的响应没被丢弃，或者任务 26 新增的知识、同步、设备视图在挂载时引入了额外异步工作，和 Serena 视图更新交错。
- 用可复现的方式证明根因：例如在测试替身或服务响应处注入可控延迟，让修复前稳定失败（RED），修复后稳定通过（GREEN）。不能只靠重跑几次碰巧通过。
- 属于 (a)：把固定次数的等待改成按可观察条件等待（等到目标元素或文本出现），设一个足够宽、但有上限的期限，超时时给出清楚的失败信息；保留全部原断言。
- 属于 (b)：修复产品代码里的竞态（desktop/ui 相关文件或服务端），并补能区分修复前后的回归用例。
- 举一反三：检查同一文件的其他用例，以及 `takeover.test.ts`、`desktop.test.ts`、`private-setup.test.ts` 等界面测试里「点击 → flushUi() → 断言异步结果」的同类写法。同根因的一并修，其余列出位置和风险。

## 兼容边界

- 不删除、不放宽任何断言；不加 `.skip`、`.todo`、`retry`、`repeats` 或全局重试配置；不靠单纯调大超时掩盖问题。
- 不改 Vitest 全局并发配置，除非根因证明必须，并写明依据。
- 不改变任务 20、21 的产品语义：白名单、逐项确认、同事实对照、真实管理默认禁用。
- 改产品代码时只修已证实的竞态，不顺手重构。

## 要补的回归用例

- 复现用例：在可控延迟下，修复前失败、修复后通过；经 `test-run.py --scope focused` 留证，标签用 `final-fix6-red` → `final-fix6-green`。
- 兼容用例：`serena-manager.test.ts` 全文件，以及 `takeover.test.ts`、`desktop.test.ts`、`private-setup.test.ts`，修复后都要通过（标签 `final-fix6-compat`）。

## 验收命令

全部经 `test-run.py` 执行，PATH 让 `/usr/local/bin` 优先（Node 26.5.0）。

- 聚焦：`pnpm exec vitest run tests/workbench/serena-manager.test.ts`，以及受影响的界面测试。
- 修完后，在干净提交上连续跑 3 次整套：`test-run.py run --scope full --label final-suite-stability-<1|2|3> --baseline baseline -- pnpm test`，3 次都必须 0 失败。
- 离线 `pnpm build` 通过；如果改了 desktop/ 下的 Go 文件，原生离线跑 `go -C desktop test ./...`。
- 本地中文提交（测试和修复可分两条提交），工作树干净。

## 范围与禁止

只处理本问题；不碰任务 4、17。不联网、不安装、不付费，不做真实同步、系统写入、GUI 或跨仓操作。不读取搁置中的 `src/tui/workspace.ts`；不动用户搁置的内容和 `.git/info/exclude` 里的临时排除块；不转派。遇到超出范围、权限问题，或需要改其他产品文件的情况，用 `orca orchestration ask` 提问并停下等待，同时在报告里写明。

Baseline scope 回归命令：`pnpm test`（对照 test-run.py 的 baseline 记录）。
