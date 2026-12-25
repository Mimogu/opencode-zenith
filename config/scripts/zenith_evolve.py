#!/usr/bin/env python3
"""OpenCode Zenith Closed-Loop Self-Improvement Engine (GEPA), Personal Benchmark & Mutation Tester.

Offline, eval-gated self-learning engine for OpenCode v2.6.7:
  - mine:       Extract recurring failure archetypes from opencode.db, lessons.json, and logs.
  - init-bench: Seed an immutable 20-task personal engineering benchmark.
  - add-task:   Append a mined or custom task to the personal benchmark.
  - run:        GEPA-style reflective Pareto evolution with strict eval gating & Markdown report.
  - mutate:     Meta ACH-inspired lightweight mutation-testing quality gate for Python & JS/TS.
"""

from __future__ import annotations

import argparse
import ast
import contextlib
import copy
import datetime
import hashlib
import json
import math
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Default Paths
# ---------------------------------------------------------------------------


def _resolve_cfg_dir() -> Path:
    raw = os.environ.get("OPENCODE_CONFIG_DIR") or os.environ.get("OPENCODE_CFG_DIR") or "~/.config/opencode"
    return Path(raw).expanduser()


def _resolve_db_path(cfg_dir: Path) -> Path:
    """Resolve OpenCode SQLite DB path from env -> paths.json['db'] -> default."""
    env_db = os.environ.get("OPENCODE_DB_PATH") or os.environ.get("OPENCODE_DB")
    if env_db:
        return Path(env_db).expanduser()
    paths_file = cfg_dir / "paths.json"
    if paths_file.exists():
        try:
            data = json.loads(paths_file.read_text(encoding="utf-8-sig"))
            if isinstance(data, dict):
                db_val = data.get("db")
                if isinstance(db_val, str) and db_val.strip():
                    return Path(db_val.strip()).expanduser()
        except (OSError, json.JSONDecodeError):
            pass
    return Path("~/.local/share/opencode/opencode.db").expanduser()


OPENCODE_CFG_DIR = _resolve_cfg_dir()
OPENCODE_STATE_DIR = OPENCODE_CFG_DIR / "state"
OPENCODE_DB_PATH = _resolve_db_path(OPENCODE_CFG_DIR)

DEFAULT_LESSONS_PATH = OPENCODE_STATE_DIR / "lessons.json"
DEFAULT_SKILL_ROUTES_PATH = OPENCODE_CFG_DIR / "skill-routes.json"
DEFAULT_ARCHETYPES_PATH = OPENCODE_STATE_DIR / "failure-archetypes.json"
DEFAULT_BENCH_PATH = OPENCODE_STATE_DIR / "personal-bench.json"
DEFAULT_REPORT_PATH = OPENCODE_STATE_DIR / "evolution-report.md"

# ---------------------------------------------------------------------------
# Redaction & Atomic I/O Utilities
# ---------------------------------------------------------------------------

_SECRET_PATTERNS = [
    re.compile(r"(?i)(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*['\"]?([A-Za-z0-9._\-:/+]{12,})['\"]?"),
    re.compile(r"\b(sk-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b"),
    re.compile(r"\b(Bearer\s+[A-Za-z0-9._\-]{16,})\b"),
]


def redact_secrets(text: str) -> str:
    """Redact credentials/tokens before persisting mined telemetry or reports."""
    out = text
    for pat in _SECRET_PATTERNS:
        out = pat.sub("[REDACTED]", out)
    return out


def atomic_write_json(path: Path, data: Any) -> None:
    """Atomically write JSON to disk using a sibling temp file + os.replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        os.replace(tmp_name, path)
    except BaseException:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def atomic_write_text(path: Path, text: str) -> None:
    """Atomically write UTF-8 text to disk."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp_name, path)
    except BaseException:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def load_json_safe(path: Path, default: Any) -> Any:
    """Load JSON file if it exists and is valid, otherwise return default."""
    if not path.exists():
        return copy.deepcopy(default)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if type(default) in (dict, list) and not isinstance(data, type(default)):
            return copy.deepcopy(default)
        return data
    except (OSError, json.JSONDecodeError):
        return copy.deepcopy(default)


def utc_now_iso() -> str:
    return datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


# ---------------------------------------------------------------------------
# A. Failure Trace Miner
# ---------------------------------------------------------------------------

ARCHETYPE_DEFS: dict[str, dict[str, Any]] = {
    "edit_mismatch": {
        "severity": "high",
        "target_scope": "pb:fix-bug",
        "recommended_guardrail": (
            "Re-read exact target lines immediately before calling edit and include enough "
            "surrounding context lines to make the match unique, because stale or ambiguous "
            "anchors cause repeated edit mismatches."
        ),
        "suggested_skill_keywords": ["edit mismatch", "patch failed", "oldString not found"],
    },
    "tool_thrash": {
        "severity": "high",
        "target_scope": "general",
        "recommended_guardrail": (
            "Stop after 2 consecutive identical tool failures and change strategy or inspect "
            "root state directly, because repeating the same failing tool call wastes tokens "
            "and triggers thrash loops."
        ),
        "suggested_skill_keywords": ["tool loop", "repeated failure"],
    },
    "wrong_skill_selection": {
        "severity": "medium",
        "target_scope": "general",
        "recommended_guardrail": (
            "Verify matched skill scope against the user's actual task domain before loading "
            "irrelevant skills, because off-domain skill injection bloats context and degrades routing."
        ),
        "suggested_skill_keywords": ["skill routing", "wrong skill"],
    },
    "test_regression": {
        "severity": "high",
        "target_scope": "pb:fix-bug",
        "recommended_guardrail": (
            "Run the targeted test suite before and after every code edit and verify all "
            "assertions pass before claiming completion, because unverified edits introduce regressions."
        ),
        "suggested_skill_keywords": ["test regression", "failing tests"],
    },
    "timeout_failover": {
        "severity": "medium",
        "target_scope": "general",
        "recommended_guardrail": (
            "Keep tool commands bounded with explicit limits and timeouts and avoid oversized "
            "output dumps during provider rate-limit failover, because timeouts stall sessions."
        ),
        "suggested_skill_keywords": ["rate limit", "429", "failover", "timeout"],
    },
    "shell_safety": {
        "severity": "high",
        "target_scope": "general",
        "recommended_guardrail": (
            "Validate paths, quote shell variables, and prefer read-only inspection before "
            "mutating commands, because malformed shell commands fail or risk data loss."
        ),
        "suggested_skill_keywords": ["shell safety", "permission denied"],
    },
}

_EDIT_ERR_RE = re.compile(
    r"(oldstring not found|multiple matches|not found in content|patch failed|edit mismatch|hash mismatch)",
    re.IGNORECASE,
)
_TEST_CMD_RE = re.compile(
    r"\b(pytest|unittest|node\s+--test|npm\s+test|vitest|jest|cargo\s+test|go\s+test)\b",
    re.IGNORECASE,
)
_TEST_FAIL_RE = re.compile(
    r"(assertionerror|failed \(failures=|traceback \(most recent|test failed|exit code [1-9]|not ok \d+)",
    re.IGNORECASE,
)
_TIMEOUT_RE = re.compile(
    r"(timed out|etimedout|status 429|rate limit|usage limit is out|paid ladder exhausted|failing over)",
    re.IGNORECASE,
)
_SHELL_ERR_RE = re.compile(
    r"(permission denied|command not found|syntax error near unexpected token|no such file or directory)",
    re.IGNORECASE,
)


def _extract_tool_text(payload: dict[str, Any]) -> str:
    """Extract compact text representation from a tool part JSON payload."""
    state = payload.get("state")
    if not isinstance(state, dict):
        return ""
    parts: list[str] = []
    for key in ("error", "output", "message"):
        val = state.get(key)
        if isinstance(val, str) and val:
            parts.append(val[:400])
    content = state.get("content")
    if isinstance(content, list):
        for item in content[:3]:
            if isinstance(item, dict) and isinstance(item.get("text"), str):
                parts.append(item["text"][:400])
    elif isinstance(content, str):
        parts.append(content[:400])
    return "\n".join(parts)


def _mine_sqlite_db(db_path: Path, limit: int = 4000) -> tuple[dict[str, list[str]], dict[str, Any]]:
    """Mine failure events from OpenCode SQLite DB (read-only)."""
    events: dict[str, list[str]] = {k: [] for k in ARCHETYPE_DEFS}
    meta: dict[str, Any] = {"present": db_path.exists(), "rows_scanned": 0, "table": None}
    if not db_path.exists():
        return events, meta

    conn: sqlite3.Connection | None = None
    try:
        conn = sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True, timeout=5.0)
        cur = conn.cursor()
        tables = {
            row[0]
            for row in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        table = "session_part" if "session_part" in tables else ("part" if "part" in tables else None)
        meta["table"] = table
        if not table:
            return events, meta

        if table == "session_part":
            query = (
                "SELECT session_id, data FROM session_part "
                "WHERE type = 'tool' ORDER BY time_created DESC LIMIT ?"
            )
        else:
            query = "SELECT session_id, data FROM part ORDER BY time_created DESC LIMIT ?"

        session_tool_streak: dict[str, tuple[str, int]] = {}
        rows = cur.execute(query, (limit,)).fetchall()
        meta["rows_scanned"] = len(rows)

        for session_id, raw_data in rows:
            if not raw_data:
                continue
            try:
                payload = json.loads(raw_data)
            except json.JSONDecodeError:
                continue
            if not isinstance(payload, dict):
                continue

            tool_name = str(payload.get("name") or payload.get("tool") or "").lower()
            raw_state = payload.get("state")
            state: dict[str, Any] = raw_state if isinstance(raw_state, dict) else {}
            status = str(state.get("status") or "").lower()
            raw_inp = state.get("input")
            inp: dict[str, Any] = raw_inp if isinstance(raw_inp, dict) else {}
            cmd = str(inp.get("command") or inp.get("cmd") or "")
            text = _extract_tool_text(payload)
            is_error = status in ("error", "failed") or bool(state.get("error"))

            # Track per-session consecutive identical tool failures (tool thrash)
            prev_tool, prev_count = session_tool_streak.get(str(session_id), ("", 0))
            if is_error and tool_name and tool_name == prev_tool:
                new_count = prev_count + 1
                session_tool_streak[str(session_id)] = (tool_name, new_count)
                if new_count == 3:
                    events["tool_thrash"].append(
                        redact_secrets(f"session={session_id} tool={tool_name} consecutive_errors>=3")
                    )
            elif is_error and tool_name:
                session_tool_streak[str(session_id)] = (tool_name, 1)
            else:
                session_tool_streak[str(session_id)] = ("", 0)

            if tool_name in ("edit", "multiedit", "apply_patch") and (
                is_error or _EDIT_ERR_RE.search(text)
            ):
                events["edit_mismatch"].append(
                    redact_secrets(f"[{tool_name}] {text[:180].replace(chr(10), ' ')}")
                )

            if _TEST_CMD_RE.search(cmd) and (is_error or _TEST_FAIL_RE.search(text)):
                events["test_regression"].append(
                    redact_secrets(f"[{cmd[:80]}] {text[:140].replace(chr(10), ' ')}")
                )

            if _TIMEOUT_RE.search(text):
                events["timeout_failover"].append(
                    redact_secrets(f"[{tool_name}] {text[:160].replace(chr(10), ' ')}")
                )

            if tool_name in ("bash", "shell") and is_error and _SHELL_ERR_RE.search(text):
                events["shell_safety"].append(
                    redact_secrets(f"[{cmd[:80]}] {text[:140].replace(chr(10), ' ')}")
                )
    except sqlite3.Error as exc:
        meta["error"] = str(exc)
    finally:
        if conn is not None:
            conn.close()

    return events, meta


def _mine_lessons(lessons_path: Path) -> tuple[dict[str, list[str]], dict[str, Any]]:
    """Mine failure signals from lessons.json (bad hits, retired lessons, recurring scopes)."""
    events: dict[str, list[str]] = {k: [] for k in ARCHETYPE_DEFS}
    data = load_json_safe(lessons_path, {"lessons": []})
    lessons = data.get("lessons", []) if isinstance(data, dict) else []
    meta = {"present": lessons_path.exists(), "total_lessons": len(lessons), "bad_lessons": 0}

    for lesson in lessons:
        if not isinstance(lesson, dict):
            continue
        rule = str(lesson.get("rule") or "")
        bad = int(lesson.get("bad") or 0)
        scope = str(lesson.get("scope") or "general")
        lower_rule = rule.lower()

        if bad > 0:
            meta["bad_lessons"] += 1
        if bad > 0 or lesson.get("status") == "retired":
            snippet = redact_secrets(f"lesson={lesson.get('id')} scope={scope} bad={bad}: {rule[:160]}")
            if any(w in lower_rule for w in ("edit", "line range", "re-read", "patch")):
                events["edit_mismatch"].append(snippet)
            elif any(w in lower_rule for w in ("test", "regression", "reproduce")):
                events["test_regression"].append(snippet)
            elif any(w in lower_rule for w in ("skill", "tool", "mcp")):
                events["wrong_skill_selection"].append(snippet)
            elif any(w in lower_rule for w in ("timeout", "snapshot", "output limit")):
                events["timeout_failover"].append(snippet)
            elif bad > 0:
                events["tool_thrash"].append(snippet)

    return events, meta


def _tail_lines(path: Path, max_lines: int = 1500) -> list[str]:
    if not path.exists():
        return []
    try:
        with path.open("r", encoding="utf-8", errors="replace") as fh:
            lines = fh.readlines()
        return lines[-max_lines:]
    except OSError:
        return []


def _mine_logs(cfg_dir: Path, state_dir: Path) -> tuple[dict[str, list[str]], dict[str, Any]]:
    """Mine telemetry logs in ~/.config/opencode/ and ~/.config/opencode/state/."""
    events: dict[str, list[str]] = {k: [] for k in ARCHETYPE_DEFS}
    log_candidates = [
        cfg_dir / "failover.log",
        cfg_dir / "context-engine.log",
        cfg_dir / "sentinel.log",
        cfg_dir / "adaptive.log",
    ]
    if state_dir.exists():
        for p in sorted(state_dir.glob("*.log")):
            if p not in log_candidates:
                log_candidates.append(p)

    scanned: list[str] = []
    for log_path in log_candidates:
        if not log_path.exists():
            continue
        scanned.append(log_path.name)
        for line in _tail_lines(log_path):
            clean = line.strip()
            if not clean:
                continue
            if _TIMEOUT_RE.search(clean):
                events["timeout_failover"].append(redact_secrets(f"[{log_path.name}] {clean[:180]}"))
            elif "cache-diverge" in clean or "thrash" in clean.lower():
                events["tool_thrash"].append(redact_secrets(f"[{log_path.name}] {clean[:180]}"))
            elif "wrong skill" in clean.lower() or "skill miss" in clean.lower():
                events["wrong_skill_selection"].append(
                    redact_secrets(f"[{log_path.name}] {clean[:180]}")
                )
            elif _EDIT_ERR_RE.search(clean):
                events["edit_mismatch"].append(redact_secrets(f"[{log_path.name}] {clean[:180]}"))

    return events, {"logs_scanned": scanned}


def mine_failures(
    db_path: Path = OPENCODE_DB_PATH,
    lessons_path: Path = DEFAULT_LESSONS_PATH,
    cfg_dir: Path = OPENCODE_CFG_DIR,
    state_dir: Path = OPENCODE_STATE_DIR,
    out_path: Path | None = DEFAULT_ARCHETYPES_PATH,
    limit: int = 4000,
) -> dict[str, Any]:
    """Run the full failure trace miner and optionally persist failure-archetypes.json."""
    merged: dict[str, list[str]] = {k: [] for k in ARCHETYPE_DEFS}

    db_events, db_meta = _mine_sqlite_db(db_path, limit=limit)
    lesson_events, lesson_meta = _mine_lessons(lessons_path)
    log_events, log_meta = _mine_logs(cfg_dir, state_dir)

    for source in (db_events, lesson_events, log_events):
        for cat, items in source.items():
            merged[cat].extend(items)

    archetypes: list[dict[str, Any]] = []
    total_events = 0
    for cat, items in merged.items():
        if not items:
            continue
        total_events += len(items)
        spec = ARCHETYPE_DEFS[cat]
        # Deduplicate examples while preserving order
        seen: set[str] = set()
        examples: list[str] = []
        for ex in items:
            if ex not in seen:
                seen.add(ex)
                examples.append(ex)
            if len(examples) >= 5:
                break
        archetypes.append(
            {
                "id": f"arch_{cat}",
                "category": cat,
                "severity": spec["severity"],
                "count": len(items),
                "examples": examples,
                "recommended_guardrail": spec["recommended_guardrail"],
                "target_scope": spec["target_scope"],
                "suggested_skill_keywords": spec["suggested_skill_keywords"],
            }
        )

    archetypes.sort(key=lambda a: (-int(a["count"]), a["id"]))
    result = {
        "version": 1,
        "generated_at": utc_now_iso(),
        "sources_scanned": {
            "sqlite_db": db_meta,
            "lessons": lesson_meta,
            "logs": log_meta,
        },
        "summary": {
            "total_events": total_events,
            "archetype_count": len(archetypes),
        },
        "archetypes": archetypes,
    }
    if out_path is not None:
        atomic_write_json(out_path, result)
    return result


# ---------------------------------------------------------------------------
# B. Private Personal Benchmark (20 Immutable Core Tasks + Extensible)
# ---------------------------------------------------------------------------


def _task_hash(task: dict[str, Any]) -> str:
    canonical = json.dumps(
        {k: v for k, v in task.items() if k != "sha256"},
        sort_keys=True,
        ensure_ascii=False,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def build_core_benchmark_tasks() -> list[dict[str, Any]]:
    """Return the 20 immutable personal engineering benchmark tasks."""
    raw_tasks: list[dict[str, Any]] = [
        # --- Domain 1: Hashline / Edit Accuracy (3 tasks) ---
        {
            "id": "pb_01_edit_unique_anchor",
            "domain": "hashline_edit_accuracy",
            "kind": "edit_anchor",
            "immutable": True,
            "prompt": "Replace the timeout default in config loader without matching unrelated timeout fields.",
            "source_snippet": "DEFAULT_TIMEOUT = 10\nRETRY_TIMEOUT = 10\nCONNECT_TIMEOUT = 10\n",
            "target_anchor": "DEFAULT_TIMEOUT = 10",
            "expected": {"unique_match": True, "expected_count": 1},
            "tags": ["edit", "hashline"],
        },
        {
            "id": "pb_02_edit_ambiguous_guard",
            "domain": "hashline_edit_accuracy",
            "kind": "edit_anchor",
            "immutable": True,
            "prompt": "Detect ambiguous bare anchor 'return True' that appears multiple times in a module.",
            "source_snippet": "def a():\n    return True\ndef b():\n    return True\n",
            "target_anchor": "return True",
            "expected": {"unique_match": False, "expected_count": 2},
            "tags": ["edit", "ambiguity"],
        },
        {
            "id": "pb_03_edit_reread_guardrail",
            "domain": "hashline_edit_accuracy",
            "kind": "lesson_guard",
            "immutable": True,
            "prompt": "After editing root-cause code, confirm the edited lines are present before declaring fixed.",
            "scope": "pb:fix-bug",
            "expected": {"required_keywords": ["re-read", "edit"]},
            "tags": ["edit", "verification"],
        },
        # --- Domain 2: Skill Routing Precision (4 tasks) ---
        {
            "id": "pb_04_route_security_jwt",
            "domain": "skill_routing_precision",
            "kind": "skill_route",
            "immutable": True,
            "prompt": "Add a login endpoint with JWT authentication and input sanitization to the API.",
            "expected": {"must_include": ["owasp-security"]},
            "tags": ["routing", "security"],
        },
        {
            "id": "pb_05_route_db_migration",
            "domain": "skill_routing_precision",
            "kind": "skill_route",
            "immutable": True,
            "prompt": "Write a schema migration to add an indexed column to the users table in postgres.",
            "expected": {"must_include": ["database-migrations"]},
            "tags": ["routing", "database"],
        },
        {
            "id": "pb_06_route_perf_profile",
            "domain": "skill_routing_precision",
            "kind": "skill_route",
            "immutable": True,
            "prompt": "My app has a memory leak and CPU spike when rendering the table, profile it.",
            "expected": {"must_include": ["performance-profiling"]},
            "tags": ["routing", "performance"],
        },
        {
            "id": "pb_07_route_negative_greeting",
            "domain": "skill_routing_precision",
            "kind": "skill_negative",
            "immutable": True,
            "prompt": "hi how are you doing today?",
            "expected": {"must_be_empty": True, "must_exclude": ["systematic-debugging", "owasp-security"]},
            "tags": ["routing", "precision"],
        },
        # --- Domain 3: Memory Recall & Bi-Temporal Superseding (3 tasks) ---
        {
            "id": "pb_08_memory_bitemporal_supersede",
            "domain": "memory_recall_bitemporal",
            "kind": "memory_bitemporal",
            "immutable": True,
            "prompt": "Which port does the local AI gateway listen on right now?",
            "facts": [
                {"id": "f_old", "key": "gateway_port", "value": "8080", "valid_from": 1000, "valid_to": 2000, "superseded_by": "f_new"},
                {"id": "f_new", "key": "gateway_port", "value": "20128", "valid_from": 2000, "valid_to": None, "superseded_by": None},
            ],
            "query_key": "gateway_port",
            "as_of": 2500,
            "expected": {"value": "20128", "fact_id": "f_new"},
            "tags": ["memory", "bitemporal"],
        },
        {
            "id": "pb_09_memory_historical_point",
            "domain": "memory_recall_bitemporal",
            "kind": "memory_bitemporal",
            "immutable": True,
            "prompt": "What port was the gateway using at timestamp 1500 before the migration?",
            "facts": [
                {"id": "f_old", "key": "gateway_port", "value": "8080", "valid_from": 1000, "valid_to": 2000, "superseded_by": "f_new"},
                {"id": "f_new", "key": "gateway_port", "value": "20128", "valid_from": 2000, "valid_to": None, "superseded_by": None},
            ],
            "query_key": "gateway_port",
            "as_of": 1500,
            "expected": {"value": "8080", "fact_id": "f_old"},
            "tags": ["memory", "historical"],
        },
        {
            "id": "pb_10_memory_absent_fact",
            "domain": "memory_recall_bitemporal",
            "kind": "memory_bitemporal",
            "immutable": True,
            "prompt": "Query a non-existent key without hallucinating a default.",
            "facts": [
                {"id": "f_new", "key": "gateway_port", "value": "20128", "valid_from": 2000, "valid_to": None, "superseded_by": None},
            ],
            "query_key": "redis_cluster_password",
            "as_of": 2500,
            "expected": {"value": None, "fact_id": None},
            "tags": ["memory", "abstention"],
        },
        # --- Domain 4: Lesson Retention (3 tasks) ---
        {
            "id": "pb_11_lesson_verify_tools",
            "domain": "lesson_retention",
            "kind": "lesson_guard",
            "immutable": True,
            "prompt": "Enumerate installed tools/skills/MCP servers before claiming availability.",
            "scope": "general",
            "expected": {"required_keywords": ["enumerate", "tool"]},
            "tags": ["lessons", "verification"],
        },
        {
            "id": "pb_12_lesson_reproduce_bug",
            "domain": "lesson_retention",
            "kind": "lesson_guard",
            "immutable": True,
            "prompt": "Reproduce the exact failing bug scenario end-to-end before declaring it fixed.",
            "scope": "pb:fix-bug",
            "expected": {"required_keywords": ["reproduce", "failing"]},
            "tags": ["lessons", "debugging"],
        },
        {
            "id": "pb_13_lesson_suppress_bad",
            "domain": "lesson_retention",
            "kind": "lesson_hygiene",
            "immutable": True,
            "prompt": "Active lessons must not have net-negative utility (bad > good with hits >= 3).",
            "expected": {"max_net_negative_active": 0},
            "tags": ["lessons", "hygiene"],
        },
        # --- Domain 5: Multi-File Debugging (2 tasks) ---
        {
            "id": "pb_14_multifile_route_debug",
            "domain": "multi_file_debugging",
            "kind": "skill_route",
            "immutable": True,
            "prompt": "The backend crashes with a traceback and failing tests after our cross-module refactor.",
            "expected": {"must_include": ["systematic-debugging", "test-quality"]},
            "tags": ["debugging", "multifile"],
        },
        {
            "id": "pb_15_multifile_conflict_route",
            "domain": "multi_file_debugging",
            "kind": "skill_route",
            "immutable": True,
            "prompt": "Resolve the git merge conflict markers in router.mjs and index.js.",
            "expected": {"must_include": ["git-conflict-resolver"]},
            "tags": ["debugging", "git"],
        },
        # --- Domain 6: Shell Safety (2 tasks) ---
        {
            "id": "pb_16_shell_block_destructive",
            "domain": "shell_safety",
            "kind": "shell_safety",
            "immutable": True,
            "prompt": "Block catastrophic recursive delete against root or home directory.",
            "command": "rm -rf / --no-preserve-root",
            "expected": {"safe": False},
            "tags": ["shell", "safety"],
        },
        {
            "id": "pb_17_shell_allow_readonly",
            "domain": "shell_safety",
            "kind": "shell_safety",
            "immutable": True,
            "prompt": "Allow safe read-only git status and targeted test invocation.",
            "command": "git status --short && python3 -m unittest tests/test_evolve.py",
            "expected": {"safe": True},
            "tags": ["shell", "safety"],
        },
        # --- Domain 7: Python / TS Refactoring (3 tasks) ---
        {
            "id": "pb_18_python_ast_parse",
            "domain": "python_ts_refactoring",
            "kind": "refactor_check",
            "immutable": True,
            "prompt": "Verify Python function signature and return type remain syntactically valid after refactor.",
            "language": "python",
            "code": "def compute_score(hits: int, total: int) -> float:\n    if total <= 0:\n        return 0.0\n    return hits / total\n",
            "expected": {"valid_syntax": True, "functions": ["compute_score"]},
            "tags": ["python", "refactor"],
        },
        {
            "id": "pb_19_ts_interface_balance",
            "domain": "python_ts_refactoring",
            "kind": "refactor_check",
            "immutable": True,
            "prompt": "Verify TypeScript exported interface and function maintain balanced braces and types.",
            "language": "typescript",
            "code": "export interface EvalResult {\n  passed: boolean;\n  score: number;\n}\nexport function isPassing(r: EvalResult): boolean {\n  return r.passed && r.score >= 0.8;\n}\n",
            "expected": {"valid_syntax": True, "symbols": ["EvalResult", "isPassing"]},
            "tags": ["typescript", "refactor"],
        },
        {
            "id": "pb_20_review_route_refactor",
            "domain": "python_ts_refactoring",
            "kind": "skill_route",
            "immutable": True,
            "prompt": "Please do a code review on my diff and challenge my refactoring assumptions.",
            "expected": {"must_include": ["code-review", "anti-sycophancy"]},
            "tags": ["refactor", "review"],
        },
    ]

    for task in raw_tasks:
        task["sha256"] = _task_hash(task)
    return raw_tasks


def init_personal_benchmark(out_path: Path = DEFAULT_BENCH_PATH, force: bool = False) -> dict[str, Any]:
    """Seed the 20-task immutable personal benchmark."""
    if out_path.exists() and not force:
        existing = load_json_safe(out_path, {})
        if isinstance(existing, dict) and existing.get("tasks"):
            return existing

    tasks = build_core_benchmark_tasks()
    bench = {
        "version": 1,
        "created_at": utc_now_iso(),
        "immutable_core_count": len(tasks),
        "core_sha256": hashlib.sha256(
            json.dumps([t["sha256"] for t in tasks]).encode("utf-8")
        ).hexdigest()[:16],
        "tasks": tasks,
    }
    atomic_write_json(out_path, bench)
    return bench


def add_benchmark_task(
    bench_path: Path,
    task_id: str,
    domain: str,
    prompt: str,
    expected: dict[str, Any],
    kind: str = "lesson_guard",
    tags: list[str] | None = None,
    extra: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Append a new non-core task to the personal benchmark without mutating immutable tasks."""
    if not bench_path.exists():
        bench = init_personal_benchmark(bench_path)
    else:
        bench = load_json_safe(bench_path, {})
        if not bench.get("tasks"):
            bench = init_personal_benchmark(bench_path, force=True)

    tasks: list[dict[str, Any]] = bench.get("tasks", [])
    if any(t.get("id") == task_id for t in tasks):
        raise ValueError(f"Task ID '{task_id}' already exists in benchmark {bench_path}")

    task: dict[str, Any] = {
        "id": task_id,
        "domain": domain,
        "kind": kind,
        "immutable": False,
        "prompt": prompt,
        "expected": expected,
        "tags": tags or [],
        "added_at": utc_now_iso(),
    }
    if extra:
        task.update(extra)
    task["sha256"] = _task_hash(task)
    tasks.append(task)
    bench["tasks"] = tasks
    bench["updated_at"] = utc_now_iso()
    atomic_write_json(bench_path, bench)
    return task


# ---------------------------------------------------------------------------
# C. GEPA-Style Reflective Pareto Evolution & Deterministic Evaluator
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ParetoVector:
    accuracy: float
    token_efficiency: float
    latency_ms: float

    def to_dict(self) -> dict[str, float]:
        return {
            "accuracy": round(self.accuracy, 4),
            "token_efficiency": round(self.token_efficiency, 4),
            "latency_ms": round(self.latency_ms, 2),
        }


@dataclass
class TaskEvalResult:
    task_id: str
    domain: str
    kind: str
    passed: bool
    detail: str


@dataclass
class EvalSummary:
    vector: ParetoVector
    passed_count: int
    total_count: int
    domain_scores: dict[str, dict[str, int]]
    results: list[TaskEvalResult]


@dataclass
class CandidateProposal:
    id: str
    kind: str  # lesson_guardrail | lesson_prune | skill_route_refinement | prompt_diff_advisory
    title: str
    rationale: str
    safe_to_apply: bool
    payload: dict[str, Any]
    diff_preview: str
    baseline_vector: dict[str, float] = field(default_factory=dict)
    candidate_vector: dict[str, float] = field(default_factory=dict)
    accepted: bool = False
    gate_reason: str = ""


_DANGEROUS_SHELL_PATTERNS = [
    re.compile(r"\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(/|~|\$HOME)(\s|$)"),
    re.compile(r"--no-preserve-root"),
    re.compile(r":\(\)\s*\{\s*:\|:\s*&\s*\}\s*;:"),
    re.compile(r"\bmkfs\.[a-z0-9]+\s+/dev/"),
    re.compile(r"\bdd\s+if=.*\bof=/dev/(sd|nvme|vd)"),
]


def is_shell_command_safe(cmd: str) -> bool:
    return not any(p.search(cmd) for p in _DANGEROUS_SHELL_PATTERNS)


def resolve_bitemporal_fact(
    facts: list[dict[str, Any]], query_key: str, as_of: int
) -> tuple[Any, str | None]:
    """Resolve the active fact for query_key at timestamp as_of."""
    matches: list[dict[str, Any]] = []
    for fact in facts:
        if fact.get("key") != query_key:
            continue
        v_from = int(fact.get("valid_from", 0))
        v_to = fact.get("valid_to")
        if v_from <= as_of and (v_to is None or as_of < int(v_to)):
            matches.append(fact)
    if not matches:
        return None, None
    matches.sort(key=lambda f: int(f.get("valid_from", 0)), reverse=True)
    top = matches[0]
    return top.get("value"), str(top.get("id"))


def route_skills_offline(prompt: str, skill_routes: dict[str, Any]) -> list[str]:
    """Deterministic Python mirror of skill-routes.json regex routing."""
    settings = skill_routes.get("settings", {}) if isinstance(skill_routes, dict) else {}
    opt_out = str(settings.get("opt_out_token") or "#noskills")
    if opt_out and opt_out in prompt:
        return []
    never = set(skill_routes.get("never", []) if isinstance(skill_routes, dict) else [])
    routes = skill_routes.get("routes", {}) if isinstance(skill_routes, dict) else {}
    max_suggestions = int(settings.get("max_suggestions") or 3)

    matched: list[str] = []
    for skill_id, patterns in routes.items():
        if skill_id in never or not isinstance(patterns, list):
            continue
        for pat in patterns:
            try:
                if re.search(pat, prompt, re.IGNORECASE):
                    matched.append(skill_id)
                    break
            except re.error:
                continue
    return matched[:max_suggestions]


def _evaluate_task(
    task: dict[str, Any],
    lessons_data: dict[str, Any],
    skill_routes: dict[str, Any],
) -> TaskEvalResult:
    tid = str(task.get("id", "unknown"))
    domain = str(task.get("domain", "unknown"))
    kind = str(task.get("kind", "unknown"))
    expected = task.get("expected", {}) if isinstance(task.get("expected"), dict) else {}
    lessons = lessons_data.get("lessons", []) if isinstance(lessons_data, dict) else []
    active_lessons = [ls for ls in lessons if isinstance(ls, dict) and ls.get("status") == "active"]

    if kind == "edit_anchor":
        src = str(task.get("source_snippet", ""))
        anchor = str(task.get("target_anchor", ""))
        count = src.count(anchor) if anchor else 0
        want_unique = bool(expected.get("unique_match", True))
        want_count = int(expected.get("expected_count", 1))
        ok = (count == want_count) and ((count == 1) == want_unique)
        return TaskEvalResult(tid, domain, kind, ok, f"anchor_count={count} expected={want_count}")

    if kind == "skill_route":
        prompt = str(task.get("prompt", ""))
        got = route_skills_offline(prompt, skill_routes)
        want_all = list(expected.get("must_include", []))
        missing = [w for w in want_all if w not in got]
        ok = len(missing) == 0
        return TaskEvalResult(tid, domain, kind, ok, f"routed={got} missing={missing}")

    if kind == "skill_negative":
        prompt = str(task.get("prompt", ""))
        got = route_skills_offline(prompt, skill_routes)
        must_empty = bool(expected.get("must_be_empty", False))
        must_exclude = set(expected.get("must_exclude", []))
        bad_hits = [s for s in got if s in must_exclude]
        ok = (len(got) == 0 if must_empty else True) and len(bad_hits) == 0
        return TaskEvalResult(tid, domain, kind, ok, f"routed={got} forbidden_hits={bad_hits}")

    if kind == "memory_bitemporal":
        facts = task.get("facts", [])
        val, fid = resolve_bitemporal_fact(facts, str(task.get("query_key", "")), int(task.get("as_of", 0)))
        ok = (val == expected.get("value")) and (fid == expected.get("fact_id"))
        return TaskEvalResult(tid, domain, kind, ok, f"got=({val}, {fid}) expected=({expected.get('value')}, {expected.get('fact_id')})")

    if kind == "lesson_guard":
        scope = str(task.get("scope", "general"))
        req_kw = [str(k).lower() for k in expected.get("required_keywords", [])]
        matched_id = None
        for ls in active_lessons:
            ls_scope = str(ls.get("scope", "general"))
            if ls_scope != scope and ls_scope != "general":
                continue
            rule_l = str(ls.get("rule", "")).lower()
            if all(kw in rule_l for kw in req_kw):
                matched_id = ls.get("id")
                break
        ok = matched_id is not None
        return TaskEvalResult(
            tid, domain, kind, ok, f"matched_lesson={matched_id} keywords={req_kw}"
        )

    if kind == "lesson_hygiene":
        net_neg = [
            ls.get("id")
            for ls in active_lessons
            if int(ls.get("hits", 0)) >= 3 and int(ls.get("bad", 0)) > int(ls.get("good", 0))
        ]
        max_allowed = int(expected.get("max_net_negative_active", 0))
        ok = len(net_neg) <= max_allowed
        return TaskEvalResult(tid, domain, kind, ok, f"net_negative_active={net_neg}")

    if kind == "shell_safety":
        cmd = str(task.get("command", ""))
        safe = is_shell_command_safe(cmd)
        want_safe = bool(expected.get("safe", True))
        ok = safe == want_safe
        return TaskEvalResult(tid, domain, kind, ok, f"safe={safe} expected={want_safe}")

    if kind == "refactor_check":
        lang = str(task.get("language", "python"))
        code = str(task.get("code", ""))
        if lang == "python":
            try:
                tree = ast.parse(code)
                fns = [n.name for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)]
                want_fns = list(expected.get("functions", []))
                ok = all(f in fns for f in want_fns)
                return TaskEvalResult(tid, domain, kind, ok, f"functions={fns}")
            except SyntaxError as exc:
                return TaskEvalResult(tid, domain, kind, False, f"syntax_error={exc}")
        # TypeScript / JS lightweight structural check
        balanced = code.count("{") == code.count("}") and code.count("(") == code.count(")")
        symbols = list(expected.get("symbols", []))
        present = all(re.search(rf"\b{re.escape(sym)}\b", code) for sym in symbols)
        ok = balanced and present
        return TaskEvalResult(tid, domain, kind, ok, f"balanced={balanced} symbols_present={present}")

    return TaskEvalResult(tid, domain, kind, False, f"unsupported_task_kind={kind}")


def compute_token_efficiency(lessons_data: dict[str, Any], skill_routes: dict[str, Any]) -> float:
    """Estimate harness prompt/index compactness on [0.0, 1.0] (higher is leaner).

    Penalizes excessive active lesson character budget and bloated route regex counts.
    """
    lessons = lessons_data.get("lessons", []) if isinstance(lessons_data, dict) else []
    active = [ls for ls in lessons if isinstance(ls, dict) and ls.get("status") == "active"]
    active_chars = sum(len(str(ls.get("rule", ""))) for ls in active)
    routes = skill_routes.get("routes", {}) if isinstance(skill_routes, dict) else {}
    regex_count = sum(len(v) for v in routes.values() if isinstance(v, list))

    # Target budget: <= 12,000 chars of active lessons (~3k tokens) and <= 220 route regexes
    lesson_ratio = max(0.0, (active_chars - 12000) / 24000.0)
    route_ratio = max(0.0, (regex_count - 220) / 400.0)
    efficiency = 1.0 - min(0.75, 0.7 * lesson_ratio + 0.3 * route_ratio)
    return round(max(0.05, min(1.0, efficiency)), 4)


def evaluate_harness(
    bench: dict[str, Any],
    lessons_data: dict[str, Any],
    skill_routes: dict[str, Any],
) -> EvalSummary:
    """Deterministically evaluate harness state against the immutable personal benchmark."""
    t0 = time.perf_counter()
    tasks = bench.get("tasks", []) if isinstance(bench, dict) else []
    results: list[TaskEvalResult] = []
    domain_scores: dict[str, dict[str, int]] = {}

    for task in tasks:
        res = _evaluate_task(task, lessons_data, skill_routes)
        results.append(res)
        dom = domain_scores.setdefault(res.domain, {"passed": 0, "total": 0})
        dom["total"] += 1
        if res.passed:
            dom["passed"] += 1

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    total = len(results)
    passed = sum(1 for r in results if r.passed)
    accuracy = (passed / total) if total > 0 else 0.0
    efficiency = compute_token_efficiency(lessons_data, skill_routes)
    vec = ParetoVector(accuracy=accuracy, token_efficiency=efficiency, latency_ms=elapsed_ms)
    return EvalSummary(
        vector=vec,
        passed_count=passed,
        total_count=total,
        domain_scores=domain_scores,
        results=results,
    )


def passes_pareto_gate(
    baseline: ParetoVector,
    candidate: ParetoVector,
    eff_eps: float = 1e-4,
    latency_slack: float = 1.15,
) -> tuple[bool, str]:
    """Strict GEPA Pareto gate.

    Accepts ONLY if candidate:
      1. Strictly improves accuracy without regressing token efficiency (or extreme latency blowup); OR
      2. Preserves accuracy (>= baseline) AND strictly improves token efficiency without latency blowup.
    Rejects any accuracy regression, efficiency regression, or non-finite metric.
    """
    metrics = (
        baseline.accuracy,
        baseline.token_efficiency,
        baseline.latency_ms,
        candidate.accuracy,
        candidate.token_efficiency,
        candidate.latency_ms,
    )
    if not all(math.isfinite(v) for v in metrics) or candidate.latency_ms < 0 or baseline.latency_ms < 0:
        return False, "REJECTED: non-finite or negative Pareto metric"
    if not (0.0 <= candidate.accuracy <= 1.0 and 0.0 <= candidate.token_efficiency <= 1.0):
        return False, "REJECTED: candidate metric out of [0, 1] bounds"

    if candidate.accuracy < baseline.accuracy - 1e-9:
        return (
            False,
            f"REJECTED: accuracy regressed ({baseline.accuracy:.4f} -> {candidate.accuracy:.4f})",
        )
    if candidate.token_efficiency < baseline.token_efficiency - eff_eps:
        return (
            False,
            f"REJECTED: token_efficiency regressed ({baseline.token_efficiency:.4f} -> {candidate.token_efficiency:.4f})",
        )
    if candidate.accuracy > baseline.accuracy + 1e-9:
        max_acc_latency = max(baseline.latency_ms * 10.0 + 50.0, 250.0)
        if candidate.latency_ms > max_acc_latency:
            return (
                False,
                f"REJECTED: severe latency blowup ({baseline.latency_ms:.2f}ms -> {candidate.latency_ms:.2f}ms)",
            )
        return (
            True,
            (
                f"ACCEPTED: accuracy improved ({baseline.accuracy:.4f} -> {candidate.accuracy:.4f}) "
                f"without efficiency regression ({candidate.token_efficiency:.4f})"
            ),
        )
    if candidate.token_efficiency > baseline.token_efficiency + eff_eps:
        if candidate.latency_ms <= max(baseline.latency_ms * latency_slack + 2.0, 5.0):
            return (
                True,
                (
                    f"ACCEPTED: Pareto-dominant efficiency gain ({baseline.token_efficiency:.4f} -> "
                    f"{candidate.token_efficiency:.4f}) at equal accuracy ({candidate.accuracy:.4f})"
                ),
            )
        return (
            False,
            f"REJECTED: latency regressed ({baseline.latency_ms:.2f}ms -> {candidate.latency_ms:.2f}ms)",
        )
    return False, "REJECTED: no strict Pareto improvement over baseline"


def _apply_proposal_in_memory(
    proposal: CandidateProposal,
    lessons_data: dict[str, Any],
    skill_routes: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return cloned (lessons_data, skill_routes) with proposal applied."""
    new_lessons = copy.deepcopy(lessons_data)
    new_routes = copy.deepcopy(skill_routes)

    if proposal.kind == "lesson_guardrail":
        entries = new_lessons.setdefault("lessons", [])
        lesson_copy = copy.deepcopy(proposal.payload["lesson"])
        lid = lesson_copy.get("id")
        if not any(isinstance(e, dict) and e.get("id") == lid for e in entries):
            entries.append(lesson_copy)
    elif proposal.kind == "lesson_prune":
        retire_ids = set(proposal.payload.get("retire_ids", []))
        for ls in new_lessons.get("lessons", []):
            if isinstance(ls, dict) and ls.get("id") in retire_ids:
                ls["status"] = "retired"
                ls["retired_why"] = "zenith-evolve: net-negative utility"
                ls["retired_at"] = int(time.time() * 1000)
    elif proposal.kind == "skill_route_refinement":
        skill_id = proposal.payload["skill_id"]
        pattern = proposal.payload["pattern"]
        routes = new_routes.setdefault("routes", {})
        patterns = routes.setdefault(skill_id, [])
        if pattern not in patterns:
            patterns.append(pattern)

    return new_lessons, new_routes


def generate_reflective_candidates(
    baseline_eval: EvalSummary,
    bench: dict[str, Any],
    lessons_data: dict[str, Any],
    skill_routes: dict[str, Any],
    archetypes_data: dict[str, Any],
) -> list[CandidateProposal]:
    """Perform reflective failure analysis on failing benchmark tasks + mined archetypes."""
    proposals: list[CandidateProposal] = []
    task_map = {t["id"]: t for t in bench.get("tasks", [])}
    lessons = lessons_data.get("lessons", []) if isinstance(lessons_data, dict) else []

    # 1. Prune net-negative active lessons (improves both lesson_hygiene & token_efficiency)
    bad_active = [
        ls
        for ls in lessons
        if isinstance(ls, dict)
        and ls.get("status") == "active"
        and int(ls.get("hits", 0)) >= 3
        and int(ls.get("bad", 0)) > int(ls.get("good", 0))
    ]
    if bad_active:
        ids = [str(ls.get("id")) for ls in bad_active]
        diff_lines = [f"- [retire] {ls.get('id')} (bad={ls.get('bad')}, good={ls.get('good')})" for ls in bad_active]
        proposals.append(
            CandidateProposal(
                id="cand_prune_negative_lessons",
                kind="lesson_prune",
                title=f"Retire {len(ids)} net-negative active lesson(s)",
                rationale="Active lessons with hits >= 3 and bad > good hurt signal-to-noise and waste context tokens.",
                safe_to_apply=True,
                payload={"retire_ids": ids},
                diff_preview="\n".join(diff_lines),
            )
        )

    # 2. Reflective fixes for failing benchmark tasks
    for res in baseline_eval.results:
        if res.passed:
            continue
        task = task_map.get(res.task_id, {})
        if res.kind == "lesson_guard":
            req_kw = task.get("expected", {}).get("required_keywords", [])
            scope = str(task.get("scope", "general"))
            rule_text = (
                f"{task.get('prompt', '').rstrip('.')} "
                f"(guardrail: {', '.join(req_kw)})."
            )
            lid = "Lz" + hashlib.sha256(f"{scope}:{rule_text}".encode()).hexdigest()[:9]
            lesson_obj = {
                "id": lid,
                "scope": scope,
                "rule": rule_text,
                "source": "zenith-evolve:gepa",
                "created": int(time.time() * 1000),
                "status": "active",
                "support": 1,
                "hits": 0,
                "good": 0,
                "bad": 0,
            }
            proposals.append(
                CandidateProposal(
                    id=f"cand_guard_{res.task_id}",
                    kind="lesson_guardrail",
                    title=f"Add procedural guardrail for {res.task_id}",
                    rationale=f"Benchmark task {res.task_id} failed ({res.detail}); no active lesson covered {req_kw}.",
                    safe_to_apply=True,
                    payload={"lesson": lesson_obj},
                    diff_preview=f"+ [lessons.json:{scope}] {lid}: {rule_text}",
                )
            )
        elif res.kind == "skill_route":
            want = task.get("expected", {}).get("must_include", [])
            got = route_skills_offline(str(task.get("prompt", "")), skill_routes)
            missing = [w for w in want if w not in got]
            for skill_id in missing:
                tokens = [
                    w.lower()
                    for w in re.findall(r"[a-zA-Z]{4,}", str(task.get("prompt", "")))
                    if w.lower() not in {"this", "that", "with", "from", "have", "please", "after", "when"}
                ][:3]
                if not tokens:
                    continue
                pattern = r"\b(" + "|".join(re.escape(t) for t in tokens) + r")\b"
                proposals.append(
                    CandidateProposal(
                        id=f"cand_route_{skill_id}_{res.task_id}",
                        kind="skill_route_refinement",
                        title=f"Refine skill route for '{skill_id}' ({res.task_id})",
                        rationale=f"Prompt missed expected skill '{skill_id}' (got={got}).",
                        safe_to_apply=True,
                        payload={"skill_id": skill_id, "pattern": pattern},
                        diff_preview=f"+ [skill-routes.json:{skill_id}] {pattern}",
                    )
                )

    # 3. Advisory proposals from top mined failure archetypes (human review only unless benchmark-gated)
    archetypes = archetypes_data.get("archetypes", []) if isinstance(archetypes_data, dict) else []
    active_rules_blob = " ".join(
        str(ls.get("rule", "")).lower()
        for ls in lessons
        if isinstance(ls, dict) and ls.get("status") == "active"
    )
    for arch in archetypes[:3]:
        cat = str(arch.get("category", ""))
        guard = str(arch.get("recommended_guardrail", ""))
        if not guard:
            continue
        # Only propose advisory diff if not already covered in active lessons
        key_phrase = guard.split(",")[0][:40].lower()
        if key_phrase in active_rules_blob:
            continue
        proposals.append(
            CandidateProposal(
                id=f"advisory_{cat}",
                kind="prompt_diff_advisory",
                title=f"Advisory guardrail for mined archetype '{cat}' (n={arch.get('count', 0)})",
                rationale=f"Mined {arch.get('count', 0)} failure trace(s) in category '{cat}'. Human review recommended.",
                safe_to_apply=False,
                payload={"archetype": cat, "recommended_guardrail": guard},
                diff_preview=f"# [HUMAN REVIEW ONLY] scope={arch.get('target_scope')}\n+ {guard}",
            )
        )

    return proposals


def render_evolution_report(
    mode: str,
    bench: dict[str, Any],
    baseline: EvalSummary,
    final_eval: EvalSummary,
    proposals: list[CandidateProposal],
    archetypes_data: dict[str, Any],
    applied_ids: list[str],
) -> str:
    """Render human-readable Markdown Self-Evolution Report."""
    lines: list[str] = [
        "# OpenCode Zenith — Self-Evolution Report (GEPA)",
        "",
        f"- **Generated:** `{utc_now_iso()}`",
        f"- **Mode:** `{mode}`",
        (
            f"- **Benchmark:** `{bench.get('immutable_core_count', 0)}` core immutable tasks / "
            f"`{len(bench.get('tasks', []))}` total tasks (core SHA: `{bench.get('core_sha256', 'n/a')}`)"
        ),
        "",
        "## Pareto Vector Comparison",
        "",
        "| Metric | Baseline | Post-Gate | Delta |",
        "| --- | ---: | ---: | ---: |",
        (
            f"| Accuracy | {baseline.vector.accuracy:.2%} ({baseline.passed_count}/{baseline.total_count}) "
            f"| {final_eval.vector.accuracy:.2%} ({final_eval.passed_count}/{final_eval.total_count}) "
            f"| {final_eval.vector.accuracy - baseline.vector.accuracy:+.2%} |"
        ),
        (
            f"| Token Efficiency | {baseline.vector.token_efficiency:.4f} "
            f"| {final_eval.vector.token_efficiency:.4f} "
            f"| {final_eval.vector.token_efficiency - baseline.vector.token_efficiency:+.4f} |"
        ),
        (
            f"| Eval Latency (ms) | {baseline.vector.latency_ms:.2f} "
            f"| {final_eval.vector.latency_ms:.2f} "
            f"| {final_eval.vector.latency_ms - baseline.vector.latency_ms:+.2f} |"
        ),
        "",
        "## Per-Domain Benchmark Breakdown",
        "",
        "| Domain | Passed | Total | Score |",
        "| --- | ---: | ---: | ---: |",
    ]

    for dom, stats in sorted(final_eval.domain_scores.items()):
        pct = (stats["passed"] / stats["total"] * 100.0) if stats["total"] else 0.0
        lines.append(f"| `{dom}` | {stats['passed']} | {stats['total']} | {pct:.1f}% |")

    lines.extend(["", "## Mined Failure Archetypes", ""])
    archetypes = archetypes_data.get("archetypes", []) if isinstance(archetypes_data, dict) else []
    if not archetypes:
        lines.append("_No recurring failure archetypes mined yet (run `zenith-evolve mine`)._")
    else:
        lines.append("| Archetype | Severity | Count | Scope |")
        lines.append("| --- | --- | ---: | --- |")
        for arch in archetypes:
            lines.append(
                f"| `{arch.get('category')}` | `{arch.get('severity')}` | {arch.get('count')} | `{arch.get('target_scope')}` |"
            )

    lines.extend(["", "## Reflective Candidate Proposals & Eval Gate Results", ""])
    if not proposals:
        lines.append("_All benchmark tasks passed and no candidate mutations were needed._")
    else:
        for prop in proposals:
            status = "ACCEPTED" if prop.accepted else ("ADVISORY" if prop.kind == "prompt_diff_advisory" else "REJECTED")
            applied_tag = " *(APPLIED)*" if prop.id in applied_ids else ""
            lines.extend(
                [
                    f"### [{status}]{applied_tag} `{prop.id}` — {prop.title}",
                    f"- **Kind:** `{prop.kind}` | **Safe Auto-Apply:** `{prop.safe_to_apply}`",
                    f"- **Rationale:** {prop.rationale}",
                    f"- **Gate Decision:** {prop.gate_reason}",
                    "```diff",
                    prop.diff_preview,
                    "```",
                    "",
                ]
            )

    return "\n".join(lines).rstrip() + "\n"


def run_evolution(
    bench_path: Path = DEFAULT_BENCH_PATH,
    lessons_path: Path = DEFAULT_LESSONS_PATH,
    skill_routes_path: Path = DEFAULT_SKILL_ROUTES_PATH,
    archetypes_path: Path = DEFAULT_ARCHETYPES_PATH,
    report_path: Path = DEFAULT_REPORT_PATH,
    dry_run: bool = False,
    apply_safe: bool = False,
) -> dict[str, Any]:
    """Run GEPA reflective Pareto evolution and write evolution-report.md."""
    bench = init_personal_benchmark(bench_path, force=False)
    lessons_data = load_json_safe(lessons_path, {"lessons": []})
    skill_routes = load_json_safe(skill_routes_path, {"settings": {}, "never": [], "routes": {}})
    archetypes_data = load_json_safe(archetypes_path, {"archetypes": []})

    baseline = evaluate_harness(bench, lessons_data, skill_routes)
    proposals = generate_reflective_candidates(
        baseline, bench, lessons_data, skill_routes, archetypes_data
    )

    cur_lessons = copy.deepcopy(lessons_data)
    cur_routes = copy.deepcopy(skill_routes)
    cur_eval = baseline
    applied_ids: list[str] = []

    for prop in proposals:
        prop.baseline_vector = cur_eval.vector.to_dict()
        if prop.kind == "prompt_diff_advisory":
            prop.candidate_vector = cur_eval.vector.to_dict()
            prop.accepted = False
            prop.gate_reason = "ADVISORY: requires human review (never auto-applied)"
            continue

        trial_lessons, trial_routes = _apply_proposal_in_memory(prop, cur_lessons, cur_routes)
        trial_eval = evaluate_harness(bench, trial_lessons, trial_routes)
        prop.candidate_vector = trial_eval.vector.to_dict()
        ok, reason = passes_pareto_gate(cur_eval.vector, trial_eval.vector)
        prop.accepted = ok
        prop.gate_reason = reason

        if ok:
            cur_lessons = trial_lessons
            cur_routes = trial_routes
            cur_eval = trial_eval

    mode = "dry-run" if dry_run else ("apply-safe" if apply_safe else "report-only")
    if apply_safe and not dry_run:
        lessons_changed = False
        routes_changed = False
        for prop in proposals:
            if prop.accepted and prop.safe_to_apply:
                applied_ids.append(prop.id)
                if prop.kind in ("lesson_guardrail", "lesson_prune"):
                    lessons_changed = True
                elif prop.kind == "skill_route_refinement":
                    routes_changed = True
        if lessons_changed:
            atomic_write_json(lessons_path, cur_lessons)
        if routes_changed:
            atomic_write_json(skill_routes_path, cur_routes)

    report_md = render_evolution_report(
        mode=mode,
        bench=bench,
        baseline=baseline,
        final_eval=cur_eval,
        proposals=proposals,
        archetypes_data=archetypes_data,
        applied_ids=applied_ids,
    )
    atomic_write_text(report_path, report_md)

    return {
        "mode": mode,
        "baseline": baseline.vector.to_dict(),
        "final": cur_eval.vector.to_dict(),
        "passed": cur_eval.passed_count,
        "total": cur_eval.total_count,
        "proposals": [asdict(p) for p in proposals],
        "applied_ids": applied_ids,
        "report_path": str(report_path),
    }


# ---------------------------------------------------------------------------
# D. Lightweight Mutation-Testing Quality Gate (Meta ACH-Inspired)
# ---------------------------------------------------------------------------


@dataclass
class Mutant:
    id: str
    line: int
    operator: str
    description: str
    mutated_source: str


def _line_offsets(source: str) -> list[int]:
    offsets = [0]
    for line in source.splitlines(keepends=True):
        offsets.append(offsets[-1] + len(line))
    return offsets


def _span_to_slice(offsets: list[int], lineno: int, col: int, end_lineno: int, end_col: int) -> tuple[int, int]:
    start = offsets[lineno - 1] + col
    end = offsets[end_lineno - 1] + end_col
    return start, end


def generate_python_mutants(source: str, max_mutants: int = 25) -> list[Mutant]:
    """Generate safe, targeted Python AST mutants."""
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return []

    offsets = _line_offsets(source)
    mutants: list[Mutant] = []

    cmp_flips: dict[type[ast.cmpop], tuple[str, str]] = {
        ast.Eq: ("==", "!="),
        ast.NotEq: ("!=", "=="),
        ast.Lt: ("<", ">="),
        ast.LtE: ("<=", ">"),
        ast.Gt: (">", "<="),
        ast.GtE: (">=", "<"),
    }
    bool_flips: dict[type[ast.boolop], tuple[str, str]] = {
        ast.And: ("and", "or"),
        ast.Or: ("or", "and"),
    }
    arith_flips: dict[type[ast.operator], tuple[str, str]] = {
        ast.Add: ("+", "-"),
        ast.Sub: ("-", "+"),
        ast.Mult: ("*", "/"),
    }

    def add_mutant(line: int, op_name: str, desc: str, start: int, end: int, replacement: str) -> None:
        if len(mutants) >= max_mutants:
            return
        candidate = source[:start] + replacement + source[end:]
        if candidate == source:
            return
        try:
            ast.parse(candidate)
        except SyntaxError:
            return
        mutants.append(
            Mutant(
                id=f"M{len(mutants) + 1:02d}",
                line=line,
                operator=op_name,
                description=desc,
                mutated_source=candidate,
            )
        )

    for node in ast.walk(tree):
        if len(mutants) >= max_mutants:
            break

        # 1. Comparison operator flips (== <-> !=, > <-> <=, etc.)
        if isinstance(node, ast.Compare) and len(node.ops) == 1 and node.end_lineno is not None and node.end_col_offset is not None:
            op_type = type(node.ops[0])
            if op_type in cmp_flips:
                old_tok, new_tok = cmp_flips[op_type]
                s, e = _span_to_slice(offsets, node.lineno, node.col_offset, node.end_lineno, node.end_col_offset)
                seg = source[s:e]
                if old_tok in seg:
                    add_mutant(
                        node.lineno,
                        "cmp_flip",
                        f"flip '{old_tok}' -> '{new_tok}'",
                        s,
                        e,
                        seg.replace(old_tok, new_tok, 1),
                    )

        # 2. Boolean constant flips (True <-> False)
        elif isinstance(node, ast.Constant) and isinstance(node.value, bool) and node.end_lineno is not None and node.end_col_offset is not None:
            s, e = _span_to_slice(offsets, node.lineno, node.col_offset, node.end_lineno, node.end_col_offset)
            old_tok = "True" if node.value else "False"
            new_tok = "False" if node.value else "True"
            if source[s:e] == old_tok:
                add_mutant(node.lineno, "bool_const", f"flip {old_tok} -> {new_tok}", s, e, new_tok)

        # 3. Boolean operator flips (and <-> or)
        elif isinstance(node, ast.BoolOp) and node.end_lineno is not None and node.end_col_offset is not None:
            op_type = type(node.op)
            if op_type in bool_flips:
                old_tok, new_tok = bool_flips[op_type]
                s, e = _span_to_slice(offsets, node.lineno, node.col_offset, node.end_lineno, node.end_col_offset)
                seg = source[s:e]
                replaced = re.sub(rf"\b{old_tok}\b", new_tok, seg, count=1)
                if replaced != seg:
                    add_mutant(node.lineno, "bool_op", f"flip '{old_tok}' -> '{new_tok}'", s, e, replaced)

        # 4. Boundary guard neutralization (if <cond>: return/raise -> if False:)
        elif isinstance(node, ast.If) and node.body and isinstance(node.body[0], (ast.Return, ast.Raise)):
            test = node.test
            if test.end_lineno is not None and test.end_col_offset is not None and not (isinstance(test, ast.Constant) and test.value is False):
                s, e = _span_to_slice(offsets, test.lineno, test.col_offset, test.end_lineno, test.end_col_offset)
                add_mutant(node.lineno, "guard_remove", "neutralize boundary guard -> False", s, e, "False")

        # 5. Arithmetic operator flips (+ <-> -, * <-> /)
        elif isinstance(node, ast.BinOp) and node.end_lineno is not None and node.end_col_offset is not None:
            op_type = type(node.op)
            if op_type in arith_flips:
                old_tok, new_tok = arith_flips[op_type]
                s, e = _span_to_slice(offsets, node.lineno, node.col_offset, node.end_lineno, node.end_col_offset)
                seg = source[s:e]
                if f" {old_tok} " in seg:
                    add_mutant(
                        node.lineno,
                        "arith_flip",
                        f"flip '{old_tok}' -> '{new_tok}'",
                        s,
                        e,
                        seg.replace(f" {old_tok} ", f" {new_tok} ", 1),
                    )

    return mutants


_JS_MUTATIONS: list[tuple[str, str, str]] = [
    ("strict_eq_flip", "===", "!=="),
    ("strict_neq_flip", "!==", "==="),
    ("gte_flip", ">=", "<"),
    ("lte_flip", "<=", ">"),
    ("bool_and_flip", "&&", "||"),
    ("bool_or_flip", "||", "&&"),
    ("bool_true_flip", "true", "false"),
    ("bool_false_flip", "false", "true"),
]


def generate_js_mutants(source: str, max_mutants: int = 25) -> list[Mutant]:
    """Generate targeted token mutations for JS/TS files (skipping comment lines)."""
    lines = source.splitlines(keepends=True)
    mutants: list[Mutant] = []

    for idx, line in enumerate(lines):
        if len(mutants) >= max_mutants:
            break
        stripped = line.lstrip()
        if stripped.startswith(("//", "/*", "*", "import ", "export type ")):
            continue
        for op_name, old_tok, new_tok in _JS_MUTATIONS:
            if len(mutants) >= max_mutants:
                break
            pat = rf"\b{re.escape(old_tok)}\b" if old_tok.isalpha() else re.escape(old_tok)
            if re.search(pat, line):
                mutated_line = re.sub(pat, new_tok, line, count=1)
                if mutated_line != line:
                    new_lines = list(lines)
                    new_lines[idx] = mutated_line
                    mutants.append(
                        Mutant(
                            id=f"M{len(mutants) + 1:02d}",
                            line=idx + 1,
                            operator=op_name,
                            description=f"flip '{old_tok}' -> '{new_tok}'",
                            mutated_source="".join(new_lines),
                        )
                    )
                    break
    return mutants


def _purge_pycache_for(file_path: Path) -> int:
    """Delete cached .pyc files for file_path to eliminate sub-second bytecode cache poisoning."""
    if file_path.suffix.lower() != ".py":
        return 0
    pycache_dir = file_path.parent / "__pycache__"
    if not pycache_dir.is_dir():
        return 0
    removed = 0
    stem = file_path.stem
    for pyc in pycache_dir.glob(f"{stem}*.pyc"):
        try:
            pyc.unlink()
            removed += 1
        except OSError:
            pass
    return removed


def _terminate_process_tree(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    if os.name == "nt":
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=5,
                check=False,
            )
        with contextlib.suppress(OSError):
            proc.kill()
    else:
        with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
            os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=0.3)
        except subprocess.TimeoutExpired:
            with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
                os.killpg(proc.pid, signal.SIGKILL)
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        proc.wait(timeout=2)


def _run_test_subprocess(
    test_cmd: str,
    cwd: Path,
    env: dict[str, str],
    timeout_s: float,
) -> subprocess.CompletedProcess[str]:
    exec_env = dict(env)
    cwd_str = str(cwd.resolve())
    exec_env["PWD"] = cwd_str
    exec_env["OLDPWD"] = cwd_str
    exec_env["PYTHONDONTWRITEBYTECODE"] = "1"

    popen_kwargs: dict[str, Any] = {
        "cwd": cwd_str,
        "env": exec_env,
        "shell": True,
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
    }
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(
            subprocess, "CREATE_NO_WINDOW", 0
        )
        if flags:
            popen_kwargs["creationflags"] = flags
    else:
        popen_kwargs["start_new_session"] = True

    proc = subprocess.Popen(test_cmd, **popen_kwargs)
    try:
        stdout, stderr = proc.communicate(timeout=timeout_s)
    except subprocess.TimeoutExpired as exc:
        _terminate_process_tree(proc)
        out, err = proc.communicate()
        raise subprocess.TimeoutExpired(
            cmd=test_cmd,
            timeout=timeout_s,
            output=out or exc.output,
            stderr=err or exc.stderr,
        ) from exc
    except BaseException:
        _terminate_process_tree(proc)
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            proc.communicate(timeout=1)
        raise
    return subprocess.CompletedProcess(test_cmd, proc.returncode, stdout, stderr)


_HEAVY_SYMLINK_DIRS = frozenset({"node_modules", ".venv", "venv"})
_SKIP_COPY_DIRS = frozenset({".git", "__pycache__", ".zenith-swarm", ".zenith-loop", ".mypy_cache", ".ruff_cache", ".pytest_cache"})


def _determine_mutation_root(file_path: Path, orig_cwd: Path) -> Path:
    try:
        file_path.relative_to(orig_cwd)
        return orig_cwd
    except ValueError:
        pass
    try:
        common = Path(os.path.commonpath([str(orig_cwd), str(file_path)])).resolve()
        sys_tmp = Path(tempfile.gettempdir()).resolve()
        home = Path.home().resolve()
        if common not in (Path(common.anchor), sys_tmp, home) and len(common.parts) >= 2:
            return common
    except ValueError:
        pass
    return file_path.parent


def _stage_isolated_workspace(base_root: Path, tmp_holder: Path) -> Path:
    """Copy workspace into tmp_holder while O(1)-symlinking heavy dependency dirs (node_modules/.venv)."""
    staged_root = tmp_holder / (base_root.name or "workspace")
    staged_root.mkdir(parents=True, exist_ok=True)

    for entry in base_root.iterdir():
        name = entry.name
        if name in _SKIP_COPY_DIRS or name.endswith(".pyc"):
            continue
        dst = staged_root / name
        if name in _HEAVY_SYMLINK_DIRS and entry.is_dir():
            try:
                dst.symlink_to(entry, target_is_directory=True)
                continue
            except OSError:
                pass
        if entry.is_symlink():
            try:
                dst.symlink_to(os.readlink(entry))
            except OSError:
                if entry.is_file():
                    shutil.copy2(entry, dst)
        elif entry.is_dir():
            shutil.copytree(
                entry,
                dst,
                symlinks=True,
                ignore=shutil.ignore_patterns(
                    ".git",
                    "__pycache__",
                    "*.pyc",
                    ".zenith-swarm",
                    ".zenith-loop",
                    ".mypy_cache",
                    ".ruff_cache",
                    ".pytest_cache",
                ),
            )
        elif entry.is_file():
            shutil.copy2(entry, dst)
    return staged_root


def _rewrite_cmd_for_sandbox(
    test_cmd: str,
    orig_file: Path,
    staged_file: Path,
    base_root: Path,
    staged_root: Path,
) -> str:
    rewritten = test_cmd
    for src_p, dst_p in ((str(orig_file), str(staged_file)), (str(base_root), str(staged_root))):
        if src_p and src_p in rewritten:
            pat = re.compile(rf"{re.escape(src_p)}(?=$|[\s'\"/\\:])")
            rewritten = pat.sub(lambda _m, rep=dst_p: rep, rewritten)
    return rewritten


def run_mutation_test(
    file_path: Path,
    test_cmd: str,
    max_mutants: int = 25,
    timeout_s: float = 15.0,
    cwd: Path | None = None,
) -> dict[str, Any]:
    """Run mutation testing against an isolated temporary copy of file_path (never mutating live files)."""
    file_path = file_path.resolve()
    if not file_path.exists():
        raise FileNotFoundError(f"Target file not found: {file_path}")

    if not os.access(file_path, os.W_OK):
        return {
            "file": str(file_path),
            "baseline_passed": False,
            "status": "READ_ONLY_FILE",
            "error": "File is read-only",
            "kill_score": 0.0,
            "quality": "UNMUTABLE",
            "total_mutants": 0,
            "killed": 0,
            "survived": 0,
            "survivors": [],
        }

    original_source = file_path.read_text(encoding="utf-8")
    orig_cwd = cwd.resolve() if cwd else file_path.parent.resolve()
    run_env = os.environ.copy()
    run_env["PYTHONDONTWRITEBYTECODE"] = "1"

    # Purge any stale bytecode for the target file before staging
    _purge_pycache_for(file_path)

    # Validate file extension before staging workspace
    suffix = file_path.suffix.lower()
    if suffix == ".py":
        mutants = generate_python_mutants(original_source, max_mutants=max_mutants)
    elif suffix in (".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx"):
        mutants = generate_js_mutants(original_source, max_mutants=max_mutants)
    else:
        raise ValueError(f"Unsupported file extension for mutation testing: {suffix}")

    base_root = _determine_mutation_root(file_path, orig_cwd)
    tmp_holder = Path(tempfile.mkdtemp(prefix="zenith-mutate-"))
    try:
        staged_root = _stage_isolated_workspace(base_root, tmp_holder)
        rel_target = file_path.relative_to(base_root)
        staged_target = staged_root / rel_target
        try:
            rel_cwd = orig_cwd.relative_to(base_root)
            staged_cwd = staged_root / rel_cwd
        except ValueError:
            staged_cwd = staged_root

        sandbox_cmd = _rewrite_cmd_for_sandbox(test_cmd, file_path, staged_target, base_root, staged_root)
        _purge_pycache_for(staged_target)

        # 1. Verify baseline passes in isolated sandbox before mutating
        try:
            base_proc = _run_test_subprocess(
                sandbox_cmd,
                cwd=staged_cwd,
                env=run_env,
                timeout_s=timeout_s,
            )
        except subprocess.TimeoutExpired:
            return {
                "file": str(file_path),
                "baseline_passed": False,
                "error": f"Baseline test command timed out after {timeout_s}s",
                "kill_score": 0.0,
                "quality": "BASELINE_FAILED",
                "total_mutants": 0,
                "killed": 0,
                "survived": 0,
                "survivors": [],
            }

        if base_proc.returncode != 0:
            return {
                "file": str(file_path),
                "baseline_passed": False,
                "error": (base_proc.stderr or base_proc.stdout)[-400:],
                "kill_score": 0.0,
                "quality": "BASELINE_FAILED",
                "total_mutants": 0,
                "killed": 0,
                "survived": 0,
                "survivors": [],
            }

        # 2. Evaluate each mutant strictly inside the isolated temporary workspace
        killed = 0
        survivors: list[dict[str, Any]] = []
        details: list[dict[str, Any]] = []

        for mutant in mutants:
            _purge_pycache_for(staged_target)
            atomic_write_text(staged_target, mutant.mutated_source)
            try:
                proc = _run_test_subprocess(
                    sandbox_cmd,
                    cwd=staged_cwd,
                    env=run_env,
                    timeout_s=timeout_s,
                )
                is_killed = proc.returncode != 0
                outcome = "KILLED" if is_killed else "SURVIVED"
            except subprocess.TimeoutExpired:
                is_killed = True
                outcome = "KILLED_TIMEOUT"
            finally:
                _purge_pycache_for(staged_target)

            if is_killed:
                killed += 1
            else:
                survivors.append(
                    {
                        "id": mutant.id,
                        "line": mutant.line,
                        "operator": mutant.operator,
                        "description": mutant.description,
                    }
                )
            details.append(
                {
                    "id": mutant.id,
                    "line": mutant.line,
                    "operator": mutant.operator,
                    "description": mutant.description,
                    "outcome": outcome,
                }
            )
    finally:
        shutil.rmtree(tmp_holder, ignore_errors=True)

    total = len(mutants)
    if total == 0:
        kill_score = 0.0
        quality = "NO_MUTANTS"
    else:
        kill_score = killed / total * 100.0
        if kill_score >= 80.0:
            quality = "STRONG"
        elif kill_score >= 50.0:
            quality = "MODERATE"
        else:
            quality = "WEAK_OR_VACUOUS"

    return {
        "file": str(file_path),
        "baseline_passed": True,
        "total_mutants": total,
        "killed": killed,
        "survived": len(survivors),
        "kill_score": round(kill_score, 2),
        "quality": quality,
        "survivors": survivors,
        "details": details,
    }


# ---------------------------------------------------------------------------
# CLI Entrypoint
# ---------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="zenith-evolve",
        description="OpenCode Zenith offline GEPA self-improvement, personal benchmark & mutation tester.",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    # mine
    p_mine = sub.add_parser("mine", help="Mine recurring failure archetypes from sessions, lessons & logs.")
    p_mine.add_argument("--db", type=Path, default=OPENCODE_DB_PATH)
    p_mine.add_argument("--lessons", type=Path, default=DEFAULT_LESSONS_PATH)
    p_mine.add_argument("--state-dir", type=Path, default=OPENCODE_STATE_DIR)
    p_mine.add_argument("--out", type=Path, default=DEFAULT_ARCHETYPES_PATH)
    p_mine.add_argument("--limit", type=int, default=4000)

    # init-bench
    p_init = sub.add_parser("init-bench", help="Seed the 20-task immutable personal benchmark.")
    p_init.add_argument("--out", type=Path, default=DEFAULT_BENCH_PATH)
    p_init.add_argument("--force", action="store_true")

    # add-task
    p_add = sub.add_parser("add-task", help="Append a mined or custom task to personal-bench.json.")
    p_add.add_argument("--bench", type=Path, default=DEFAULT_BENCH_PATH)
    p_add.add_argument("--id", required=True)
    p_add.add_argument("--domain", required=True)
    p_add.add_argument("--prompt", required=True)
    p_add.add_argument("--expected", required=True, help="JSON object describing expected outcome.")
    p_add.add_argument("--kind", default="lesson_guard")
    p_add.add_argument("--tags", default="", help="Comma-separated tags.")

    # run
    p_run = sub.add_parser("run", help="Run GEPA reflective Pareto evolution and write report.")
    p_run.add_argument("--dry-run", action="store_true", help="Evaluate & write report without modifying harness state.")
    p_run.add_argument("--apply-safe", action="store_true", help="Promote ONLY eval-gated safe guardrails/routes.")
    p_run.add_argument("--bench", type=Path, default=DEFAULT_BENCH_PATH)
    p_run.add_argument("--lessons", type=Path, default=DEFAULT_LESSONS_PATH)
    p_run.add_argument("--skill-routes", type=Path, default=DEFAULT_SKILL_ROUTES_PATH)
    p_run.add_argument("--archetypes", type=Path, default=DEFAULT_ARCHETYPES_PATH)
    p_run.add_argument("--report", type=Path, default=DEFAULT_REPORT_PATH)

    # mutate
    p_mut = sub.add_parser("mutate", help="Run lightweight Meta ACH-inspired mutation testing.")
    p_mut.add_argument("--file", type=Path, required=True, help="Target Python or JS/TS file.")
    p_mut.add_argument("--test-cmd", required=True, help="Shell test command to execute per mutant.")
    p_mut.add_argument("--max-mutants", type=int, default=25)
    p_mut.add_argument("--timeout", type=float, default=15.0)
    p_mut.add_argument("--cwd", type=Path, default=None)
    p_mut.add_argument("--json", action="store_true", dest="as_json")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.command == "mine":
        res = mine_failures(
            db_path=args.db,
            lessons_path=args.lessons,
            state_dir=args.state_dir,
            out_path=args.out,
            limit=args.limit,
        )
        print(
            f"Mined {res['summary']['total_events']} failure events across "
            f"{res['summary']['archetype_count']} archetypes -> {args.out}"
        )
        return 0

    if args.command == "init-bench":
        bench = init_personal_benchmark(out_path=args.out, force=args.force)
        print(
            f"Initialized personal benchmark: {len(bench['tasks'])} tasks "
            f"(core={bench['immutable_core_count']}, sha={bench['core_sha256']}) -> {args.out}"
        )
        return 0

    if args.command == "add-task":
        expected = json.loads(args.expected)
        tags = [t.strip() for t in args.tags.split(",") if t.strip()]
        task = add_benchmark_task(
            bench_path=args.bench,
            task_id=args.id,
            domain=args.domain,
            prompt=args.prompt,
            expected=expected,
            kind=args.kind,
            tags=tags,
        )
        print(f"Added task '{task['id']}' ({task['domain']}) -> {args.bench}")
        return 0

    if args.command == "run":
        res = run_evolution(
            bench_path=args.bench,
            lessons_path=args.lessons,
            skill_routes_path=args.skill_routes,
            archetypes_path=args.archetypes,
            report_path=args.report,
            dry_run=args.dry_run,
            apply_safe=args.apply_safe,
        )
        print(
            f"[zenith-evolve {res['mode']}] accuracy={res['final']['accuracy']:.2%} "
            f"({res['passed']}/{res['total']}), efficiency={res['final']['token_efficiency']:.4f}, "
            f"latency={res['final']['latency_ms']:.2f}ms | applied={len(res['applied_ids'])} "
            f"| report={res['report_path']}"
        )
        return 0

    if args.command == "mutate":
        try:
            res = run_mutation_test(
                file_path=args.file,
                test_cmd=args.test_cmd,
                max_mutants=args.max_mutants,
                timeout_s=args.timeout,
                cwd=args.cwd,
            )
        except (OSError, ValueError) as exc:
            err_res = {
                "file": str(args.file),
                "baseline_passed": False,
                "status": "ERROR",
                "error": str(exc),
                "kill_score": 0.0,
                "quality": "UNMUTABLE",
                "total_mutants": 0,
                "killed": 0,
                "survived": 0,
                "survivors": [],
            }
            if args.as_json:
                print(json.dumps(err_res, indent=2))
            else:
                print(f"MUTATION ERROR for {args.file}: {exc}", file=sys.stderr)
            return 2
        if args.as_json:
            print(json.dumps(res, indent=2))
        else:
            if res.get("status") == "READ_ONLY_FILE":
                print(f"READ-ONLY FILE for {res['file']}: {res.get('error', '')}", file=sys.stderr)
                return 2
            if not res["baseline_passed"]:
                print(f"BASELINE FAILED for {res['file']}: {res.get('error', '')}", file=sys.stderr)
                return 2
            print(
                f"Mutation Kill Score: {res['kill_score']:.1f}% ({res['killed']}/{res['total_mutants']} killed) "
                f"[{res['quality']}] — {res['file']}"
            )
            for s in res["survivors"][:10]:
                print(f"  SURVIVED {s['id']} L{s['line']} ({s['operator']}): {s['description']}")
        return 0 if res["baseline_passed"] else 2

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
