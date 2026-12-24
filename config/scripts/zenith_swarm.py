#!/usr/bin/env python3
"""zenith-swarm: Parallel Headless OpenCode Swarm Orchestrator & Deep Research Engine.

Coordinates parallel headless `opencode run --archived --format json --auto` workers
over a shared SQLite message board (WAL + busy_timeout=15000), with optional isolated
`git worktree` execution, safe `.env`/`.worktreeinclude` handling (never staged or
committed), Bubblewrap sandboxing, and a read-only `/deep-research` fan-out mode that
synthesizes a cited Markdown report and optionally persists it to the memory vault.

Zero third-party dependencies (Python stdlib only); 100% Linux + Windows safe.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
from collections.abc import Callable
from contextlib import closing
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

OPENCODE_CONFIG_DIR = (
    Path(os.environ["OPENCODE_CFG_DIR"]).expanduser()
    if os.environ.get("OPENCODE_CFG_DIR")
    else Path.home() / ".config" / "opencode"
)

DEFAULT_BOARD_DIRNAME = ".zenith-swarm"
DEFAULT_BOARD_FILENAME = "board.db"
SQLITE_BUSY_TIMEOUT_MS = 15000
DEFAULT_WORKER_TIMEOUT = 240
DEFAULT_MAX_WORKERS = 4

_MENTION_RE = re.compile(r"@([a-zA-Z0-9][a-zA-Z0-9_-]*)")

WorkerFn = Callable[[str | None, str, Path, dict[str, str], int, bool, list[Path] | None], subprocess.CompletedProcess[str]]
SynthesizerFn = Callable[[str | None, str, Path, int], subprocess.CompletedProcess[str]]


def _get_config_dir(config_dir: Path | None = None) -> Path:
    if config_dir is not None:
        return config_dir.expanduser()
    env_dir = os.environ.get("OPENCODE_CFG_DIR")
    if env_dir:
        return Path(env_dir).expanduser()
    return OPENCODE_CONFIG_DIR


def _get_vault_observations_dir(config_dir: Path | None = None) -> Path:
    env_vault = os.environ.get("OPENCODE_MEMORY_VAULT")
    if env_vault and config_dir is None:
        return Path(env_vault).expanduser() / "observations"
    return _get_config_dir(config_dir) / "memory-vault" / "observations"


def utc_now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _slugify(text: str, max_len: int = 48) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return (slug[:max_len].rstrip("-")) or "untitled"


def _yaml_scalar(val: Any) -> str:
    if val is None:
        return "null"
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return str(val)
    s = str(val)
    if (
        s == ""
        or any(c in s for c in ":#[]{}&*!|>'\"%@`\n")
        or s.lower() in ("true", "false", "null", "yes", "no")
    ):
        return json.dumps(s)
    return s


def render_frontmatter(meta: dict[str, Any]) -> str:
    lines = ["---"]
    for key, val in meta.items():
        if isinstance(val, list):
            if not val:
                lines.append(f"{key}: []")
            else:
                lines.append(f"{key}:")
                for item in val:
                    lines.append(f"  - {_yaml_scalar(item)}")
        else:
            lines.append(f"{key}: {_yaml_scalar(val)}")
    lines.append("---")
    return "\n".join(lines)


def _resolve_opencode_cmd(config_dir: Path | None = None) -> list[str]:
    """Resolve the OpenCode CLI command across POSIX and Windows."""
    if os.name != "nt":
        return ["opencode"]
    if config_dir is not None:
        cfg_dir_str = os.path.expanduser(str(config_dir))
    else:
        env_dir = os.environ.get("OPENCODE_CFG_DIR")
        cfg_dir_str = os.path.expanduser(env_dir) if env_dir else str(OPENCODE_CONFIG_DIR)
    paths_file = os.path.join(cfg_dir_str, "paths.json")
    if os.path.exists(paths_file):
        try:
            with open(paths_file, encoding="utf-8") as fh:
                data = json.load(fh)
            if isinstance(data, dict):
                cmd_val = data.get("cmd")
                if isinstance(cmd_val, str) and cmd_val.strip():
                    return [cmd_val.strip()]
                if isinstance(cmd_val, list) and cmd_val:
                    return [str(x) for x in cmd_val]
        except (OSError, json.JSONDecodeError):
            pass
    return [shutil.which("opencode") or "opencode"]


def model_family(model_id: str) -> str:
    tail = model_id.split("/")[-1].lower().split(":")[0]
    for sep in ("-", "_", "."):
        if sep in tail:
            return tail.split(sep, 1)[0]
    return tail


def resolve_default_models(
    config_dir: Path | None = None,
    count: int = 3,
) -> tuple[list[str], str]:
    """Pick default worker models and a synthesizer model from live OpenCode config."""
    cfg_dir = _get_config_dir(config_dir)
    zenith_cfg_path = cfg_dir / "zenith-config.json"
    opencode_cfg_path = cfg_dir / "opencode.json"

    excluded: set[str] = set()
    pool: list[str] = []

    if zenith_cfg_path.exists():
        try:
            zcfg = json.loads(zenith_cfg_path.read_text(encoding="utf-8"))
            excluded.update(str(m) for m in zcfg.get("excludedModels", []))
            for key in ("goModels", "paidModels"):
                for m in zcfg.get(key, []):
                    if isinstance(m, str) and m not in pool:
                        pool.append(m)
        except (OSError, json.JSONDecodeError):
            pass

    if opencode_cfg_path.exists():
        try:
            ocfg = json.loads(opencode_cfg_path.read_text(encoding="utf-8"))
            default_model = ocfg.get("model")
            if isinstance(default_model, str) and default_model not in pool:
                pool.append(default_model)
        except (OSError, json.JSONDecodeError):
            pass

    filtered = [m for m in pool if m not in excluded]
    selected: list[str] = []
    seen_families: set[str] = set()

    for m in filtered:
        fam = model_family(m)
        if fam not in seen_families:
            selected.append(m)
            seen_families.add(fam)
        if len(selected) >= count:
            break

    for m in filtered:
        if len(selected) >= count:
            break
        if m not in selected:
            selected.append(m)

    if not selected:
        selected = ["opencode-go/kimi-k3.1-pro"]

    synthesizer = selected[0]
    for m in filtered:
        if model_family(m) not in seen_families:
            synthesizer = m
            break
    return selected, synthesizer


def git_run(args: list[str], cwd: Path, check: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=check,
    )


def copy_worktree_includes(repo_dir: Path, worktree_dir: Path) -> list[str]:
    """Copy .env and any patterns listed in .worktreeinclude into the worktree."""
    copied: list[str] = []
    repo_resolved = repo_dir.resolve()

    patterns: list[str] = [".env"]
    include_file = repo_resolved / ".worktreeinclude"
    if include_file.exists():
        for raw_line in include_file.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line not in patterns:
                patterns.append(line)

    for pattern in patterns:
        matches = list(repo_resolved.glob(pattern))
        for src in matches:
            src_resolved = src.resolve()
            try:
                rel = src_resolved.relative_to(repo_resolved)
            except ValueError:
                continue
            if ".git" in rel.parts:
                continue
            dst = worktree_dir / rel
            if dst.exists():
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            if src_resolved.is_dir():
                shutil.copytree(src_resolved, dst, dirs_exist_ok=True)
            elif src_resolved.is_file():
                shutil.copy2(src_resolved, dst)
            copied.append(rel.as_posix())
    return copied


def cleanup_worktrees(
    repo_dir: Path,
    worktrees: list[tuple[Path, str]],
    base_tmp: Path,
) -> None:
    for wt_path, branch in worktrees:
        git_run(["worktree", "remove", "--force", str(wt_path)], cwd=repo_dir)
        git_run(["branch", "-D", branch], cwd=repo_dir)
    git_run(["worktree", "prune"], cwd=repo_dir)
    shutil.rmtree(base_tmp, ignore_errors=True)


def build_bwrap_cmd(
    cmd: list[str],
    work_dir: Path,
    extra_rw_paths: list[Path] | None = None,
) -> list[str]:
    """Wrap command in a Bubblewrap sandbox restricting writes to work_dir + /tmp + OpenCode state."""
    work_str = str(work_dir.resolve())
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
        work_str,
        work_str,
    ]

    seen: set[str] = {work_str}
    for path in rw_candidates:
        expanded = path.expanduser()
        if not expanded.exists():
            continue
        resolved = str(expanded.resolve())
        if resolved not in seen:
            bwrap_cmd.extend(["--bind", resolved, resolved])
            seen.add(resolved)

    bwrap_cmd.extend(["--chdir", work_str, "--"])
    bwrap_cmd.extend(cmd)
    return bwrap_cmd


def extract_text_from_opencode_output(raw: str) -> str:
    """Extract assistant text from opencode `--format json` JSONL or fall back to plain stdout."""
    if not raw:
        return ""
    blobs: list[str] = []
    for line in raw.splitlines():
        s = line.strip()
        if not s.startswith("{"):
            continue
        try:
            obj = json.loads(s)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue
        part = obj.get("part")
        if isinstance(part, dict) and isinstance(part.get("text"), str):
            blobs.append(part["text"])
        elif isinstance(obj.get("text"), str):
            blobs.append(obj["text"])
        elif isinstance(obj.get("content"), str):
            blobs.append(obj["content"])
    if blobs:
        return "\n".join(blobs).strip()
    return raw.strip()


def extract_mentions(text: str) -> list[str]:
    seen: list[str] = []
    for match in _MENTION_RE.finditer(text or ""):
        handle = match.group(1)
        if handle not in seen:
            seen.append(handle)
    return seen


def count_diff_lines(diff_text: str) -> int:
    count = 0
    for line in diff_text.splitlines():
        if line.startswith(("+++", "---")):
            continue
        if line.startswith(("+", "-")):
            count += 1
    return count


# ---------------------------------------------------------------------------
# Shared SQLite Message Board
# ---------------------------------------------------------------------------


class SwarmBoard:
    """Thread- and process-safe SQLite message board (WAL + busy_timeout=15000)."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path.expanduser().resolve()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(
            str(self.db_path),
            timeout=SQLITE_BUSY_TIMEOUT_MS / 1000.0,
            isolation_level=None,
        )
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute(f"PRAGMA busy_timeout={SQLITE_BUSY_TIMEOUT_MS};")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        return conn

    def _init_schema(self) -> None:
        with closing(self._connect()) as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS swarms (
                    swarm_id TEXT PRIMARY KEY,
                    goal TEXT NOT NULL,
                    mode TEXT NOT NULL,
                    repo_dir TEXT,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS workers (
                    worker_id TEXT PRIMARY KEY,
                    swarm_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    role TEXT NOT NULL,
                    model TEXT,
                    status TEXT NOT NULL,
                    branch TEXT,
                    worktree_path TEXT,
                    started_at TEXT,
                    finished_at TEXT,
                    exit_code INTEGER,
                    summary TEXT,
                    error TEXT,
                    FOREIGN KEY (swarm_id) REFERENCES swarms(swarm_id)
                );

                CREATE TABLE IF NOT EXISTS messages (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT,
                    swarm_id TEXT NOT NULL,
                    sender TEXT NOT NULL,
                    mentions TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    body TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (swarm_id) REFERENCES swarms(swarm_id)
                );

                CREATE INDEX IF NOT EXISTS idx_messages_swarm_seq
                    ON messages (swarm_id, seq);
                CREATE INDEX IF NOT EXISTS idx_workers_swarm
                    ON workers (swarm_id, name);
                """
            )

    def create_swarm(
        self,
        goal: str,
        mode: str = "code",
        repo_dir: Path | None = None,
        swarm_id: str | None = None,
    ) -> dict[str, Any]:
        sid = swarm_id or f"swarm-{uuid.uuid4().hex[:8]}"
        now = utc_now_iso()
        repo_str = str(repo_dir.resolve()) if repo_dir is not None else None
        with closing(self._connect()) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                conn.execute(
                    """
                    INSERT INTO swarms (swarm_id, goal, mode, repo_dir, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (sid, goal.strip(), mode, repo_str, "initialized", now, now),
                )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
        return {
            "swarm_id": sid,
            "goal": goal.strip(),
            "mode": mode,
            "repo_dir": repo_str,
            "status": "initialized",
            "created_at": now,
            "updated_at": now,
        }

    def update_swarm_status(self, swarm_id: str, status: str) -> None:
        now = utc_now_iso()
        with closing(self._connect()) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                conn.execute(
                    "UPDATE swarms SET status = ?, updated_at = ? WHERE swarm_id = ?",
                    (status, now, swarm_id),
                )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise

    def register_worker(
        self,
        swarm_id: str,
        name: str,
        role: str,
        model: str | None = None,
        branch: str | None = None,
        worktree_path: str | None = None,
        status: str = "pending",
    ) -> str:
        worker_id = f"{swarm_id}:{name}"
        now = utc_now_iso()
        with closing(self._connect()) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO workers (
                        worker_id, swarm_id, name, role, model, status,
                        branch, worktree_path, started_at, finished_at,
                        exit_code, summary, error
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)
                    """,
                    (
                        worker_id,
                        swarm_id,
                        name,
                        role,
                        model,
                        status,
                        branch,
                        worktree_path,
                        now if status == "running" else None,
                    ),
                )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
        return worker_id

    def update_worker(
        self,
        worker_id: str,
        status: str,
        exit_code: int | None = None,
        summary: str | None = None,
        error: str | None = None,
    ) -> None:
        now = utc_now_iso()
        started = now if status == "running" else None
        finished = now if status in ("done", "failed", "timeout") else None
        with closing(self._connect()) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                conn.execute(
                    """
                    UPDATE workers
                    SET status = ?,
                        started_at = COALESCE(started_at, ?),
                        finished_at = COALESCE(?, finished_at),
                        exit_code = COALESCE(?, exit_code),
                        summary = COALESCE(?, summary),
                        error = COALESCE(?, error)
                    WHERE worker_id = ?
                    """,
                    (status, started, finished, exit_code, summary, error, worker_id),
                )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise

    def post_message(
        self,
        swarm_id: str,
        sender: str,
        body: str,
        kind: str = "message",
        mentions: list[str] | None = None,
    ) -> int:
        resolved_mentions = mentions if mentions is not None else extract_mentions(body)
        mentions_json = json.dumps(resolved_mentions)
        now = utc_now_iso()
        with closing(self._connect()) as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                cur = conn.execute(
                    """
                    INSERT INTO messages (swarm_id, sender, mentions, kind, body, created_at)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (swarm_id, sender, mentions_json, kind, body, now),
                )
                seq = int(cur.lastrowid or 0)
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
        return seq

    def read_board(
        self,
        since: int = 0,
        swarm_id: str | None = None,
        limit: int = 200,
        seqs: list[int] | None = None,
    ) -> list[dict[str, Any]]:
        with closing(self._connect()) as conn:
            if seqs is not None:
                clean_seqs = sorted({int(s) for s in seqs if int(s) > 0})
                if not clean_seqs:
                    return []
                placeholders = ",".join("?" for _ in clean_seqs)
                if swarm_id:
                    rows = conn.execute(
                        f"""
                        SELECT seq, swarm_id, sender, mentions, kind, body, created_at
                        FROM messages
                        WHERE swarm_id = ? AND seq IN ({placeholders})
                        ORDER BY seq ASC
                        """,
                        (swarm_id, *clean_seqs),
                    ).fetchall()
                else:
                    rows = conn.execute(
                        f"""
                        SELECT seq, swarm_id, sender, mentions, kind, body, created_at
                        FROM messages
                        WHERE seq IN ({placeholders})
                        ORDER BY seq ASC
                        """,
                        tuple(clean_seqs),
                    ).fetchall()
            elif swarm_id:
                rows = conn.execute(
                    """
                    SELECT seq, swarm_id, sender, mentions, kind, body, created_at
                    FROM messages
                    WHERE swarm_id = ? AND seq > ?
                    ORDER BY seq ASC
                    LIMIT ?
                    """,
                    (swarm_id, since, limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT seq, swarm_id, sender, mentions, kind, body, created_at
                    FROM messages
                    WHERE seq > ?
                    ORDER BY seq ASC
                    LIMIT ?
                    """,
                    (since, limit),
                ).fetchall()

        messages: list[dict[str, Any]] = []
        for row in rows:
            try:
                mentions_val = json.loads(row["mentions"])
            except json.JSONDecodeError:
                mentions_val = []
            messages.append(
                {
                    "seq": int(row["seq"]),
                    "swarm_id": row["swarm_id"],
                    "sender": row["sender"],
                    "mentions": mentions_val,
                    "kind": row["kind"],
                    "body": row["body"],
                    "created_at": row["created_at"],
                }
            )
        return messages

    def status(self, swarm_id: str | None = None) -> dict[str, Any]:
        with closing(self._connect()) as conn:
            if swarm_id:
                swarm_row = conn.execute(
                    "SELECT * FROM swarms WHERE swarm_id = ?",
                    (swarm_id,),
                ).fetchone()
            else:
                swarm_row = conn.execute(
                    "SELECT * FROM swarms ORDER BY rowid DESC LIMIT 1"
                ).fetchone()

            if swarm_row is None:
                return {
                    "db_path": str(self.db_path),
                    "swarm": None,
                    "workers": [],
                    "message_count": 0,
                    "latest_seq": 0,
                }

            sid = swarm_row["swarm_id"]
            worker_rows = conn.execute(
                "SELECT * FROM workers WHERE swarm_id = ? ORDER BY name ASC",
                (sid,),
            ).fetchall()
            msg_stats = conn.execute(
                "SELECT COUNT(*) AS cnt, COALESCE(MAX(seq), 0) AS max_seq FROM messages WHERE swarm_id = ?",
                (sid,),
            ).fetchone()

        return {
            "db_path": str(self.db_path),
            "swarm": dict(swarm_row),
            "workers": [dict(w) for w in worker_rows],
            "message_count": int(msg_stats["cnt"]) if msg_stats else 0,
            "latest_seq": int(msg_stats["max_seq"]) if msg_stats else 0,
        }


# ---------------------------------------------------------------------------
# Worker & Synthesizer Execution
# ---------------------------------------------------------------------------


@dataclass
class TaskSpec:
    name: str
    prompt: str
    role: str = "worker"
    model: str | None = None
    verify_cmd: str | None = None


@dataclass
class WorkerResult:
    name: str
    role: str
    model: str | None
    status: str = "pending"
    exit_code: int = -1
    runtime_sec: float = 0.0
    output: str = ""
    branch: str | None = None
    worktree_path: str | None = None
    diff: str = ""
    diff_lines: int = 0
    has_changes: bool = False
    verify_exit_code: int | None = None
    verify_output: str = ""
    copied_includes: list[str] = field(default_factory=list)
    error: str | None = None


def default_worker_fn(
    model: str | None,
    prompt: str,
    work_dir: Path,
    env: dict[str, str],
    timeout: int,
    sandbox: bool = False,
    extra_rw_paths: list[Path] | None = None,
) -> subprocess.CompletedProcess[str]:
    cmd = [*_resolve_opencode_cmd(), "run", "--archived", "--format", "json", "--auto"]
    if model:
        cmd.extend(["--model", model])
    cmd.append(prompt)

    if sandbox and os.name != "nt" and shutil.which("bwrap"):
        cmd = build_bwrap_cmd(cmd, work_dir, extra_rw_paths=extra_rw_paths)

    return subprocess.run(
        cmd,
        cwd=str(work_dir),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def default_synthesizer_fn(
    model: str | None,
    prompt: str,
    work_dir: Path,
    timeout: int,
) -> subprocess.CompletedProcess[str]:
    cmd = [*_resolve_opencode_cmd(), "run", "--archived", "--format", "json"]
    if model:
        cmd.extend(["--model", model])
    cmd.append(prompt)

    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return subprocess.run(
        cmd,
        cwd=str(work_dir),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def normalize_tasks(raw: Any, default_role: str = "worker") -> tuple[str, list[TaskSpec]]:
    """Parse tasks JSON (list of dicts/strings or object with 'tasks' & optional 'goal')."""
    goal = ""
    items: Any = raw
    if isinstance(raw, dict):
        goal = str(raw.get("goal") or "").strip()
        items = raw.get("tasks") or raw.get("workers") or []

    if not isinstance(items, list) or not items:
        raise ValueError("Tasks JSON must contain a non-empty list of tasks.")

    specs: list[TaskSpec] = []
    used_names: set[str] = set()
    for idx, item in enumerate(items, start=1):
        if isinstance(item, str):
            prompt = item.strip()
            if not prompt:
                raise ValueError(f"Task #{idx} prompt cannot be empty.")
            name = f"worker-{idx}"
            role = default_role
            model = None
            verify_cmd = None
        elif isinstance(item, dict):
            raw_name = str(item.get("name") or item.get("id") or f"worker-{idx}").strip()
            name = re.sub(r"[^a-zA-Z0-9_-]+", "-", raw_name).strip("-") or f"worker-{idx}"
            prompt = str(
                item.get("prompt")
                or item.get("brief")
                or item.get("description")
                or item.get("title")
                or ""
            ).strip()
            if not prompt:
                raise ValueError(f"Task '{name}' is missing a non-empty 'prompt' or 'brief'.")
            role = str(item.get("role") or default_role).strip() or default_role
            raw_model = item.get("model")
            model = str(raw_model).strip() if isinstance(raw_model, str) and raw_model.strip() else None
            raw_verify = item.get("verify_cmd")
            verify_cmd = str(raw_verify).strip() if isinstance(raw_verify, str) and raw_verify.strip() else None
        else:
            raise TypeError(f"Task #{idx} must be a JSON object or string.")

        base_name = name
        suffix = 2
        while name in used_names:
            name = f"{base_name}-{suffix}"
            suffix += 1
        used_names.add(name)

        specs.append(
            TaskSpec(
                name=name,
                prompt=prompt,
                role=role,
                model=model,
                verify_cmd=verify_cmd,
            )
        )

    if not goal:
        goal = f"Execute {len(specs)} parallel swarm tasks"
    return goal, specs


def _build_worker_prompt(
    task: TaskSpec,
    mode: str,
    goal: str,
    swarm_id: str,
    brief_seq: int | None = None,
) -> str:
    """Build a strictly scoped progressive-disclosure prompt (only this worker's slice + #seq ref)."""
    seq_note = f" (board ref #{brief_seq})" if brief_seq is not None else ""
    lines = [
        f"You are worker @{task.name} (role={task.role}, mode={mode}) in zenith-swarm `{swarm_id}`{seq_note}.",
        f"Swarm Goal: {goal}",
        "",
        "Scoped Assignment:",
        task.prompt,
        "",
    ]
    if mode == "research":
        lines.extend(
            [
                "Rules:",
                "- Progressive disclosure: inspect only files/sources relevant to your assigned angle.",
                "- Operate strictly READ-ONLY: do not modify repository files or run destructive commands.",
                "- Gather concrete evidence, file paths, symbols, or URLs/citations for every claim.",
                "- Return a concise, structured Markdown summary of your findings with explicit citations.",
            ]
        )
    else:
        lines.extend(
            [
                "Rules:",
                "- Progressive disclosure: read and edit only files required for your assigned slice.",
                "- Implement your slice cleanly and verify your changes.",
                "- Do not commit secrets or `.env` files.",
                "- End with a concise summary of files changed and verification results.",
            ]
        )
    return "\n".join(lines)


def _execute_worker(
    board: SwarmBoard,
    swarm_id: str,
    task: TaskSpec,
    mode: str,
    goal: str,
    work_dir: Path,
    port_offset: int,
    timeout: int,
    sandbox: bool,
    worker_fn: WorkerFn,
    branch: str | None = None,
    copied_includes: list[str] | None = None,
    brief_seq: int | None = None,
) -> WorkerResult:
    worker_id = f"{swarm_id}:{task.name}"
    res = WorkerResult(
        name=task.name,
        role=task.role,
        model=task.model,
        branch=branch,
        worktree_path=str(work_dir) if branch else None,
        copied_includes=list(copied_includes or ()),
    )
    board.update_worker(worker_id, status="running")

    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["ZENITH_SWARM_ID"] = swarm_id
    env["ZENITH_WORKER_NAME"] = task.name
    env["ZENITH_PORT_OFFSET"] = str(port_offset)

    full_prompt = _build_worker_prompt(task, mode, goal, swarm_id, brief_seq=brief_seq)
    t0 = time.monotonic()
    try:
        proc = worker_fn(
            task.model,
            full_prompt,
            work_dir,
            env,
            timeout,
            sandbox,
            [board.db_path.parent],
        )
        res.exit_code = proc.returncode
        text = extract_text_from_opencode_output(proc.stdout)
        if not text and proc.stderr:
            text = proc.stderr.strip()
        res.output = text
        res.status = "done" if proc.returncode == 0 else "failed"
        if proc.returncode != 0 and proc.stderr:
            res.error = proc.stderr.strip()[-500:]
    except subprocess.TimeoutExpired:
        res.exit_code = 124
        res.status = "timeout"
        res.error = f"Worker timed out after {timeout}s"
    except (OSError, subprocess.SubprocessError, RuntimeError) as exc:
        res.exit_code = 1
        res.status = "failed"
        res.error = str(exc)

    # Optional per-task deterministic verification
    if task.verify_cmd and res.status == "done":
        try:
            vproc = subprocess.run(
                task.verify_cmd,
                shell=True,
                cwd=str(work_dir),
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
                check=False,
            )
            res.verify_exit_code = vproc.returncode
            combined = (vproc.stdout or "") + ("\n" + vproc.stderr if vproc.stderr else "")
            res.verify_output = combined.strip()[-1500:]
            if vproc.returncode != 0:
                res.status = "failed"
                res.error = f"verify_cmd exited {vproc.returncode}"
        except subprocess.TimeoutExpired:
            res.verify_exit_code = 124
            res.status = "timeout"
            res.error = f"verify_cmd timed out after {timeout}s"

    res.runtime_sec = round(time.monotonic() - t0, 2)

    # Capture diff cleanly in isolated worktrees while strictly excluding copied .env / .worktreeinclude
    if branch is not None:
        add_args = ["add", "-A", "--", "."]
        for rel in copied_includes or ():
            norm = Path(rel).as_posix()
            add_args.append(f":(exclude){norm}")
        git_run(add_args, cwd=work_dir)
        diff_proc = git_run(["diff", "--cached", "HEAD"], cwd=work_dir)
        res.diff = diff_proc.stdout
        res.diff_lines = count_diff_lines(res.diff)
        res.has_changes = bool(res.diff.strip())
        if res.has_changes:
            git_run(
                ["commit", "-m", f"zenith-swarm({task.name}): {task.model or 'default'}"],
                cwd=work_dir,
            )

    summary_excerpt = (res.output or res.error or "(no output)").strip()[:600]
    board.update_worker(
        worker_id,
        status=res.status,
        exit_code=res.exit_code,
        summary=summary_excerpt,
        error=res.error,
    )
    tag = "[done]" if res.status == "done" else f"[{res.status}]"
    diff_note = f" (diff_lines={res.diff_lines})" if branch is not None else ""
    board.post_message(
        swarm_id,
        sender=task.name,
        body=f"@coordinator {tag}{diff_note} {summary_excerpt}",
        kind="result",
    )
    return res


def _build_synthesis_prompt(
    goal: str,
    mode: str,
    results: list[WorkerResult],
) -> str:
    sections = [
        f"You are the synthesis coordinator for a zenith-swarm `{mode}` run.",
        f"Goal: {goal}",
        "",
        "Worker Reports:",
    ]
    for r in results:
        sections.append(
            f"=== @{r.name} (role={r.role}, model={r.model or 'default'}, status={r.status}, "
            f"diff_lines={r.diff_lines}) ==="
        )
        sections.append((r.output or r.error or "(no output)")[:6000])
        if r.diff:
            sections.append("```diff")
            sections.append(r.diff[:4000])
            sections.append("```")
        sections.append("")

    if mode == "research":
        sections.extend(
            [
                (
                    "Synthesize all worker findings into one cohesive, well-structured, cited Markdown report. "
                    "Include an Executive Summary, detailed sections per angle, a Cross-Cutting Synthesis / "
                    "Recommendations section, and preserve all source citations."
                ),
                "",
                "Strict Rules:",
                "- Operate strictly READ-ONLY: do NOT create, edit, or write any files on disk, and do NOT invoke tools or shell commands.",
                "- Output the complete Markdown report directly in your response (not a meta-summary or pointer to a file).",
            ]
        )
    else:
        sections.extend(
            [
                (
                    "Synthesize the worker results into a concise Markdown integration report covering: "
                    "what each worker completed, any failures/conflicts, and concrete next steps."
                ),
                "",
                "Strict Rules:",
                "- Operate strictly READ-ONLY: do NOT create, edit, or write any files on disk, and do NOT invoke tools or shell commands.",
                "- Output the complete Markdown report directly in your response (not a meta-summary or pointer to a file).",
            ]
        )
    return "\n".join(sections)


def _fallback_synthesis(goal: str, mode: str, results: list[WorkerResult]) -> str:
    heading = f"# Deep Research Report: {goal}" if mode == "research" else f"# Swarm Synthesis: {goal}"
    lines = [
        heading,
        "",
        f"- **Mode**: {mode}",
        f"- **Workers**: {len(results)} ({sum(1 for r in results if r.status == 'done')} succeeded)",
        f"- **Generated**: {utc_now_iso()}",
        "",
    ]
    for r in results:
        lines.append(f"## {r.name} ({r.status})")
        lines.append("")
        body = (r.output or r.error or "_No output produced._").strip()
        lines.append(body)
        if r.has_changes:
            lines.append("")
            lines.append(f"_Patch summary: {r.diff_lines} changed lines._")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def run_swarm(
    repo_dir: Path,
    tasks_path: Path | None = None,
    tasks_data: Any = None,
    db_path: Path | None = None,
    mode: str = "code",
    worktrees: bool = False,
    models: list[str] | None = None,
    max_workers: int = DEFAULT_MAX_WORKERS,
    sandbox: bool = False,
    worker_timeout: int = DEFAULT_WORKER_TIMEOUT,
    dry_run: bool = False,
    worker_fn: WorkerFn = default_worker_fn,
    synthesizer_fn: SynthesizerFn = default_synthesizer_fn,
    config_dir: Path | None = None,
) -> dict[str, Any]:
    repo_dir = repo_dir.expanduser().resolve()
    if not repo_dir.exists():
        raise FileNotFoundError(f"Target directory does not exist: {repo_dir}")

    if tasks_data is None:
        if tasks_path is None:
            raise ValueError("Either tasks_path or tasks_data is required.")
        raw = json.loads(tasks_path.expanduser().read_text(encoding="utf-8"))
    else:
        raw = tasks_data

    default_role = "researcher" if mode == "research" else "worker"
    goal, specs = normalize_tasks(raw, default_role=default_role)

    default_models, default_synth = resolve_default_models(config_dir=config_dir, count=max(len(specs), 1))
    chosen_models = (
        list(dict.fromkeys(m.strip() for m in models if isinstance(m, str) and m.strip()))
        if models
        else default_models
    )
    if not chosen_models:
        chosen_models = default_models

    for idx, spec in enumerate(specs):
        if not spec.model:
            spec.model = chosen_models[idx % len(chosen_models)]

    synth_model = chosen_models[0] if models else default_synth
    resolved_db = (
        db_path.expanduser().resolve()
        if db_path is not None
        else (repo_dir / DEFAULT_BOARD_DIRNAME / DEFAULT_BOARD_FILENAME).resolve()
    )

    if worktrees:
        if (
            not (repo_dir / ".git").exists()
            and git_run(["rev-parse", "--is-inside-work-tree"], cwd=repo_dir).returncode != 0
        ):
            raise RuntimeError(f"--worktrees requires a git repository: {repo_dir}")
        head_proc = git_run(["rev-parse", "--short", "HEAD"], cwd=repo_dir)
        if head_proc.returncode != 0:
            raise RuntimeError("Repository has no commits (unborn HEAD); create an initial commit first.")

    if dry_run:
        return {
            "ok": True,
            "dry_run": True,
            "mode": mode,
            "repo": str(repo_dir),
            "db_path": str(resolved_db),
            "goal": goal,
            "worktrees": worktrees,
            "sandbox": sandbox,
            "max_workers": min(max(1, max_workers), len(specs)),
            "worker_timeout": worker_timeout,
            "synthesizer_model": synth_model,
            "tasks": [asdict(s) for s in specs],
        }

    board = SwarmBoard(resolved_db)
    swarm_meta = board.create_swarm(goal=goal, mode=mode, repo_dir=repo_dir)
    swarm_id = swarm_meta["swarm_id"]
    board.update_swarm_status(swarm_id, "running")

    run_id = uuid.uuid4().hex[:8]
    base_tmp: Path | None = Path(tempfile.mkdtemp(prefix=f"zenith-swarm-{run_id}-")) if worktrees else None
    created_worktrees: list[tuple[Path, str]] = []

    try:
        exec_items: list[tuple[TaskSpec, Path, int, str | None, list[str], int]] = []
        for idx, spec in enumerate(specs, start=1):
            port_offset = idx * 100
            branch: str | None = None
            copied: list[str] = []
            work_dir = repo_dir

            if worktrees and base_tmp is not None:
                branch = f"zenith-swarm/{run_id}/{spec.name}"
                wt_dir = base_tmp / spec.name
                add_proc = git_run(["worktree", "add", "-b", branch, str(wt_dir), "HEAD"], cwd=repo_dir)
                if add_proc.returncode != 0:
                    raise RuntimeError(f"Failed to create worktree {wt_dir}: {add_proc.stderr.strip()}")
                created_worktrees.append((wt_dir, branch))
                copied = copy_worktree_includes(repo_dir, wt_dir)
                work_dir = wt_dir

            board.register_worker(
                swarm_id=swarm_id,
                name=spec.name,
                role=spec.role,
                model=spec.model,
                branch=branch,
                worktree_path=str(work_dir) if branch else None,
                status="pending",
            )
            brief_seq = board.post_message(
                swarm_id=swarm_id,
                sender="coordinator",
                body=f"@{spec.name} [brief] {spec.prompt}",
                kind="brief",
            )
            exec_items.append((spec, work_dir, port_offset, branch, copied, brief_seq))

        pool_size = min(max(1, max_workers), len(exec_items))
        results: list[WorkerResult] = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=pool_size) as pool:
            futs = [
                pool.submit(
                    _execute_worker,
                    board,
                    swarm_id,
                    spec,
                    mode,
                    goal,
                    work_dir,
                    port_offset,
                    worker_timeout,
                    sandbox,
                    worker_fn,
                    branch,
                    copied,
                    brief_seq,
                )
                for spec, work_dir, port_offset, branch, copied, brief_seq in exec_items
            ]
            for fut in futs:
                results.append(fut.result())

        order = {spec.name: i for i, spec in enumerate(specs)}
        results.sort(key=lambda r: order.get(r.name, 999))

        # Synthesis pass
        synth_prompt = _build_synthesis_prompt(goal, mode, results)
        synthesis_text = ""
        try:
            sproc = synthesizer_fn(synth_model, synth_prompt, repo_dir, worker_timeout)
            if sproc.returncode == 0:
                synthesis_text = extract_text_from_opencode_output(sproc.stdout)
        except (OSError, subprocess.SubprocessError, RuntimeError):
            synthesis_text = ""

        if not synthesis_text.strip():
            synthesis_text = _fallback_synthesis(goal, mode, results)

        board.post_message(
            swarm_id=swarm_id,
            sender="coordinator",
            body=f"@all [synthesis]\n\n{synthesis_text}",
            kind="synthesis",
        )

        all_ok = all(r.status == "done" for r in results)
        any_ok = any(r.status == "done" for r in results)
        final_status = "completed" if all_ok else ("partial" if any_ok else "failed")
        board.update_swarm_status(swarm_id, final_status)

        return {
            "ok": any_ok,
            "all_ok": all_ok,
            "dry_run": False,
            "swarm_id": swarm_id,
            "status": final_status,
            "mode": mode,
            "repo": str(repo_dir),
            "db_path": str(resolved_db),
            "goal": goal,
            "synthesizer_model": synth_model,
            "workers": [asdict(r) for r in results],
            "synthesis": synthesis_text,
        }
    finally:
        if worktrees and base_tmp is not None:
            cleanup_worktrees(repo_dir, created_worktrees, base_tmp)


# ---------------------------------------------------------------------------
# Deep Research Fan-Out & Memory Vault Persistence
# ---------------------------------------------------------------------------


def default_research_angles(topic: str) -> list[str]:
    clean = topic.strip()
    return [
        f"Architecture, internals, and core mechanisms of {clean}",
        f"Tradeoffs, failure modes, limitations, and edge cases of {clean}",
        f"Benchmarks, prior art, and comparative alternatives to {clean}",
        f"Practical implementation patterns, best practices, and recommendations for {clean}",
    ]


def save_research_to_vault(
    topic: str,
    angles: list[str],
    report_markdown: str,
    swarm_id: str,
    config_dir: Path | None = None,
) -> Path:
    obs_dir = _get_vault_observations_dir(config_dir)
    obs_dir.mkdir(parents=True, exist_ok=True)

    now = utc_now_iso()
    date_tag = now[:10].replace("-", "")
    slug = _slugify(topic, max_len=48)
    note_id = f"research-{date_tag}-{slug}"
    path = obs_dir / f"{note_id}.md"
    if path.exists():
        path = obs_dir / f"{note_id}-{uuid.uuid4().hex[:6]}.md"

    frontmatter = render_frontmatter(
        {
            "id": note_id,
            "kind": "observation",
            "scope": "global",
            "valid_from": now,
            "valid_until": None,
            "superseded_by": None,
            "tags": ["deep-research", "swarm", slug],
            "confidence": 0.85,
            "origin": "deep-research",
            "swarm_id": swarm_id,
            "topic": topic.strip(),
            "angles": angles,
        }
    )
    body = report_markdown.strip()
    if not body.startswith("#"):
        body = f"# Deep Research: {topic.strip()}\n\n{body}"
    path.write_text(f"{frontmatter}\n\n{body}\n", encoding="utf-8")
    return path


def run_research(
    topic: str,
    angles: list[str] | None = None,
    model: str | None = None,
    max_workers: int = DEFAULT_MAX_WORKERS,
    out_path: Path | None = None,
    save_to_vault: bool = False,
    db_path: Path | None = None,
    work_dir: Path | None = None,
    worker_timeout: int = DEFAULT_WORKER_TIMEOUT,
    dry_run: bool = False,
    worker_fn: WorkerFn = default_worker_fn,
    synthesizer_fn: SynthesizerFn = default_synthesizer_fn,
    config_dir: Path | None = None,
) -> dict[str, Any]:
    clean_topic = topic.strip()
    if not clean_topic:
        raise ValueError("Research topic cannot be empty.")

    resolved_angles = [a.strip() for a in (angles or []) if a.strip()]
    if not resolved_angles:
        resolved_angles = default_research_angles(clean_topic)

    tasks_payload = {
        "goal": clean_topic,
        "tasks": [
            {
                "name": f"researcher-{idx}",
                "role": "researcher",
                "model": model,
                "prompt": (
                    f"Investigate the following research angle for topic '{clean_topic}':\n"
                    f"Angle {idx}: {angle}\n\n"
                    "Provide a thorough, evidence-backed Markdown brief with explicit citations "
                    "(file paths, URLs, docs, or benchmarks)."
                ),
            }
            for idx, angle in enumerate(resolved_angles, start=1)
        ],
    }

    target_dir = (work_dir or Path.cwd()).expanduser().resolve()
    if db_path is None:
        state_dir = _get_config_dir(config_dir) / "state" / "swarms"
        resolved_db = state_dir / f"research-{_slugify(clean_topic, 32)}-{uuid.uuid4().hex[:6]}.db"
    else:
        resolved_db = db_path.expanduser().resolve()

    if dry_run:
        default_models, _ = resolve_default_models(config_dir=config_dir, count=1)
        chosen_model = model or default_models[0]
        return {
            "ok": True,
            "dry_run": True,
            "mode": "research",
            "topic": clean_topic,
            "angles": resolved_angles,
            "model": chosen_model,
            "max_workers": min(max(1, max_workers), len(resolved_angles)),
            "out": str(out_path.expanduser().resolve()) if out_path else None,
            "save_to_vault": save_to_vault,
            "db_path": str(resolved_db),
        }

    swarm_result = run_swarm(
        repo_dir=target_dir,
        tasks_data=tasks_payload,
        db_path=resolved_db,
        mode="research",
        worktrees=False,
        models=[model] if model else None,
        max_workers=max_workers,
        sandbox=False,
        worker_timeout=worker_timeout,
        dry_run=False,
        worker_fn=worker_fn,
        synthesizer_fn=synthesizer_fn,
        config_dir=config_dir,
    )

    report = str(swarm_result.get("synthesis") or "")
    saved_out: str | None = None
    if out_path is not None:
        out_resolved = out_path.expanduser().resolve()
        out_resolved.parent.mkdir(parents=True, exist_ok=True)
        out_resolved.write_text(report.rstrip() + "\n", encoding="utf-8")
        saved_out = str(out_resolved)

    vault_path: str | None = None
    if save_to_vault:
        vpath = save_research_to_vault(
            topic=clean_topic,
            angles=resolved_angles,
            report_markdown=report,
            swarm_id=str(swarm_result.get("swarm_id") or "research"),
            config_dir=config_dir,
        )
        vault_path = str(vpath)

    return {
        "ok": bool(swarm_result.get("ok")),
        "dry_run": False,
        "mode": "research",
        "swarm_id": swarm_result.get("swarm_id"),
        "status": swarm_result.get("status"),
        "topic": clean_topic,
        "angles": resolved_angles,
        "db_path": swarm_result.get("db_path"),
        "out": saved_out,
        "vault_path": vault_path,
        "workers": swarm_result.get("workers", []),
        "report": report,
    }


# ---------------------------------------------------------------------------
# CLI Formatting & Argument Parser
# ---------------------------------------------------------------------------


def _format_status(st: dict[str, Any]) -> str:
    swarm = st.get("swarm")
    if not swarm:
        return f"[zenith-swarm] No swarms recorded in {st['db_path']}"
    lines = [
        f"Swarm:    {swarm['swarm_id']} ({swarm['status']})",
        f"Mode:     {swarm['mode']}",
        f"Goal:     {swarm['goal']}",
        f"Board:    {st['db_path']} ({st['message_count']} messages, latest_seq={st['latest_seq']})",
        "",
        "Workers:",
    ]
    workers = st.get("workers") or []
    if not workers:
        lines.append("  (none)")
    else:
        for w in workers:
            exit_str = f"exit={w['exit_code']}" if w.get("exit_code") is not None else "exit=-"
            lines.append(f"  - {w['name']} [{w['status']}] role={w['role']} model={w.get('model') or '-'} {exit_str}")
    return "\n".join(lines)


def _format_board(messages: list[dict[str, Any]], summary: bool = False) -> str:
    if not messages:
        return "(no messages)"
    lines: list[str] = []
    for m in messages:
        if summary:
            first_line = " ".join(str(m["body"]).split())
            if len(first_line) > 100:
                first_line = first_line[:97] + "..."
            lines.append(f"#{m['seq']} {m['sender']} ({m['kind']}): {first_line}")
        else:
            lines.append(f"#{m['seq']} [{m['created_at']}] {m['sender']} ({m['kind']}): {m['body']}")
    return "\n".join(lines)


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="zenith-swarm",
        description="Parallel headless OpenCode swarm orchestrator and deep-research fan-out engine.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_init = sub.add_parser("init", help="Initialize a shared SQLite swarm message board.")
    p_init.add_argument("--dir", required=True, help="Target workspace or repository directory")
    p_init.add_argument("--goal", required=True, help="High-level swarm goal")
    p_init.add_argument("--db", help="Explicit SQLite board path (default: <dir>/.zenith-swarm/board.db)")
    p_init.add_argument("--mode", choices=("code", "research"), default="code", help="Swarm mode")
    p_init.add_argument("--json", action="store_true", help="Emit JSON output")

    p_run = sub.add_parser("run", help="Run parallel headless workers over a shared SQLite board.")
    p_run.add_argument("--dir", required=True, help="Target workspace or repository directory")
    p_run.add_argument("--tasks", required=True, help="Path to tasks.json file")
    p_run.add_argument("--db", help="Explicit SQLite board path (default: <dir>/.zenith-swarm/board.db)")
    p_run.add_argument("--mode", choices=("code", "research"), default="code", help="Execution mode")
    p_run.add_argument("--worktrees", action="store_true", help="Run each worker in an isolated git worktree")
    p_run.add_argument("--models", help="Comma-separated list of provider/model identifiers")
    p_run.add_argument("--max-workers", type=int, default=DEFAULT_MAX_WORKERS, help="Maximum parallel workers")
    p_run.add_argument("--sandbox", action="store_true", help="Wrap Linux workers in Bubblewrap (bwrap)")
    p_run.add_argument(
        "--worker-timeout",
        type=int,
        default=DEFAULT_WORKER_TIMEOUT,
        help="Per-worker timeout in seconds",
    )
    p_run.add_argument("--dry-run", action="store_true", help="Preview swarm plan without running workers")
    p_run.add_argument("--json", action="store_true", help="Emit JSON output")

    p_res = sub.add_parser("research", help="Fan out parallel read-only deep-research workers.")
    p_res.add_argument("--topic", required=True, help="Research topic or question")
    p_res.add_argument("--angles", help="Comma-separated research angles (default: 4 auto-generated)")
    p_res.add_argument("--model", help="Provider/model identifier for research workers")
    p_res.add_argument("--max-workers", type=int, default=DEFAULT_MAX_WORKERS, help="Maximum parallel workers")
    p_res.add_argument("--out", help="Write synthesized Markdown report to this file")
    p_res.add_argument(
        "--save-to-vault",
        action="store_true",
        help="Persist synthesized report with YAML frontmatter to memory-vault/observations/",
    )
    p_res.add_argument("--db", help="Optional SQLite board path")
    p_res.add_argument(
        "--worker-timeout",
        type=int,
        default=DEFAULT_WORKER_TIMEOUT,
        help="Per-worker timeout in seconds",
    )
    p_res.add_argument("--dry-run", action="store_true", help="Preview research plan without running workers")
    p_res.add_argument("--json", action="store_true", help="Emit JSON output")

    p_board = sub.add_parser("board", help="Read messages progressively from a swarm SQLite board.")
    p_board.add_argument("--db", required=True, help="Path to SQLite board database")
    p_board.add_argument("--since", type=int, default=0, help="Only show messages with seq > since")
    p_board.add_argument("--seqs", help="Comma-separated exact sequence numbers to read (e.g. 1,4)")
    p_board.add_argument("--swarm-id", help="Filter messages to a specific swarm_id")
    p_board.add_argument("--limit", type=int, default=200, help="Maximum number of messages to return")
    p_board.add_argument("--summary", action="store_true", help="Compact one-line-per-message summary")
    p_board.add_argument("--json", action="store_true", help="Emit JSON output")

    p_status = sub.add_parser("status", help="Show swarm metadata and worker status from a board.")
    p_status.add_argument("--db", required=True, help="Path to SQLite board database")
    p_status.add_argument("--swarm-id", help="Inspect a specific swarm_id (default: latest)")
    p_status.add_argument("--json", action="store_true", help="Emit JSON output")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    try:
        if args.command == "init":
            target_dir = Path(args.dir).expanduser().resolve()
            if not target_dir.exists():
                raise FileNotFoundError(f"Target directory does not exist: {target_dir}")
            db_path = (
                Path(args.db).expanduser().resolve()
                if args.db
                else (target_dir / DEFAULT_BOARD_DIRNAME / DEFAULT_BOARD_FILENAME).resolve()
            )
            board = SwarmBoard(db_path)
            swarm = board.create_swarm(goal=args.goal, mode=args.mode, repo_dir=target_dir)
            seq = board.post_message(
                swarm["swarm_id"],
                sender="coordinator",
                body=f"@all [init] Goal: {args.goal.strip()}",
                kind="init",
            )
            payload = {"ok": True, "db_path": str(db_path), "swarm": swarm, "init_seq": seq}
            if args.json:
                print(json.dumps(payload, indent=2))
            else:
                print(f"[zenith-swarm] Initialized {swarm['swarm_id']} at {db_path} (seq #{seq})")
            return 0

        if args.command == "run":
            models_list = (
                [m.strip() for m in args.models.split(",") if m.strip()]
                if args.models
                else None
            )
            result = run_swarm(
                repo_dir=Path(args.dir),
                tasks_path=Path(args.tasks),
                db_path=Path(args.db) if args.db else None,
                mode=args.mode,
                worktrees=args.worktrees,
                models=models_list,
                max_workers=args.max_workers,
                sandbox=args.sandbox,
                worker_timeout=args.worker_timeout,
                dry_run=args.dry_run,
            )
            if args.json:
                print(json.dumps(result, indent=2))
            elif result["dry_run"]:
                print(f"[zenith-swarm] Dry-run ({result['mode']}) for {result['repo']}:")
                print(f"  Board:       {result['db_path']}")
                print(f"  Goal:        {result['goal']}")
                print(f"  Worktrees:   {result['worktrees']}")
                print(f"  Max workers: {result['max_workers']}")
                for t in result["tasks"]:
                    print(f"  - @{t['name']} ({t['model']}): {t['prompt'][:80]}")
            else:
                print(f"[zenith-swarm] {result['swarm_id']} finished ({result['status']})")
                print(f"Board: {result['db_path']}\n")
                print(result["synthesis"])
            return 0 if result["ok"] else 1

        if args.command == "research":
            angles_list = (
                [a.strip() for a in args.angles.split(",") if a.strip()]
                if args.angles
                else None
            )
            result = run_research(
                topic=args.topic,
                angles=angles_list,
                model=args.model,
                max_workers=args.max_workers,
                out_path=Path(args.out) if args.out else None,
                save_to_vault=args.save_to_vault,
                db_path=Path(args.db) if args.db else None,
                worker_timeout=args.worker_timeout,
                dry_run=args.dry_run,
            )
            if args.json:
                print(json.dumps(result, indent=2))
            elif result["dry_run"]:
                print(f"[zenith-swarm research] Dry-run for topic: {result['topic']}")
                print(f"  Model:       {result['model']}")
                print(f"  Max workers: {result['max_workers']}")
                print(f"  Vault save:  {result['save_to_vault']}")
                for idx, angle in enumerate(result["angles"], start=1):
                    print(f"  {idx}. {angle}")
            else:
                print(result["report"])
                if result.get("out"):
                    print(f"\n[zenith-swarm] Report written to: {result['out']}", file=sys.stderr)
                if result.get("vault_path"):
                    print(f"[zenith-swarm] Saved to memory vault: {result['vault_path']}", file=sys.stderr)
            return 0 if result["ok"] else 1

        if args.command == "board":
            board = SwarmBoard(Path(args.db))
            seq_list: list[int] | None = None
            if args.seqs:
                seq_list = [int(tok.strip()) for tok in args.seqs.split(",") if tok.strip()]
            messages = board.read_board(
                since=args.since,
                swarm_id=args.swarm_id,
                limit=args.limit,
                seqs=seq_list,
            )
            if args.summary:
                compact = [
                    {
                        "seq": m["seq"],
                        "sender": m["sender"],
                        "kind": m["kind"],
                        "mentions": m["mentions"],
                        "excerpt": (
                            " ".join(str(m["body"]).split())[:97] + "..."
                            if len(" ".join(str(m["body"]).split())) > 100
                            else " ".join(str(m["body"]).split())
                        ),
                    }
                    for m in messages
                ]
                if args.json:
                    print(json.dumps({"db_path": str(board.db_path), "messages": compact}, indent=2))
                else:
                    print(_format_board(messages, summary=True))
            elif args.json:
                print(json.dumps({"db_path": str(board.db_path), "messages": messages}, indent=2))
            else:
                print(_format_board(messages, summary=False))
            return 0

        if args.command == "status":
            board = SwarmBoard(Path(args.db))
            st = board.status(swarm_id=args.swarm_id)
            if args.json:
                print(json.dumps(st, indent=2))
            else:
                print(_format_status(st))
            return 0

    except (OSError, subprocess.SubprocessError, sqlite3.Error, RuntimeError, ValueError, TypeError) as exc:
        print(f"[zenith-swarm] error: {exc}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
