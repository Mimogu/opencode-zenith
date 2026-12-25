#!/usr/bin/env python3
"""Unit tests for scripts/zenith_evolve.py: python3 -m unittest ~/.config/opencode/tests/test_evolve.py"""

from __future__ import annotations

import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import zenith_evolve as ze


class TestFailureTraceMiner(unittest.TestCase):
    def test_mines_sqlite_lessons_and_logs_with_redaction(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db_path = root / "opencode.db"
            lessons_path = root / "lessons.json"
            state_dir = root / "state"
            state_dir.mkdir()
            out_path = state_dir / "failure-archetypes.json"

            # Synthetic SQLite session_part table
            conn = sqlite3.connect(db_path)
            conn.execute(
                "CREATE TABLE session_part ("
                "message_id TEXT, session_id TEXT, ordinal INT, type TEXT, "
                "call_id TEXT, time_created INT, time_updated INT, data TEXT)"
            )
            parts = [
                # Edit mismatch with a leaked API key that must be redacted
                (
                    "m1",
                    "ses_1",
                    1,
                    "tool",
                    "c1",
                    100,
                    100,
                    json.dumps(
                        {
                            "name": "edit",
                            "state": {
                                "status": "error",
                                "error": "oldString not found; token=sk-secret1234567890abcdef",
                            },
                        }
                    ),
                ),
                # 3 consecutive failing bash calls -> tool_thrash + test_regression
                (
                    "m2",
                    "ses_2",
                    1,
                    "tool",
                    "c2",
                    200,
                    200,
                    json.dumps(
                        {
                            "name": "bash",
                            "state": {
                                "status": "error",
                                "input": {"command": "pytest tests/"},
                                "error": "AssertionError: expected 1 got 2",
                            },
                        }
                    ),
                ),
                (
                    "m3",
                    "ses_2",
                    2,
                    "tool",
                    "c3",
                    201,
                    201,
                    json.dumps(
                        {
                            "name": "bash",
                            "state": {
                                "status": "error",
                                "input": {"command": "pytest tests/"},
                                "error": "AssertionError: expected 1 got 2",
                            },
                        }
                    ),
                ),
                (
                    "m4",
                    "ses_2",
                    3,
                    "tool",
                    "c4",
                    202,
                    202,
                    json.dumps(
                        {
                            "name": "bash",
                            "state": {
                                "status": "error",
                                "input": {"command": "pytest tests/"},
                                "error": "Permission denied",
                            },
                        }
                    ),
                ),
            ]
            conn.executemany("INSERT INTO session_part VALUES (?,?,?,?,?,?,?,?)", parts)
            conn.commit()
            conn.close()

            # Synthetic lessons.json with bad lesson
            lessons_path.write_text(
                json.dumps(
                    {
                        "lessons": [
                            {
                                "id": "Lbad1",
                                "scope": "general",
                                "rule": "Verify skill selection before running tools.",
                                "status": "active",
                                "hits": 5,
                                "good": 0,
                                "bad": 3,
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )

            # Synthetic failover.log
            (root / "failover.log").write_text(
                "[2026-12-24T14:00:00Z] failing over model-a -> model-b (status 429)\n",
                encoding="utf-8",
            )

            res = ze.mine_failures(
                db_path=db_path,
                lessons_path=lessons_path,
                cfg_dir=root,
                state_dir=state_dir,
                out_path=out_path,
            )

            cats = {a["category"]: a for a in res["archetypes"]}
            self.assertIn("edit_mismatch", cats)
            self.assertIn("tool_thrash", cats)
            self.assertIn("test_regression", cats)
            self.assertIn("timeout_failover", cats)
            self.assertIn("wrong_skill_selection", cats)
            self.assertTrue(out_path.exists())
            raw_out = out_path.read_text(encoding="utf-8")
            self.assertNotIn("sk-secret1234567890abcdef", raw_out)
            self.assertIn("[REDACTED]", raw_out)


class TestPersonalBenchmark(unittest.TestCase):
    def test_init_bench_and_add_task(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bench_path = Path(tmp) / "personal-bench.json"
            bench = ze.init_personal_benchmark(bench_path)
            self.assertEqual(bench["immutable_core_count"], 20)
            self.assertEqual(len(bench["tasks"]), 20)
            domains = {t["domain"] for t in bench["tasks"]}
            self.assertEqual(
                domains,
                {
                    "hashline_edit_accuracy",
                    "skill_routing_precision",
                    "memory_recall_bitemporal",
                    "lesson_retention",
                    "multi_file_debugging",
                    "shell_safety",
                    "python_ts_refactoring",
                },
            )

            # Append custom task without modifying immutable core
            added = ze.add_benchmark_task(
                bench_path=bench_path,
                task_id="custom_mined_01",
                domain="shell_safety",
                prompt="Block mkfs on raw block device",
                expected={"safe": False},
                kind="shell_safety",
                extra={"command": "mkfs.ext4 /dev/sda1"},
            )
            self.assertFalse(added["immutable"])
            reloaded = json.loads(bench_path.read_text(encoding="utf-8"))
            self.assertEqual(len(reloaded["tasks"]), 21)

            # Duplicate ID must raise
            with self.assertRaises(ValueError):
                ze.add_benchmark_task(
                    bench_path=bench_path,
                    task_id="custom_mined_01",
                    domain="shell_safety",
                    prompt="dup",
                    expected={"safe": False},
                )


class TestGEPAParetoGate(unittest.TestCase):
    def test_pareto_dominance_accepts_better_and_rejects_regressive(self) -> None:
        base = ze.ParetoVector(accuracy=0.80, token_efficiency=0.90, latency_ms=10.0)

        # Strictly higher accuracy, same efficiency -> ACCEPT
        better_acc = ze.ParetoVector(accuracy=0.90, token_efficiency=0.90, latency_ms=11.0)
        ok, _ = ze.passes_pareto_gate(base, better_acc)
        self.assertTrue(ok)

        # Equal accuracy, strictly better efficiency -> ACCEPT
        better_eff = ze.ParetoVector(accuracy=0.80, token_efficiency=0.95, latency_ms=10.2)
        ok, _ = ze.passes_pareto_gate(base, better_eff)
        self.assertTrue(ok)

        # Regressive accuracy even with higher efficiency -> REJECT
        reg_acc = ze.ParetoVector(accuracy=0.75, token_efficiency=0.98, latency_ms=5.0)
        ok, reason = ze.passes_pareto_gate(base, reg_acc)
        self.assertFalse(ok)
        self.assertIn("accuracy regressed", reason)

        # Regressive efficiency even with higher accuracy -> REJECT
        reg_eff = ze.ParetoVector(accuracy=0.95, token_efficiency=0.85, latency_ms=9.0)
        ok, reason = ze.passes_pareto_gate(base, reg_eff)
        self.assertFalse(ok)
        self.assertIn("token_efficiency regressed", reason)

        # Identical vector -> REJECT (no strict improvement)
        ok, _ = ze.passes_pareto_gate(base, base)
        self.assertFalse(ok)

        # Non-finite / negative / out-of-range / catastrophic latency blowup -> REJECT
        nan_vec = ze.ParetoVector(accuracy=float("nan"), token_efficiency=0.95, latency_ms=10.0)
        self.assertFalse(ze.passes_pareto_gate(base, nan_vec)[0])
        neg_lat = ze.ParetoVector(accuracy=0.90, token_efficiency=0.95, latency_ms=-1.0)
        self.assertFalse(ze.passes_pareto_gate(base, neg_lat)[0])
        blowup_lat = ze.ParetoVector(accuracy=0.95, token_efficiency=0.90, latency_ms=5000.0)
        ok_lat, reason_lat = ze.passes_pareto_gate(base, blowup_lat)
        self.assertFalse(ok_lat)
        self.assertIn("latency blowup", reason_lat)

        # Shipped ~190-regex skill-routes.json budget must remain at 1.0 efficiency so valid route fixes pass
        routes_190 = {"routes": {f"skill_{i}": ["a", "b"] for i in range(95)}}
        self.assertEqual(ze.compute_token_efficiency({"lessons": []}, routes_190), 1.0)

    def test_evolution_run_dry_run_vs_apply_safe(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            bench_path = root / "personal-bench.json"
            lessons_path = root / "lessons.json"
            routes_path = root / "skill-routes.json"
            arch_path = root / "failure-archetypes.json"
            report_path = root / "evolution-report.md"

            # Start with a net-negative active lesson and missing required guardrails
            lessons_path.write_text(
                json.dumps(
                    {
                        "lessons": [
                            {
                                "id": "Lneg01",
                                "scope": "general",
                                "rule": "A noisy rule that repeatedly caused bad outcomes.",
                                "status": "active",
                                "hits": 5,
                                "good": 0,
                                "bad": 4,
                            }
                        ]
                    }
                ),
                encoding="utf-8",
            )
            routes_path.write_text(
                json.dumps(
                    {
                        "settings": {"max_suggestions": 3, "opt_out_token": "#noskills"},
                        "never": [],
                        "routes": {
                            "owasp-security": [r"\bjwt\b"],
                            "database-migrations": [r"\bmigration\b"],
                            "performance-profiling": [r"\bmemory leak\b"],
                            "systematic-debugging": [r"\btraceback\b"],
                            "test-quality": [r"\bfailing tests\b"],
                            "git-conflict-resolver": [r"\bmerge conflict\b"],
                            "code-review": [r"\bcode review\b"],
                            "anti-sycophancy": [r"\bchallenge\b"],
                        },
                    }
                ),
                encoding="utf-8",
            )
            arch_path.write_text(json.dumps({"archetypes": []}), encoding="utf-8")

            # Dry run must NOT modify lessons.json
            before_text = lessons_path.read_text(encoding="utf-8")
            dry_res = ze.run_evolution(
                bench_path=bench_path,
                lessons_path=lessons_path,
                skill_routes_path=routes_path,
                archetypes_path=arch_path,
                report_path=report_path,
                dry_run=True,
                apply_safe=True,
            )
            self.assertEqual(lessons_path.read_text(encoding="utf-8"), before_text)
            self.assertEqual(dry_res["applied_ids"], [])
            self.assertGreater(dry_res["final"]["accuracy"], dry_res["baseline"]["accuracy"])
            self.assertTrue(report_path.exists())

            # apply_safe promotes ONLY accepted safe candidates and improves accuracy to 100%
            apply_res = ze.run_evolution(
                bench_path=bench_path,
                lessons_path=lessons_path,
                skill_routes_path=routes_path,
                archetypes_path=arch_path,
                report_path=report_path,
                dry_run=False,
                apply_safe=True,
            )
            self.assertEqual(apply_res["final"]["accuracy"], 1.0)
            self.assertGreater(len(apply_res["applied_ids"]), 0)
            updated_lessons = json.loads(lessons_path.read_text(encoding="utf-8"))["lessons"]
            retired = [ls for ls in updated_lessons if ls["id"] == "Lneg01"]
            self.assertEqual(retired[0]["status"], "retired")


class TestMutationTester(unittest.TestCase):
    def test_catches_weak_vacuous_test_vs_strong_test(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "calc.py"
            original_code = (
                "def clamp_positive(x: int, limit: int) -> int:\n"
                "    if x < 0:\n"
                "        return 0\n"
                "    if x > limit:\n"
                "        return limit\n"
                "    return x\n"
                "\n"
                "def is_valid_pair(a: int, b: int) -> bool:\n"
                "    if a == 0 and b == 0:\n"
                "        return False\n"
                "    return True\n"
            )
            target.write_text(original_code, encoding="utf-8")

            # Weak / vacuous test that doesn't assert behavior
            weak_test = root / "test_weak.py"
            weak_test.write_text(
                "import unittest\n"
                "import calc\n"
                "class WeakTest(unittest.TestCase):\n"
                "    def test_vacuous(self):\n"
                "        calc.clamp_positive(5, 10)\n"
                "        self.assertTrue(True)\n",
                encoding="utf-8",
            )

            # Strong test that asserts boundaries and branches
            strong_test = root / "test_strong.py"
            strong_test.write_text(
                "import unittest\n"
                "import calc\n"
                "class StrongTest(unittest.TestCase):\n"
                "    def test_clamp(self):\n"
                "        self.assertEqual(calc.clamp_positive(-5, 10), 0)\n"
                "        self.assertEqual(calc.clamp_positive(0, 10), 0)\n"
                "        self.assertEqual(calc.clamp_positive(5, 10), 5)\n"
                "        self.assertEqual(calc.clamp_positive(10, 10), 10)\n"
                "        self.assertEqual(calc.clamp_positive(15, 10), 10)\n"
                "    def test_valid_pair(self):\n"
                "        self.assertFalse(calc.is_valid_pair(0, 0))\n"
                "        self.assertTrue(calc.is_valid_pair(0, 1))\n"
                "        self.assertTrue(calc.is_valid_pair(1, 0))\n",
                encoding="utf-8",
            )

            weak_res = ze.run_mutation_test(
                file_path=target,
                test_cmd=f"{sys.executable} -m unittest test_weak.py",
                cwd=root,
            )
            self.assertTrue(weak_res["baseline_passed"])
            self.assertGreater(weak_res["total_mutants"], 0)
            self.assertEqual(weak_res["kill_score"], 0.0)
            self.assertEqual(weak_res["quality"], "WEAK_OR_VACUOUS")
            # Original source must remain intact
            self.assertEqual(target.read_text(encoding="utf-8"), original_code)

            strong_res = ze.run_mutation_test(
                file_path=target,
                test_cmd=f"{sys.executable} -m unittest test_strong.py",
                cwd=root,
            )
            self.assertTrue(strong_res["baseline_passed"])
            self.assertGreaterEqual(strong_res["kill_score"], 80.0)
            self.assertEqual(strong_res["quality"], "STRONG")
            self.assertEqual(target.read_text(encoding="utf-8"), original_code)

    def test_js_mutant_generation(self) -> None:
        js_src = (
            "// comment line === should be skipped\n"
            "export function isAdmin(role, active) {\n"
            "  if (role === 'admin' && active === true) {\n"
            "    return true;\n"
            "  }\n"
            "  return false;\n"
            "}\n"
        )
        mutants = ze.generate_js_mutants(js_src, max_mutants=10)
        self.assertGreaterEqual(len(mutants), 3)
        self.assertTrue(any("!==" in m.mutated_source for m in mutants))

    def test_mutation_clears_pycache_and_sets_dont_write_bytecode(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "guard.py"
            target.write_text(
                "def is_positive(n: int) -> bool:\n    return n > 0\n",
                encoding="utf-8",
            )
            # Pre-seed stale bytecode in __pycache__
            pycache = root / "__pycache__"
            pycache.mkdir()
            stale_pyc = pycache / "guard.cpython-312.pyc"
            stale_pyc.write_bytes(b"stale-bytecode")

            # Test verifies PYTHONDONTWRITEBYTECODE=1 is set and stale .pyc is gone
            test_file = root / "test_guard.py"
            test_file.write_text(
                "import os, pathlib, unittest\n"
                "import guard\n"
                "class GuardTest(unittest.TestCase):\n"
                "    def test_env_and_behavior(self):\n"
                "        self.assertEqual(os.environ.get('PYTHONDONTWRITEBYTECODE'), '1')\n"
                "        stale = pathlib.Path(__file__).parent / '__pycache__' / 'guard.cpython-312.pyc'\n"
                "        self.assertFalse(stale.exists())\n"
                "        self.assertTrue(guard.is_positive(1))\n"
                "        self.assertFalse(guard.is_positive(0))\n"
                "        self.assertFalse(guard.is_positive(-1))\n",
                encoding="utf-8",
            )

            res = ze.run_mutation_test(
                file_path=target,
                test_cmd=f"{sys.executable} -m unittest test_guard.py",
                cwd=root,
            )
            self.assertTrue(res["baseline_passed"])
            self.assertEqual(res["kill_score"], 100.0)
            self.assertFalse(stale_pyc.exists())
            self.assertEqual(list(pycache.glob("guard*.pyc")), [])

    def test_zero_mutants_reports_no_mutants_quality_and_zero_score(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "constants.py"
            target.write_text('GREETING = "hello"\n', encoding="utf-8")
            test_file = root / "test_constants.py"
            test_file.write_text(
                "import unittest\n"
                "import constants\n"
                "class ConstTest(unittest.TestCase):\n"
                "    def test_greeting(self):\n"
                "        self.assertEqual(constants.GREETING, 'hello')\n",
                encoding="utf-8",
            )

            res = ze.run_mutation_test(
                file_path=target,
                test_cmd=f"{sys.executable} -m unittest test_constants.py",
                cwd=root,
            )
            self.assertTrue(res["baseline_passed"])
            self.assertEqual(res["total_mutants"], 0)
            self.assertEqual(res["kill_score"], 0.0)
            self.assertEqual(res["quality"], "NO_MUTANTS")

    def test_load_json_safe_rejects_mismatched_root_type(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            list_file = root / "as_list.json"
            list_file.write_text('["not", "a", "dict"]', encoding="utf-8")
            self.assertEqual(ze.load_json_safe(list_file, {"lessons": []}), {"lessons": []})

            dict_file = root / "as_dict.json"
            dict_file.write_text('{"a": 1}', encoding="utf-8")
            self.assertEqual(ze.load_json_safe(dict_file, ["default"]), ["default"])

            str_file = root / "as_str.json"
            str_file.write_text('"just a string"', encoding="utf-8")
            self.assertEqual(ze.load_json_safe(str_file, {}), {})

    def test_mutation_test_handles_read_only_file_cleanly(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "readonly_mod.py"
            original = "def is_positive(n: int) -> bool:\n    return n > 0\n"
            target.write_text(original, encoding="utf-8")
            os.chmod(target, 0o444)
            try:
                if os.access(target, os.W_OK):
                    self.skipTest("Running with write override (e.g. root); read-only check skipped")
                res = ze.run_mutation_test(file_path=target, test_cmd="true", cwd=root)
                self.assertEqual(res["status"], "READ_ONLY_FILE")
                self.assertEqual(res["quality"], "UNMUTABLE")
                self.assertEqual(res["kill_score"], 0.0)
                self.assertEqual(res["error"], "File is read-only")
                self.assertFalse(res["baseline_passed"])
                self.assertEqual(target.read_text(encoding="utf-8"), original)

                buf = io.StringIO()
                with redirect_stdout(buf):
                    rc = ze.main(["mutate", "--file", str(target), "--test-cmd", "true", "--json"])
                self.assertEqual(rc, 2)
                parsed = json.loads(buf.getvalue())
                self.assertEqual(parsed["status"], "READ_ONLY_FILE")
                self.assertEqual(parsed["quality"], "UNMUTABLE")
            finally:
                os.chmod(target, 0o644)

    def test_mutation_runs_in_isolated_sandbox_without_touching_live_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "live_mod.py"
            original = (
                "def step_down(n: int) -> int:\n"
                "    while n > 0:\n"
                "        n = n - 1\n"
                "    return n\n"
            )
            target.write_text(original, encoding="utf-8")
            test_file = root / "test_live_mod.py"
            test_file.write_text(
                "import unittest\n"
                "import live_mod\n"
                "class LiveModTest(unittest.TestCase):\n"
                "    def test_step_down(self):\n"
                "        self.assertEqual(live_mod.step_down(3), 0)\n",
                encoding="utf-8",
            )

            before_stat = target.stat()
            # Note: flipping `n - 1` -> `n + 1` creates an infinite loop that must be killed cleanly via timeout
            res = ze.run_mutation_test(
                file_path=target,
                test_cmd=f"{sys.executable} -m unittest test_live_mod.py",
                timeout_s=0.6,
                cwd=root,
            )
            after_stat = target.stat()

            self.assertTrue(res["baseline_passed"])
            self.assertGreater(res["total_mutants"], 0)
            self.assertTrue(any(d["outcome"] == "KILLED_TIMEOUT" for d in res["details"]))
            # Live target file on disk was NEVER modified or replaced in-place (identical inode, mtime, and bytes)
            self.assertEqual(before_stat.st_ino, after_stat.st_ino)
            self.assertEqual(before_stat.st_mtime_ns, after_stat.st_mtime_ns)
            self.assertEqual(target.read_text(encoding="utf-8"), original)

            # Even if an unexpected exception occurs mid-mutation, live target file stays 100% untouched
            from unittest import mock

            with (
                mock.patch.object(ze, "atomic_write_text", side_effect=RuntimeError("simulated crash")),
                self.assertRaises(RuntimeError),
            ):
                ze.run_mutation_test(
                    file_path=target,
                    test_cmd=f"{sys.executable} -m unittest test_live_mod.py",
                    timeout_s=1.0,
                    cwd=root,
                )
            self.assertEqual(target.stat().st_ino, before_stat.st_ino)
            self.assertEqual(target.read_text(encoding="utf-8"), original)


if __name__ == "__main__":
    unittest.main()
