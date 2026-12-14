# 第 2 段开发单元：任务 4（只做机制，方案 B）

先完整 Read 以下路径；命令里含空格的路径要加引号。第 1 份是 `task-step.py brief` 生成的原始任务说明，文件清单、测试、预期和提交主题以它为准。

1. `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-4-brief.md`
2. `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task3-language-20261212.md`（授权与恢复边界，不得扩大）
3. `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task3-report.md`（任务 3 的包布局、版本锁、窗口白名单、Bridge 只放行 health）
4. 活账本 `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/progress.md` 中全部 `Task 4: Ruling:` 行，以及 Isolation、Boundary、Baseline 行。规格只读 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/specs/baton-workbench-spec.md` 第 78–86 行（§3 C），计划只读第 52 行和第 89–96 行。不要重读整份计划或规格，也不要推进任务 5。

## 为什么只做机制

计划第 93 行要求先确认作者明确可分发的 Super-X 发布版本：来源与固定版本、六个入口、配套脚本和组件、最小规则、许可证、再分发范围和脱敏清单。现在没有这份授权，原协调者也没有答复，所以本段裁决选 B：把机制和校验做完整，但不放入任何作者内容；拿到授权的发行输入之前，真实打包一律拒绝。规格第 82 行禁止用占位文件冒充安装完成，所以不能造假条目。

## 范围与验收

- 工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，分支 `feature/v1.0`，基点 `6031d803b96d2474e711911e6929f419c1ae089d`。只改原始任务说明列出的文件。如果确实需要额外文件，先按最小改动做，并写 `Task 4: Ruling:` 说明理由。不改 `src/core/identity.ts`、`src/cli.ts` 等旧 CLI 代码，`identityText` 只是隔离锚点。任务 1–3 的契约、窗口白名单和 Bridge 限制保持不变。
- **不碰作者资产**：不读取、不复制 `~/.agents/skills`、`~/.config/magpie/library`、`~/.claude/skills`、`~/.codex`、Super-X 源码仓、规则仓或任何用户目录里的技能、规则、脚本。测试只用测试自己在临时目录里生成的夹具。仓库文件里不能写入本机真实的用户名、家目录路径、邮箱或主机名；判断「作者标识」时，在运行时取当前构建用户的信息，或使用夹具里的虚构标识，不能把真实值硬编码进仓库。
- **资源目录**：`resources/workbench/super-x/manifest.json` 和 `workflows.json` 要明确标注「未授权、零入口」，不放任何条目。`NOTICE.md` 写明：没有包含作者内容、原因，以及补授权需要哪几项。
- **`bundleFlows`**：只接受显式传入的授权发行目录和审定清单，核对许可证与再分发字段、SHA-256 指纹，只接受相对路径。软链越界、绝对路径、携带作者标识、指纹不符都要拒绝。没有授权输入时直接退出非 0，给固定的原因码，绝不改去扫描本机目录兜底。
- **`loadFlows(bundle)`**：返回 `FlowCatalog`，每个入口有 ID、版本、动作、依赖、手动条件、相对路径和指纹；只读清单和可执行资产分开校验。资产被篡改时，该入口不可执行。离线、没有 Magpie 时只能预览，启用 Skill 要给出明确的不可用原因；没有凭据时只展示。更新不覆盖本机私有偏好。六个入口（初始化、规划、开发、测试、评审、更新）及其前提要能用类型表达，并用夹具验证。手动入口不能自动串起来，不能模拟确认。
- **`packageLocal`**：只嵌入审定过的零入口清单，输出里如实标明作者流程未授权、未包含。任务 3 的 `pnpm workbench:package` 必须照常产出本地测试包。
- **`mount`**：显示流程目录的预览和状态；零入口时显示「作者流程未就绪：缺少作者授权的发行输入」。任务 3 的窗口只放行固定清单资源和 health。如果预览数据需要新的只读通道，选能保持白名单的最小方案（例如把审定清单作为固定资源，或新增一个固定的只读动作），记 Ruling，不开放任意路径或命令。
- **编辑方式**：`packageLocal`、`mount` 已经存在，整体替换符号用 Serena 的 `replace_symbol_body` 或 `insert_*`（S4）；只改几行时可以用 `replace_content`，并在报告里说明。新建的 TS、MJS 文件和改过的 JS、MJS 文件，都要在真实文件上做符号、引用和诊断检查。宏观影响面用 graphify。

## 环境、测试与回报

- 每条命令只在进程内 `export PATH="/usr/local/bin:$PATH"`。Go 命令沿用任务 3 的离线设置。不安装、不联网取材、不签名、不发布、不跨仓改动，也不启动窗口；确实需要实机启动时先 ask。
- 先用 `test-run.py` 留下可判别的 `task4-red` 断言红灯，再实现到 `task4-green`，用的都是原始任务说明里的聚焦命令；尽量让每个子测试都先见红，做不到的如实说明原因。转绿后，再各跑一次 `pnpm exec vitest run tests/workbench/shell.test.ts`（标签 `task4-regress-shell`）和 `pnpm build` 做回归，证明任务 3 没有被破坏。不提前跑 `pnpm test`，不改测试运行器。
- 中文提交。主题按计划惯例用任务标题，正文必须写明：未包含作者内容，拿到授权前拒绝真实打包。回报前工作区要干净。
- 遇到需要用户拍板的问题，用 Orca ask 问段协调者，然后结束本轮等待。不另起执行者，不切换模型。报告写到四件套指定的路径，含结论、提交范围、RED → GREEN 对照、Expected 对照、Ruling、剩余限制和四件套 4.5 三项。S5、finish、写回和释放由段协调者负责。
