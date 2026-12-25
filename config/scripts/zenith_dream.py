#!/usr/bin/env python3
"""
zenith_dream.py — Obsidian-Compatible Canonical Vault & Sleep-Time Compute Daemon.

Upgrades OpenCode Zenith's L2 memory (`l2_memory.db`) with:
  1. Bidirectional Obsidian Markdown vault sync (`--export` / `--import`)
     - Folders: `00-index.md`, `procedural/`, `architecture/`, `decisions/`,
       `observations/`, `episodes/`
     - YAML frontmatter: id, kind, scope, valid_from, valid_until, superseded_by,
       tags, confidence (+ fact_id, origin, content_hash for edit preservation)
     - Typed `[[wikilinks]]` synced with `memory_edges`
  2. Sleep-Time / Auto-Dream consolidation (`--consolidate`):
     - Deduplicates near-identical active memories (non-destructively)
     - Links entities and `[[wikilinks]]` into `memory_edges`
     - Marks superseded contradictory beliefs (`valid_until` + `superseded_by`)
     - Distills recurring failure/fix patterns into `procedural/` guardrails
     - Refreshes `00-index.md` and runs `PRAGMA optimize`
     - Supports `--dry-run` and `--json`

Zero mandatory third-party dependencies (Python stdlib + local `lib/`).
"""

from __future__ import annotations

import argparse
import contextlib
import csv
import hashlib
import io
import json
import os
import re
import sqlite3
import sys
from pathlib import Path
from typing import Any

SCRIPT_PATH = os.path.realpath(__file__)
OPENCODE_DIR = os.path.dirname(os.path.dirname(SCRIPT_PATH))
LIB_DIR = os.path.join(OPENCODE_DIR, "lib")
if os.path.isdir(LIB_DIR) and LIB_DIR not in sys.path:
    sys.path.insert(0, LIB_DIR)

from agy_keywords import tokenize
from agy_memory_engine import (
    VALID_DOMAINS,
    VALID_MEMORY_KINDS,
    AGYMemoryEngine,
    ensure_bitemporal_schema,
    is_secret,
    utc_now_iso,
)

DEFAULT_DB = os.path.expanduser(
    os.environ.get("OPENCODE_MEMORY_DB", "~/.local/share/opencode/upgraded_memory/l2_memory.db")
)
DEFAULT_VAULT = os.path.expanduser(
    os.environ.get("OPENCODE_MEMORY_VAULT", "~/.config/opencode/memory-vault")
)

VAULT_FOLDERS = ("procedural", "architecture", "decisions", "observations", "episodes")

_WIKILINK_TYPED_RE = re.compile(
    r"(?:^|\s|-\s*)([a-zA-Z][a-zA-Z0-9_-]{1,32})::\s*\[\[([^\]|#]+?)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]"
)
_WIKILINK_ANY_RE = re.compile(r"\[\[([^\]|#]+?)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]")
_FAILURE_RE = re.compile(
    r"\b(error|fail(?:ed|ure|ing)?|crash|broken|bug|workaround|fix(?:ed)?|guardrail|"
    r"never|avoid|cannot|doesn'?t\s+support|timeout|rejected|refused|oom|corrupt)\b",
    re.IGNORECASE,
)
_ARCH_RE = re.compile(
    r"\b(architecture|gateway|router|pipeline|schema|database|sqlite|systemd|plugin|"
    r"server|mcp|daemon|port|endpoint|stack|engine|graph|index)\b",
    re.IGNORECASE,
)
_ENTITY_RE = re.compile(r"\b(?:[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+|[a-z]+[_-][a-z0-9_-]{2,}|[A-Z]{3,}[0-9]*)\b")
_FACT_ID_STEM_RE = re.compile(r"^fact-(\d+)\b")
_NUMERIC_STR_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$")
_WINDOWS_RESERVED_RE = re.compile(r"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$", re.IGNORECASE)
_WINDOWS_ILLEGAL_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


# ----------------------------------------------------------------- helpers


def _slugify(text: str, max_len: int = 48) -> str:
    cleaned = _WINDOWS_ILLEGAL_CHARS_RE.sub("-", text or "")
    slug = re.sub(r"[^a-z0-9]+", "-", cleaned.lower()).strip("-. ")
    slug = (slug[:max_len].rstrip("-. ")) or "untitled"
    if _WINDOWS_RESERVED_RE.fullmatch(slug):
        slug = f"note-{slug}"
    return slug


def _sanitize_filename_stem(stem: str) -> str:
    cleaned = _WINDOWS_ILLEGAL_CHARS_RE.sub("-", (stem or "").strip()).strip("-. ")
    cleaned = re.sub(r"\s+", " ", cleaned) or "untitled"
    if _WINDOWS_RESERVED_RE.fullmatch(cleaned):
        cleaned = f"note-{cleaned}"
    return cleaned


def _sanitize_wikilink_target(target: str) -> str:
    cleaned = re.sub(r"[\[\]|#\r\n\x00-\x1f]+", " ", (target or "").replace("\\", "/"))
    cleaned = re.sub(r'[<>:"|?*]+', "-", cleaned)
    parts = [_sanitize_filename_stem(p) for p in cleaned.split("/") if p.strip()]
    return "/".join(parts) if parts else "untitled"


def _sanitize_wikilink_alias(alias: str) -> str:
    cleaned = " ".join((alias or "").splitlines()).strip()
    cleaned = cleaned.replace("[", "(").replace("]", ")").replace("|", "-")
    return cleaned or "Untitled"


def _normalize_note_title(title: str, fallback: str = "Untitled") -> str:
    cleaned = " ".join((title or "").splitlines()).strip()
    return cleaned or fallback


def _body_hash(title: str, content: str) -> str:
    norm_title = _normalize_note_title(title, fallback="")
    norm_content = (content or "").replace("\r\n", "\n").strip()
    return hashlib.sha256(f"{norm_title}\n{norm_content}".encode()).hexdigest()


def _fact_folder(row: dict[str, Any]) -> str:
    kind = (row.get("memory_kind") or "episodic").lower()
    if kind == "procedural":
        return "procedural"
    if kind == "observation":
        return "observations"
    domain = (row.get("domain") or "general").lower()
    text = f"{row.get('title', '')} {row.get('content', '')}"
    if kind == "semantic":
        if domain in ("coding", "web", "gamedev") and _ARCH_RE.search(text):
            return "architecture"
        return "decisions"
    # episodic or default
    if domain in ("coding", "web", "gamedev") and _ARCH_RE.search(text):
        return "architecture"
    if row.get("origin") in ("user-statement", "verified-fact"):
        return "decisions"
    return "episodes"


def _fact_filename(fact_id: int, title: str) -> str:
    return f"fact-{fact_id}-{_slugify(title)}.md"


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
        or s != s.strip()
        or s.startswith(("-", "~"))
        or any(c in s for c in ":#[]{}&*!|>'\"%@`\\,\r\n\t?")
        or s.lower() in ("true", "false", "null", "yes", "no", "on", "off", "~")
        or bool(_NUMERIC_STR_RE.fullmatch(s))
    ):
        return json.dumps(s, ensure_ascii=False)
    return s


def _render_frontmatter(meta: dict[str, Any]) -> str:
    lines = ["---"]
    for k, v in meta.items():
        if isinstance(v, list):
            if not v:
                lines.append(f"{k}: []")
            else:
                lines.append(f"{k}:")
                for item in v:
                    lines.append(f"  - {_yaml_scalar(item)}")
        else:
            lines.append(f"{k}: {_yaml_scalar(v)}")
    lines.append("---")
    return "\n".join(lines)


def _parse_yaml_scalar(raw: str) -> Any:
    s = raw.strip()
    if s in ("null", "~", ""):
        return None
    if s.startswith('"') and s.endswith('"') and len(s) >= 2:
        try:
            return json.loads(s)
        except ValueError:
            return s[1:-1]
    if s.startswith("'") and s.endswith("'") and len(s) >= 2:
        return s[1:-1].replace("''", "'")
    if s.startswith("[") and s.endswith("]"):
        with contextlib.suppress(ValueError):
            parsed_arr = json.loads(s)
            if isinstance(parsed_arr, list):
                return parsed_arr
        inner = s[1:-1].strip()
        if not inner:
            return []
        try:
            row = next(csv.reader(io.StringIO(inner), skipinitialspace=True))
            return [_parse_yaml_scalar(part) for part in row]
        except csv.Error:
            return [_parse_yaml_scalar(part) for part in inner.split(",")]
    # Strip trailing YAML comment on unquoted scalars
    s = re.sub(r"\s+#.*$", "", s).strip()
    if s in ("null", "~", ""):
        return None
    if s == "true":
        return True
    if s == "false":
        return False
    if re.fullmatch(r"-?\d+", s):
        return int(s)
    if re.fullmatch(r"-?\d+\.\d+", s):
        return float(s)
    return s


def parse_markdown_note(text: str) -> tuple[dict[str, Any], str, str]:
    """Parse YAML frontmatter, title, and body content (excluding auto-generated ## Links section)."""
    meta: dict[str, Any] = {}
    body = text.replace("\r\n", "\n")
    if body.startswith("---\n"):
        lines = body.splitlines()
        end_idx = None
        for i in range(1, len(lines)):
            if lines[i].strip() == "---":
                end_idx = i
                break
        if end_idx is not None:
            fm_lines = lines[1:end_idx]
            current_list_key: str | None = None
            idx = 0
            while idx < len(fm_lines):
                line = fm_lines[idx]
                if not line.strip() or line.lstrip().startswith("#"):
                    idx += 1
                    continue
                if current_list_key is not None and re.match(r"^\s+-\s*", line):
                    item = re.sub(r"^\s+-\s*", "", line, count=1)
                    meta[current_list_key].append(_parse_yaml_scalar(item))
                    idx += 1
                    continue
                # Ignore unexpected indented subkeys (e.g. nested objects) so they never clobber top-level keys
                if line.startswith((" ", "\t")):
                    idx += 1
                    continue
                current_list_key = None
                if ":" in line:
                    k, v = line.split(":", 1)
                    key = k.strip()
                    val = v.strip()
                    if re.fullmatch(r"[|>][-+]?", val):
                        fold = val.startswith(">")
                        keep_trailing = val.endswith("+")
                        block_lines: list[str] = []
                        block_indent: int | None = None
                        idx += 1
                        while idx < len(fm_lines):
                            bline = fm_lines[idx]
                            if not bline.strip():
                                block_lines.append("")
                                idx += 1
                                continue
                            lead = len(bline) - len(bline.lstrip(" "))
                            if lead == 0:
                                break
                            if block_indent is None:
                                block_indent = lead
                            block_lines.append(bline[min(lead, block_indent) :])
                            idx += 1
                        joined = (" ".join(x.strip() for x in block_lines) if fold else "\n".join(block_lines))
                        meta[key] = joined if keep_trailing else joined.rstrip("\n")
                        continue
                    if val == "":
                        meta[key] = []
                        current_list_key = key
                    else:
                        meta[key] = _parse_yaml_scalar(val)
                idx += 1
            body = "\n".join(lines[end_idx + 1 :]).lstrip("\n")

    # Strip only auto-generated link bullet lines (`- ... [[...]]`) inside ## Links
    # so any manual prose appended below ## Links is preserved.
    kept_lines: list[str] = []
    in_links_section = False
    pending_blank = False
    for line in body.splitlines():
        if re.match(r"^## Links\s*$", line):
            in_links_section = True
            pending_blank = True
            continue
        if in_links_section:
            if re.match(r"^#{1,6}\s+", line):
                in_links_section = False
            elif not line.strip() or re.match(r"^\s*-\s+.*\[\[[^\]]+\]\]", line):
                pending_blank = True
                continue
        if pending_blank:
            if kept_lines and kept_lines[-1].strip():
                kept_lines.append("")
            pending_blank = False
        kept_lines.append(line)
    main_body = "\n".join(kept_lines).strip()

    title = ""
    content_lines: list[str] = []
    for idx, line in enumerate(main_body.splitlines()):
        if idx == 0 and line.startswith("# "):
            title = line[2:].strip()
        else:
            content_lines.append(line)
    content = "\n".join(content_lines).strip()
    return meta, title, content


def extract_wikilinks(text: str) -> list[tuple[str, str]]:
    """Extract (rel_type, target) pairs from typed and untyped Obsidian [[wikilinks]]."""
    found: list[tuple[str, str]] = []
    seen: set[tuple[str, str]] = set()
    typed_targets: set[str] = set()
    for m in _WIKILINK_TYPED_RE.finditer(text):
        rel = m.group(1).strip().lower()
        target = m.group(2).strip()
        if target:
            pair = (rel, target)
            if pair not in seen:
                seen.add(pair)
                found.append(pair)
            typed_targets.add(target)
    for m in _WIKILINK_ANY_RE.finditer(text):
        target = m.group(1).strip()
        if target and target not in typed_targets:
            pair = ("related_to", target)
            if pair not in seen:
                seen.add(pair)
                found.append(pair)
    return found


def _open_db(db_path: str) -> sqlite3.Connection:
    os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
    # Ensure base tables exist if DB is brand new
    eng = AGYMemoryEngine(os.path.dirname(os.path.abspath(db_path)))
    # If caller passed a non-standard filename (not l2_memory.db), ensure schema on it directly
    if os.path.abspath(db_path) != os.path.abspath(eng.db_path):
        conn = sqlite3.connect(db_path, timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA busy_timeout = 15000;")
        ensure_bitemporal_schema(conn)
        conn.commit()
        return conn
    conn = sqlite3.connect(db_path, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 15000;")
    ensure_bitemporal_schema(conn)
    conn.commit()
    return conn


# ------------------------------------------------------------------ export


def _strip_updated_at(text: str) -> str:
    return re.sub(r"^updated_at:.*$", "", text, count=1, flags=re.MULTILINE)


def _render_index(
    vault_dir: Path,
    facts: list[dict[str, Any]],
    file_map: dict[int, tuple[str, str]],
    episode_links: list[tuple[str, str]],
) -> str:
    active = [f for f in facts if not f.get("valid_until") and not f.get("superseded_by")]
    historical = [f for f in facts if f.get("valid_until") or f.get("superseded_by")]
    by_folder: dict[str, list[dict[str, Any]]] = {folder: [] for folder in VAULT_FOLDERS}
    for f in active:
        folder, _stem = file_map[f["id"]]
        by_folder.setdefault(folder, []).append(f)

    lines = [
        "---",
        'id: "vault-index"',
        "kind: index",
        f'updated_at: "{utc_now_iso()}"',
        f"active_facts: {len(active)}",
        f"historical_facts: {len(historical)}",
        f"episodes: {len(episode_links)}",
        "---",
        "",
        "# OpenCode Zenith Memory Vault",
        "",
        f"- **Active facts:** {len(active)}",
        f"- **Historical / superseded facts:** {len(historical)}",
        f"- **Indexed episodes:** {len(episode_links)}",
        "",
    ]

    for folder in VAULT_FOLDERS:
        items = by_folder.get(folder, [])
        lines.append(f"## {folder.title()} ({len(items)})")
        if not items and folder != "episodes":
            lines.append("- _None_")
        else:
            for f in sorted(items, key=lambda x: -int(x["id"]))[:50]:
                _fld, stem = file_map[f["id"]]
                safe_stem = _sanitize_wikilink_target(stem)
                safe_alias = _sanitize_wikilink_alias(str(f["title"]))
                lines.append(f"- [[{safe_stem}|{safe_alias}]] (`{f['domain']}`, `{f.get('memory_kind') or 'episodic'}`)")
            if folder == "episodes" and episode_links:
                for ep_stem, ep_title in episode_links[:30]:
                    safe_ep_stem = _sanitize_wikilink_target(ep_stem)
                    safe_ep_alias = _sanitize_wikilink_alias(ep_title)
                    lines.append(f"- [[{safe_ep_stem}|{safe_ep_alias}]] (`episode`)")
        lines.append("")

    if historical:
        lines.append(f"## Historical / Superseded ({len(historical)})")
        for f in sorted(historical, key=lambda x: -int(x["id"]))[:30]:
            _fld, stem = file_map[f["id"]]
            safe_stem = _sanitize_wikilink_target(stem)
            safe_alias = _sanitize_wikilink_alias(str(f["title"]))
            sup = f.get("superseded_by")
            suffix = f" -> superseded by `fact-{sup}`" if sup else ""
            lines.append(f"- [[{safe_stem}|{safe_alias}]] (until `{f.get('valid_until')}`{suffix})")
        lines.append("")

    return "\n".join(lines).rstrip() + "\n"


def export_vault(db_path: str, vault_path: str, dry_run: bool = False) -> dict[str, Any]:
    """Export active + historical memories from l2_memory.db into the Obsidian vault,
    preserving manual user edits detected via frontmatter content_hash."""
    vault_dir = Path(vault_path)
    stats: dict[str, Any] = {
        "action": "export",
        "dry_run": dry_run,
        "db_path": db_path,
        "vault_path": str(vault_dir),
        "exported": 0,
        "unchanged": 0,
        "preserved_user_edits": 0,
        "episodes_exported": 0,
    }

    if not dry_run:
        for folder in VAULT_FOLDERS:
            (vault_dir / folder).mkdir(parents=True, exist_ok=True)

    conn = _open_db(db_path)
    try:
        facts = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM facts WHERE deleted = 0 ORDER BY id ASC"
            ).fetchall()
        ]
        edges = [
            dict(r)
            for r in conn.execute(
                "SELECT src_id, dst_id, rel_type, weight, valid_until FROM memory_edges WHERE valid_until IS NULL"
            ).fetchall()
        ]
        has_episodes = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='episodes'"
        ).fetchone()
        episodes = (
            [
                dict(r)
                for r in conn.execute(
                    "SELECT session_id, title, directory, time_updated, gist FROM episodes ORDER BY time_updated DESC LIMIT 100"
                ).fetchall()
            ]
            if has_episodes
            else []
        )
    finally:
        conn.close()

    # Map existing fact files so renames/manual edits are found regardless of folder
    existing_by_fact_id: dict[int, Path] = {}
    if vault_dir.exists():
        for md_file in vault_dir.rglob("*.md"):
            if md_file.name == "00-index.md" or any(p.startswith(".") for p in md_file.relative_to(vault_dir).parts):
                continue
            try:
                meta, _, _ = parse_markdown_note(md_file.read_text(encoding="utf-8"))
                fid = meta.get("fact_id")
                if isinstance(fid, int):
                    existing_by_fact_id[fid] = md_file
            except (OSError, UnicodeDecodeError):
                continue

    file_map: dict[int, tuple[str, str]] = {}
    for f in facts:
        fid = int(f["id"])
        if fid in existing_by_fact_id:
            p = existing_by_fact_id[fid]
            rel_folder = p.parent.name if p.parent != vault_dir else _fact_folder(f)
            file_map[fid] = (rel_folder, p.stem)
        else:
            folder = _fact_folder(f)
            stem = _fact_filename(fid, f["title"])[:-3]
            file_map[fid] = (folder, stem)

    edges_by_src: dict[str, list[dict[str, Any]]] = {}
    for e in edges:
        edges_by_src.setdefault(str(e["src_id"]), []).append(e)

    for f in facts:
        fid = int(f["id"])
        folder, stem = file_map[fid]
        target_path = existing_by_fact_id.get(fid) or (vault_dir / folder / f"{_sanitize_filename_stem(stem)}.md")
        clean_title = _normalize_note_title(str(f["title"] or ""), fallback=f"Fact {fid}")
        clean_content = (f["content"] or "").replace("\r\n", "\n").strip()
        rendered_hash = _body_hash(clean_title, clean_content)

        cur_text: str | None = None
        # Preserve manual user edits: if file exists and its body differs from its own frontmatter content_hash
        if target_path.exists():
            try:
                cur_text = target_path.read_text(encoding="utf-8")
                cur_meta, cur_title, cur_content = parse_markdown_note(cur_text)
                cur_body_hash = _body_hash(cur_title, cur_content)
                recorded_hash = cur_meta.get("content_hash")
                if recorded_hash and cur_body_hash != recorded_hash:
                    stats["preserved_user_edits"] += 1
                    continue
            except (OSError, UnicodeDecodeError):
                cur_text = None

        kind = f.get("memory_kind") or "episodic"
        scope = f.get("domain") or "general"
        tags = sorted({scope, kind} | ({"historical"} if f.get("valid_until") else {"active"}))
        confidence = 1.0 if f.get("verified") else 0.7
        sup_by = f"fact-{f['superseded_by']}" if f.get("superseded_by") is not None else None

        meta = {
            "id": f"fact-{fid}",
            "fact_id": fid,
            "kind": kind,
            "scope": scope,
            "valid_from": f.get("valid_from") or f.get("created_at"),
            "valid_until": f.get("valid_until"),
            "superseded_by": sup_by,
            "tags": tags,
            "confidence": confidence,
            "origin": f.get("origin") or "user-statement",
            "content_hash": rendered_hash,
        }

        link_lines: list[str] = []
        for e in edges_by_src.get(str(fid), []):
            rel_clean = re.sub(r"[^a-zA-Z0-9_-]+", "_", str(e["rel_type"] or "related_to")).strip("_") or "related_to"
            dst = str(e["dst_id"])
            if dst.isdigit() and int(dst) in file_map:
                _, dst_stem = file_map[int(dst)]
                safe_dst = _sanitize_wikilink_target(dst_stem)
                entry = f"- {rel_clean}:: [[{safe_dst}]]"
            else:
                safe_dst = _sanitize_wikilink_target(dst)
                entry = f"- {rel_clean}:: [[{safe_dst}]]"
            if entry not in link_lines:
                link_lines.append(entry)
        if f.get("superseded_by") is not None and int(f["superseded_by"]) in file_map:
            _, sup_stem = file_map[int(f["superseded_by"])]
            safe_sup = _sanitize_wikilink_target(sup_stem)
            entry = f"- superseded_by:: [[{safe_sup}]]"
            if entry not in link_lines:
                link_lines.append(entry)

        sections = [
            _render_frontmatter(meta),
            "",
            f"# {clean_title}",
            "",
            clean_content,
        ]
        if link_lines:
            sections.extend(["", "## Links", *link_lines])
        rendered = "\n".join(sections).rstrip() + "\n"

        if cur_text is not None and cur_text.replace("\r\n", "\n") == rendered:
            stats["unchanged"] += 1
            continue

        if not dry_run:
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_text(rendered, encoding="utf-8")
        stats["exported"] += 1

    # Export episodes (read-only archive summaries) into episodes/
    episode_links: list[tuple[str, str]] = []
    for ep in episodes:
        sid = str(ep["session_id"])
        ep_title = _normalize_note_title(str(ep.get("title") or f"Session {sid[:8]}"), fallback=f"Session {sid[:8]}")
        ep_stem = f"ep-{_slugify(sid, 24)}-{_slugify(ep_title, 32)}"
        ep_path = vault_dir / "episodes" / f"{ep_stem}.md"
        episode_links.append((ep_stem, ep_title))
        if ep_path.exists():
            continue
        meta = {
            "id": f"ep-{sid}",
            "kind": "episodic",
            "scope": "general",
            "valid_from": utc_now_iso(),
            "valid_until": None,
            "superseded_by": None,
            "tags": ["episode"],
            "confidence": 0.6,
            "session_id": sid,
        }
        ep_gist = (ep.get("gist") or "").replace("\r\n", "\n").strip()
        rendered = f"{_render_frontmatter(meta)}\n\n# {ep_title}\n\n{ep_gist}\n"
        if not dry_run:
            ep_path.parent.mkdir(parents=True, exist_ok=True)
            ep_path.write_text(rendered, encoding="utf-8")
        stats["episodes_exported"] += 1

    index_path = vault_dir / "00-index.md"
    index_md = _render_index(vault_dir, facts, file_map, episode_links)
    if not dry_run:
        should_write = True
        if index_path.exists():
            try:
                existing_index = index_path.read_text(encoding="utf-8")
                if _strip_updated_at(existing_index) == _strip_updated_at(index_md):
                    should_write = False
            except (OSError, UnicodeDecodeError):
                pass
        if should_write:
            index_path.write_text(index_md, encoding="utf-8")

    return stats


# ------------------------------------------------------------------ import


def _resolve_link_target(
    target: str,
    stem_to_id: dict[str, int],
    title_to_id: dict[str, int],
) -> str:
    clean = _sanitize_wikilink_target(target.strip().removesuffix(".md"))
    base = clean.rsplit("/", 1)[-1]
    m = _FACT_ID_STEM_RE.match(base)
    if m:
        return m.group(1)
    if base.lower() in stem_to_id:
        return str(stem_to_id[base.lower()])
    norm_title = re.sub(r"\s+", " ", base.lower()).strip()
    if norm_title in title_to_id:
        return str(title_to_id[norm_title])
    return base


def import_vault(db_path: str, vault_path: str, dry_run: bool = False) -> dict[str, Any]:
    """Parse user-edited/created Obsidian .md notes and [[wikilinks]] back into l2_memory.db + memory_edges."""
    vault_dir = Path(vault_path)
    stats: dict[str, Any] = {
        "action": "import",
        "dry_run": dry_run,
        "db_path": db_path,
        "vault_path": str(vault_dir),
        "scanned": 0,
        "created": 0,
        "updated": 0,
        "edges_upserted": 0,
        "secrets_blocked": 0,
        "skipped": 0,
    }
    if not vault_dir.exists():
        return stats

    conn = _open_db(db_path)
    try:
        c = conn.cursor()
        # First pass: read all notes & sync facts
        parsed_notes: list[tuple[Path, str, dict[str, Any], str, str, list[tuple[str, str]]]] = []
        stem_to_id: dict[str, int] = {}
        title_to_id: dict[str, int] = {}

        for row in c.execute("SELECT id, title FROM facts WHERE deleted = 0").fetchall():
            title_to_id[re.sub(r"\s+", " ", (row["title"] or "").lower()).strip()] = int(row["id"])

        for md_file in sorted(vault_dir.rglob("*.md")):
            if md_file.name == "00-index.md" or any(p.startswith(".") for p in md_file.relative_to(vault_dir).parts):
                continue
            stats["scanned"] += 1
            try:
                raw = md_file.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                stats["skipped"] += 1
                continue
            meta, title, content = parse_markdown_note(raw)
            if meta.get("kind") == "index" or str(meta.get("id", "")).startswith("ep-"):
                stats["skipped"] += 1
                continue
            if not title:
                title = md_file.stem.replace("-", " ").strip()
            if not content:
                stats["skipped"] += 1
                continue
            if is_secret(title) or is_secret(content):
                stats["secrets_blocked"] += 1
                continue

            links = extract_wikilinks(raw)
            parsed_notes.append((md_file, raw, meta, title, content, links))

        note_fact_ids: list[tuple[int, list[tuple[str, str]]]] = []
        now_iso = utc_now_iso()

        for md_file, raw, meta, title, content, links in parsed_notes:
            fid = meta.get("fact_id")
            if not isinstance(fid, int):
                m = _FACT_ID_STEM_RE.match(str(meta.get("id") or md_file.stem))
                if m:
                    fid = int(m.group(1))

            scope = str(meta.get("scope") or "general").lower()
            domain = scope if scope in VALID_DOMAINS else "general"
            raw_kind = str(meta.get("kind") or "").lower()
            if raw_kind in VALID_MEMORY_KINDS:
                kind = raw_kind
            elif md_file.parent.name == "procedural":
                kind = "procedural"
            elif md_file.parent.name == "observations":
                kind = "observation"
            elif md_file.parent.name in ("decisions", "architecture"):
                kind = "semantic"
            else:
                kind = "episodic"

            new_hash = _body_hash(title, content)
            valid_from = meta.get("valid_from") or now_iso
            valid_until = meta.get("valid_until")

            existing = None
            if isinstance(fid, int):
                existing = c.execute("SELECT * FROM facts WHERE id = ? AND deleted = 0", (fid,)).fetchone()

            if existing is not None:
                assigned_id = int(existing["id"])
                changed = (
                    existing["title"] != title
                    or existing["content"] != content
                    or (existing["memory_kind"] or "episodic") != kind
                    or existing["domain"] != domain
                    or existing["valid_until"] != valid_until
                )
                if changed:
                    if not dry_run:
                        c.execute(
                            "UPDATE facts SET domain = ?, title = ?, content = ?, content_hash = ?, "
                            "memory_kind = ?, valid_until = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                            (domain, title, content, new_hash, kind, valid_until, assigned_id),
                        )
                        c.execute(
                            "INSERT INTO audit_log (fact_id, action, details) VALUES (?, 'vault_import_update', ?)",
                            (assigned_id, f"Updated from Obsidian vault note {md_file.name}"),
                        )
                        # Refresh content_hash in frontmatter so subsequent exports know DB matches file
                        meta["content_hash"] = new_hash
                        meta["fact_id"] = assigned_id
                        meta["id"] = f"fact-{assigned_id}"
                        _update_frontmatter_in_place(md_file, raw, meta)
                    stats["updated"] += 1
            else:
                if not dry_run:
                    c.execute(
                        "INSERT INTO facts (domain, title, content, content_hash, origin, verified, "
                        "valid_from, valid_until, ingested_at, memory_kind) "
                        "VALUES (?, ?, ?, ?, 'user-statement', 1, ?, ?, ?, ?)",
                        (domain, title, content, new_hash, valid_from, valid_until, now_iso, kind),
                    )
                    assigned_id = int(c.lastrowid or 0)
                    c.execute(
                        "INSERT INTO audit_log (fact_id, action, details) VALUES (?, 'vault_import_create', ?)",
                        (assigned_id, f"Imported new Obsidian vault note {md_file.name}"),
                    )
                    meta["id"] = f"fact-{assigned_id}"
                    meta["fact_id"] = assigned_id
                    meta["kind"] = kind
                    meta["scope"] = domain
                    meta["valid_from"] = valid_from
                    meta["valid_until"] = valid_until
                    meta.setdefault("superseded_by", None)
                    meta.setdefault("tags", [domain, kind])
                    meta.setdefault("confidence", 1.0)
                    meta["content_hash"] = new_hash
                    _update_frontmatter_in_place(md_file, raw, meta)
                else:
                    assigned_id = -1
                stats["created"] += 1

            if assigned_id > 0:
                stem_to_id[md_file.stem.lower()] = assigned_id
                title_to_id[re.sub(r"\s+", " ", title.lower()).strip()] = assigned_id
                note_fact_ids.append((assigned_id, links))

        # Second pass: resolve [[wikilinks]] into memory_edges
        for src_id, links in note_fact_ids:
            for rel_type, target in links:
                dst = _resolve_link_target(target, stem_to_id, title_to_id)
                if not dst or dst == str(src_id):
                    continue
                if not dry_run:
                    exists = c.execute(
                        "SELECT rowid FROM memory_edges WHERE src_id = ? AND dst_id = ? AND rel_type = ? AND valid_until IS NULL",
                        (str(src_id), dst, rel_type),
                    ).fetchone()
                    if not exists:
                        c.execute(
                            "INSERT INTO memory_edges (src_id, dst_id, rel_type, weight, valid_from) "
                            "VALUES (?, ?, ?, 1.0, ?)",
                            (str(src_id), dst, rel_type, now_iso),
                        )
                        stats["edges_upserted"] += 1
                else:
                    stats["edges_upserted"] += 1

        if not dry_run:
            conn.commit()
    finally:
        conn.close()

    return stats


def _update_frontmatter_in_place(md_file: Path, raw: str, meta: dict[str, Any]) -> None:
    if raw.startswith(("---\n", "---\r\n")):
        lines = raw.splitlines()
        for i in range(1, len(lines)):
            if lines[i].strip() == "---":
                rest = "\n".join(lines[i + 1 :]).lstrip("\n")
                md_file.write_text(f"{_render_frontmatter(meta)}\n\n{rest.rstrip()}\n", encoding="utf-8")
                return
    md_file.write_text(f"{_render_frontmatter(meta)}\n\n{raw.lstrip()}", encoding="utf-8")


# ------------------------------------------------------------- consolidate


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    return inter / len(a | b)


def _fact_priority(f: dict[str, Any]) -> tuple[int, int, int]:
    origin_rank = {"verified-fact": 3, "user-statement": 2, "old-memory-import": 1, "auto-extracted": 0}
    return (int(f.get("verified") or 0), origin_rank.get(str(f.get("origin")), 0), int(f["id"]))


def consolidate(db_path: str, vault_path: str, dry_run: bool = False) -> dict[str, Any]:
    """Sleep-Time / Auto-Dream cycle:
    1. Deduplicate near-identical active memories (non-destructive)
    2. Mark superseded contradictory beliefs (valid_until + superseded_by)
    3. Link wikilinks & shared technical entities into memory_edges
    4. Distill recurring failure/fix patterns into procedural/ guardrails
    5. Export Obsidian vault + update 00-index.md
    6. Run PRAGMA optimize on SQLite
    """
    report: dict[str, Any] = {
        "action": "consolidate",
        "dry_run": dry_run,
        "db_path": db_path,
        "vault_path": vault_path,
        "deduplicated": [],
        "contradictions_superseded": [],
        "edges_linked": 0,
        "procedural_distilled": [],
        "vault_export": None,
        "optimized": False,
    }

    conn = _open_db(db_path)
    try:
        c = conn.cursor()
        now_iso = utc_now_iso()
        active = [
            dict(r)
            for r in c.execute(
                "SELECT * FROM facts WHERE deleted = 0 AND superseded_by IS NULL AND valid_until IS NULL ORDER BY id ASC"
            ).fetchall()
        ]
        invalidated_ids: set[int] = set()

        def _mark_superseded(old_id: int, keep_id: int, rel_type: str, reason: str) -> None:
            invalidated_ids.add(old_id)
            if not dry_run:
                c.execute(
                    "UPDATE facts SET valid_until = ?, superseded_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (now_iso, keep_id, old_id),
                )
                c.execute(
                    "INSERT OR IGNORE INTO memory_edges (src_id, dst_id, rel_type, weight, valid_from) "
                    "VALUES (?, ?, ?, 1.0, ?)",
                    (str(keep_id), str(old_id), rel_type, now_iso),
                )
                c.execute(
                    "INSERT INTO audit_log (fact_id, action, details) VALUES (?, 'dream_consolidate', ?)",
                    (old_id, f"{reason}; superseded_by={keep_id}"),
                )

        # 1. Deduplicate near-identical active memories
        tokens_by_id = {int(f["id"]): set(tokenize(f"{f['title']} {f['content']}")) for f in active}
        for i in range(len(active)):
            fi = active[i]
            idi = int(fi["id"])
            if idi in invalidated_ids:
                continue
            for j in range(i + 1, len(active)):
                fj = active[j]
                idj = int(fj["id"])
                if idj in invalidated_ids or fi["domain"] != fj["domain"]:
                    continue
                sim = _jaccard(tokens_by_id[idi], tokens_by_id[idj])
                same_body = _body_hash(fi["title"], fi["content"]) == _body_hash(fj["title"], fj["content"])
                if same_body or (sim >= 0.85 and len(tokens_by_id[idi]) >= 4):
                    keep, drop = (fi, fj) if _fact_priority(fi) >= _fact_priority(fj) else (fj, fi)
                    _mark_superseded(int(drop["id"]), int(keep["id"]), "duplicate_of", f"Deduplicated (sim={sim:.2f})")
                    report["deduplicated"].append({"dropped": int(drop["id"]), "kept": int(keep["id"]), "sim": round(sim, 3)})

        # 2. Contradiction detection (same domain + normalized title, differing content)
        by_key: dict[tuple[str, str], list[dict[str, Any]]] = {}
        for f in active:
            fid = int(f["id"])
            if fid in invalidated_ids:
                continue
            tkey = re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", (f["title"] or "").lower())).strip()
            if len(tkey) >= 4:
                by_key.setdefault((str(f["domain"]), tkey), []).append(f)

        for group in by_key.values():
            if len(group) < 2:
                continue
            ordered = sorted(group, key=_fact_priority, reverse=True)
            winner = ordered[0]
            for older in ordered[1:]:
                oid = int(older["id"])
                if oid not in invalidated_ids:
                    _mark_superseded(oid, int(winner["id"]), "supersedes", "Contradictory belief superseded")
                    report["contradictions_superseded"].append({"superseded": oid, "winner": int(winner["id"])})

        # Remaining active facts
        live = [f for f in active if int(f["id"]) not in invalidated_ids]
        title_to_id = {re.sub(r"\s+", " ", (f["title"] or "").lower()).strip(): int(f["id"]) for f in live}

        def _upsert_edge(src: str, dst: str, rel: str, weight: float) -> None:
            if src == dst:
                return
            exists = c.execute(
                "SELECT rowid FROM memory_edges WHERE src_id = ? AND dst_id = ? AND rel_type = ? AND valid_until IS NULL",
                (src, dst, rel),
            ).fetchone()
            if exists:
                return
            report["edges_linked"] += 1
            if not dry_run:
                c.execute(
                    "INSERT INTO memory_edges (src_id, dst_id, rel_type, weight, valid_from) VALUES (?, ?, ?, ?, ?)",
                    (src, dst, rel, weight, now_iso),
                )

        # 3. Link explicit [[wikilinks]] and shared technical entities into memory_edges
        entity_map: dict[str, list[int]] = {}
        for f in live:
            fid = int(f["id"])
            text = f"{f['title']}\n{f['content']}"
            for rel, target in extract_wikilinks(text):
                dst = _resolve_link_target(target, {}, title_to_id)
                if dst != str(fid):
                    _upsert_edge(str(fid), dst, rel, 1.0)
            entities = {m.group(0).lower() for m in _ENTITY_RE.finditer(text) if len(m.group(0)) >= 4}
            for ent in entities:
                entity_map.setdefault(ent, []).append(fid)

        # Connect facts sharing rare/specific technical entities (appearing in 2..8 facts)
        for fids in entity_map.values():
            uniq = sorted(set(fids))
            if 2 <= len(uniq) <= 8:
                for i in range(len(uniq)):
                    for j in range(i + 1, len(uniq)):
                        _upsert_edge(str(uniq[i]), str(uniq[j]), "shared_entity", 0.6)

        # 4. Distill recurring failures into procedural/ guardrails
        failure_facts = [
            f for f in live
            if (f.get("memory_kind") or "episodic") != "procedural"
            and _FAILURE_RE.search(f"{f['title']} {f['content']}")
        ]
        existing_proc_titles = {
            re.sub(r"\s+", " ", (f["title"] or "").lower()).strip()
            for f in live
            if (f.get("memory_kind") or "") == "procedural"
        }
        # Cluster failure facts by shared technical tokens within the same domain
        used_failures: set[int] = set()
        for i, fi in enumerate(failure_facts):
            idi = int(fi["id"])
            if idi in used_failures:
                continue
            ti = set(tokenize(f"{fi['title']} {fi['content']}"))
            cluster = [fi]
            for fj in failure_facts[i + 1 :]:
                idj = int(fj["id"])
                if idj in used_failures or fj["domain"] != fi["domain"]:
                    continue
                tj = set(tokenize(f"{fj['title']} {fj['content']}"))
                if len(ti & tj) >= 2:
                    cluster.append(fj)
            if len(cluster) >= 2:
                for item in cluster:
                    used_failures.add(int(item["id"]))
                shared = sorted(set.intersection(*(set(tokenize(f"{x['title']} {x['content']}")) for x in cluster)))[:4]
                topic = " ".join(shared).strip() if shared else str(fi["domain"]).strip()
                guardrail_title = re.sub(r"\s+", " ", f"Guardrail: {topic}").strip()[:120].strip()
                norm_gtitle = re.sub(r"\s+", " ", guardrail_title.lower()).strip()
                if norm_gtitle in existing_proc_titles:
                    continue
                bullets = "; ".join(f"{x['title']} — {x['content'][:160]}" for x in cluster[:4])
                guardrail_content = f"Distilled procedural guardrail from {len(cluster)} recurring issues: {bullets}"
                if is_secret(guardrail_content):
                    continue
                g_hash = _body_hash(guardrail_title, guardrail_content)
                source_ids = [int(x["id"]) for x in cluster]
                if not dry_run:
                    c.execute(
                        "INSERT INTO facts (domain, title, content, content_hash, origin, verified, "
                        "valid_from, ingested_at, memory_kind) "
                        "VALUES (?, ?, ?, ?, 'auto-extracted', 0, ?, ?, 'procedural')",
                        (fi["domain"], guardrail_title, guardrail_content, g_hash, now_iso, now_iso),
                    )
                    new_gid = int(c.lastrowid or 0)
                    c.execute(
                        "INSERT INTO audit_log (fact_id, action, details) VALUES (?, 'dream_distill', ?)",
                        (new_gid, f"Distilled procedural guardrail from facts {source_ids}"),
                    )
                    for sid in source_ids:
                        _upsert_edge(str(new_gid), str(sid), "distilled_from", 1.0)
                else:
                    new_gid = None
                existing_proc_titles.add(norm_gtitle)
                report["procedural_distilled"].append({
                    "id": new_gid,
                    "title": guardrail_title,
                    "sources": source_ids,
                })

        if not dry_run:
            conn.commit()
            c.execute("PRAGMA optimize;")
            report["optimized"] = True
    finally:
        conn.close()

    # 5. Export Obsidian vault + update 00-index.md
    report["vault_export"] = export_vault(db_path, vault_path, dry_run=dry_run)
    return report


# --------------------------------------------------------------------- CLI


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="zenith-dream",
        description="OpenCode Zenith Obsidian Canonical Vault & Sleep-Time Compute Daemon",
    )
    parser.add_argument("--db", default=DEFAULT_DB, help=f"Path to l2_memory.db (default: {DEFAULT_DB})")
    parser.add_argument("--vault", default=DEFAULT_VAULT, help=f"Path to Obsidian vault (default: {DEFAULT_VAULT})")
    parser.add_argument("--export", action="store_true", help="Export l2_memory.db into the Obsidian vault")
    parser.add_argument("--import", dest="do_import", action="store_true", help="Import edited/new Obsidian notes + [[wikilinks]] into l2_memory.db")
    parser.add_argument("--consolidate", action="store_true", help="Run Sleep-Time consolidation (dedup, link, supersede, distill, export, optimize)")
    parser.add_argument("--dry-run", action="store_true", help="Preview changes without mutating SQLite or vault files")
    parser.add_argument("--json", dest="as_json", action="store_true", help="Output machine-readable JSON")
    args = parser.parse_args(argv)

    if not (args.export or args.do_import or args.consolidate):
        if args.dry_run:
            args.consolidate = True
        else:
            parser.print_help()
            return 0

    results: list[dict[str, Any]] = []
    if args.do_import:
        results.append(import_vault(args.db, args.vault, dry_run=args.dry_run))
    if args.consolidate:
        results.append(consolidate(args.db, args.vault, dry_run=args.dry_run))
    elif args.export:
        results.append(export_vault(args.db, args.vault, dry_run=args.dry_run))

    payload: Any = results[0] if len(results) == 1 else {"steps": results}
    if args.as_json:
        print(json.dumps(payload, indent=2))
    else:
        for res in results:
            act = res.get("action", "run")
            prefix = "[DRY-RUN] " if res.get("dry_run") else ""
            if act == "export":
                print(
                    f"{prefix}Exported {res['exported']} facts ({res['unchanged']} unchanged, "
                    f"{res['preserved_user_edits']} user edits preserved, {res['episodes_exported']} episodes) "
                    f"-> {res['vault_path']}"
                )
            elif act == "import":
                print(
                    f"{prefix}Imported vault ({res['scanned']} scanned): {res['created']} created, "
                    f"{res['updated']} updated, {res['edges_upserted']} edges upserted, "
                    f"{res['secrets_blocked']} secrets blocked"
                )
            elif act == "consolidate":
                ve = res.get("vault_export") or {}
                print(
                    f"{prefix}Consolidated: {len(res['deduplicated'])} deduped, "
                    f"{len(res['contradictions_superseded'])} contradictions superseded, "
                    f"{res['edges_linked']} edges linked, {len(res['procedural_distilled'])} procedural guardrails distilled; "
                    f"vault exported={ve.get('exported', 0)}; optimized={res['optimized']}"
                )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
