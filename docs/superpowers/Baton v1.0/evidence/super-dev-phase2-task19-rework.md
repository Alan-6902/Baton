先读 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task19-dev-worker-prompt.md` 及 `super-dev-phase2-task19-brief-seg7.md` 和原简报；写新报告 `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task19-report-rework.md`，保留原报告。

第 7 段仅任务 19 唯一一次 D3，返工起点 `27fc523365f708435c954f5bcee9c7d2b4ecd80c`，任务总起点 `934e61a3ca3b765cc59b20985c959bdbf957dd46`。保持全部原范围和门禁，限 19 现有五个文件。只用明确选择的临时合成样例，禁止以任何理由读取或检查真实注册/白名单/配置、凭据、日志、宿主目录、作者资产、用户改动及搁置锚点，禁止真实产品调度、运行旧 snapshot/inspect 或真实 Serena CLI、安装、联网、付费、GUI、用户终端、启停、修复迁移、外部写入、跨仓。开发门禁只在本工作区照常，不能混作产品能力。不做 4/17/18/20 等其他任务，不改账本计划或旧证据，不派人。遇阻经 Orca ask 本段后等待，不能自行默认授权。

D2 发现以下与隔离只读范围直接相关的问题。请以真正可判别的红灯分别复现并修复，兼顾正常分支，补前后零变更断言：

1. `src/workbench/tools/project.ts:103–164`：外层 ProjectAccess.projectId=A，内层 serena.projectId=B，selectedRoot 相同且其余探针全绿，仍把 B 的 ready 映为 A 的 available，required 不阻塞。调用前和异步返回时核对完整 ProjectRef、绑定与来源身份；错配不调错项目探针、不返回 B 事实，不满足 required；缺省与可选行为保持。并检查核验期间替换内层身份的情况。
2. `src/workbench/serena/inventory.ts:277–358,389–531,600–759`：文件权限只附注 unsafePermissions，没有阻止就绪。登记样例应按原生约束核实当前用户、0600、固定物理文件和有效登记；例如 0644 即使全部探针成功也不得 ready，不可信记录不据以调用探针。白名单不能仅用 some 命中，权限不合规、混有非法或失效条目应整份不采信，不得为核实它去读取任意外部路径（只允许隔离样例内或可信只读投影）。缺失/无效来源不要冒充已证实未登记。检查 desiredState=stopped 与观测 running 冲突及畸形登记（如相对 dataDir）不得宣称已就绪，保留实际观测与停用意图，禁止唤起、注销或写入。既有 RF4 正常对照和异常情况须保留。
3. `src/workbench/serena/runtime.ts:102,135–196,215–305`：可传任意绝对 lockFile，读取后才验证内容，O_NOFOLLOW 不防父目录软链；合法外形 guidance-only 也可冒充有效来源回传任意指引。只允许内置固定资源或显式受控、隔离且不可跟随父软链的合成输入，不提供任意路径读取；可优先改为固定内置路径 + 纯数据验证测试。`inventory.ts` 同查 stateDir/文件祖先与读后印记，不能越界/读取任意文件及私密信息。用隔离目录内的安全哨兵证明越界、软链、畸形白名单、权限及伪造成功都被阻止，不能读取真实文件。禁止填充真实或占位来源。不要为未授权安装写预留执行逻辑。

按 TDD 组件与开发约定，经 test-run.py --scope focused，标签 task19-rework-red / -green 等，保留红灯原文、聚焦、project 与关联回归、离线构建和严格类型检查退出码，提交后回图和共享语义核对（update 归 G6 不记 G1）。中文本地提交且树干净。新报告列逐项修复、证据及 Ruling（决定、理由、错判代价）、未验事项和合规行号。没有授权调用任何有副作用的真实检查。