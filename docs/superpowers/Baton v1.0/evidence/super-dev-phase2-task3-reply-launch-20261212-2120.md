选 A，按下列条件只做一次。

1. 启动前立刻再跑一次 lsappinfo front。仍是 loginwindow 才启动；如果已经变成其他应用（说明用户回来在用机器），就不启动，改按 B 处理，并在报告里写明。
2. 本段 21:19 已核对：~/Library/Application Support/local.baton.workbench 不存在，临时目录下也没有 local.baton.workbench* 文件。启动前你再记录一次。收尾只把本次新建的这些路径加时间戳后缀移入废纸篓；启动前就已存在的一律不动，并在报告里说明。
3. 只用 open -g -j build/workbench/Baton.app 启动一次，最多等 60 秒。不用 osascript、System Events、cliclick 或前台 open -a，不重复启动，不复制到 /Applications，不签名、不公证、不注册登录项，也不调用 lsregister 改 LaunchServices 数据库。open 造成的登记如实写进报告。
4. 记录 Baton 主进程的 PID，以及页面首次调用 Bridge 后拉起的服务进程的 PID。先核对两者的可执行文件都在本工作区 build/workbench/Baton.app 里、父子关系正确，再用独立客户端完成握手。收尾时只对这两个 PID 发 SIGTERM 并确认已退出，不按进程名批量结束；最后确认没有残留进程和套接字。
5. 在启动前、启动后、收尾后各记一次前台应用。只要有变化就如实报告，不能把它当作通过。
6. 报告里把这一项写成「本机后台启动验证（锁屏状态）」。证据链是：主进程存活，服务只因页面调用 Bridge 才被拉起，独立客户端握手成功。同时写明它不能证明窗口确实可见、渲染正确、界面可用，也不能证明可以分发。如果 60 秒内服务没被拉起，就如实记为未验证，不重试。
7. 这一项本身不产生新提交。如果它暴露出缺陷，照常先写失败测试、看到红再修复。报告写完后正常发 worker_done。
