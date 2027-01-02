#!/usr/bin/env bash
# Run from a checkout. A private PID/network namespace keeps this away from live services.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
if [[ -n "${ZENITH_TEST_CLI:-}" ]]; then
  cli="$ZENITH_TEST_CLI"
elif [[ -x /usr/share/opencode/opencode-cli ]]; then
  cli=/usr/share/opencode/opencode-cli
elif [[ -x /usr/lib/opencode-desktop/opencode-cli ]]; then
  cli=/usr/lib/opencode-desktop/opencode-cli
else
  cli="$(command -v opencode 2>/dev/null || true)"
fi
[[ -n "$cli" && -x "$cli" ]] || { echo "Set ZENITH_TEST_CLI to the CLI binary, not a wrapper." >&2; exit 1; }
home=$(mktemp -d "${TMPDIR:-/var/tmp}/zenith-test-XXXXXXXX")
trap 'rm -rf "$home"' EXIT
echo "Disposable HOME: $home"
env -i HOME="$home" PATH=/usr/bin:/bin ZENITH_OFFLINE=1 ZENITH_NON_INTERACTIVE=1 \
  bwrap --ro-bind / / --tmpfs /tmp --bind "$home" "$home" --proc /proc --dev /dev \
  --unshare-pid --unshare-net --die-with-parent --chdir "$home" \
  bash -seu -- "$root" "$cli" <<'TEST'
root=$1
cli=$2
"$root/install.sh"
cfg=$HOME/.config/opencode
test ! -e "$cfg/free-models.env"
test ! -e "$cfg/state/reviewer-ranking.json"
test ! -e "$cfg/node_modules"
ladders_sha=$(sha256sum "$cfg/ladders.json" | awk '{print $1}')
cal_sha=$(sha256sum "$cfg/memory-calibration.json" | awk '{print $1}')
"$root/install.sh"
test "$(sha256sum "$cfg/ladders.json" | awk '{print $1}')" = "$ladders_sha"
test "$(sha256sum "$cfg/memory-calibration.json" | awk '{print $1}')" = "$cal_sha"
test ! -e "$cfg/free-models.env"
test ! -e "$cfg/node_modules"
echo "Idempotent re-install: ladders.json and memory-calibration.json SHA256 preserved"
python3 "$root/scripts/audit.py" --installed
"$cli" serve --port 17881 >"$HOME/server.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
url=http://127.0.0.1:17881/api
curl --retry-connrefused --retry 5 -s "$url/info" >/dev/null
request() {
  awk '/^server password / {print "user=opencode:" $3}' "$HOME/server.log" |
    curl --max-time 10 -fsS -K - "$url/$1" >"$HOME/$1.json"
}
request config
for _ in {1..60}; do
  request plugin
  grep -q 'approval-gate' plugin.json && break
  sleep .25
done
for ep in plugin command agent skill; do request "$ep"; done
python3 - <<'PY'
import json
from pathlib import Path

cfg = Path.home() / ".config/opencode"
def data(ep):
    return json.loads(Path(ep + ".json").read_text())["data"]
plugins = data("plugin")
assert all(p["state"]["status"] == "active" for p in plugins)
for path in (cfg / "plugins").iterdir():
    if path.name.startswith(".") or path.name in ("node_modules", "package.json"):
        continue
    assert any(p.get("id") == path.stem or p["source"].get("path") == str(path)
               for p in plugins), path
print("Active plugins:", len(plugins))
for ep in ("command", "agent", "skill"):
    expected = {p.stem for p in (cfg / (ep + "s")).glob("*.md") if "disabled: true" not in p.read_text()}
    if ep == "skill":
        expected = {p.parent.name for p in (cfg / "skills").glob("*/SKILL.md")}
        assert len(expected) == 8
    found = {p.get("id", p["name"]) for p in data(ep)}
    assert expected and expected <= found, (ep, expected - found)
    print(ep, len(expected), "bundled entries available")
PY
kill "$pid"
wait "$pid" || :
trap - EXIT
printf 'y\n' | script -qec "bash '$root/uninstall.sh'" /dev/null
test ! -e "$cfg"
test -s "$HOME/.agent-vault/INDEX.md"
test -z "$(find "$HOME/.local/bin" -mindepth 1 -print -quit)"
echo "Uninstall: config and managed helpers removed; shared vault retained"
printf '#!/bin/sh\n# starts opencode-stack for my own CLI\n' >"$HOME/.local/bin/opencode"
printf '#!/bin/sh\n# Managed by OpenCode Zenith (uv_cwd guard + on-demand stack)\n' >"$HOME/custom-target"
ln -s "$HOME/custom-target" "$HOME/.local/bin/opencode-desktop"
bash "$root/uninstall.sh" --yes >/dev/null
test -f "$HOME/.local/bin/opencode"
test -L "$HOME/.local/bin/opencode-desktop"
echo "Uninstall: custom wrappers and symlinks preserved"
TEST
