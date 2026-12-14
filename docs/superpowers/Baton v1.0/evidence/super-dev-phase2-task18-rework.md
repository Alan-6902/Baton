先读 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-dev-worker-prompt.md` 及其指向的 `super-dev-phase2-task18-brief-seg7.md` 与原简报；新报告写 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task18-report-rework.md`，保留原报告。

这是第 7 段任务 18 唯一一次 D3 返工，不是新任务。当前基点 `29b36b94c59a64d5dac8e87faf61a4bc60e702f8`，总区间起点 `fe0577998867526065bab202a3c8dba657c909fb`。沿用原任务全部门禁、证据、中文本地提交与隔离停点；只在原 worktree 修以下缺口，不做任务 4/17/19/20，不查询搁置路径，不取资产，不真实调度、操作用户终端、开 GUI/应用、联网付费、安装、改宿主、读真实配置/凭据或跨仓。遇需决定或无法核验就 ask 本段并等明确答复，不转派、不写计划或账本、不跑 finish。所有证据归任务 18。

D2 实核原 7+3+190 绿及真实 Go；以下路径仍有缺口。逐项先用 `test-run.py`（`task18-rework-red` 等）观察有区分力的断言红灯，改后绿，不绕开上次正常用例：

1. **禁止串项目与过期显示**。`desktop/ui/app.js:160–198,216–231` 切到 B 仅改项目和 configured，沿用 A 的团队、资源、图谱预览、运行和待办；B 加载前或失败后仍能用 A 数据，且共用 `workbench.state` 锁会让 B 刷新被慢 A 吞掉，旧请求完成后也可能留禁用控件。切换用完整项目+绑定和代次，立即清空旧快照及确认，隔离在途锁和慢回包；失败只显示未核实，不得拿旧数据操作。补 A 已同步有内容→B 延迟/失败、慢 A 切 B、同 ID 不同绑定等用例。未绑定项目不得拿占位符当授权。`service.ts` 默认 workbench.state 不能仅凭窗口传入的 projectId 给任意 rootBindingId（或 demo 模式）返回 readBoard 真实行；没有可信绑定时保守不下发。真实/演练模式不混用。
2. **不误报成功**。`service.ts:162–215,295–368`、`desktop/bridge.go:417–452,533–583`、`desktop/ui/commands.js:325–381`、`app.js:507–558`：同项目不同运行/任务/尝试/ownerEpoch/jumpRef、`manual-entry-required` 都可能显示已定位。核对动作必需数据、请求号、完整绑定与按动作应匹配的引用，拒绝缺少 data 或 project 的伪成功、错配和多余私密字段，不把未经投影的原文穿透至窗口。需要手动返回时明确未跳转并给出安全说明。图谱 `failed`/`unqueryable` 等不要无条件提示可查询（app.js:320–337）；项目状态/隔离评审不能冒充流程已可用。补错误投影与正常回包用例，实际 Go TestActionScope 也要覆盖。
3. **确认必须绑定原预览**。`resources.js` 和 `app.js:160–190,293–339,440–474` 按资源 ID 勾选后重取快照，修订或操作从 distribute 变 restore 仍然沿用旧勾选；图谱新指纹也可继承旧确认。确认绑定项目、动作、版本/预览，刷新或换预览时失效；同类团队预览异步换模板、换来源和在途确认一起排查。补刷新后必须重新确认及不重复执行的回归。`setView` 聚焦后异步 `renderApp` 整树替换会丢焦点；验证键盘切页在异步取数后仍有有效焦点，不能只测被移除节点的 focus 调用。

务必保留现有健康握手、壳/Go 测试和服务四文件锁。全程隔离，不添加额外依赖；交付前验证真实 Go、界面交互、原壳隔离打包、相关回归、离线构建、类型与语义诊断，留退出码及日志。报告对照上述缺口、实际未验范围和必要裁决，按原路径旁的新报告与证据行号回报。不要修改旧报告、重置用户改动或提前去做 19。