"""Unit tests for zenith-swarm (scripts/zenith_swarm.py)."""

from __future__ import annotations

import concurrent.futures
import contextlib
import importlib.util
import io
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"


def _load_module(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS_DIR / filename)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


zenith_swarm = _load_module("zenith_swarm", "zenith_swarm.py")


def _init_git_repo(repo_dir: Path) -> None:
    subprocess.run(["git", "init", "-b", "main"], cwd=str(repo_dir), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@zenith.local"], cwd=str(repo_dir), check=True)
    subprocess.run(["git", "config", "user.name", "Zenith Test"], cwd=str(repo_dir), check=True)
    (repo_dir / "README.md").write_text("# Swarm Repo\n", encoding="utf-8")
    subprocess.run(["git", "add", "README.md"], cwd=str(repo_dir), check=True)
    subprocess.run(["git", "commit", "-m", "Initial commit"], cwd=str(repo_dir), check=True, capture_output=True)


def _completed(stdout: str = "", stderr: str = "", returncode: int = 0) -> subprocess.CompletedProcess[str]:
    return subprocess.CompletedProcess(args=["opencode"], returncode=returncode, stdout=stdout, stderr=stderr)


class TestSwarmBoard(unittest.TestCase):
    def test_board_init_post_read_status_and_wal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "board.db"
            board = zenith_swarm.SwarmBoard(db_path)

            with contextlib.closing(sqlite3.connect(str(db_path))) as conn:
                mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
                self.assertEqual(str(mode).lower(), "wal")

            swarm = board.create_swarm(goal="Ship v1", mode="code", repo_dir=Path(tmp))
            sid = swarm["swarm_id"]
            wid = board.register_worker(sid, name="alpha", role="coder", model="opencode-go/kimi-k3.1-pro")
            board.update_worker(wid, status="done", exit_code=0, summary="implemented feature")

            seq1 = board.post_message(sid, sender="coordinator", body="@alpha build parser", kind="brief")
            seq2 = board.post_message(sid, sender="alpha", body="@coordinator [done] parser ready", kind="result")

            self.assertEqual(seq1, 1)
            self.assertEqual(seq2, 2)

            all_msgs = board.read_board(since=0, swarm_id=sid)
            self.assertEqual(len(all_msgs), 2)
            self.assertEqual(all_msgs[0]["mentions"], ["alpha"])
            self.assertEqual(all_msgs[1]["mentions"], ["coordinator"])

            since_msgs = board.read_board(since=seq1, swarm_id=sid)
            self.assertEqual(len(since_msgs), 1)
            self.assertEqual(since_msgs[0]["seq"], seq2)

            st = board.status(swarm_id=sid)
            self.assertEqual(st["swarm"]["goal"], "Ship v1")
            self.assertEqual(st["message_count"], 2)
            self.assertEqual(st["latest_seq"], 2)
            self.assertEqual(len(st["workers"]), 1)
            self.assertEqual(st["workers"][0]["status"], "done")

    def test_progressive_board_reads_seqs_since_limit_and_summary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "prog.db"
            board = zenith_swarm.SwarmBoard(db_path)
            sid = board.create_swarm(goal="Progressive reads", mode="code")["swarm_id"]

            s1 = board.post_message(sid, "coordinator", "@a brief alpha " + ("x" * 120), kind="brief")
            s2 = board.post_message(sid, "coordinator", "@b brief beta", kind="brief")
            s3 = board.post_message(sid, "a", "@coordinator [done] alpha finished", kind="result")
            s4 = board.post_message(sid, "b", "@coordinator [done] beta finished", kind="result")

            # Exact --seqs pull ignores since/limit and fetches only requested messages
            exact = board.read_board(seqs=[s4, s1], swarm_id=sid)
            self.assertEqual([m["seq"] for m in exact], [s1, s4])

            # --since + --limit
            paged = board.read_board(since=s1, limit=2, swarm_id=sid)
            self.assertEqual([m["seq"] for m in paged], [s2, s3])

            # CLI --seqs and --summary
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = zenith_swarm.main(
                    ["board", "--db", str(db_path), "--seqs", f"{s1},{s3}", "--summary", "--json"]
                )
            self.assertEqual(rc, 0)
            payload = json.loads(buf.getvalue())
            self.assertEqual([m["seq"] for m in payload["messages"]], [s1, s3])
            self.assertTrue(payload["messages"][0]["excerpt"].endswith("..."))
            self.assertLessEqual(len(payload["messages"][0]["excerpt"]), 100)

    def test_concurrent_writers_and_progressive_read_edge_cases(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            db_path = Path(tmp) / "concurrent.db"
            board = zenith_swarm.SwarmBoard(db_path)
            sid = board.create_swarm(goal="Concurrency stress", mode="code")["swarm_id"]

            for idx in range(8):
                board.register_worker(sid, name=f"w{idx}", role="coder")

            def _writer(idx: int) -> list[int]:
                wid = f"{sid}:w{idx}"
                board.update_worker(wid, status="running")
                seqs = [
                    board.post_message(sid, sender=f"w{idx}", body=f"@coordinator step {k} from w{idx}")
                    for k in range(6)
                ]
                board.update_worker(wid, status="done", exit_code=0, summary=f"w{idx} ok")
                return seqs

            with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
                batches = list(pool.map(_writer, range(8)))

            all_seqs = sorted(s for b in batches for s in b)
            self.assertEqual(all_seqs, list(range(1, 49)))

            # Edge cases: limit <= 0 returns [] (never unbounded SQLite LIMIT -1),
            # empty --seqs "" returns [], and #prefixed --seqs "#1,#48" works cleanly.
            self.assertEqual(board.read_board(swarm_id=sid, limit=0), [])
            self.assertEqual(board.read_board(swarm_id=sid, limit=-5), [])

            buf_empty = io.StringIO()
            with contextlib.redirect_stdout(buf_empty):
                rc_empty = zenith_swarm.main(["board", "--db", str(db_path), "--seqs", "", "--json"])
            self.assertEqual(rc_empty, 0)
            self.assertEqual(json.loads(buf_empty.getvalue())["messages"], [])

            buf_hash = io.StringIO()
            with contextlib.redirect_stdout(buf_hash):
                rc_hash = zenith_swarm.main(["board", "--db", str(db_path), "--seqs", "#1, #48", "--json"])
            self.assertEqual(rc_hash, 0)
            self.assertEqual([m["seq"] for m in json.loads(buf_hash.getvalue())["messages"]], [1, 48])


class TestSwarmCodeModeWorktrees(unittest.TestCase):
    def test_parallel_code_mode_worktrees_cleanup_and_env_exclusion(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)

            # Untracked secret files that must be copied into worktrees but NEVER staged/committed.
            (repo / ".env").write_text("API_KEY=super-secret-value\n", encoding="utf-8")
            (repo / ".worktreeinclude").write_text("local.secret\n", encoding="utf-8")
            (repo / "local.secret").write_text("TOKEN=do-not-commit\n", encoding="utf-8")

            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps(
                    {
                        "goal": "Implement two independent modules",
                        "tasks": [
                            {"name": "mod-a", "prompt": "Create module_a.py"},
                            {"name": "mod-b", "prompt": "Create module_b.py"},
                        ],
                    }
                ),
                encoding="utf-8",
            )

            seen_workdirs: dict[str, Path] = {}
            seen_env_present: dict[str, bool] = {}
            seen_pydont: list[str | None] = []
            seen_prompts: dict[str, str] = {}

            def fake_worker(
                model: str | None,
                prompt: str,
                work_dir: Path,
                env: dict[str, str],
                timeout: int,
                sandbox: bool,
                extra_rw_paths: list[Path] | None,
            ) -> subprocess.CompletedProcess[str]:
                worker_name = env["ZENITH_WORKER_NAME"]
                seen_workdirs[worker_name] = work_dir
                seen_prompts[worker_name] = prompt
                seen_env_present[worker_name] = (
                    (work_dir / ".env").exists() and (work_dir / "local.secret").exists()
                )
                seen_pydont.append(env.get("PYTHONDONTWRITEBYTECODE"))
                target_file = work_dir / f"{worker_name.replace('-', '_')}.py"
                target_file.write_text(f"# generated by {worker_name} ({model})\nVALUE = 42\n", encoding="utf-8")
                jsonl = json.dumps({"part": {"text": f"Created {target_file.name}"}})
                return _completed(stdout=jsonl, returncode=0)

            def fake_synth(
                model: str | None,
                prompt: str,
                work_dir: Path,
                timeout: int,
            ) -> subprocess.CompletedProcess[str]:
                self.assertIn("mod-a", prompt)
                self.assertIn("mod-b", prompt)
                self.assertIn("READ-ONLY", prompt)
                self.assertIn("do NOT create, edit, or write any files on disk", prompt)
                return _completed(stdout=json.dumps({"part": {"text": "# Synthesis\nBoth modules ready."}}))

            db_path = Path(tmp) / "swarm.db"
            res = zenith_swarm.run_swarm(
                repo_dir=repo,
                tasks_path=tasks_file,
                db_path=db_path,
                mode="code",
                worktrees=True,
                models=["opencode-go/kimi-k3.1-pro", "opencode-go/deepseek-v4-pro"],
                max_workers=2,
                worker_fn=fake_worker,
                synthesizer_fn=fake_synth,
            )

            self.assertTrue(res["ok"])
            self.assertTrue(res["all_ok"])
            self.assertEqual(res["status"], "completed")
            self.assertEqual(seen_pydont, ["1", "1"])

            # Both workers ran in distinct isolated worktrees and received .env + .worktreeinclude
            self.assertEqual(set(seen_workdirs.keys()), {"mod-a", "mod-b"})
            self.assertNotEqual(seen_workdirs["mod-a"], seen_workdirs["mod-b"])
            self.assertTrue(all(seen_env_present.values()))

            # Progressive disclosure: each worker received ONLY its own scoped slice + #seq ref
            self.assertIn("Create module_a.py", seen_prompts["mod-a"])
            self.assertNotIn("Create module_b.py", seen_prompts["mod-a"])
            self.assertIn("board ref #", seen_prompts["mod-a"])
            self.assertIn("Create module_b.py", seen_prompts["mod-b"])
            self.assertNotIn("Create module_a.py", seen_prompts["mod-b"])
            self.assertIn("board ref #", seen_prompts["mod-b"])

            # Diffs must contain generated modules and NEVER contain .env or local.secret
            for w in res["workers"]:
                self.assertTrue(w["has_changes"])
                self.assertIn("VALUE = 42", w["diff"])
                self.assertNotIn("super-secret-value", w["diff"])
                self.assertNotIn("do-not-commit", w["diff"])
                self.assertNotIn(".env", w["diff"])
                self.assertNotIn("local.secret", w["diff"])

            # Worktrees and temporary branches must be cleaned up reliably in finally
            for wt_dir in seen_workdirs.values():
                self.assertFalse(wt_dir.exists())
            wt_list = subprocess.run(
                ["git", "worktree", "list", "--porcelain"],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout
            self.assertNotIn("zenith-swarm", wt_list)
            branches = subprocess.run(
                ["git", "branch", "--list", "zenith-swarm/*"],
                cwd=str(repo),
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()
            self.assertEqual(branches, "")

            # Board recorded briefs, results, and synthesis
            board = zenith_swarm.SwarmBoard(db_path)
            msgs = board.read_board(swarm_id=res["swarm_id"])
            kinds = [m["kind"] for m in msgs]
            self.assertEqual(kinds.count("brief"), 2)
            self.assertEqual(kinds.count("result"), 2)
            self.assertEqual(kinds.count("synthesis"), 1)


class TestSwarmResearchMode(unittest.TestCase):
    def test_parallel_research_mode_and_save_to_vault(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg_dir = Path(tmp) / "opencode-cfg"
            cfg_dir.mkdir()
            out_file = Path(tmp) / "reports" / "sqlite-wal.md"
            db_path = Path(tmp) / "research.db"

            seen_angles: list[str] = []

            def fake_worker(
                model: str | None,
                prompt: str,
                work_dir: Path,
                env: dict[str, str],
                timeout: int,
                sandbox: bool,
                extra_rw_paths: list[Path] | None,
            ) -> subprocess.CompletedProcess[str]:
                self.assertIn("READ-ONLY", prompt)
                seen_angles.append(env["ZENITH_WORKER_NAME"])
                return _completed(
                    stdout=json.dumps(
                        {
                            "part": {
                                "text": f"Findings from {env['ZENITH_WORKER_NAME']}: WAL enables concurrent readers [sqlite.org/wal.html]."
                            }
                        }
                    )
                )

            def fake_synth(
                model: str | None,
                prompt: str,
                work_dir: Path,
                timeout: int,
            ) -> subprocess.CompletedProcess[str]:
                self.assertIn("READ-ONLY", prompt)
                self.assertIn("do NOT create, edit, or write any files on disk", prompt)
                return _completed(
                    stdout=json.dumps(
                        {
                            "part": {
                                "text": (
                                    "# Deep Research: SQLite WAL Concurrency\n\n"
                                    "## Executive Summary\nWAL allows readers alongside a writer [sqlite.org/wal.html].\n"
                                )
                            }
                        }
                    )
                )

            res = zenith_swarm.run_research(
                topic="SQLite WAL Concurrency",
                angles=None,  # verify default 4 auto-generated angles
                model="opencode-go/kimi-k3.1-pro",
                max_workers=4,
                out_path=out_file,
                save_to_vault=True,
                db_path=db_path,
                work_dir=Path(tmp),
                worker_fn=fake_worker,
                synthesizer_fn=fake_synth,
                config_dir=cfg_dir,
            )

            self.assertTrue(res["ok"])
            self.assertEqual(len(res["angles"]), 4)
            self.assertEqual(len(seen_angles), 4)
            self.assertTrue(out_file.exists())
            self.assertIn("SQLite WAL Concurrency", out_file.read_text(encoding="utf-8"))

            vault_path = Path(res["vault_path"])
            self.assertTrue(vault_path.exists())
            self.assertEqual(vault_path.parent, cfg_dir / "memory-vault" / "observations")
            vault_text = vault_path.read_text(encoding="utf-8")
            self.assertTrue(vault_text.startswith("---\n"))
            self.assertIn("kind: observation", vault_text)
            self.assertIn("origin: deep-research", vault_text)
            self.assertIn("SQLite WAL Concurrency", vault_text)

    def test_save_to_vault_sanitizes_windows_illegal_chars_and_reserved_stems(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg_dir = Path(tmp) / "cfg"
            cfg_dir.mkdir()
            nasty_topic = 'C++20: <Templates> | "Pipes" / \\ ? * CON'
            vpath = zenith_swarm.save_research_to_vault(
                topic=nasty_topic,
                angles=["Angle 1: colon & 'quotes'", "Angle 2: [brackets]"],
                report_markdown="Findings body.",
                swarm_id="swarm-test01",
                config_dir=cfg_dir,
            )
            self.assertTrue(vpath.exists())
            for illegal in '<>:"/\\|?*':
                self.assertNotIn(illegal, vpath.name)
            text = vpath.read_text(encoding="utf-8")
            self.assertIn('"C++20: <Templates> | \\"Pipes\\" / \\\\ ? * CON"', text)

            # Reserved stem alone ("CON") must not yield a bare reserved slug
            self.assertEqual(zenith_swarm._slugify("CON"), "note-con")


class TestCrossPlatformAndCLI(unittest.TestCase):
    def test_windows_resolve_opencode_cmd(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cfg = Path(tmp)
            paths_file = cfg / "paths.json"

            # String cmd in paths.json
            paths_file.write_text(json.dumps({"cmd": r"C:\Tools\opencode.cmd"}), encoding="utf-8")
            with mock.patch.object(zenith_swarm.os, "name", "nt"):
                self.assertEqual(zenith_swarm._resolve_opencode_cmd(cfg), [r"C:\Tools\opencode.cmd"])

            # List cmd in paths.json
            paths_file.write_text(json.dumps({"cmd": ["node", r"C:\Tools\opencode.js"]}), encoding="utf-8")
            with mock.patch.object(zenith_swarm.os, "name", "nt"):
                self.assertEqual(
                    zenith_swarm._resolve_opencode_cmd(cfg),
                    ["node", r"C:\Tools\opencode.js"],
                )

            # Fallback via shutil.which when paths.json missing
            paths_file.unlink()
            with (
                mock.patch.object(zenith_swarm.os, "name", "nt"),
                mock.patch.object(zenith_swarm.shutil, "which", return_value=r"C:\bin\opencode.exe"),
            ):
                self.assertEqual(zenith_swarm._resolve_opencode_cmd(cfg), [r"C:\bin\opencode.exe"])

            # OPENCODE_CFG_DIR honored when config_dir not explicitly passed
            paths_file.write_text(json.dumps({"cmd": r"C:\Env\opencode.exe"}), encoding="utf-8")
            with (
                mock.patch.object(zenith_swarm.os, "name", "nt"),
                mock.patch.dict(os.environ, {"OPENCODE_CFG_DIR": str(cfg)}),
            ):
                self.assertEqual(zenith_swarm._resolve_opencode_cmd(), [r"C:\Env\opencode.exe"])

    def test_build_bwrap_cmd(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp) / "work"
            work.mkdir()
            extra = Path(tmp) / "board-dir"
            extra.mkdir()
            inner = ["opencode", "run", "--archived", "--format", "json", "--auto", "hello"]
            wrapped = zenith_swarm.build_bwrap_cmd(inner, work, extra_rw_paths=[extra])
            self.assertEqual(wrapped[0], "bwrap")
            self.assertIn("--ro-bind", wrapped)
            self.assertIn(str(work.resolve()), wrapped)
            self.assertIn(str(extra.resolve()), wrapped)
            sep_idx = wrapped.index("--")
            self.assertEqual(wrapped[sep_idx + 1 :], inner)

    def test_cli_dry_run_and_board_subcommands(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            _init_git_repo(repo)

            tasks_file = Path(tmp) / "tasks.json"
            tasks_file.write_text(
                json.dumps([{"name": "t1", "prompt": "Inspect README.md"}]),
                encoding="utf-8",
            )
            db_path = Path(tmp) / "cli-board.db"

            # 1. init
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = zenith_swarm.main(["init", "--dir", str(repo), "--goal", "CLI Test", "--db", str(db_path), "--json"])
            self.assertEqual(rc, 0)
            init_data = json.loads(buf.getvalue())
            self.assertTrue(init_data["ok"])

            # 2. board & status
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = zenith_swarm.main(["board", "--db", str(db_path), "--since", "0", "--json"])
            self.assertEqual(rc, 0)
            board_data = json.loads(buf.getvalue())
            self.assertEqual(len(board_data["messages"]), 1)

            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = zenith_swarm.main(["status", "--db", str(db_path), "--json"])
            self.assertEqual(rc, 0)
            status_data = json.loads(buf.getvalue())
            self.assertEqual(status_data["swarm"]["goal"], "CLI Test")

            # 3. run --dry-run
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = zenith_swarm.main(
                    [
                        "run",
                        "--dir",
                        str(repo),
                        "--tasks",
                        str(tasks_file),
                        "--mode",
                        "code",
                        "--worktrees",
                        "--models",
                        "opencode-go/kimi-k3.1-pro",
                        "--dry-run",
                        "--json",
                    ]
                )
            self.assertEqual(rc, 0)
            run_data = json.loads(buf.getvalue())
            self.assertTrue(run_data["dry_run"])
            self.assertTrue(run_data["worktrees"])
            self.assertEqual(len(run_data["tasks"]), 1)

            # 4. research --dry-run
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = zenith_swarm.main(
                    [
                        "research",
                        "--topic",
                        "Zero-copy IPC",
                        "--angles",
                        "Linux io_uring,Shared memory rings",
                        "--save-to-vault",
                        "--dry-run",
                        "--json",
                    ]
                )
            self.assertEqual(rc, 0)
            res_data = json.loads(buf.getvalue())
            self.assertTrue(res_data["dry_run"])
            self.assertEqual(res_data["angles"], ["Linux io_uring", "Shared memory rings"])
            self.assertTrue(res_data["save_to_vault"])


if __name__ == "__main__":
    unittest.main()
