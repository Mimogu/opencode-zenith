#!/usr/bin/env bash
# Update the vendored academic-research-skills and re-apply the local deep-research merge
# into the progressive-disclosure skill vault (~/.agent-vault/skills/academic/).
#
#   ars-sync.sh            # pull latest, re-merge, sync to vault, report
#   ars-sync.sh --status   # report installed version without touching anything

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CFG="${OPENCODE_CONFIG_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
VAULT="${OPENCODE_VAULT_DIR:-$HOME/.agent-vault}"
VENDOR="$CFG/vendor/academic-research-skills"
VAULT_ACADEMIC="$VAULT/skills/academic"
MERGE="$CFG/vendor/merge_deep_research.py"
UPSTREAM_SKILLS=(academic-paper academic-paper-reviewer academic-pipeline sr-screener)

status() {
  local ver
  ver=$(python3 - "$VENDOR/.claude-plugin/plugin.json" <<'PYEOF' 2>/dev/null || echo "?"
import json, sys
with open(sys.argv[1], encoding="utf-8") as f:
    print(json.load(f)["version"])
PYEOF
)
  printf 'upstream version : %s\n' "$ver"
  printf 'upstream commit  : %s\n' "$(git -C "$VENDOR" rev-parse --short HEAD 2>/dev/null || echo '?')"
  printf 'last commit date : %s\n' "$(git -C "$VENDOR" log -1 --format=%cs 2>/dev/null || echo '?')"
  printf 'vault skills     :'
  for s in "${UPSTREAM_SKILLS[@]}" deep-research; do
    [ -f "$VAULT_ACADEMIC/$s/SKILL.md" ] && printf ' %s' "$s" || printf ' %s(MISSING)' "$s"
  done
  printf '\n'
  if grep -q 'Route selection' "$VAULT_ACADEMIC/deep-research/SKILL.md" 2>/dev/null; then
    printf 'exa merge        : applied\n'
  else
    printf 'exa merge        : NOT APPLIED — run ars-sync.sh\n'
  fi
}

if [[ "${1:-}" == "--status" ]]; then status; exit 0; fi

echo "==> pulling upstream"
git -C "$VENDOR" pull --ff-only

echo "==> syncing upstream academic skills into vault ($VAULT)"
TMP_BUNDLE="$(mktemp -d -t ars-vault-sync-XXXXXX)"
trap 'rm -rf "$TMP_BUNDLE"' EXIT
for s in "${UPSTREAM_SKILLS[@]}"; do
  if [ -d "$VENDOR/$s" ]; then
    cp -a "$VENDOR/$s" "$TMP_BUNDLE/$s"
  fi
done
python3 "$CFG/vault_sync.py" "$CFG" "$TMP_BUNDLE" "$VAULT"

echo "==> re-applying deep-research merge into vault"
OPENCODE_CONFIG_DIR="$CFG" OPENCODE_VAULT_DIR="$VAULT" python3 "$MERGE"

echo
status
echo
echo "Restart opencode (or start a new session) for it to pick up skill changes."
