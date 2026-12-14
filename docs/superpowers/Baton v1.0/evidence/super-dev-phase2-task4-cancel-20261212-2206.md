任务 4 立即停止。原协调者 22:05 转达了用户的决定：「先跳过 superx 完成其他的」。任务 4 整体暂缓，B 方案也不做：不实现机制，不建空清单，不提交。

请马上按下面做，做完就发 worker_done，不要开始任何新工作。

1. 停下所有编辑、测试和提交。
2. 先记下现状：`git -C /Users/ma/cache/AI/Baton/.worktrees/v1.0 log --oneline 6031d803b96d2474e711911e6929f419c1ae089d..HEAD` 和 `git -C /Users/ma/cache/AI/Baton/.worktrees/v1.0 status --porcelain --untracked-files=all`。
3. 如果 6031d80 之后已经有提交：不要 reset、revert，也不要改写历史，原样保留。在 worker_done 里列出提交号和涉及的文件，交给段协调者处理。
4. 如果只有未提交的改动：在 ~/.Trash 下建一个带时间戳的目录，例如 ~/.Trash/baton-task4-abandoned-<时间戳>/。先把 git diff 存成 patch 放进去；再把本任务新建的未跟踪文件和目录移进去，保留原来的相对路径；最后对改过的已跟踪文件执行 git restore。只处理你在任务 4 里产生的改动，其他一律不动。完成后确认 HEAD 仍是 6031d803b96d2474e711911e6929f419c1ae089d，工作区干净。
5. 任务 4 在仓库外产生的临时目录或脚本，也移进同一个废纸篓目录。
6. 不读取、复制或打包 /Users/ma/cache/AI/super-x、本机技能库或规则仓的任何内容。如果之前读过，在回报里如实写明读了什么。
7. worker_done 用 succeeded，正文写三句话：做了什么（停止和清理）；发现了什么（停在哪一步、有没有提交、patch 和废纸篓目录的路径）；还剩什么。任务 5 稍后另发。
