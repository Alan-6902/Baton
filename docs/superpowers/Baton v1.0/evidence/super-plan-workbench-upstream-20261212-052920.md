# 工作台：第三方发行版复用证据（讨论前核验）

截至 2026-12-12。用户明确此次第三方参考不需要另建开发分支。这次以发行方公开源码为准，不修改本机 Magpie 检出，不代表本地分支源码或运行验收。先前本机跨仓任务 `task_131bba24df14` / `ctx_a5a7c10eec88` 在前置检查阻塞，未交付源码结论。此记录不替代其证据，不沿用旧项目审批。

## Magpie 可复用什么

- 本机 `magpie --version` 报 0.1.5560；[上游对应标签](https://github.com/yetone/magpie/tree/v0.1.5560) 指向 `f515e78efb658a4d071c44f4d70742da10283633`。该版 [LICENSE](https://github.com/yetone/magpie/blob/v0.1.5560/LICENSE) 为 MIT：允许使用、复制、修改、合并、发布和分发；软件副本或实质性部分须保留版权及许可声明。另有 [THIRD_PARTY_NOTICES](https://github.com/yetone/magpie/blob/v0.1.5560/THIRD_PARTY_NOTICES)，二次发行需单独核对依赖条款，不推论获得原产品品牌或签名授权。
- [桌面架构](https://github.com/yetone/magpie/blob/v0.1.5560/docs/subsystems/gui-shell.md#L3-L23) 是 Wails v3 + Go + 内嵌 Web 资产；主窗、菜单栏和浏览器复用界面。内置页面由宿主注册，和外部插件的权限不同。
- [公开页面声明及权限](https://github.com/yetone/magpie/blob/v0.1.5560/internal/plugin/page.go#L15-L110)：可加侧栏页面、在 Agents 等位置加面板、在 Agent/Provider 行加操作。替换页面仅限 sessions、library、routing、usage。只读授权只有 usage:summary、usage:day、providers:list；不能直接取全局 Agent 实时状态或借页面随意执行 CLI。上游当次新版本 [v0.1.6289](https://github.com/yetone/magpie/blob/v0.1.6289/internal/plugin/page.go#L86-L110) 保留同三项和四种可替换页面，但两个版本页面实现的文件对象不同；[版本比较](https://github.com/yetone/magpie/compare/v0.1.5560...v0.1.6289) 返回 ahead_by=1298，不能由此证明所有版本兼容。
- [窗口挂载](https://github.com/yetone/magpie/blob/v0.1.5560/internal/gui/assets/pluginpages.js#L252-L291) 与 [页面生命周期](https://github.com/yetone/magpie/blob/v0.1.5560/internal/gui/assets/pluginpages.js#L76-L115)：第三方独立页默认在 Plugins 分组，隐藏后可被回收。插件页不能直接当后台调度进程，也不保证能接管首页、应用图标和全局导航。
- [本地服务](https://github.com/yetone/magpie/blob/v0.1.5560/internal/gui/pageservice.go#L17-L40) 与 [宿主唤起](https://github.com/yetone/magpie/blob/v0.1.5560/internal/gui/pluginpage.go#L330-L369)：可由插件宿主部分提供本机服务。桌面窗口和 magpie web 的服务地址机制不同，网页模式存在代理转发；不能以回环地址代替权限验证。页面、进程控制和任务所有权宜分开。官方引用的独立案例 [magpie-chat](https://github.com/Magiczerowxy/magpie-chat/blob/main/package.json) 使用 page.service，不证明已能完成调度。仅阅读，未安装、未调用服务。
- [资源库](https://github.com/yetone/magpie/blob/v0.1.5560/docs/subsystems/library.md#L1-L27) 已有指令、MCP、Skill、Hook、子代理及宿主分发。[会话聚合](https://github.com/yetone/magpie/blob/v0.1.5560/docs/subsystems/gateway-sessions.md#L1-L20) 使用本地文件与网关用量记录，不当作只取状态的看板数据源。
- [同步边界](https://github.com/yetone/magpie/blob/v0.1.5560/docs/subsystems/sync-backup.md#L1-L6) 是加密配置包而非任意目录同步；[GitHub](https://github.com/yetone/magpie/blob/v0.1.5560/docs/subsystems/sync-backup.md#L776-L789) 需要已存在的私有库。[插件迁移代码](https://github.com/yetone/magpie/blob/v0.1.5560/internal/provider/backup.go#L175-L254) 排除文件夹安装，npm 或 Git 来源可携带选项，但 AddPlugins 跳过已存在的同名插件。不能将该行为当作跨设备双向同步自定义工作流的保证。另需定义可移植配置，排除机器授权、凭据、会话及笔记正文。

## Orca 可复用什么

- 同版本 [派发参数](https://github.com/stablyai/orca/blob/v1.4.304/src/cli/orchestration/workers/worker-launch-handler.ts#L61-L94) 把任务、目标工作区与协调人身份分开；[协调人解析](https://github.com/stablyai/orca/blob/v1.4.304/src/cli/orchestration/identity/terminal-identity.ts#L170-L212) 需要自己的会话或无歧义身份。不能把界面直接调用 worker-start 当成已验证可行，不能借用其他会话身份。建议通过 orca agent launch 进入目标工作区自己的协调会话，由 Orca 托管后续派发；端到端启动、等待答复、回报与重新连接均待用户批准后的实施验证。
- 同一个任务只能有一个调度方，启动回执不确定时禁止偷偷切路重发。看板与 Super-X 只展现当前进度和待处理决策，不采集会话日志。

以上均为只读调研和待讨论建议，不是批准的产品形态，没有创建分支、改动代码、安装插件、启用同步或远程写入。
