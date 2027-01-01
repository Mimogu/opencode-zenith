"""Hermetic tests for Linux scripts/opencode-stack optional Camofox gating."""
from __future__ import annotations

import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

CFG = Path(__file__).resolve().parents[1]
REPO_ROOT = CFG.parent


def _resolve_stack_script() -> Path | None:
    repo_script = REPO_ROOT / "scripts" / "opencode-stack"
    if repo_script.is_file():
        return repo_script
    live_script = Path.home() / ".local" / "bin" / "opencode-stack"
    if live_script.is_file():
        return live_script
    return None


STACK_SCRIPT = _resolve_stack_script()

STUB_SYSTEMCTL = """#!/usr/bin/env bash
set -euo pipefail
log="${FAKE_SYSTEMCTL_LOG:?}"
state_dir="${FAKE_SYSTEMCTL_STATE:?}"
mkdir -p "$state_dir"
printf '%s\n' "$*" >> "$log"

if [ "${1:-}" = "--user" ]; then
    shift
fi
cmd="${1:-}"
shift || true

case "$cmd" in
    start)
        for u in "$@"; do
            touch "${state_dir}/${u}"
        done
        exit 0
        ;;
    stop)
        for u in "$@"; do
            rm -f "${state_dir}/${u}"
        done
        exit 0
        ;;
    is-active)
        quiet=0
        if [ "${1:-}" = "--quiet" ]; then
            quiet=1
            shift
        fi
        u="${1:-}"
        if [ -f "${state_dir}/${u}" ]; then
            [ "$quiet" -eq 0 ] && printf 'active\n'
            exit 0
        fi
        [ "$quiet" -eq 0 ] && printf 'inactive\n'
        exit 3
        ;;
    list-unit-files)
        exit 0
        ;;
    *)
        exit 0
        ;;
esac
"""


@unittest.skipIf(sys.platform == "win32", "opencode-stack is Linux systemd-only")
@unittest.skipIf(shutil.which("bash") is None, "bash not available")
@unittest.skipIf(STACK_SCRIPT is None, "opencode-stack script not found")
class OpencodeStackCamofoxGatingTest(unittest.TestCase):
    def _make_sandbox(
        self,
        tmp: str,
        *,
        opencode_cfg: dict | None = None,
        free_env: str = "",
        extra_env: dict[str, str] | None = None,
    ) -> tuple[dict[str, str], Path, Path]:
        root = Path(tmp)
        home = root / "home"
        cfg_dir = home / ".config" / "opencode"
        unit_dir = home / ".config" / "systemd" / "user"
        bin_dir = home / ".local" / "bin"
        run_dir = root / "run"
        state_dir = root / "systemctl-state"
        log_file = root / "systemctl.log"
        for d in (cfg_dir, unit_dir, bin_dir, run_dir, state_dir):
            d.mkdir(parents=True, exist_ok=True)
        for unit in ("omniroute.service", "opencode-sentinel.service", "camofox-browser.service"):
            (unit_dir / unit).write_text("[Unit]\nDescription=stub\n", encoding="utf-8")
        if opencode_cfg is not None:
            (cfg_dir / "opencode.json").write_text(json.dumps(opencode_cfg), encoding="utf-8")
        if free_env:
            (cfg_dir / "free-models.env").write_text(free_env, encoding="utf-8")

        # Install hermetic stubs in HOME/.local/bin so opencode-stack never touches live daemons.
        sc = bin_dir / "systemctl"
        sc.write_text(STUB_SYSTEMCTL, encoding="utf-8")
        sc.chmod(sc.stat().st_mode | stat.S_IXUSR)

        for noop in ("browser-ctl", "pkill", "notify-send"):
            p = bin_dir / noop
            p.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            p.chmod(p.stat().st_mode | stat.S_IXUSR)

        pg = bin_dir / "pgrep"
        pg.write_text("#!/usr/bin/env bash\nexit 1\n", encoding="utf-8")
        pg.chmod(pg.stat().st_mode | stat.S_IXUSR)

        curl = bin_dir / "curl"
        curl.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
        curl.chmod(curl.stat().st_mode | stat.S_IXUSR)

        env = {
            "HOME": str(home),
            "USER": os.environ.get("USER", "testuser"),
            "PATH": f"{bin_dir}:/usr/local/bin:/usr/bin:/bin",
            "OPENCODE_CONFIG_DIR": str(cfg_dir),
            "XDG_RUNTIME_DIR": str(run_dir),
            "OPENCODE_NO_OLLAMA_START": "1",
            "OPENCODE_STACK_CLI": "",
            "FAKE_SYSTEMCTL_LOG": str(log_file),
            "FAKE_SYSTEMCTL_STATE": str(state_dir),
        }
        if extra_env:
            env.update(extra_env)
        return env, log_file, state_dir

    def _run_stack(self, cmd: str, env: dict[str, str]) -> subprocess.CompletedProcess[str]:
        assert STACK_SCRIPT is not None
        return subprocess.run(
            ["bash", str(STACK_SCRIPT), cmd],
            env=env,
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )

    def _logged_starts(self, log_file: Path) -> list[str]:
        if not log_file.exists():
            return []
        return [
            line for line in log_file.read_text(encoding="utf-8").splitlines()
            if line.startswith("--user start ")
        ]

    def _logged_stops(self, log_file: Path) -> list[str]:
        if not log_file.exists():
            return []
        return [
            line for line in log_file.read_text(encoding="utf-8").splitlines()
            if line.startswith("--user stop ")
        ]

    def test_skips_camofox_by_default_when_not_configured(self):
        with tempfile.TemporaryDirectory() as tmp:
            env, log_file, state_dir = self._make_sandbox(
                tmp,
                opencode_cfg={"mcp": {"servers": {"browse": {"type": "local"}}}},
            )
            r = self._run_stack("up", env)
            self.assertEqual(r.returncode, 0, r.stderr)
            starts = self._logged_starts(log_file)
            self.assertTrue(starts, "expected systemctl --user start to be called")
            self.assertIn("omniroute.service", starts[0])
            self.assertIn("opencode-sentinel.service", starts[0])
            self.assertNotIn("camofox-browser.service", starts[0])
            self.assertFalse((state_dir / "camofox-browser.service").exists())

            st = self._run_stack("status", env)
            self.assertEqual(st.returncode, 0, st.stderr)
            self.assertIn("camofox-browser.service", st.stdout)
            self.assertIn("inactive (on-demand)", st.stdout)

    def test_includes_camofox_when_env_opt_in_set(self):
        for source in ("env", "free_models_env"):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as tmp:
                env, log_file, state_dir = self._make_sandbox(
                    tmp,
                    opencode_cfg={"mcp": {"servers": {"browse": {"type": "local"}}}},
                    free_env="OPENCODE_START_CAMOFOX=1\n" if source == "free_models_env" else "",
                    extra_env={"OPENCODE_START_CAMOFOX": "1"} if source == "env" else None,
                )
                r = self._run_stack("up", env)
                self.assertEqual(r.returncode, 0, r.stderr)
                starts = self._logged_starts(log_file)
                self.assertTrue(starts)
                self.assertIn("camofox-browser.service", starts[0])
                self.assertTrue((state_dir / "camofox-browser.service").exists())

    def test_includes_camofox_when_enabled_mcp_configured(self):
        configs = [
            ("v2_default_enabled", {"mcp": {"servers": {"camofox": {"type": "local"}}}}),
            ("v2_explicit_enabled", {"mcp": {"servers": {"camofox": {"type": "local", "enabled": True}}}}),
            ("v1_flat_enabled", {"mcp": {"camofox": {"type": "local"}}}),
        ]
        for label, cfg in configs:
            with self.subTest(label=label), tempfile.TemporaryDirectory() as tmp:
                env, log_file, state_dir = self._make_sandbox(tmp, opencode_cfg=cfg)
                r = self._run_stack("up", env)
                self.assertEqual(r.returncode, 0, r.stderr)
                starts = self._logged_starts(log_file)
                self.assertTrue(starts)
                self.assertIn("camofox-browser.service", starts[0])
                self.assertTrue((state_dir / "camofox-browser.service").exists())

    def test_skips_camofox_when_mcp_disabled_or_explicitly_opted_out(self):
        cases = [
            ("enabled_false", {"mcp": {"servers": {"camofox": {"enabled": False}}}}, None),
            ("disabled_true", {"mcp": {"servers": {"camofox": {"disabled": True}}}}, None),
            ("env_opt_out", {"mcp": {"servers": {"camofox": {"enabled": True}}}}, {"OPENCODE_START_CAMOFOX": "0"}),
        ]
        for label, cfg, extra in cases:
            with self.subTest(label=label), tempfile.TemporaryDirectory() as tmp:
                env, log_file, state_dir = self._make_sandbox(tmp, opencode_cfg=cfg, extra_env=extra)
                r = self._run_stack("up", env)
                self.assertEqual(r.returncode, 0, r.stderr)
                starts = self._logged_starts(log_file)
                self.assertTrue(starts)
                self.assertNotIn("camofox-browser.service", starts[0])
                self.assertFalse((state_dir / "camofox-browser.service").exists())

    def test_down_still_stops_manually_started_camofox(self):
        with tempfile.TemporaryDirectory() as tmp:
            env, log_file, state_dir = self._make_sandbox(
                tmp,
                opencode_cfg={"mcp": {"servers": {"browse": {"type": "local"}}}},
            )
            (state_dir / "omniroute.service").touch()
            (state_dir / "camofox-browser.service").touch()

            r = self._run_stack("down", env)
            self.assertEqual(r.returncode, 0, r.stderr)
            stops = self._logged_stops(log_file)
            self.assertTrue(stops, "expected systemctl --user stop to be called")
            self.assertIn("camofox-browser.service", stops[0])
            self.assertFalse((state_dir / "camofox-browser.service").exists())


if __name__ == "__main__":
    unittest.main()
