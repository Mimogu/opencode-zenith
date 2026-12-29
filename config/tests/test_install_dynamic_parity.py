"""Offline parity and dynamic-resolution tests for deploy_bundle.py, install.sh, and windows/install.ps1."""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

CFG = Path(__file__).resolve().parents[1]
REPO_ROOT = CFG.parent
if str(CFG) not in sys.path:
    sys.path.insert(0, str(CFG))

import deploy_bundle
import oclib


class DeployBundleDynamicResolutionTest(unittest.TestCase):
    def test_inferred_subscription_limits_require_a_fresh_timestamp(self):
        now = 1_800_000_000
        with tempfile.TemporaryDirectory() as tmp:
            sub = Path(tmp) / "state" / "subscription.json"
            sub.parent.mkdir()
            for checked, expected in [(None, False), ("bad", False), (now + 60, False),
                                      (now - 86401, False), (now, True), (now * 1000, True)]:
                with self.subTest(checked=checked):
                    sub.write_text(json.dumps({"checked": checked, "models": ["opencode-go/demo"]}))
                    self.assertEqual(oclib.subscription_free_capped(now, tmp), expected)
                    self.assertEqual(deploy_bundle.is_opencode_free_capped(Path(tmp), now=now), expected)

    def test_provider_keys_do_not_authorize_paid_automatic_defaults(self):
        routes = ["openai/paid", "openrouter/vendor/paid", "nvidia/metered",
                  "opencode-go/paid", "openrouter/vendor/ok:free", "opencode/basic-free"]
        env = {"OPENAI_API_KEY": "test-only", "OPENROUTER_API_KEY": "test-only", "NVIDIA_API_KEY": "test-only"}
        ladders = {"categories": {"build": routes}, "meta": {"nvidia/metered": {"cost_input": 1}}}
        with tempfile.TemporaryDirectory() as tmp:
            for profile in ("free-only", "subscription-saver", "maximum-quality"):
                policy = {"routingProfile": profile, "providers": [r.split("/")[0] for r in routes],
                          "paidModels": ["openai/paid"], "paidActions": ["fallback"]}
                with self.subTest(profile=profile):
                    best = deploy_bundle.resolve_best_model(Path(tmp), environ=env, ladders=ladders, zenith_cfg=policy)
                    self.assertEqual(best, "openrouter/vendor/ok:free")

    def test_no_hardcoded_default_model_strings_in_deploy_bundle(self):
        src = (CFG / "deploy_bundle.py").read_text(encoding="utf-8")
        for forbidden in (
            "openrouter/nvidia/nemotron-3.5-super-vl:free",
            "opencode/muse-ember-1.1-free",
            "omniroute/omni-quick",
            "omniroute/omni-explore",
        ):
            self.assertNotIn(forbidden, src, f"Hardcoded model string remained in deploy_bundle.py: {forbidden}")

    def test_dynamic_category_resolution_from_ladders_env_and_zenith_config(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp)
            ladders = {
                "schema_version": 2,
                "categories": {
                    "build": [
                        "ddgw/retired-model",
                        "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
                        "omniroute/custom/build-alpha",
                        "nvidia/custom/nv-build-vl",
                        "openrouter/custom/or-build:free",
                        "opencode/custom-build-free",
                    ],
                    "quick": [
                        "omniroute/custom/quick-fast",
                        "openrouter/custom/or-quick:free",
                        "opencode/custom-quick-free",
                    ],
                    "explore": [
                        "omniroute/custom/explore-deep",
                        "nvidia/custom/nv-explore",
                        "openrouter/custom/or-explore:free",
                        "opencode/custom-explore-free",
                    ],
                    "review": [
                        "omniroute/custom/review-top",
                        "openrouter/custom/or-review:free",
                        "opencode/custom-review-free",
                    ],
                    "vision": [
                        "nvidia/custom/text-only-fast",
                        "openrouter/custom/or-vision-vl:free",
                        "opencode/custom-vision-vl-free",
                    ],
                },
                "meta": {
                    "nvidia/custom/text-only-fast": {"attachment": False},
                    "openrouter/custom/or-vision-vl:free": {"attachment": True},
                    "opencode/custom-vision-vl-free": {"attachment": True},
                },
            }
            (cfg / "ladders.json").write_text(json.dumps(ladders), encoding="utf-8")
            (cfg / "zenith-config.json").write_text(
                json.dumps({
                    "version": 1,
                    "routingProfile": "subscription-saver",
                    "providers": ["opencode", "nvidia", "openrouter", "omniroute"],
                    "excludedModels": ["omniroute/custom/review-top"],
                    "weakModels": [],
                    "nonFreeModels": [],
                    "paidModels": [],
                }),
                encoding="utf-8",
            )
            now = 2_000_000_000.0
            # Put omniroute/custom/build-alpha on cooldown so healthy nvidia model wins for build
            (cfg / ".cooldown_state.json").write_text(
                json.dumps({"omniroute/custom/build-alpha": {"cooldown_until": now + 600, "last_error": "503"}}),
                encoding="utf-8",
            )
            env = {
                "OMNIROUTE_API_KEY": "omni-live-key",
                "NVIDIA_API_KEY": "nvapi-live-key",
                "OPENROUTER_API_KEY": "sk-or-live-key",
            }
            resolved = deploy_bundle.resolve_category_models(cfg, environ=env, now=now)
            self.assertEqual(resolved["build"], "nvidia/custom/nv-build-vl")
            self.assertEqual(resolved["quick"], "omniroute/custom/quick-fast")
            self.assertEqual(resolved["explore"], "omniroute/custom/explore-deep")
            # Excluded omniroute/custom/review-top skipped -> openrouter/custom/or-review:free
            self.assertEqual(resolved["review"], "openrouter/custom/or-review:free")
            # Text-only attachment:false skipped for vision -> openrouter/custom/or-vision-vl:free
            self.assertEqual(resolved["vision"], "openrouter/custom/or-vision-vl:free")

    def test_align_opencode_models_skips_capped_opencode_free_when_go_active(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp)
            now_s = time.time()
            (cfg / "ladders.json").write_text(
                json.dumps({
                    "schema_version": 2,
                    "categories": {
                        "build": [
                            "opencode/alpha-free",
                            "openrouter/beta/coder:free",
                        ],
                        "quick": [
                            "opencode/fast-free",
                            "openrouter/beta/fast:free",
                        ],
                        "explore": [
                            "opencode/scout-free",
                            "openrouter/beta/scout:free",
                        ],
                    },
                }),
                encoding="utf-8",
            )
            (cfg / "zenith-config.json").write_text(
                json.dumps({
                    "version": 1,
                    "routingProfile": "subscription-saver",
                    "providers": ["opencode", "openrouter"],
                    "excludedModels": [],
                    "weakModels": [],
                    "nonFreeModels": [],
                    "paidModels": [],
                }),
                encoding="utf-8",
            )
            (cfg / "state").mkdir(parents=True)
            (cfg / "state" / "subscription.json").write_text(
                json.dumps({
                    "checked": int(now_s * 1000),
                    "models": ["opencode-go/kimi-k3.1-pro", "opencode-go/glm-5.4"],
                    "meters": [{"name": "weekly", "percent": 100, "limited": True, "resetsAt": int((now_s + 3600) * 1000)}],
                }),
                encoding="utf-8",
            )
            (cfg / "opencode.json").write_text(
                json.dumps({
                    "model": "opencode/alpha-free",
                    "small_model": "opencode/fast-free",
                    "agents": {
                        "title": {"model": "opencode/fast-free"},
                        "compaction": {"model": "opencode/scout-free"},
                    },
                }),
                encoding="utf-8",
            )

            self.assertTrue(deploy_bundle.is_opencode_free_capped(cfg, now=now_s))
            changed = deploy_bundle.align_opencode_models(
                cfg,
                environ={"OPENROUTER_API_KEY": "sk-or-valid-123"},
                now=now_s,
            )
            self.assertTrue(changed)
            updated = json.loads((cfg / "opencode.json").read_text(encoding="utf-8"))
            self.assertEqual(updated["model"], "openrouter/beta/coder:free")
            self.assertEqual(updated["small_model"], "openrouter/beta/fast:free")
            self.assertEqual(updated["agents"]["title"]["model"], "openrouter/beta/fast:free")
            self.assertEqual(updated["agents"]["compaction"]["model"], "openrouter/beta/scout:free")

    def test_align_opencode_models_replaces_unauthorized_and_preserves_custom_model(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp)
            (cfg / "ladders.json").write_text(
                json.dumps({
                    "schema_version": 2,
                    "categories": {
                        "build": ["nvidia/custom/nv-1", "openrouter/custom/or-1:free", "opencode/custom-free"],
                        "quick": ["omniroute/custom/q-1", "openrouter/custom/or-q:free", "opencode/custom-q-free"],
                        "explore": ["omniroute/custom/e-1", "openrouter/custom/or-e:free", "opencode/custom-e-free"],
                    },
                }),
                encoding="utf-8",
            )
            (cfg / "zenith-config.json").write_text(
                json.dumps({
                    "version": 1,
                    "routingProfile": "subscription-saver",
                    "providers": ["opencode", "openrouter", "google-ai-plan"],
                    "excludedModels": [],
                }),
                encoding="utf-8",
            )
            (cfg / "opencode.json").write_text(
                json.dumps({
                    "model": "google-ai-plan/gemini-4-neon",
                    "small_model": "nvidia/custom/nv-1",
                    "agents": {
                        "title": {"model": "omniroute/custom/q-1"},
                        "compaction": {"model": "ddgw/retired-chat"},
                    },
                    "providers": {
                        "google-ai-plan": {"models": {"gemini-4-neon": {"name": "Gemini 4 Neon"}}},
                    },
                }),
                encoding="utf-8",
            )
            changed = deploy_bundle.align_opencode_models(
                cfg,
                environ={"OPENROUTER_API_KEY": "sk-or-live-999"},
            )
            self.assertTrue(changed)
            updated = json.loads((cfg / "opencode.json").read_text(encoding="utf-8"))
            # User custom model preserved
            self.assertEqual(updated["model"], "google-ai-plan/gemini-4-neon")
            # Unauthorized nvidia/omniroute and retired ddgw replaced dynamically from ladders.json
            self.assertEqual(updated["small_model"], "openrouter/custom/or-q:free")
            self.assertEqual(updated["agents"]["title"]["model"], "openrouter/custom/or-q:free")
            self.assertEqual(updated["agents"]["compaction"]["model"], "openrouter/custom/or-e:free")

    def test_windows_browse_mcp_timeout_is_canonical_object(self):
        expected_timeout = {"startup": 60000, "catalog": 60000, "execution": 600000}
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp)
            # Case 1: Template without browse entry -> windows=True adds browse with canonical object timeout
            tpl = json.loads((CFG / "opencode.json.template").read_text(encoding="utf-8"))
            tpl["mcp"]["servers"].pop("browse", None)
            (cfg / "opencode.json.template").write_text(json.dumps(tpl), encoding="utf-8")

            merged, _ = deploy_bundle.render_and_merge_opencode_json(
                cfg, windows=True, check_mcp_commands=False
            )
            self.assertEqual(merged["mcp"]["servers"]["browse"]["timeout"], expected_timeout)

            # Case 2: Pre-existing opencode.json carrying legacy flat int 60000 -> upgraded to object timeout
            legacy = dict(merged)
            legacy["mcp"]["servers"]["browse"] = {
                "type": "local",
                "command": ["browse", "mcp"],
                "enabled": True,
                "timeout": 60000,
            }
            (cfg / "opencode.json").write_text(json.dumps(legacy), encoding="utf-8")
            upgraded, _ = deploy_bundle.render_and_merge_opencode_json(
                cfg, windows=True, check_mcp_commands=False
            )
            self.assertEqual(upgraded["mcp"]["servers"]["browse"]["timeout"], expected_timeout)

    def test_merge_runtime_json_preserves_ladders_and_calibration_and_strips_retired(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            src = root / "bundle"
            dst = root / "live"
            src.mkdir()
            dst.mkdir()
            (src / "ladders.json").write_text(
                json.dumps({
                    "schema_version": 2,
                    "categories": {"build": ["opencode/bundled-free"], "vision": ["opencode/bundled-vl-free"]},
                    "meta": {"opencode/bundled-vl-free": {"attachment": True}},
                }),
                encoding="utf-8",
            )
            (dst / "ladders.json").write_text(
                json.dumps({
                    "schema_version": 2,
                    "categories": {
                        "build": [
                            "nvidia/custom/live-winner",
                            "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
                            "ddgw/old",
                        ]
                    },
                    "meta": {
                        "nvidia/custom/live-winner": {"attachment": True},
                        "ddgw/old": {"attachment": False},
                    },
                    "ddgw": {"legacy": True},
                }),
                encoding="utf-8",
            )
            (src / "memory-calibration.json").write_text(
                json.dumps({"_active": "embeddinggemma", "embeddinggemma": {"fact_min": 0.55}}),
                encoding="utf-8",
            )
            (dst / "memory-calibration.json").write_text(
                json.dumps({"_active": "custom-embed", "custom-embed": {"fact_min": 0.72}}),
                encoding="utf-8",
            )

            deploy_bundle.copy_bundle(src, dst)
            ladders = json.loads((dst / "ladders.json").read_text(encoding="utf-8"))
            self.assertEqual(ladders["categories"]["build"], ["nvidia/custom/live-winner"])
            self.assertEqual(ladders["categories"]["vision"], ["opencode/bundled-vl-free"])
            self.assertIn("nvidia/custom/live-winner", ladders["meta"])
            self.assertIn("opencode/bundled-vl-free", ladders["meta"])
            self.assertNotIn("ddgw/old", ladders["meta"])
            self.assertNotIn("ddgw", ladders)
            cal = json.loads((dst / "memory-calibration.json").read_text(encoding="utf-8"))
            self.assertEqual(cal["_active"], "custom-embed")
            self.assertEqual(cal["custom-embed"], {"fact_min": 0.72})

    def test_print_env_cli_parses_safely_and_skips_placeholders(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp)
            (cfg / "free-models.env").write_text(
                '# comment\n'
                'OPENAI_API_KEY="<your-key>"\n'
                'NVIDIA_API_KEY="nvapi-real-123" # inline comment\n'
                "export OPENROUTER_API_KEY='sk-or-real-456' # note\n"
                'BAD_PLACEHOLDER="sk-your-placeholder"\n'
                'SPECIAL_VAL="a&b|c!d"\n',
                encoding="utf-8",
            )
            res = subprocess.run(
                [sys.executable, str(CFG / "deploy_bundle.py"), "--print-env", str(cfg)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr)
            lines = res.stdout.splitlines()
            self.assertIn("NVIDIA_API_KEY=nvapi-real-123", lines)
            self.assertIn("OPENROUTER_API_KEY=sk-or-real-456", lines)
            self.assertIn("SPECIAL_VAL=a&b|c!d", lines)
            self.assertFalse(any(line.startswith("OPENAI_API_KEY=") for line in lines))
            self.assertFalse(any(line.startswith("BAD_PLACEHOLDER=") for line in lines))


class LinuxInstallWrapperParityTest(unittest.TestCase):
    def test_install_sh_syntax_and_uv_cwd_guard(self):
        install_sh = REPO_ROOT / "install.sh"
        self.assertTrue(install_sh.is_file())
        text = install_sh.read_text(encoding="utf-8")
        self.assertIn('if [ ! -d "$PWD" ] || ! pwd >/dev/null 2>&1; then', text)
        self.assertIn('cd "$HOME" 2>/dev/null || cd /', text)
        self.assertIn("install_opencode_wrapper", text)
        self.assertIn("IFS=':' read -ra _path_dirs", text)
        self.assertIn('mkdir -p "${HOME}/.local/bin"', text)
        if os.name != "nt" and shutil.which("bash"):
            res = subprocess.run(["bash", "-n", str(install_sh)], capture_output=True, text=True, check=False)
            self.assertEqual(res.returncode, 0, res.stderr)

    @unittest.skipIf(os.name == "nt", "POSIX shell execution test for install.sh")
    def test_offline_install_wrapper_recovers_from_deleted_cwd_and_is_double_upgrade_safe(self):
        install_sh = REPO_ROOT / "install.sh"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            home = root / "home"
            fake_sys_bin = root / "sysbin"
            home.mkdir()
            fake_sys_bin.mkdir()

            # Fake real opencode binary that prints its current working directory and args
            fake_oc = fake_sys_bin / "opencode"
            fake_oc.write_text("#!/bin/sh\nprintf 'OK|%s|%s\\n' \"$(pwd)\" \"$*\"\n", encoding="utf-8")
            fake_oc.chmod(0o755)

            # Pre-seed an existing legacy stack wrapper pointing to our fake_oc (no uv_cwd guard)
            local_bin = home / ".local" / "bin"
            local_bin.mkdir(parents=True)
            legacy_wrapper = local_bin / "opencode"
            legacy_wrapper.write_text(
                "#!/bin/sh\n"
                "[ -x \"$HOME/.local/bin/opencode-stack\" ] && \"$HOME/.local/bin/opencode-stack\" up >/dev/null 2>&1 || true\n"
                f"exec {fake_oc} \"$@\"\n",
                encoding="utf-8",
            )
            legacy_wrapper.chmod(0o755)

            env = {
                **os.environ,
                "HOME": str(home),
                "PATH": f"{fake_sys_bin}:/usr/bin:/bin",
                "ZENITH_OFFLINE": "1",
                "ZENITH_NON_INTERACTIVE": "1",
            }
            # First run: upgrades legacy wrapper and deploys bundle offline
            res1 = subprocess.run(["bash", str(install_sh)], env=env, capture_output=True, text=True, check=False)
            self.assertEqual(res1.returncode, 0, res1.stderr)

            wrapper_text = legacy_wrapper.read_text(encoding="utf-8")
            self.assertIn('if [ ! -d "$PWD" ] || ! pwd >/dev/null 2>&1; then', wrapper_text)
            self.assertIn('cd "$HOME" 2>/dev/null || cd /', wrapper_text)
            self.assertIn(f"exec '{fake_oc}' \"$@\"", wrapper_text)

            # Second run (double-upgrade): stays idempotent and preserves target + live calibration
            cal_path = home / ".config" / "opencode" / "memory-calibration.json"
            cal_path.write_text(json.dumps({"_active": "custom-embed"}), encoding="utf-8")
            res2 = subprocess.run(["bash", str(install_sh)], env=env, capture_output=True, text=True, check=False)
            self.assertEqual(res2.returncode, 0, res2.stderr)
            self.assertEqual(legacy_wrapper.read_text(encoding="utf-8"), wrapper_text)
            self.assertEqual(json.loads(cal_path.read_text(encoding="utf-8"))["_active"], "custom-embed")

            # Live test: launch wrapper from a deleted working directory -> must recover to $HOME!
            dead_dir = root / "vanished"
            dead_dir.mkdir()
            probe = subprocess.run(
                [
                    "sh",
                    "-c",
                    f'cd "{dead_dir}" && rm -rf "{dead_dir}" && "{legacy_wrapper}" --version',
                ],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(probe.returncode, 0, probe.stderr)
            self.assertEqual(probe.stdout.strip(), f"OK|{home.resolve()}|--version")

            # Custom non-Zenith user wrapper must be preserved safely
            custom_home = root / "custom_home"
            (custom_home / ".local" / "bin").mkdir(parents=True)
            custom_wrapper = custom_home / ".local" / "bin" / "opencode"
            custom_wrapper.write_text("#!/bin/sh\necho user-custom\n", encoding="utf-8")
            custom_wrapper.chmod(0o755)
            res3 = subprocess.run(
                ["bash", str(install_sh)],
                env={**env, "HOME": str(custom_home)},
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(res3.returncode, 0, res3.stderr)
            self.assertEqual(custom_wrapper.read_text(encoding="utf-8"), "#!/bin/sh\necho user-custom\n")


class WindowsInstallParityTest(unittest.TestCase):
    def setUp(self):
        self.ps1_path = REPO_ROOT / "windows" / "install.ps1"
        self.assertTrue(self.ps1_path.is_file())
        self.text = self.ps1_path.read_text(encoding="utf-8")

    def test_opencode_cmd_wrapper_has_deleted_cwd_guard_and_loads_free_models_env(self):
        self.assertIn('setlocal EnableExtensions DisableDelayedExpansion', self.text)
        self.assertIn('if not exist "%CD%\\." cd /d "%USERPROFILE%"', self.text)
        self.assertIn('free-models.env', self.text)
        self.assertIn('--print-env', self.text)
        self.assertIn('set "%%A=%%B"', self.text)
        self.assertNotIn('set "ZENITH_V=%%B"', self.text)
        self.assertIn("UTF8Encoding $false", self.text)
        self.assertIn("opencode.cmd", self.text)

    def test_combo_list_parser_is_not_greedy_bracket_regex(self):
        self.assertNotIn(r"(?s)(\[.*\]|\{.*\})", self.text)
        self.assertIn(r"^\s*[\[\{]", self.text)

    def test_browse_mcp_timeout_is_canonical_object(self):
        self.assertIn("@{ startup = 60000; catalog = 60000; execution = 600000 }", self.text)
        self.assertIsNone(re.search(r"timeout\s*=\s*60000\b", self.text))

    def test_omniroute_combos_filters_retired_models(self):
        self.assertIn("Test-RetiredModel", self.text)
        self.assertIn("nemotron-3-ultra-550b-a55b", self.text)
        self.assertIn("ddgw/*", self.text)
        self.assertIn("-not (Test-RetiredModel", self.text)

    def test_powershell_5_1_compatibility_no_ps7_null_operators(self):
        in_here = None
        for lineno, line in enumerate(self.text.splitlines(), 1):
            self.assertNotIn("??", line, f"PS7-only null-coalescing operator `??` on line {lineno}")
            self.assertNotIn("?.", line, f"PS7-only null-conditional operator `?.` on line {lineno}")
            s = line.strip()
            if in_here:
                if line == in_here:
                    in_here = None
                continue
            if s.endswith("@'"):
                in_here = "'@"
                continue
            if s.endswith('@"'):
                in_here = '"@'
                continue
            if s.startswith("#"):
                continue
            scrub = re.sub(r"'[^']*'|\"(?:[^\"`]|`.)*\"", '"S"', line)
            scrub = re.sub(r"#.*$", "", scrub)
            if re.search(r"\bGet-Content\b", scrub):
                self.assertRegex(
                    scrub,
                    r"-Encoding\s+UTF8\b",
                    f"PS 5.1 BOM-less UTF-8 hazard: Get-Content missing `-Encoding UTF8` on line {lineno}: {s}",
                )
            if re.search(r"\bInvoke-WebRequest\b", scrub):
                self.assertRegex(
                    scrub,
                    r"-UseBasicParsing\b",
                    f"PS 5.1 IE-engine hazard: Invoke-WebRequest missing `-UseBasicParsing` on line {lineno}: {s}",
                )
        self.assertIn('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8', self.text)
        self.assertIn('$curVal.Trim()', self.text)
        self.assertIn('$uVal.Trim()', self.text)
        self.assertIn(r"""-replace '\\(["\\])', '$1'""", self.text)

    def test_no_omniroute_still_runs_provider_sync_env_migration_and_clears_legacy_user_env(self):
        # 1) Final deploy_bundle.py --sync-providers --align-models runs OUTSIDE `if (-not $NoOmniRoute)`
        #    while `--reconcile-combos` and `Omni setup` stay guarded by `-not $NoOmniRoute`.
        self.assertIn("Step 'Direct provider API keys (-NoOmniRoute)'", self.text)
        self.assertIn("if (-not $NoOmniRoute -and $existingNv)", self.text)
        self.assertIn("if (-not $NoOmniRoute -and $existingOr)", self.text)
        self.assertIn("if (-not $NoOmniRoute) { $finalSyncArgs += '--reconcile-combos' }", self.text)

        # Ensure `$finalSyncArgs` is at top-level block depth (brace depth 0, not nested inside `if (-not $NoOmniRoute)`)
        depth = 0
        final_sync_depths: list[int] = []
        in_here_str = False
        for line in self.text.splitlines():
            stripped = line.strip()
            if in_here_str:
                if line in ("'@", '"@'):
                    in_here_str = False
                continue
            if stripped.endswith(("@'", '@"')):
                in_here_str = True
                continue
            if stripped.startswith("#"):
                continue
            # Strip simple single/double quoted literals before counting structural braces
            scrubbed = re.sub(r"'[^']*'|\"(?:[^\"`]|`.)*\"", "", stripped)
            scrubbed = re.sub(r"#.*$", "", scrubbed)
            if "$finalSyncArgs =" in stripped:
                final_sync_depths.append(depth)
            depth += scrubbed.count("{") - scrubbed.count("}")
        self.assertEqual(depth, 0, f"Unbalanced braces in windows/install.ps1: net depth={depth}")
        self.assertEqual(final_sync_depths, [0], f"$finalSyncArgs must be top-level (depth 0), got {final_sync_depths}")

        # 2) Legacy Windows User & Process env overrides are cleared on migration
        for legacy_key in (
            "OPENCODE_NO_SKILL_ROUTER",
            "OPENCODE_NO_PLAYBOOKS",
            "OPENCODE_PRUNE_KEEP",
            "OPENCODE_PRUNE_CHUNK",
            "OPENCODE_SILENT_EVERY",
        ):
            self.assertIn(f"'{legacy_key}'", self.text)
        self.assertIn("Clear-LegacyZenithUserEnv", self.text)
        self.assertIn("[Environment]::SetEnvironmentVariable($k, $null, 'User')", self.text)
        self.assertIn('Remove-Item -Path "Env:$k"', self.text)

    def test_deploy_bundle_sync_providers_survives_windows_cp1252_pipe_encoding(self):
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp) / "cfg"
            cfg.mkdir()
            shutil.copy2(CFG / "zenith-config.example.json", cfg / "zenith-config.example.json")
            shutil.copy2(CFG / "ladders.json", cfg / "ladders.json")
            shutil.copy2(CFG / "opencode.json.template", cfg / "opencode.json.template")
            deploy_bundle.render_and_merge_opencode_json(cfg, windows=True, check_mcp_commands=False)
            (cfg / "free-models.env").write_text(
                "NVIDIA_API_KEY=nvapi-win-lowspec-12345\n"
                "OPENROUTER_API_KEY=sk-or-win-lowspec-67890\n"
                "OPENCODE_NO_SKILL_ROUTER=1\n"
                "OPENCODE_NO_PLAYBOOKS=1\n"
                "OPENCODE_PRUNE_KEEP=6\n"
                "OPENCODE_PRUNE_CHUNK=6\n"
                "OPENCODE_SILENT_EVERY=7\n",
                encoding="utf-8",
            )
            clean_base_env = {
                k: v
                for k, v in os.environ.items()
                if not k.endswith(("_API_KEY", "_TOKEN", "_KEY")) and k != "XDG_DATA_HOME"
            }
            env = {
                **clean_base_env,
                "PYTHONIOENCODING": "cp1252",
                "HOME": str(Path(tmp) / "home"),
                "USERPROFILE": str(Path(tmp) / "home"),
            }
            res = subprocess.run(
                [
                    sys.executable,
                    str(CFG / "deploy_bundle.py"),
                    "--sync-providers",
                    str(cfg),
                    "--align-models",
                    "--fresh-zenith-config",
                ],
                env=env,
                capture_output=True,
                check=False,
            )
            self.assertEqual(res.returncode, 0, res.stderr.decode("cp1252", errors="replace"))
            migrated_env = (cfg / "free-models.env").read_text(encoding="utf-8")
            self.assertIn("# OPENCODE_NO_SKILL_ROUTER=1", migrated_env)
            zcfg = json.loads((cfg / "zenith-config.json").read_text(encoding="utf-8"))
            self.assertIn("nvidia", zcfg["providers"])
            self.assertIn("openrouter", zcfg["providers"])
            self.assertNotIn("explabs", zcfg["providers"])


if __name__ == "__main__":
    unittest.main()
