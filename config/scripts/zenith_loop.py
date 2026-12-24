#!/usr/bin/env python3
"""zenith-loop: Fresh-Context-Per-Task Outer Loop ("Ralph-over-OpenCode").

Implements an out-of-process orchestrator driving OpenCode v2.6.7 via
`opencode run --archived --format json` with optional Bubblewrap (`bwrap`)
OS sandboxing and deterministic verification gating.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

STATE_DIR_NAME = ".zenith-loop"
FEATURE_LIST_NAME = "feature_list.json"
INIT_SCRIPT_NAME = "init.sh"
PROGRESS_LOG_NAME = "progress.md"

DEFAULT_INIT_SH = """#!/usr/bin/env bash
set -euo pipefail

echo "[zenith-loop] Environment check in: $(pwd)"
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "[zenith-loop] Git HEAD: $(git rev-parse --short HEAD 2>/dev/null || echo 'unborn')"
fi
"""

WorkerRunner = Callable[[list[str], Path, dict[str, str], int], subprocess.CompletedProcess[str]]


def utc_now_iso() -> str:
    return dt.datetime.now(dt.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def normalize_features(raw_tasks: Any) -> list[dict[str, Any]]:
    if isinstance(raw_tasks, dict) and "features" in raw_tasks:
        items = raw_tasks["features"]
    elif isinstance(raw_tasks, list):
        items = raw_tasks
    else:
        raise ValueError("Tasks JSON must be a list of feature objects or an object with a 'features' list.")

    features: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for idx, item in enumerate(items, start=1):
        if not isinstance(item, dict):
            raise TypeError(f"Feature at index {idx - 1} must be a JSON object.")
        fid = str(item.get("id") or f"F{idx:03d}").strip()
        if fid in seen_ids:
            raise ValueError(f"Duplicate feature id: {fid}")
        seen_ids.add(fid)

        title = str(item.get("title") or "").strip()
        if not title:
            raise ValueError(f"Feature {fid} is missing a non-empty 'title'.")

        raw_verify = item.get("verify_cmd")
        if not isinstance(raw_verify, str) or not raw_verify.strip():
            raise ValueError(f"Feature {fid} is missing a non-empty string 'verify_cmd'.")
        verify_cmd = raw_verify.strip()

        features.append(
            {
                "id": fid,
                "title": title,
                "description": str(item.get("description") or "").strip(),
                "verify_cmd": verify_cmd,
                "passes": bool(item.get("passes", False)),
                "attempts": int(item.get("attempts", 0)),
                "last_error": item.get("last_error"),
                "commit": item.get("commit"),
            }
        )
    return features


def init_workspace(
    repo_dir: Path,
    goal: str,
    tasks_path: Path | None = None,
    verify_cmd: str | None = None,
    force: bool = False,
) -> Path:
    repo_dir = repo_dir.resolve()
    if not repo_dir.exists():
        raise FileNotFoundError(f"Target directory does not exist: {repo_dir}")

    state_dir = repo_dir / STATE_DIR_NAME
    feature_list_path = state_dir / FEATURE_LIST_NAME
    init_sh_path = state_dir / INIT_SCRIPT_NAME
    progress_path = state_dir / PROGRESS_LOG_NAME

    if feature_list_path.exists() and not force:
        raise FileExistsError(
            f"{feature_list_path} already exists. Pass --force to re-initialize."
        )

    if tasks_path is not None:
        raw = json.loads(tasks_path.read_text(encoding="utf-8"))
        features = normalize_features(raw)
    else:
        default_verify = verify_cmd or 'echo "TODO: configure verify_cmd for F001" >&2 && exit 1'
        features = normalize_features(
            [
                {
                    "id": "F001",
                    "title": goal.strip(),
                    "description": f"Complete goal: {goal.strip()}",
                    "verify_cmd": default_verify,
                }
            ]
        )

    state_dir.mkdir(parents=True, exist_ok=True)

    payload = {
        "version": 1,
        "goal": goal.strip(),
        "created_at": utc_now_iso(),
        "features": features,
    }
    atomic_write_json(feature_list_path, payload)

    init_sh_path.write_text(DEFAULT_INIT_SH, encoding="utf-8")
    init_sh_path.chmod(init_sh_path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    progress_header = (
        f"# Zenith Loop Progress Log\n\n"
        f"- **Goal**: {goal.strip()}\n"
        f"- **Initialized**: {payload['created_at']}\n"
        f"- **Features**: {len(features)}\n\n"
        f"---\n"
    )
    progress_path.write_text(progress_header, encoding="utf-8")
    return state_dir


def build_bwrap_cmd(
    cmd: list[str],
    repo_dir: Path,
    extra_rw_paths: list[Path] | None = None,
) -> list[str]:
    """Wrap command in a Bubblewrap sandbox restricting writes to repo + /tmp + OpenCode state/cache."""
    repo_str = str(repo_dir.resolve())
    home = Path.home()

    default_rw = [
        home / ".local" / "share" / "opencode",
        home / ".local" / "state" / "opencode",
        home / ".cache" / "opencode",
        home / ".config" / "opencode" / "state",
    ]
    rw_candidates = list(default_rw) + (list(extra_rw_paths) if extra_rw_paths else [])

    bwrap_cmd: list[str] = [
        "bwrap",
        "--die-with-parent",
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
        "--bind",
        repo_str,
        repo_str,
    ]

    seen: set[str] = {repo_str}
    for path in rw_candidates:
        resolved = str(path.expanduser().resolve())
        if resolved not in seen and path.expanduser().exists():
            bwrap_cmd.extend(["--bind", resolved, resolved])
            seen.add(resolved)

    bwrap_cmd.extend(["--chdir", repo_str, "--"])
    bwrap_cmd.extend(cmd)
    return bwrap_cmd


def build_worker_prompt(
    goal: str,
    feature: dict[str, Any],
    attempt: int,
    max_retries: int,
) -> str:
    lines = [
        "You are an autonomous coding worker in a fresh-context outer loop (zenith-loop).",
        f"Overall Goal: {goal}",
        "",
        f"Current Feature: [{feature['id']}] {feature['title']}",
    ]
    if feature.get("description"):
        lines.append(f"Details: {feature['description']}")
    lines.extend(
        [
            f"Attempt: {attempt}/{max_retries}",
            f"Deterministic Verification Command: `{feature['verify_cmd']}`",
            "",
            "Context Files:",
            f"- Read `{STATE_DIR_NAME}/{FEATURE_LIST_NAME}` for the full task list.",
            f"- Read `{STATE_DIR_NAME}/{PROGRESS_LOG_NAME}` for prior handoff notes and failure traces.",
            "",
            "Rules:",
            "1. Focus strictly on implementing and verifying this single feature.",
            "2. Run the verification command yourself to confirm your changes work before finishing.",
            f"3. Do NOT set `passes: true` in `{STATE_DIR_NAME}/{FEATURE_LIST_NAME}` — the outer harness verifies independently.",
            "4. Keep changes minimal, clean, and well-tested.",
        ]
    )
    if feature.get("last_error"):
        lines.extend(
            [
                "",
                "Previous Attempt Failure Trace:",
                "```",
                str(feature["last_error"])[:2000],
                "```",
            ]
        )
    return "\n".join(lines)


def _resolve_opencode_cmd(config_dir: Path | None = None) -> list[str]:
    """Resolve the OpenCode CLI command across POSIX and Windows."""
    if os.name != "nt":
        return ["opencode"]
    cfg_dir = config_dir or Path(os.environ.get("OPENCODE_CFG_DIR", "~/.config/opencode")).expanduser()
    paths_file = cfg_dir / "paths.json"
    if paths_file.exists():
        try:
            data = json.loads(paths_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                cmd_val = data.get("cmd")
                if isinstance(cmd_val, str) and cmd_val.strip():
                    return [cmd_val.strip()]
                if isinstance(cmd_val, list) and cmd_val:
                    return [str(x) for x in cmd_val]
        except (OSError, json.JSONDecodeError):
            pass
    return [shutil.which("opencode") or "opencode"]


def _find_bash() -> str | None:
    """Locate a usable bash executable (preferring Git Bash on Windows)."""
    if os.name == "nt":
        candidates: list[Path] = []
        git_exe = shutil.which("git")
        if git_exe:
            git_root = Path(git_exe).resolve().parent.parent
            candidates.extend([git_root / "bin" / "bash.exe", git_root / "usr" / "bin" / "bash.exe"])
        for env_var in ("ProgramFiles", "ProgramFiles(x86)"):
            base = os.environ.get(env_var)
            if base:
                candidates.extend([
                    Path(base) / "Git" / "bin" / "bash.exe",
                    Path(base) / "Git" / "usr" / "bin" / "bash.exe",
                ])
        local_app = os.environ.get("LOCALAPPDATA")
        if local_app:
            candidates.extend([
                Path(local_app) / "Programs" / "Git" / "bin" / "bash.exe",
                Path(local_app) / "Programs" / "Git" / "usr" / "bin" / "bash.exe",
            ])
        for cand in candidates:
            if cand.is_file():
                return str(cand)
        return shutil.which("bash")
    return shutil.which("bash") or "bash"


def build_opencode_cmd(prompt: str, model: str | None = None) -> list[str]:
    cmd = [*_resolve_opencode_cmd(), "run", "--archived", "--format", "json", "--auto"]
    if model:
        cmd.extend(["--model", model])
    cmd.append(prompt)
    return cmd


def parse_opencode_json_summary(stdout: str) -> str:
    """Extract a concise summary from opencode --format json (JSONL) output if available."""
    last_text = ""
    for raw_line in stdout.splitlines():
        line = raw_line.strip()
        if not line or not line.startswith("{"):
            continue
        try:
            evt = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(evt, dict):
            part = evt.get("part")
            if isinstance(part, dict) and isinstance(part.get("text"), str):
                last_text = part["text"]
            elif isinstance(evt.get("text"), str):
                last_text = evt["text"]
            elif isinstance(evt.get("message"), str):
                last_text = evt["message"]
    return last_text.strip()[:500]


def is_git_repo(repo_dir: Path) -> bool:
    proc = subprocess.run(
        ["git", "rev-parse", "--is-inside-work-tree"],
        cwd=str(repo_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    return proc.returncode == 0 and proc.stdout.strip() == "true"


def git_checkpoint_commit(repo_dir: Path, feature: dict[str, Any]) -> str | None:
    if not is_git_repo(repo_dir):
        return None
    status = subprocess.run(
        ["git", "status", "--porcelain"],
        cwd=str(repo_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if status.returncode != 0 or not status.stdout.strip():
        return None

    add_proc = subprocess.run(
        [
            "git",
            "add",
            "-A",
            "--",
            ".",
            ":(exclude)__pycache__",
            ":(exclude)**/__pycache__",
            ":(exclude)*.pyc",
            ":(exclude)**/*.pyc",
        ],
        cwd=str(repo_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if add_proc.returncode != 0:
        return None

    staged = subprocess.run(
        ["git", "diff", "--cached", "--quiet"],
        cwd=str(repo_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if staged.returncode == 0:
        return None

    msg = f"zenith-loop({feature['id']}): {feature['title']}"
    commit_proc = subprocess.run(
        ["git", "commit", "-m", msg],
        cwd=str(repo_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if commit_proc.returncode != 0:
        return None

    sha_proc = subprocess.run(
        ["git", "rev-parse", "--short", "HEAD"],
        cwd=str(repo_dir),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    return sha_proc.stdout.strip() if sha_proc.returncode == 0 else None


def append_progress(progress_path: Path, entry: str) -> None:
    with progress_path.open("a", encoding="utf-8") as f:
        f.write(entry)
        if not entry.endswith("\n"):
            f.write("\n")


def default_worker_runner(
    cmd: list[str], cwd: Path, env: dict[str, str], timeout: int
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        cwd=str(cwd),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def run_verify_cmd(verify_cmd: str, repo_dir: Path, timeout: int) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return subprocess.run(
        verify_cmd,
        shell=True,
        cwd=str(repo_dir),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def format_summary_table(features: list[dict[str, Any]]) -> str:
    headers = ("ID", "STATUS", "ATTEMPTS", "COMMIT", "TITLE")
    rows = []
    for f in features:
        status = "PASS" if f["passes"] else ("BLOCKED" if f["attempts"] > 0 else "PENDING")
        rows.append(
            (
                str(f["id"]),
                status,
                str(f["attempts"]),
                str(f.get("commit") or "-"),
                str(f["title"])[:60],
            )
        )
    widths = [max(len(h), *(len(r[i]) for r in rows)) if rows else len(h) for i, h in enumerate(headers)]
    fmt = "  ".join(f"{{:<{w}}}" for w in widths)
    lines = [fmt.format(*headers), "  ".join("-" * w for w in widths)]
    lines.extend(fmt.format(*r) for r in rows)
    return "\n".join(lines)


def run_loop(
    repo_dir: Path,
    model: str | None = None,
    max_tasks: int | None = None,
    max_retries: int = 3,
    sandbox: bool = False,
    dry_run: bool = False,
    worker_timeout: int = 600,
    verify_timeout: int = 180,
    worker_runner: WorkerRunner = default_worker_runner,
    bwrap_available: bool | None = None,
) -> dict[str, Any]:
    repo_dir = repo_dir.resolve()
    state_dir = repo_dir / STATE_DIR_NAME
    feature_list_path = state_dir / FEATURE_LIST_NAME
    init_sh_path = state_dir / INIT_SCRIPT_NAME
    progress_path = state_dir / PROGRESS_LOG_NAME

    if not feature_list_path.exists():
        raise FileNotFoundError(
            f"{feature_list_path} not found. Run `zenith-loop init --dir {repo_dir} --goal ...` first."
        )

    data = json.loads(feature_list_path.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("Invalid feature_list.json: expected JSON object")  # noqa: TRY004
    goal = str(data.get("goal") or "")
    raw_features = data.get("features", [])
    if not isinstance(raw_features, list):
        raise ValueError("Invalid feature_list.json: 'features' must be a JSON list")  # noqa: TRY004
    features: list[dict[str, Any]] = raw_features
    for idx, feat in enumerate(features):
        if not isinstance(feat, dict):
            raise ValueError(f"Invalid feature_list.json: feature at index {idx} must be a JSON object")  # noqa: TRY004
        vc = feat.get("verify_cmd")
        if not isinstance(vc, str) or not vc.strip():
            fid = feat.get("id", f"index {idx}")
            raise ValueError(f"Invalid feature_list.json: feature {fid} is missing a non-empty string 'verify_cmd'")

    # Step 1: Run deterministic init.sh health check
    init_result: dict[str, Any] = {"ran": False, "exit_code": 0}
    if init_sh_path.exists():
        if dry_run:
            init_result = {"ran": False, "dry_run_cmd": str(init_sh_path), "exit_code": 0}
        else:
            bash_exe = _find_bash()
            if bash_exe is None:
                print(
                    "[zenith-loop] Warning: bash not found; skipping init.sh health check.",
                    file=sys.stderr,
                )
                init_result = {"ran": False, "skipped": "bash not found", "exit_code": 0}
            else:
                proc = subprocess.run(
                    [bash_exe, str(init_sh_path)],
                    cwd=str(repo_dir),
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=verify_timeout,
                    check=False,
                )
                init_result = {
                    "ran": True,
                    "exit_code": proc.returncode,
                    "stdout": proc.stdout[-1000:],
                    "stderr": proc.stderr[-1000:],
                }
                if proc.returncode != 0:
                    return {
                        "ok": False,
                        "error": f"init.sh failed with exit code {proc.returncode}",
                        "init": init_result,
                        "completed": [],
                        "blocked": [],
                        "pending": [f["id"] for f in features if not f["passes"]],
                        "features": features,
                    }

    has_bwrap = (shutil.which("bwrap") is not None) if bwrap_available is None else bwrap_available
    if sandbox and not has_bwrap:
        print(
            "[zenith-loop] Warning: --sandbox requested but `bwrap` not found in PATH; running unsandboxed.",
            file=sys.stderr,
        )

    pending_features = [f for f in features if not f.get("passes")]
    if max_tasks is not None:
        pending_features = pending_features[:max_tasks]

    dry_run_commands: list[dict[str, Any]] = []
    processed_ids: list[str] = []

    for feature in pending_features:
        processed_ids.append(feature["id"])
        if dry_run:
            next_attempt = int(feature.get("attempts", 0)) + 1
            prompt = build_worker_prompt(goal, feature, next_attempt, max_retries)
            cmd = build_opencode_cmd(prompt, model=model)
            if sandbox and has_bwrap:
                cmd = build_bwrap_cmd(cmd, repo_dir)
            dry_run_commands.append(
                {
                    "feature_id": feature["id"],
                    "cmd": cmd,
                    "cmd_shell": " ".join(shlex.quote(c) for c in cmd),
                    "verify_cmd": feature["verify_cmd"],
                }
            )
            continue

        while not feature["passes"] and int(feature.get("attempts", 0)) < max_retries:
            feature["attempts"] = int(feature.get("attempts", 0)) + 1
            attempt = feature["attempts"]
            atomic_write_json(feature_list_path, data)

            prompt = build_worker_prompt(goal, feature, attempt, max_retries)
            cmd = build_opencode_cmd(prompt, model=model)
            if sandbox and has_bwrap:
                cmd = build_bwrap_cmd(cmd, repo_dir)

            env = os.environ.copy()
            env["ZENITH_LOOP_FEATURE_ID"] = str(feature["id"])
            env["ZENITH_LOOP_ATTEMPT"] = str(attempt)
            env["PYTHONDONTWRITEBYTECODE"] = "1"

            t0 = time.monotonic()
            try:
                worker_proc = worker_runner(cmd, repo_dir, env, worker_timeout)
                worker_rc = worker_proc.returncode
                worker_summary = parse_opencode_json_summary(worker_proc.stdout)
                worker_err = worker_proc.stderr[-1000:] if worker_proc.stderr else ""
            except subprocess.TimeoutExpired:
                worker_rc = 124
                worker_summary = ""
                worker_err = f"Worker timed out after {worker_timeout}s"
            if worker_rc == 124 and not worker_summary:
                worker_summary = "Worker timed out (exit 124); verified independently"
            worker_elapsed = round(time.monotonic() - t0, 2)

            # Deterministic verification gate — NEVER trust agent self-report
            try:
                verify_proc = run_verify_cmd(feature["verify_cmd"], repo_dir, verify_timeout)
                verify_rc = verify_proc.returncode
                verify_out = (verify_proc.stdout or "")[-2000:]
                verify_err = (verify_proc.stderr or "")[-2000:]
            except subprocess.TimeoutExpired:
                verify_rc = 124
                verify_out = ""
                verify_err = f"Verification command timed out after {verify_timeout}s"

            if verify_rc == 0:
                feature["passes"] = True
                feature["last_error"] = None
                atomic_write_json(feature_list_path, data)

                log_entry = (
                    f"\n## [{utc_now_iso()}] {feature['id']} — PASS (attempt {attempt}/{max_retries})\n"
                    f"- **Title**: {feature['title']}\n"
                    f"- **Worker**: exit={worker_rc}, elapsed={worker_elapsed}s\n"
                    f"- **Verify**: `{feature['verify_cmd']}` -> exit 0\n"
                )
                if worker_summary:
                    log_entry += f"- **Summary**: {worker_summary}\n"
                append_progress(progress_path, log_entry)

                commit_sha = git_checkpoint_commit(repo_dir, feature)
                if commit_sha:
                    feature["commit"] = commit_sha
                    atomic_write_json(feature_list_path, data)
                    subprocess.run(
                        ["git", "add", "--", str(feature_list_path.relative_to(repo_dir))],
                        cwd=str(repo_dir),
                        capture_output=True,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        check=False,
                    )
                    subprocess.run(
                        ["git", "commit", "--amend", "--no-edit"],
                        cwd=str(repo_dir),
                        capture_output=True,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        check=False,
                    )
            else:
                trace_parts = [f"verify_cmd exited {verify_rc}: {feature['verify_cmd']}"]
                if verify_out.strip():
                    trace_parts.append(f"STDOUT:\n{verify_out.strip()}")
                if verify_err.strip():
                    trace_parts.append(f"STDERR:\n{verify_err.strip()}")
                if worker_rc != 0 and worker_err.strip():
                    trace_parts.append(f"WORKER_STDERR (exit {worker_rc}):\n{worker_err.strip()}")
                failure_trace = "\n".join(trace_parts)

                feature["passes"] = False
                feature["last_error"] = failure_trace
                atomic_write_json(feature_list_path, data)

                log_entry = (
                    f"\n## [{utc_now_iso()}] {feature['id']} — FAIL (attempt {attempt}/{max_retries})\n"
                    f"- **Title**: {feature['title']}\n"
                    f"- **Worker**: exit={worker_rc}, elapsed={worker_elapsed}s\n"
                    f"- **Verify**: `{feature['verify_cmd']}` -> exit {verify_rc}\n"
                )
                if worker_summary:
                    log_entry += f"- **Summary**: {worker_summary}\n"
                log_entry += f"```\n{failure_trace[:3000]}\n```\n"
                append_progress(progress_path, log_entry)

    completed = [f["id"] for f in features if f.get("passes")]
    blocked = [f["id"] for f in features if not f.get("passes") and int(f.get("attempts", 0)) >= max_retries]
    pending = [f["id"] for f in features if not f.get("passes") and int(f.get("attempts", 0)) < max_retries]

    ok = True if dry_run else (len(blocked) == 0 and all(
        f.get("passes") for f in features if f["id"] in processed_ids
    ))

    return {
        "ok": ok,
        "dry_run": dry_run,
        "init": init_result,
        "completed": completed,
        "blocked": blocked,
        "pending": pending,
        "dry_run_commands": dry_run_commands,
        "features": features,
    }


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="zenith-loop",
        description="Fresh-context-per-task outer loop orchestrator for OpenCode.",
    )
    sub = parser.add_subparsers(dest="subcommand", required=True)

    p_init = sub.add_parser("init", help="Scaffold .zenith-loop/ harness files in target repo")
    p_init.add_argument("--dir", required=True, help="Target repository directory")
    p_init.add_argument("--goal", required=True, help="Overall goal for this loop")
    p_init.add_argument("--tasks", help="Optional JSON file defining features/subtasks")
    p_init.add_argument("--verify-cmd", help="Default verify command when --tasks is omitted")
    p_init.add_argument("--force", action="store_true", help="Overwrite existing .zenith-loop/")

    p_run = sub.add_parser("run", help="Run pending features in fresh OpenCode sessions")
    p_run.add_argument("--dir", required=True, help="Target repository directory")
    p_run.add_argument("--model", help="OpenCode model (provider/model)")
    p_run.add_argument("--max-tasks", type=int, help="Maximum pending features to process")
    p_run.add_argument("--max-retries", type=int, default=3, help="Max attempts per feature (default: 3)")
    p_run.add_argument("--sandbox", action="store_true", help="Wrap worker in Bubblewrap (bwrap) sandbox")
    p_run.add_argument("--dry-run", action="store_true", help="Print commands without executing")
    p_run.add_argument("--worker-timeout", type=int, default=600, help="Worker timeout in seconds")
    p_run.add_argument("--verify-timeout", type=int, default=180, help="Verify command timeout in seconds")
    p_run.add_argument("--json", action="store_true", help="Emit machine-readable JSON summary")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.subcommand == "init":
        try:
            state_dir = init_workspace(
                repo_dir=Path(args.dir),
                goal=args.goal,
                tasks_path=Path(args.tasks) if args.tasks else None,
                verify_cmd=args.verify_cmd,
                force=args.force,
            )
        except (OSError, ValueError, TypeError, json.JSONDecodeError) as exc:
            print(f"[zenith-loop] init error: {exc}", file=sys.stderr)
            return 1
        print(f"[zenith-loop] Initialized harness in {state_dir}")
        return 0

    if args.subcommand == "run":
        try:
            result = run_loop(
                repo_dir=Path(args.dir),
                model=args.model,
                max_tasks=args.max_tasks,
                max_retries=args.max_retries,
                sandbox=args.sandbox,
                dry_run=args.dry_run,
                worker_timeout=args.worker_timeout,
                verify_timeout=args.verify_timeout,
            )
        except (OSError, ValueError, RuntimeError, json.JSONDecodeError) as exc:
            print(f"[zenith-loop] run error: {exc}", file=sys.stderr)
            return 1

        if args.json:
            print(json.dumps(result, indent=2))
        else:
            if args.dry_run:
                print("[zenith-loop] Dry-run commands:")
                for item in result["dry_run_commands"]:
                    print(f"  [{item['feature_id']}] {item['cmd_shell']}")
                    print(f"           verify: {item['verify_cmd']}")
            print()
            print(format_summary_table(result["features"]))
            print(
                f"\nCompleted: {len(result['completed'])} | "
                f"Blocked: {len(result['blocked'])} | "
                f"Pending: {len(result['pending'])}"
            )
        return 0 if result["ok"] else 1

    return 2


if __name__ == "__main__":
    sys.exit(main())
