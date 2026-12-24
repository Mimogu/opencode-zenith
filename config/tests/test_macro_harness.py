"""Unit tests for Layer 3 Macro-Harness (zenith_loop.py & zenith_race.py)."""

from __future__ import annotations

import importlib.util
import json
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"


def _load_module(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS_DIR / filename)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


zenith_loop = _load_module("zenith_loop", "zenith_loop.py")
zenith_race = _load_module("zenith_race", "zenith_race.py")


def _init_git_repo(repo_dir: Path) -> None:
    subprocess.run(["git", "init", "-b", "main"], cwd=str(repo_dir), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@zenith.local"], cwd=str(repo_dir), check=True)
    subprocess.run(["git", "config", "user.name", "Zenith Test"], cwd=str(repo_dir), check=True)
    (repo_dir / "README.md").write_text("# Test Repo\n", encoding="utf-8")
    subprocess.run(["git", "add", "README.md"], cwd=str(repo_dir), check=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=str(repo_dir), check=True, capture_output=True)


class TestZenithLoop(unittest.TestCase):
    def test_init_scaffolds_files_and_loads_tasks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps(
                    [
                        {
                            "id": "F001",
                            "title": "Create hello.txt",
                            "verify_cmd": "test -f hello.txt",
                        },
                        {
                            "title": "Create world.txt",
                            "verify_cmd": "test -f world.txt",
                        },
                    ]
                ),
                encoding="utf-8",
            )

            state_dir = zenith_loop.init_workspace(repo, goal="Build greeting files", tasks_path=tasks_file)
            self.assertEqual(state_dir, (repo / ".zenith-loop").resolve())

            fl_path = state_dir / "feature_list.json"
            init_sh = state_dir / "init.sh"
            progress = state_dir / "progress.md"

            self.assertTrue(fl_path.exists())
            self.assertTrue(init_sh.exists())
            self.assertTrue(progress.exists())
            self.assertTrue(bool(init_sh.stat().st_mode & stat.S_IXUSR))

            data = json.loads(fl_path.read_text(encoding="utf-8"))
            self.assertEqual(data["goal"], "Build greeting files")
            self.assertEqual(len(data["features"]), 2)
            self.assertEqual(data["features"][0]["id"], "F001")
            self.assertEqual(data["features"][1]["id"], "F002")
            self.assertFalse(data["features"][0]["passes"])
            self.assertEqual(data["features"][0]["attempts"], 0)

    def test_build_bwrap_cmd(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            extra_rw = Path(tmp) / "cache"
            extra_rw.mkdir()

            inner = ["opencode", "run", "--archived", "--format", "json", "do work"]
            wrapped = zenith_loop.build_bwrap_cmd(inner, repo, extra_rw_paths=[extra_rw])

            self.assertEqual(wrapped[0], "bwrap")
            self.assertIn("--ro-bind", wrapped)
            self.assertIn("--tmpfs", wrapped)
            self.assertIn("/tmp", wrapped)
            self.assertIn(str(repo.resolve()), wrapped)
            self.assertIn(str(extra_rw.resolve()), wrapped)
            sep_idx = wrapped.index("--")
            self.assertEqual(wrapped[sep_idx + 1 :], inner)

    def test_run_loop_fail_then_retry_pass_and_checkpoint_commit(self) -> None:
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
                            "title": "Write magic number 42",
                            "verify_cmd": "grep -qx '42' answer.txt",
                        }
                    ]
                ),
                encoding="utf-8",
            )
            zenith_loop.init_workspace(repo, goal="Compute answer", tasks_path=tasks_file)

            seen_cmds: list[list[str]] = []

            def mock_worker(cmd, cwd, env, timeout):
                seen_cmds.append(cmd)
                attempt = int(env["ZENITH_LOOP_ATTEMPT"])
                if attempt == 1:
                    # Worker claims success, but writes wrong value — verify_cmd must reject it!
                    (cwd / "answer.txt").write_text("99\n", encoding="utf-8")
                    return subprocess.CompletedProcess(
                        cmd, 0, stdout='{"text": "All done!"}', stderr=""
                    )
                # Attempt 2 reads failure context and fixes it
                (cwd / "answer.txt").write_text("42\n", encoding="utf-8")
                return subprocess.CompletedProcess(
                    cmd, 0, stdout='{"text": "Fixed to 42"}', stderr=""
                )

            result = zenith_loop.run_loop(
                repo_dir=repo,
                model="test-provider/test-model",
                max_retries=3,
                sandbox=True,
                worker_runner=mock_worker,
                bwrap_available=True,
            )

            self.assertTrue(result["ok"])
            self.assertEqual(result["completed"], ["F001"])
            self.assertEqual(result["blocked"], [])
            self.assertEqual(len(seen_cmds), 2)
            # Verify sandbox wrapped the opencode command
            self.assertEqual(seen_cmds[0][0], "bwrap")
            self.assertIn("--archived", seen_cmds[0])
            self.assertIn("--model", seen_cmds[0])

            fl = json.loads((repo / ".zenith-loop" / "feature_list.json").read_text(encoding="utf-8"))
            feat = fl["features"][0]
            self.assertTrue(feat["passes"])
            self.assertEqual(feat["attempts"], 2)
            self.assertIsNotNone(feat["commit"])

            progress = (repo / ".zenith-loop" / "progress.md").read_text(encoding="utf-8")
            self.assertIn("FAIL (attempt 1/3)", progress)
            self.assertIn("PASS (attempt 2/3)", progress)

            log_out = subprocess.run(
                ["git", "log", "-1", "--pretty=%s"],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            self.assertEqual(log_out, "zenith-loop(F001): Write magic number 42")

    def test_run_loop_exhausts_retries_and_blocks_feature(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps([{"id": "F001", "title": "Impossible", "verify_cmd": "exit 1"}]),
                encoding="utf-8",
            )
            zenith_loop.init_workspace(repo, goal="Fail test", tasks_path=tasks_file)

            def noop_worker(cmd, cwd, env, timeout):
                return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

            result = zenith_loop.run_loop(
                repo_dir=repo,
                max_retries=2,
                worker_runner=noop_worker,
            )

            self.assertFalse(result["ok"])
            self.assertEqual(result["completed"], [])
            self.assertEqual(result["blocked"], ["F001"])
            fl = json.loads((repo / ".zenith-loop" / "feature_list.json").read_text(encoding="utf-8"))
            self.assertFalse(fl["features"][0]["passes"])
            self.assertEqual(fl["features"][0]["attempts"], 2)

    def test_run_loop_dry_run_makes_no_mutations(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps([{"id": "F001", "title": "Dry run task", "verify_cmd": "true"}]),
                encoding="utf-8",
            )
            zenith_loop.init_workspace(repo, goal="Dry run", tasks_path=tasks_file)

            result = zenith_loop.run_loop(repo_dir=repo, dry_run=True, sandbox=True, bwrap_available=True)
            self.assertTrue(result["ok"])
            self.assertTrue(result["dry_run"])
            self.assertEqual(len(result["dry_run_commands"]), 1)
            self.assertEqual(result["dry_run_commands"][0]["cmd"][0], "bwrap")

            fl = json.loads((repo / ".zenith-loop" / "feature_list.json").read_text(encoding="utf-8"))
            self.assertEqual(fl["features"][0]["attempts"], 0)
            self.assertFalse(fl["features"][0]["passes"])

    def test_checkpoint_commit_leaves_clean_tree_excludes_pycache_and_logs_timeout(self) -> None:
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
                            "title": "Write clean module",
                            "verify_cmd": (
                                f"{sys.executable} -c \"import os, mod; "
                                "assert os.environ.get('PYTHONDONTWRITEBYTECODE') == '1'; "
                                "assert mod.val() == 7\""
                            ),
                        }
                    ]
                ),
                encoding="utf-8",
            )
            zenith_loop.init_workspace(repo, goal="Clean commit test", tasks_path=tasks_file)

            seen_env: dict[str, str] = {}

            def timeout_worker(cmd, cwd, env, timeout):
                seen_env.update(env)
                (cwd / "mod.py").write_text("def val():\n    return 7\n", encoding="utf-8")
                # Simulate stray bytecode created outside Python's PYTHONDONTWRITEBYTECODE
                pycache = cwd / "__pycache__"
                pycache.mkdir(exist_ok=True)
                (pycache / "mod.cpython-312.pyc").write_bytes(b"bytecode")
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=timeout)

            result = zenith_loop.run_loop(
                repo_dir=repo,
                max_retries=2,
                worker_runner=timeout_worker,
            )

            self.assertTrue(result["ok"])
            self.assertEqual(seen_env.get("PYTHONDONTWRITEBYTECODE"), "1")

            # Remove the simulated untracked __pycache__? No: verify it was NOT committed in git
            committed_files = subprocess.run(
                ["git", "show", "--pretty=", "--name-only", "HEAD"],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout.splitlines()
            self.assertFalse(any("__pycache__" in f or f.endswith(".pyc") for f in committed_files))

            # Clean tree after removing the manually-simulated untracked __pycache__ dir
            import shutil

            shutil.rmtree(repo / "__pycache__", ignore_errors=True)
            status = subprocess.run(
                ["git", "status", "--porcelain"],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            self.assertEqual(status, "")

            progress = (repo / ".zenith-loop" / "progress.md").read_text(encoding="utf-8")
            self.assertIn("Worker timed out (exit 124); verified independently", progress)

    def test_run_loop_rejects_non_dict_feature_list_and_invalid_verify_cmd(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            state_dir = repo / ".zenith-loop"
            state_dir.mkdir()
            fl_path = state_dir / "feature_list.json"

            # 1. Non-dict root JSON (list instead of object)
            fl_path.write_text("[]", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "expected JSON object"):
                zenith_loop.run_loop(repo_dir=repo, dry_run=True)
            self.assertEqual(zenith_loop.main(["run", "--dir", str(repo), "--dry-run"]), 1)

            # 2. Missing, None, or whitespace-only verify_cmd
            for bad_feature in (
                {"id": "F001", "title": "Missing verify"},
                {"id": "F001", "title": "None verify", "verify_cmd": None},
                {"id": "F001", "title": "Blank verify", "verify_cmd": "   "},
            ):
                fl_path.write_text(
                    json.dumps({"version": 1, "goal": "test", "features": [bad_feature]}),
                    encoding="utf-8",
                )
                with self.assertRaisesRegex(ValueError, "verify_cmd"):
                    zenith_loop.run_loop(repo_dir=repo, dry_run=True)
                self.assertEqual(zenith_loop.main(["run", "--dir", str(repo), "--dry-run"]), 1)


class TestZenithRace(unittest.TestCase):
    def test_resolve_default_models_distinct_families_and_critic(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg_dir = Path(tmp)
            (cfg_dir / "zenith-config.json").write_text(
                json.dumps(
                    {
                        "goModels": [
                            "opencode-go/kimi-k3.1-pro",
                            "opencode-go/kimi-k3.1-flash",
                            "opencode-go/deepseek-v4-pro",
                            "opencode-go/gpt-6-luna",
                            "opencode-go/glm-5.4",
                        ],
                        "excludedModels": ["opencode-go/kimi-k3.1-flash"],
                    }
                ),
                encoding="utf-8",
            )
            models, critic = zenith_race.resolve_default_models(config_dir=cfg_dir, count=3)
            self.assertEqual(
                models,
                [
                    "opencode-go/kimi-k3.1-pro",
                    "opencode-go/deepseek-v4-pro",
                    "opencode-go/gpt-6-luna",
                ],
            )
            self.assertEqual(critic, "opencode-go/glm-5.4")

    def test_tournament_filter_critic_apply_and_cleanup(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)

            # Create an initial app.py with a bug + gitignored .env
            (repo / ".gitignore").write_text(".env\n", encoding="utf-8")
            (repo / ".env").write_text("SECRET_TOKEN=xyz123\n", encoding="utf-8")
            (repo / "app.py").write_text("def add(a, b):\n    return a - b\n", encoding="utf-8")
            subprocess.run(["git", "add", ".gitignore", "app.py"], cwd=str(repo), check=True)
            subprocess.run(["git", "commit", "-m", "Add buggy app.py"], cwd=str(repo), check=True, capture_output=True)

            observed_offsets: dict[str, str] = {}
            observed_env_copied: dict[str, bool] = {}

            def mock_worker(model, prompt, wt_dir, env, timeout):
                observed_offsets[model] = env["ZENITH_PORT_OFFSET"]
                observed_env_copied[model] = (wt_dir / ".env").exists()
                if model == "prov/bad-model":
                    # Produces a failing patch
                    (wt_dir / "app.py").write_text("def add(a, b):\n    return a * b\n", encoding="utf-8")
                else:
                    # Produces a passing patch
                    (wt_dir / "app.py").write_text("def add(a, b):\n    return a + b\n", encoding="utf-8")
                return subprocess.CompletedProcess(["mock"], 0, stdout="{}", stderr="")

            critic_calls: list[str] = []

            def mock_critic(critic_model, critic_prompt, repo_dir, timeout):
                critic_calls.append(critic_model)
                payload = {
                    "winner": "cand-2",
                    "scores": {"cand-2": 95},
                    "reasoning": "Clean exact bugfix with no regressions.",
                    "concerns": {"cand-2": []},
                }
                return subprocess.CompletedProcess(["mock"], 0, stdout=json.dumps(payload), stderr="")

            verify_cmd = "python3 -c 'import app; assert app.add(2, 3) == 5'"

            result = zenith_race.run_race(
                repo_dir=repo,
                prompt="Fix add(a, b) in app.py",
                verify_cmd=verify_cmd,
                models=["prov/bad-model", "prov/good-model"],
                critic_model="prov/critic-model",
                critic_explicit=True,
                apply_winner=True,
                worker_fn=mock_worker,
                critic_fn=mock_critic,
            )

            self.assertTrue(result["ok"])
            self.assertEqual(result["winner"], "cand-2")
            self.assertEqual(result["winner_model"], "prov/good-model")
            self.assertTrue(result["applied"])
            self.assertEqual(critic_calls, ["prov/critic-model"])

            # Unique port offsets & .env copied into both worktrees
            self.assertNotEqual(observed_offsets["prov/bad-model"], observed_offsets["prov/good-model"])
            self.assertTrue(all(observed_env_copied.values()))

            # Main repo now has the winning fix applied cleanly!
            self.assertIn("return a + b", (repo / "app.py").read_text(encoding="utf-8"))

            # Verify worktrees and temporary branches were cleaned up
            wt_list = subprocess.run(
                ["git", "worktree", "list", "--porcelain"],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout
            self.assertEqual(wt_list.count("worktree "), 1)

            branches = subprocess.run(
                ["git", "branch", "--list", "zenith-race/*"],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            self.assertEqual(branches, "")

    def test_tournament_multi_pass_critic_tiebreak(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            (repo / "val.txt").write_text("0\n", encoding="utf-8")
            subprocess.run(["git", "add", "val.txt"], cwd=str(repo), check=True)
            subprocess.run(["git", "commit", "-m", "Add val.txt"], cwd=str(repo), check=True, capture_output=True)

            def mock_worker(model, prompt, wt_dir, env, timeout):
                if model == "prov/m1":
                    (wt_dir / "val.txt").write_text("1\n# noisy extra comment\n", encoding="utf-8")
                else:
                    (wt_dir / "val.txt").write_text("1\n", encoding="utf-8")
                return subprocess.CompletedProcess(["mock"], 0, stdout="{}", stderr="")

            def mock_critic(critic_model, critic_prompt, repo_dir, timeout):
                # Return opencode JSONL-wrapped markdown JSON block
                jsonl = json.dumps(
                    {
                        "part": {
                            "text": '```json\n{"winner": "cand-2", "scores": {"cand-1": 70, "cand-2": 96}, '
                            '"reasoning": "cand-2 is cleaner"}\n```'
                        }
                    }
                )
                return subprocess.CompletedProcess(["mock"], 0, stdout=jsonl, stderr="")

            result = zenith_race.run_race(
                repo_dir=repo,
                prompt="Set val.txt first line to 1",
                verify_cmd="head -n1 val.txt | grep -qx '1'",
                models=["prov/m1", "prov/m2"],
                critic_model="prov/critic",
                apply_winner=True,
                worker_fn=mock_worker,
                critic_fn=mock_critic,
            )

            self.assertTrue(result["ok"])
            self.assertTrue(result["critic_invoked"])
            self.assertEqual(result["winner"], "cand-2")
            self.assertEqual((repo / "val.txt").read_text(encoding="utf-8"), "1\n")

    def test_race_apply_fails_fast_on_dirty_repo_and_preserves_branch_on_late_apply_failure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            (repo / "dirty.txt").write_text("uncommitted\n", encoding="utf-8")

            worker_called = False

            def should_not_run(model, prompt, wt_dir, env, timeout):
                nonlocal worker_called
                worker_called = True
                return subprocess.CompletedProcess(["mock"], 0, stdout="{}", stderr="")

            with self.assertRaises(RuntimeError) as ctx:
                zenith_race.run_race(
                    repo_dir=repo,
                    prompt="Fix bug",
                    verify_cmd="true",
                    models=["prov/m1"],
                    apply_winner=True,
                    worker_fn=should_not_run,
                )
            self.assertIn("uncommitted local changes", str(ctx.exception))
            self.assertFalse(worker_called)

            # Now clean the repo and simulate a late dirtying during worker execution so --apply fails after race
            (repo / "dirty.txt").unlink()
            seen_bytecode_env: list[str | None] = []

            def worker_with_late_dirty(model, prompt, wt_dir, env, timeout):
                seen_bytecode_env.append(env.get("PYTHONDONTWRITEBYTECODE"))
                (wt_dir / "README.md").write_text("# Updated\n", encoding="utf-8")
                # Dirty main repo mid-race to force apply_winning_branch() to fail
                (repo / "late_dirty.txt").write_text("oops\n", encoding="utf-8")
                return subprocess.CompletedProcess(["mock"], 0, stdout="{}", stderr="")

            res = zenith_race.run_race(
                repo_dir=repo,
                prompt="Update README",
                verify_cmd="true",
                models=["prov/m1"],
                apply_winner=True,
                worker_fn=worker_with_late_dirty,
            )
            self.assertFalse(res["ok"])
            self.assertFalse(res["applied"])
            self.assertEqual(seen_bytecode_env, ["1"])
            preserved = res["preserved_branch"]
            self.assertIsNotNone(preserved)
            self.assertIn(preserved, res["apply_message"])
            branches = subprocess.run(
                ["git", "branch", "--list", preserved],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            self.assertIn(preserved, branches)

    def test_ungitignored_env_is_never_staged_committed_or_leaked_in_diff(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)

            # Intentionally NO .gitignore for .env
            (repo / ".env").write_text("TOP_SECRET_API_KEY=sk-live-do-not-leak-9999\n", encoding="utf-8")
            (repo / "app.py").write_text("def val():\n    return 1\n", encoding="utf-8")
            subprocess.run(["git", "add", "app.py"], cwd=str(repo), check=True)
            subprocess.run(["git", "commit", "-m", "Add app.py"], cwd=str(repo), check=True, capture_output=True)

            env_seen_in_wt: list[bool] = []
            critic_prompts: list[str] = []

            def mock_worker(model, prompt, wt_dir, env, timeout):
                env_seen_in_wt.append((wt_dir / ".env").exists())
                (wt_dir / "app.py").write_text("def val():\n    return 2\n", encoding="utf-8")
                return subprocess.CompletedProcess(["mock"], 0, stdout="{}", stderr="")

            def mock_critic(critic_model, critic_prompt, repo_dir, timeout):
                critic_prompts.append(critic_prompt)
                payload = {"winner": "cand-1", "scores": {"cand-1": 90, "cand-2": 80}, "reasoning": "ok"}
                return subprocess.CompletedProcess(["mock"], 0, stdout=json.dumps(payload), stderr="")

            result = zenith_race.run_race(
                repo_dir=repo,
                prompt="Return 2 from val()",
                verify_cmd="python3 -c 'import app; assert app.val() == 2'",
                models=["prov/m1", "prov/m2"],
                critic_model="prov/critic",
                apply_winner=False,
                worker_fn=mock_worker,
                critic_fn=mock_critic,
            )

            self.assertTrue(result["ok"])
            self.assertTrue(all(env_seen_in_wt))
            self.assertEqual(len(critic_prompts), 1)
            self.assertNotIn("TOP_SECRET_API_KEY", critic_prompts[0])
            self.assertNotIn("sk-live-do-not-leak-9999", critic_prompts[0])
            for cand in result["candidates"]:
                self.assertIn("app.py", cand["diff"])
                self.assertNotIn(".env", cand["diff"])
                self.assertNotIn("TOP_SECRET_API_KEY", cand["diff"])

    def test_race_deduplicates_models_preserving_order(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)
            result = zenith_race.run_race(
                repo_dir=repo,
                prompt="Fix bug",
                verify_cmd="true",
                models=["prov/a", "prov/b", "prov/a", "prov/c", "prov/b"],
                dry_run=True,
            )
            self.assertTrue(result["ok"])
            self.assertEqual(result["models"], ["prov/a", "prov/b", "prov/c"])

    def test_race_prioritizes_real_changes_over_noop_and_rejects_all_noop(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)

            def mixed_worker(model, prompt, wt_dir, env, timeout):
                if model == "prov/real":
                    (wt_dir / "README.md").write_text("# Real Fix\n", encoding="utf-8")
                return subprocess.CompletedProcess(["mock"], 0, stdout="{}", stderr="")

            # Passing candidate with changes must beat no-op passing candidate
            res_mixed = zenith_race.run_race(
                repo_dir=repo,
                prompt="Update README",
                verify_cmd="true",
                models=["prov/noop", "prov/real"],
                apply_winner=False,
                worker_fn=mixed_worker,
            )
            self.assertTrue(res_mixed["ok"])
            self.assertEqual(res_mixed["winner"], "cand-2")
            self.assertEqual(res_mixed["winner_model"], "prov/real")

            # All passing candidates making zero changes must fail by default
            def noop_worker(model, prompt, wt_dir, env, timeout):
                return subprocess.CompletedProcess(["mock"], 0, stdout="{}", stderr="")

            res_noop = zenith_race.run_race(
                repo_dir=repo,
                prompt="Update README",
                verify_cmd="true",
                models=["prov/noop1", "prov/noop2"],
                apply_winner=False,
                worker_fn=noop_worker,
            )
            self.assertFalse(res_noop["ok"])
            self.assertIsNone(res_noop["winner"])
            self.assertEqual(res_noop["critic_reasoning"], "All passing candidates made zero file changes")

            # Unless explicitly allowed via allow_noop=True
            res_allowed = zenith_race.run_race(
                repo_dir=repo,
                prompt="Verify only",
                verify_cmd="true",
                models=["prov/noop1"],
                apply_winner=False,
                allow_noop=True,
                worker_fn=noop_worker,
            )
            self.assertTrue(res_allowed["ok"])
            self.assertEqual(res_allowed["winner"], "cand-1")


if __name__ == "__main__":
    unittest.main()
