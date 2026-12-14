# 第 2 段开发单元：仅任务 3

先完整 Read 以下路径；命令引用包含空格的路径。下列第一份为 `task-step.py brief` 产出的原始任务说明，文件表、测试、预期、实现边界和提交主题以其为准，不能跳过。

1. `/Users/ma/cache/AI/Baton/.worktrees/v1.0/.superpowers/sdd/baton-workbench-plan/task-3-brief.md`
2. `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task3-language-20261212.md`（授权与恢复边界，禁止扩大）
3. `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase2-task2-report.md`（尤其第 12–18 行服务协议）
4. `/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-plan-workbench-upstream-20261212-052920.md` 第 5–13 行；只读计划头、规格 §2、活账本中的 Isolation、Boundary、Baseline、Ruling。不要重读整份计划或擅自推进任务 4。

## 范围与验收

- 本地唯一工作区 `/Users/ma/cache/AI/Baton/.worktrees/v1.0`，`feature/v1.0`，基点 `809d0ca4b8cda94af8673980176e237e26189173`。独占原始任务说明列出的文件，既有 CLI 与服务只读。不得动任何搁置记录、用户文件、主仓源码、已装工具或宿主配置；不安装、不签名、不公证、不发布、不发私有数据、不跨仓改动、不代操作界面或抢焦点。无可验证依据、需许可或受限时用 Orca ask 问本段协调者并结束该轮等待，绝不擅自替代或当成已完成。不得再派发。
- 开局按四件套自验。当前段已独立核实工作区与 typescript、markdown、go 三种语言，不能替代你的独立验证。真实新建 Go、JS、MJS、TS 后均在对应文件检查符号、引用及诊断。宏观和语义复核服务协议与旧 CLI 锚点；不依赖不存在的探针。任何变更按原始 brief 的清单核对，不因排错扩大。
- 每次命令仅进程内 `export PATH="/usr/local/bin:$PATH"`；Go 用 `GOTOOLCHAIN=local`、`GOPROXY=file:///Users/ma/go/pkg/mod/cache/download`、`GOWORK=off`，不联网补装或跳过完整性校验。当前段已用只读本机模块文档核过 `NewService`、`SingleInstanceOptions`、`BundledAssetFileServer`、`WindowManager.NewWithOptions`，注意生产资源不接受 `FRONTEND_DEVSERVER_URL`、不启用远程内容和任意动作。只读内存清单下 `go list -deps -tags production` 预检识别 Wails `v3.0.0-beta.24`、`github.com/adrg/xdg v0.5.3`（均 MIT），缓存与公开 Go 校验记录一致；这不是实际工程的构建证据。请在真正的 `desktop/go.mod` 上重新确定实际依赖及许可，直接用已有 Go，不假设 wails3 已安装。Magpie 只作架构参考，复用文件为零，独立实现，隔离品牌、进程、协议、目录、网关、登录项与更新器。
- 只读核验 `/usr/local/bin/node` 为 arm64 26.5.0，现有 Node.js Foundation 签名校验有效，SHA256 `cbee2298aee5cc476bf8d5441e7348b627254a39d869743a5b04489028c729d4`。对应上游 `https://raw.githubusercontent.com/nodejs/node/v26.5.0/LICENSE` 含第三方许可，SHA256 `148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5`；只读公共许可，不下载可执行文件。Go BSD、Wails/xdg、zod MIT 等按真实嵌套资产核对并随包保留必要声明。Apple TN2206 表 3：主程序和嵌套工具用标准代码位置（例如 `Contents/MacOS` 与 `Contents/Helpers`），固定数据用 Resources，内到外签名仅为后续布局要求，现阶段不执行签名。不得把测试包等同可发行包。
- 先在 `test-run.py` 留可判别的任务 3 失败断言，再做实现、同命令验绿。四条验证命令逐项留原始结果和日志，Vitest 必须启动真实 Go 测试，覆盖双启、窗口重开复用同服务、无系统 Node 路径仍能握手；隔离测试只处理本次产生的进程、目录，不能清掉用户文件或已有服务。验证窗口与资源实际可启动，后台非抢焦点；实机、进程、协议与模拟各自区分。不得把编译错误、空汇总或替身冒充红绿通过。`pnpm test` 不提前跑。禁止更改测试运行器。回报提交范围、剩余限制、逐项预期、证据行号及全部报告。段协调者独做 S5、finish、写回和释放。
