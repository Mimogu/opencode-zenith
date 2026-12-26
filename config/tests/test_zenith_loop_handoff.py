"""Unit tests for zenith_loop.py zenith.handoff.v2 disk contract (Phase 3B)."""

from __future__ import annotations

import importlib.util
import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"


def _load_zenith_loop() -> Any:
    spec = importlib.util.spec_from_file_location("zenith_loop_handoff_sut", SCRIPTS_DIR / "zenith_loop.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules["zenith_loop_handoff_sut"] = mod
    spec.loader.exec_module(mod)
    return mod


zenith_loop = _load_zenith_loop()


def _py_file_exists_cmd(filename: str) -> str:
    return f'"{sys.executable}" -c "from pathlib import Path; import sys; sys.exit(0 if Path({filename!r}).is_file() else 1)"'


def _py_file_equals_cmd(filename: str, expected: str) -> str:
    return (
        f'"{sys.executable}" -c "from pathlib import Path; import sys; '
        f'p = Path({filename!r}); '
        f'sys.exit(0 if p.is_file() and p.read_text(encoding=\'utf-8\').strip() == {expected!r} else 1)"'
    )


def _init_git_repo(repo_dir: Path) -> None:
    subprocess.run(["git", "init", "-b", "main"], cwd=str(repo_dir), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@zenith.local"], cwd=str(repo_dir), check=True)
    subprocess.run(["git", "config", "user.name", "Zenith Test"], cwd=str(repo_dir), check=True)
    (repo_dir / "README.md").write_text("# Test Repo\n", encoding="utf-8")
    subprocess.run(["git", "add", "README.md"], cwd=str(repo_dir), check=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=str(repo_dir), check=True, capture_output=True)


class TestZenithLoopHandoffV2(unittest.TestCase):
    def test_reads_latest_handoff_into_fresh_worker_prompt(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)

            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps([{"id": "F001", "title": "Create marker", "verify_cmd": _py_file_exists_cmd("ok.txt")}]),
                encoding="utf-8",
            )
            zenith_loop.init_workspace(repo, goal="Handoff read test", tasks_path=tasks_file)

            handoff_dir = repo / ".zenith" / "handoffs"
            handoff_dir.mkdir(parents=True, exist_ok=True)
            (handoff_dir / "latest.yaml").write_text(
                "schema: zenith.handoff.v2\n"
                'session_id: "tui-rollover-99"\n'
                'last_user_goal: "Continue refactoring parser from T3 rollover"\n'
                "invariants:\n"
                '  - "Do not break existing CLI flags"\n',
                encoding="utf-8",
            )

            captured_prompts: list[str] = []

            def fake_worker(
                cmd: list[str], cwd: Path, env: dict[str, str], timeout: int
            ) -> subprocess.CompletedProcess[str]:
                captured_prompts.append(cmd[-1])
                (cwd / "ok.txt").write_text("done\n", encoding="utf-8")
                return subprocess.CompletedProcess(cmd, 0, '{"text":"created ok.txt"}\n', "")

            res = zenith_loop.run_loop(repo_dir=repo, max_retries=2, worker_runner=fake_worker)
            self.assertTrue(res["ok"])
            self.assertEqual(len(captured_prompts), 1)
            self.assertIn("Handoff Context (zenith.handoff.v2):", captured_prompts[0])
            self.assertIn("tui-rollover-99", captured_prompts[0])
            self.assertIn("Continue refactoring parser from T3 rollover", captured_prompts[0])

    def test_handoff_cli_flag_seeds_first_iteration_and_updates_latest_for_next(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)

            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps(
                    [
                        {"id": "F001", "title": "First feature", "verify_cmd": _py_file_exists_cmd("f1.txt")},
                        {"id": "F002", "title": "Second feature", "verify_cmd": _py_file_exists_cmd("f2.txt")},
                    ]
                ),
                encoding="utf-8",
            )
            zenith_loop.init_workspace(repo, goal="Multi-feature handoff", tasks_path=tasks_file)

            session_handoff = repo / ".zenith" / "handoffs" / "sess-abc123.yaml"
            session_handoff.parent.mkdir(parents=True, exist_ok=True)
            session_handoff.write_text(
                "schema: zenith.handoff.v2\n"
                'session_id: "sess-abc123"\n'
                'last_user_goal: "Seed from TUI session abc123"\n',
                encoding="utf-8",
            )

            # Verify CLI --handoff flag parsing and dry-run injection
            parser = zenith_loop.build_arg_parser()
            parsed = parser.parse_args(
                ["run", "--dir", str(repo), "--dry-run", "--handoff", str(session_handoff)]
            )
            self.assertEqual(parsed.handoff, str(session_handoff))

            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = zenith_loop.main(
                    ["run", "--dir", str(repo), "--dry-run", "--json", "--handoff", str(session_handoff)]
                )
            self.assertEqual(rc, 0)
            dry_payload = json.loads(buf.getvalue())
            self.assertIn("Seed from TUI session abc123", dry_payload["dry_run_commands"][0]["cmd"][-1])

            # Verify run_loop uses custom handoff for iteration 1, then updated latest.yaml for iteration 2
            captured_prompts: list[str] = []

            def fake_worker(
                cmd: list[str], cwd: Path, env: dict[str, str], timeout: int
            ) -> subprocess.CompletedProcess[str]:
                captured_prompts.append(cmd[-1])
                fid = env["ZENITH_LOOP_FEATURE_ID"]
                if fid == "F001":
                    (cwd / "f1.txt").write_text("1\n", encoding="utf-8")
                else:
                    (cwd / "f2.txt").write_text("2\n", encoding="utf-8")
                return subprocess.CompletedProcess(cmd, 0, f'{{"text":"done {fid}"}}\n', "")

            res = zenith_loop.run_loop(
                repo_dir=repo,
                max_retries=2,
                worker_runner=fake_worker,
                handoff_path=session_handoff,
            )
            self.assertTrue(res["ok"])
            self.assertEqual(len(captured_prompts), 2)
            self.assertIn("Seed from TUI session abc123", captured_prompts[0])
            # Second iteration should see the freshly emitted latest.yaml (iteration: 1, F001 completed)
            self.assertIn("iteration: 1", captured_prompts[1])
            self.assertIn("F001: First feature", captured_prompts[1])
            self.assertNotIn("Seed from TUI session abc123", captured_prompts[1])

    def test_writes_latest_yaml_after_fail_and_pass_with_live_git_ground_truth(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)

            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps(
                    [
                        {
                            "id": "F001",
                            "title": "Write answer 42",
                            "verify_cmd": _py_file_equals_cmd("answer.txt", "42"),
                        },
                        {
                            "id": "F002",
                            "title": "Write next step",
                            "verify_cmd": _py_file_exists_cmd("step2.txt"),
                        },
                    ]
                ),
                encoding="utf-8",
            )
            zenith_loop.init_workspace(repo, goal="Verify live git handoff", tasks_path=tasks_file)

            latest_path = repo / ".zenith" / "handoffs" / "latest.yaml"
            snapshots: list[str] = []

            def fail_then_pass_worker(
                cmd: list[str], cwd: Path, env: dict[str, str], timeout: int
            ) -> subprocess.CompletedProcess[str]:
                if latest_path.exists():
                    snapshots.append(latest_path.read_text(encoding="utf-8"))
                attempt = int(env["ZENITH_LOOP_ATTEMPT"])
                fid = env["ZENITH_LOOP_FEATURE_ID"]
                if fid == "F001" and attempt == 1:
                    (cwd / "README.md").write_text("# Test Repo\nmodified line\n", encoding="utf-8")
                    (cwd / "answer.txt").write_text("wrong\n", encoding="utf-8")
                elif fid == "F001":
                    (cwd / "answer.txt").write_text("42\n", encoding="utf-8")
                else:
                    (cwd / "step2.txt").write_text("ok\n", encoding="utf-8")
                return subprocess.CompletedProcess(cmd, 0, '{"text":"worker finished"}\n', "")

            res = zenith_loop.run_loop(repo_dir=repo, max_retries=3, worker_runner=fail_then_pass_worker)
            self.assertTrue(res["ok"])

            # Snapshot captured right before F001 attempt 2 = handoff written after F001 FAIL
            self.assertGreaterEqual(len(snapshots), 2)
            after_fail_yaml = snapshots[0]
            self.assertIn("schema: zenith.handoff.v2", after_fail_yaml)
            self.assertIn("iteration: 1", after_fail_yaml)
            self.assertIn('branch: "main"', after_fail_yaml)
            self.assertIn(" M README.md", after_fail_yaml)  # leading space preserved on git status --short
            self.assertIn("status_short: |-2", after_fail_yaml)  # explicit block-scalar indentation
            self.assertIn('id: "F001"', after_fail_yaml)
            self.assertIn("verify_cmd exited", after_fail_yaml)
            self.assertLessEqual(len(after_fail_yaml.encode("utf-8")), 3072)

            # Snapshot captured before F002 attempt 1 = handoff written after F001 PASS
            after_f1_pass_yaml = snapshots[1]
            self.assertIn("iteration: 2", after_f1_pass_yaml)
            self.assertIn("F001: Write answer 42", after_f1_pass_yaml)
            self.assertIn('id: "F002"', after_f1_pass_yaml)
            self.assertIn("last_error: null", after_f1_pass_yaml)

            # Final latest.yaml on disk after all features pass reflects exact post-amend HEAD SHA
            head_sha = subprocess.run(
                ["git", "rev-parse", "--short", "HEAD"],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            final_yaml = latest_path.read_text(encoding="utf-8")
            self.assertIn("schema: zenith.handoff.v2", final_yaml)
            self.assertIn("iteration: 3", final_yaml)
            self.assertIn(f'head: "{head_sha}"', final_yaml)
            self.assertIn("F001: Write answer 42", final_yaml)
            self.assertIn("F002: Write next step", final_yaml)
            self.assertIn("next_feature: null", final_yaml)
            self.assertIn("last_error: null", final_yaml)
            self.assertIn("invariants:", final_yaml)
            self.assertLessEqual(len(final_yaml.encode("utf-8")), 3072)

    def test_capture_git_preserves_leading_space_and_yaml_block_indent(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            (repo / "README.md").write_text("# Test Repo\nline 2\n", encoding="utf-8")

            gt = zenith_loop.capture_git_ground_truth(repo)
            self.assertTrue(gt["status_short"].startswith(" M README.md"))
            self.assertTrue(gt["diff_stat"].startswith(" README.md"))

            rendered = zenith_loop.render_handoff_v2_yaml(
                timestamp="2026-12-26T06:30:00Z",
                iteration=1,
                git_info={
                    "branch": "main",
                    "head": "abc1234",
                    "status_short": " M README.md\n?? new.txt",
                    "diff_stat": " README.md | 1 +\n 1 file changed, 1 insertion(+)",
                },
                completed_features=[],
                next_feature=None,
                last_error="  Traceback (most recent call last):\n    raise ValueError('boom')",
                invariants=["keep green"],
            )
            self.assertIn("  status_short: |-2\n     M README.md\n    ?? new.txt", rendered)
            self.assertIn("  diff_stat: |-2\n     README.md | 1 +", rendered)
            self.assertIn("last_error: |-2\n    Traceback (most recent call last):", rendered)

    def test_size_cap_and_secret_redaction_for_prompt_and_yaml(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            handoff_dir = repo / ".zenith" / "handoffs"
            handoff_dir.mkdir(parents=True, exist_ok=True)

            secret_blob = (
                "schema: zenith.handoff.v2\n"
                "OPENAI_API_KEY=sk-proj-supersecretkey1234567890abcdef\n"
                "GITHUB_TOKEN: ghp_abcdefghijklmnopqrstuvwxyz1234567890\n"
                "AWS_KEY: AKIAIOSFODNN7EXAMPLE\n"
                "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig\n"
                "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAsecret\n-----END RSA PRIVATE KEY-----\n"
                + ("x" * 5000)
            )
            (handoff_dir / "latest.yaml").write_text(secret_blob, encoding="utf-8")

            loaded = zenith_loop.load_handoff_context(repo)
            assert loaded is not None
            self.assertLessEqual(len(loaded), zenith_loop.HANDOFF_PROMPT_MAX_CHARS)
            self.assertNotIn("sk-proj-supersecretkey1234567890abcdef", loaded)
            self.assertNotIn("ghp_abcdefghijklmnopqrstuvwxyz1234567890", loaded)
            self.assertNotIn("AKIAIOSFODNN7EXAMPLE", loaded)
            self.assertNotIn("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", loaded)
            self.assertNotIn("MIIEowIBAAKCAQEAsecret", loaded)
            self.assertIn("[REDACTED]", loaded)

            # Also verify render_handoff_v2_yaml enforces <= 3 KB and scrubs secrets
            huge_error = (
                "Failed with OPENAI_API_KEY=sk-live-secret1234567890abcdef and "
                "token=ghp_1234567890abcdefghijklmnop\n" + ("ERR_LINE " * 1000)
            )
            many_completed = [f"F{i:03d}: Completed feature number {i} with details" for i in range(1, 60)]
            rendered = zenith_loop.render_handoff_v2_yaml(
                timestamp="2026-12-26T06:30:00Z",
                iteration=42,
                git_info={
                    "branch": "feat/handoff",
                    "head": "deadbeef",
                    "status_short": "\n".join(f" M src/file_{i}.py" for i in range(60)),
                    "diff_stat": "\n".join(f" src/file_{i}.py | 12 +++---" for i in range(60)),
                },
                completed_features=many_completed,
                next_feature={
                    "id": "F060",
                    "title": "Finish integration",
                    "verify_cmd": "python3 -m unittest",
                    "attempts": 1,
                },
                last_error=huge_error,
                invariants=[f"Invariant {i}: keep tests green" for i in range(15)],
            )
            self.assertLessEqual(len(rendered.encode("utf-8")), 3072)
            self.assertTrue(rendered.startswith("schema: zenith.handoff.v2\n"))
            self.assertNotIn("sk-live-secret1234567890abcdef", rendered)
            self.assertNotIn("ghp_1234567890abcdefghijklmnop", rendered)
            self.assertIn("[REDACTED]", rendered)

            # Hard-slice guard when custom max_bytes is smaller than even the smallest budget
            tiny = zenith_loop.render_handoff_v2_yaml(
                timestamp="2026-12-26T06:30:00Z",
                iteration=1,
                git_info={"branch": "main", "head": "abc", "status_short": "", "diff_stat": ""},
                completed_features=many_completed,
                next_feature=None,
                last_error="err",
                invariants=["inv"],
                max_bytes=100,
            )
            self.assertLessEqual(len(tiny.encode("utf-8")), 100)

    def test_backward_compatibility_without_handoff_non_git_and_missing_flag(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "plain_dir"
            repo.mkdir()

            feature = {
                "id": "F001",
                "title": "Simple task",
                "description": "",
                "verify_cmd": _py_file_exists_cmd("done.txt"),
                "passes": False,
                "attempts": 0,
                "last_error": None,
                "commit": None,
            }
            prompt_no_handoff = zenith_loop.build_worker_prompt("Goal", feature, 1, 3)
            self.assertNotIn("Handoff Context", prompt_no_handoff)

            # Missing --handoff path gracefully falls back to None
            self.assertIsNone(zenith_loop.load_handoff_context(repo, handoff_path=Path("does-not-exist.yaml")))

            # Non-git workspace still writes valid latest.yaml and optional <session_id>.yaml
            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps([{"id": "F001", "title": "Non-git task", "verify_cmd": _py_file_exists_cmd("done.txt")}]),
                encoding="utf-8",
            )
            zenith_loop.init_workspace(repo, goal="Non-git compatibility", tasks_path=tasks_file)

            def fake_worker(
                cmd: list[str], cwd: Path, env: dict[str, str], timeout: int
            ) -> subprocess.CompletedProcess[str]:
                self.assertNotIn("Handoff Context", cmd[-1])
                (cwd / "done.txt").write_text("ok\n", encoding="utf-8")
                return subprocess.CompletedProcess(cmd, 0, '{"text":"done"}\n', "")

            res = zenith_loop.run_loop(repo_dir=repo, max_retries=2, worker_runner=fake_worker)
            self.assertTrue(res["ok"])
            self.assertTrue((repo / ".zenith-loop" / "feature_list.json").is_file())
            self.assertTrue((repo / ".zenith-loop" / "progress.md").is_file())

            latest = repo / ".zenith" / "handoffs" / "latest.yaml"
            self.assertTrue(latest.is_file())
            content = latest.read_text(encoding="utf-8")
            self.assertIn("schema: zenith.handoff.v2", content)
            self.assertIn('branch: ""', content)
            self.assertIn('head: ""', content)

            # Explicit session_id helper writes both latest.yaml and <session_id>.yaml
            zenith_loop.write_loop_handoff(
                repo,
                goal="Non-git compatibility",
                iteration=1,
                features=res["features"],
                next_feature=None,
                last_error=None,
                session_id="loop-sess-01",
            )
            self.assertTrue((repo / ".zenith" / "handoffs" / "loop-sess-01.yaml").is_file())

    def test_gitignored_zenith_dir_keeps_checkpoint_commit_clean(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            (repo / ".gitignore").write_text(".zenith/\n", encoding="utf-8")
            subprocess.run(["git", "add", ".gitignore"], cwd=str(repo), check=True)
            subprocess.run(["git", "commit", "-m", "Ignore .zenith"], cwd=str(repo), check=True, capture_output=True)

            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps([{"id": "F001", "title": "Create app.txt", "verify_cmd": _py_file_exists_cmd("app.txt")}]),
                encoding="utf-8",
            )
            zenith_loop.init_workspace(repo, goal="Gitignore test", tasks_path=tasks_file)

            def fake_worker(
                cmd: list[str], cwd: Path, env: dict[str, str], timeout: int
            ) -> subprocess.CompletedProcess[str]:
                (cwd / "app.txt").write_text("hi\n", encoding="utf-8")
                return subprocess.CompletedProcess(cmd, 0, '{"text":"ok"}\n', "")

            res = zenith_loop.run_loop(repo_dir=repo, max_retries=2, worker_runner=fake_worker)
            self.assertTrue(res["ok"])
            self.assertTrue((repo / ".zenith" / "handoffs" / "latest.yaml").is_file())
            status = subprocess.run(
                ["git", "status", "--porcelain"],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            self.assertEqual(status, "")


if __name__ == "__main__":
    unittest.main()
