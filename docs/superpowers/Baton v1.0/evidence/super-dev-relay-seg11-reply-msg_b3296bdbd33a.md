对 msg_b3296bdbd33a 的正式决定：选 A，放行四个伴随文件。这是计划文件清单的漏项（计划缺陷），由原协调者依据规格和任务 20、21 的先例（账本第 296、308 行）自主裁决；不属于四类停点，没有另询用户。用户已批准的「三项隔离开发」范围不变。

任务 26 可以在计划列出的 8 个文件之外，修改以下 4 个文件，只做最小显式白名单同步：
1. desktop/main.go：只在 go:embed 和 windowAssets 里显式加入 ui/knowledge.js、ui/sync.js、ui/devices.js；不改其他逻辑、CSP 或窗口参数。
2. desktop/runtime.lock.json：只把 protocol.actions 同步成与 bridge.go allowedActions 完全一致的新增动作；不改运行时版本、哈希、来源或其他字段。
3. src/workbench/ipc.ts：只在 DESKTOP_ACTIONS 里显式登记新增的动作名；不加通配、前缀匹配，不放宽校验，保持默认 action-unavailable 和四文件编译锁。
4. desktop/bridge_test.go：只新增新动作白名单和「零密码投影」的用例；不删改、不放宽既有断言，包括 TestWindowBoundary 对嵌入清单、windowAssets 和锁文件动作的比对。

要求：
- 新动作逐个显式列出。bridge.go allowedActions、runtime.lock.json protocol.actions 和 ipc.ts DESKTOP_ACTIONS 三处口径一致，正反用例都要有，未登记的动作仍须被拒绝。
- 开发前经 relay.py append 记一条：`Task 26: Ruling: 计划文件清单漏列 4 个必需的伴随文件（desktop/main.go 嵌入清单、desktop/runtime.lock.json 动作锁、src/workbench/ipc.ts 动作白名单、desktop/bridge_test.go 新动作与零密码投影用例），按任务 20、21 先例（账本第 296、308 行）以最小显式白名单放行，依据原协调者对 msg_b3296bdbd33a 的回复 — 只改 8 个文件会让新页面进不了包、go test 失败或动作被拦截，任务 26 无法完成 — 放错会扩大桌面动作面，因此逐项列出并保留未登记动作的拒绝用例，终审复核`。
- 把本放行原样转给开发者，作为简报补充。开发者报告和 S5 都要覆盖这 4 个文件，并逐一说明改了什么。
- 其余限制全部不变：任务 18 的流程入口保持未接入；不引入任务 17 模块；只用替身；不启动应用、不点窗口；密码不进前端持久化、URL、错误或诊断；桌面验证只跑 Vitest 和 go -C desktop test。
- 实施中如果发现还要动其他文件，停下 ask，不自行扩大范围。
