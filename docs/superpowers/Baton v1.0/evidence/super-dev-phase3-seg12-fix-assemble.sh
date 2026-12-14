set -eu
s=$HOME/.agents/skills/super-x-shared
eval "$(bash "$s/scripts/gates-env.sh" env)"
e="$PLAN_ROOT/evidence"; p="$e/super-dev-phase3-seg12"
l="$PWD/.superpowers/sdd/baton-workbench-plan/progress.md"
python3 "$s/scripts/relay.py" check --ledger "$l" --dispatch ctx_5ca579efdb0c --segment 12 --role relay-dev
test ! -e "$p-fix-prompt.md"
python3 "$s/scripts/assemble-prompt.py" --role dev-worker \
  --task "第 12 段终审修复：按 brief 一次修完 F1–F5 五组 Important，逐组 RED→GREEN 并补兼容用例，最后在干净树跑对齐基线的 final-suite。" \
  --rows 'S1 S2 G1 G2' --probe 'relative_path=src/workbench/contracts.ts name_path_pattern=/parseFrame' \
  --context-files "CODE_ROOT=$WORKSPACE, PLAN_PATH=$PLAN_ROOT/plans/baton-workbench-plan.md, SPEC_PATH=$PLAN_ROOT/specs/baton-workbench-spec.md, SDD_LEDGER=$l, PLAN_ROOT=$PLAN_ROOT, 双审报告=$p-spec-review.md 与 $p-quality-review.md, 合并清单=$p-merged-findings.md" \
  --brief "$p-fix-brief.md" --report "$p-fix-report.md" \
  --review-package "$e/super-dev-phase3-review-3d12dc8..4f5d070.diff" \
  --evidence-log "$p-fix.jsonl" \
  --append "$HOME/.agents/skills/super-dev/references/dev-worker.md" --out "$p-fix-prompt.md"
