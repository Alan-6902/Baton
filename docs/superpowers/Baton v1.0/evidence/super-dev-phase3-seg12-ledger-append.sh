set -eu
s=$HOME/.agents/skills/super-x-shared/scripts
l="$PWD/.superpowers/sdd/baton-workbench-plan/progress.md"
f="/Users/ma/cache/AI/Baton/docs/superpowers/Baton v1.0/evidence/super-dev-phase3-seg12-ledger-lines.txt"
python3 "$s/relay.py" check --ledger "$l" --dispatch ctx_5ca579efdb0c --segment 12 --role relay-dev
n=0
while IFS= read -r line; do
  [ -n "$line" ] || continue
  python3 "$s/relay.py" append --ledger "$l" --segment 12 --dispatch ctx_5ca579efdb0c --line "$line" >/dev/null
  n=$((n+1))
done < "$f"
echo "appended=$n"
python3 "$s/relay.py" status --ledger "$l" --json | python3 -c 'import json,sys; d=json.load(sys.stdin)["open_segment"]; print("inflight", d["inflight"])'
grep -cE '^Final' "$l"
