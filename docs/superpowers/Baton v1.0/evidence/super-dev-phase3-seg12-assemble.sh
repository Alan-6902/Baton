set -eu
s=$HOME/.agents/skills/super-x-shared
eval "$(bash "$s/scripts/gates-env.sh" env)"
p="$PLAN_ROOT/evidence/super-dev-phase3-seg12"
export RELAY_DISPATCH_ID=ctx_5ca579efdb0c RELAY_SEGMENT=12
l="$PWD/.superpowers/sdd/baton-workbench-plan/progress.md"
python3 "$s/scripts/relay.py" check --ledger "$l" --dispatch "$RELAY_DISPATCH_ID" --segment 12 --role relay-dev
for role in spec quality; do
  if [ "$role" = spec ]; then d='规格符合性：需求覆盖、越界、裁决及 Declined to judge'; else d='质量：代码、架构、测试、生产就绪度'; fi
  test ! -e "$p-final-$role-reviewer-prompt.md"
  python3 "$s/scripts/assemble-prompt.py" --role "final-$role-reviewer" --task "独立只读整分支终审，维度为${d}。先读 brief 全文，逐条落实其中 Review Focus。" --rows 'S1 S2 G1 G2' --probe 'relative_path=src/workbench/contracts.ts name_path_pattern=/parseFrame' --context-files "PLAN_PATH=$PLAN_ROOT/plans/baton-workbench-plan.md, SPEC_PATH=$PLAN_ROOT/specs/baton-workbench-spec.md, SDD_LEDGER=$l, WORKSPACE=$WORKSPACE" --brief "$p-focus.md" --report "$p-$role-review.md" --review-package "$PLAN_ROOT/evidence/super-dev-phase3-review-3d12dc8..4f5d070.diff" --evidence-log "$p-$role-review.jsonl" --append "$s/components/requesting-code-review/code-reviewer.md" --out "$p-final-$role-reviewer-prompt.md"
done
