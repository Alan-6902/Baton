两处都按下面执行，不必再问。

1) F1 选 B，并收紧为身份比对：
- 写意图前先探测 Baton 私有 tmux 服务器。若在运行，就把它的 pid 和出生时间记进意图；不在运行（含“no server running”）则记为无。探测出现其他错误时同样记为无，不阻断启动。
- 恢复时，意图里记有服务器的：活着的服务器 pid 和出生时间必须与记录完全一致，否则保持 unknown/source-unavailable。意图里记为无的（冷启动）：要求 serverStartedSec <= paneStartedSec 且 paneStartedSec >= intentSec（秒精度，含等号）。
- 两个分支都必须同时满足：精确会话名 =baton-<sessionId>，恰好一个窗格，并走现有 #verifyLiveTarget 与 restoreAttemptBinding。不加任何额外的秒数容差。
- 理由：sessionId 每次尝试随机生成，只有本次启动会建出这个会话名。#ensureLoaded 在服务重启后、任何新启动之前执行，所以冷启动分支没有冒名会话的现实路径。A 会让约一成冷启动崩溃退回 unknown，违背 spec 第 56 行“暂时未知仍接受本次尝试持有者的合法迟到回报”。
- 用例：RED① 不要靠预先起会话来规避跨秒，直接覆盖冷启动路径。另补三条单测：已记录服务器但 pid 或出生时间不符时为 unknown；窗格早于意图时间时为 unknown；冷启动分支正常接受。若测试里出生时间不可控，用现有的 probeProcess/读出生时间注入点构造。
- 报告里写明这条是清单细化，依据本回复。

2) 允许。release.test.ts:495-530，以及其他凡是断言依赖“签名已核实且前置任务完成”这一前提的现有用例，一律只改输入：传 allowStaplerCheck: true、注入 verifyPrerequisites、提供合成的 stapler 成功 exec 和正确的 artifactDigest，让用例重新达到原来的前置条件。每个用例自己注入的缺陷（模拟、缺项、泄密）保持不变，断言（包括 REAL_DEVICE_UNVERIFIED 等状态）一条都不改、不删。报告里逐个列出调整过的用例行号和原因。如有用例必须改断言才能通过，先停下来 ask。
