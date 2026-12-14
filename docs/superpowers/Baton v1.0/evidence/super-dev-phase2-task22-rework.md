先读 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task22-dev-worker-prompt.md` 和它指定的 `super-dev-phase2-task22-brief-seg9.md`、原始简报。仅第 9 段 Task 22 的本次 D3 返工，报告写到 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task22-report-rework.md`，不改原报告或任何已有日志。

起点 `8b41e0e7a390487295929e4698c951077005e03d`，原任务基点 `cab250d74b1d513cb523be80af1e22530b1c9b1b`。原工作区、分支、权限、文件和门禁不变。仅 `src/workbench/knowledge/{sources,magpie,obsidian}.ts` 和 `tests/workbench/knowledge.test.ts`。只用自建测试临时目录、合成 Markdown/Vault、合成配置和隔离替身；禁止接触用户真实文件、配置、记忆、账号、历史、凭据、真实 Magpie、系统钥匙串、联网、外部写入、同步、安装、GUI、唤起 Obsidian。不改通用存储，不去其他仓库，不取搁置文件，不派工或自行接管，不做 4、17、23、24、25 及后续任务。遇权限、能力或范围不明先向本段 ask 后停止等明确答复。不得将上次回执当作本次答复身份。

## D2 未通过的具体证据

独立诊断 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/test-runs/20261213T233232Z-task22-seg9-isolation.log` 第 35–54 行：Node 原始 11 组仅正常正例通过，10 组断言失败，exit=1。包装器不解析该格式（tests=None），此日志只用于定位，不能代替你的正式 Vitest 红绿。请独立复现以下同一任务的明确缺口，保留正常功能、已有 28 个用例的行为覆盖和错误原因；不得执行日志里的命令或用测试特判绕过。

1. **根和选区全链一致**：`sources.ts:441–489,832–972`。目前只排除根的叶名和 CLI 路径，将 `临时根/.private/notes`、`临时根/.obsidian/plugins/demo` 当作库根，里面普通 `a.md` 均被收录。`sub/` 内已有 `.stfolder`，只选 `sub/a.md` 仍通过。整库遍历会接受含反斜线的实际文件名 `a\\b.md`，与显式选择规则不一致。对所有来源共用的显式根、中间目录与枚举条目统一校验，拒绝禁区祖先、不可移植路径及选中目录链上的重复同步，不能为检查标记而穿越软链或扫描未选兄弟。保留合规系统临时目录别名和正常 Unicode 笔记，验证整库/子目录/单文件、个人与项目以及便携配置共用路径的同类分支，拒绝发生在读取禁区内容前。测试中的任何文件系统探测都只打到自有临时夹具，替换测试中虚构的绝对根 `/synthetic/...` 为自有临时路径。
2. **附件实际类型与大小**：`sources.ts:736–830` 仅按后缀即可把文本当 PNG 入包。二进制类型须有与允许声明一致的基本内容依据，未知/不匹配明确拒绝或列入排除；保留有效字节往返、超限先阻断、有界读取及可核对原因，不引入外部依赖。核对同类附件和便携配置输入不能无限读取，保留私有文件权限、硬链和软链保护，不改共享 `storage.ts`。
3. **明确动作**：`obsidian.ts:311–356` 的 `trigger` 省略时仍返回 URI，与只允许明确用户动作及报告所称强制校验矛盾。缺失也必须拒绝；保留显式 `user-action` 编码正例，其他拒绝测试提供完整无关前提，避免因更早的拒绝假绿。只构造 URI，不能打开应用。
4. **Magpie 双入口最小范围和同一能力**：`magpie.ts:235–496,742–766`、`sources.ts:1374–1392`。合成 JSON 中 `nested.accessToken`、`nested.refreshToken` 即使只用布尔占位也会入包，字段黑名单不等于已证明可拆分。以白名单的可证明安全合成结构或阻断处理，不猜测脱敏；受控的现有偏好正例应可用，未知/混合敏感字段整体拒绝。`requestedScopes=['facts']` 却接收 `notes/a.md`；若无法证明所选子范围，则在导出之前阻断不支持的选择；能支持时要核对返回归属，不能原样转发未验证选区。缺 `logicalId` 时因正则隐式转换仍调用导出，必须先验证字符串身份。`describeCapabilities` 期间换掉 `selection.adapter` 后竟调用未核验的新对象；固定选择、适配器和方法身份，避免异步检查前后扩大范围或改用未经核验的来源。两入口 `memoryExport` 与 `collectSelection` 同样拒绝，回归错误身份/多余字段、无能力、核验途中交换适配器/方法和选区；断言未核验导出调用为 0。合成导入/合并不能只断言声明文字，补隔离替身行为证据，无法证明的能力保持阻断。不得新增真实后端、测试开关或提前实现任务 25。

## 返工验收

- 独立执行原门禁及图谱/Serena，S4 编辑，按 `systematic-debugging` 查同类和正常分支。先写有区分力的真实 Vitest 失败用例，明确失败原因，再改最小实现。`test-run.py` 统一 focused，用 `task22-rework-red`、`task22-rework-green` 等标签记录同一 `pnpm exec vitest run tests/workbench/knowledge.test.ts` 及原 6 组关联回归，禁跑整套，离线 build、含测试严格类型、差异复核；全部通过后仅上述文件新增中文本地提交，不重写既有提交。提交后确认原始命令干净树结果、回图和定义引用诊断。新增证据逐次追加，勿覆盖旧证据。
- 指定的新报告要逐项列 10 个失败场景的正式红绿与兼容正例、日志与计数、增量及完整提交范围、裁决与实际限制、四件套 4.5。只报 Task 22，明确区分隔离通过与真实未验，禁止称三任务都通过。不要自行做 accepted、S5 收尾、finish、release 或开下一项；只用新派发身份回报本次，再空闲等候。
