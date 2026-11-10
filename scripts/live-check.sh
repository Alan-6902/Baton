#!/usr/bin/env bash
# 人工真实 CLI 验收；默认不调用执行体、不消耗模型 token。
set -euo pipefail
if [ "${BATON_LIVE:-0}" != 1 ]; then
  printf '%s\n' '未启用真实 CLI；设置 BATON_LIVE=1 后按清单人工验收。'
  exit 0
fi
runner="${1:-claude}"
case "$runner" in claude|pi) ;; codex) printf '%s\n' 'Codex 首版仅作职能节点；根节点用 Claude 或 Pi。'; exit 2 ;; *) printf '%s\n' 'Runner 必须为 claude 或 pi。' >&2; exit 2 ;; esac
printf '%s\n' '人工验收清单：' '1. 向根节点提出简单任务，确认 delegate → report → 根转述结果。' '2. 要求查询 payday，确认经 consensus_query 获取，不在初始身份中。' '3. 委派两层子节点，触发 attention，确认根询问并将答案送到原节点。' '4. 分别更换 Claude/Pi 根与 Claude/Codex/Pi 职能节点，验证续话和完成汇报。' '这些步骤未自动判定通过，请人工记录实际结果。'
exec pnpm dev --max-depth 2 --root-runner "$runner"
