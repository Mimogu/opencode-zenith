"""
agy_recall: semantic + episodic layer on top of the AGY memory store.

Writer side of the context engine. The OpenCode plugin (Bun) only reads these
tables; this module is the one place that embeds and indexes:

  fact_vectors   one embedding per active fact (refreshed when the fact changes)
  episodes       one gist per past OpenCode session (title + compaction summary
                 or first request / last answer), with FTS5 and an embedding
  kv             indexer watermarks

Embeddings come from a local Ollama model. Every function degrades to keyword
search when Ollama is unavailable; nothing here may raise into a caller.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import math
import os
import re
import sqlite3
import struct
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.realpath(__file__)))
from collections.abc import Iterable
from typing import Any

from agy_keywords import KeywordIndex, tokenize


def _ro_sqlite_uri(path: str) -> str:
    return f"{Path(os.path.abspath(path)).as_uri()}?mode=ro"


def _loads_dict(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, (str, bytes, bytearray)):
        return {}
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}
    except (ValueError, TypeError):
        return {}


def _safe_date_ymd(ms: Any) -> str:
    try:
        ts = max(0.0, float(ms or 0) / 1000.0)
        return time.strftime("%Y-%m-%d", time.localtime(ts))
    except (OSError, OverflowError, TypeError, ValueError):
        return "1970-01-01"


# realpath: mem, memory_mcp and the sentinel import this file through the ~/.local/lib symlink,
# and the calibration file lives next to the real file in the harness repo
def _active_model() -> str:
    """Embedding model: $OPENCODE_EMBED_MODEL, else "_active" in memory-calibration.json (the one
    place the choice is recorded; the plugin reads the same key), else embeddinggemma."""
    if os.environ.get("OPENCODE_EMBED_MODEL"):
        return os.environ["OPENCODE_EMBED_MODEL"]
    try:
        f = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "memory-calibration.json")
        with open(f, encoding="utf-8") as _f:
            return json.load(_f).get("_active") or "embeddinggemma"
    except (OSError, ValueError, TypeError):
        return "embeddinggemma"


EMBED_MODEL = _active_model()
_DEFAULT_OLLAMA_HOST = os.environ.get("OLLAMA_HOST", "127.0.0.1:11434")
OLLAMA = "http://" + _DEFAULT_OLLAMA_HOST.replace("http://", "").replace("https://", "")
OPENCODE_DB = os.path.expanduser("~/.local/share/opencode/opencode.db")


def _ollama_base() -> str:
    env_host = os.environ.get("OLLAMA_HOST")
    if env_host:
        return "http://" + env_host.replace("http://", "").replace("https://", "")
    return OLLAMA

# Sessions started by the harness itself (lab, sentinel probes, scratch work)
# are noise for recall.
SKIP_DIR_RE = re.compile(r"^(/tmp|/var/tmp|/private/tmp)(/|$)")

SCHEMA = """
CREATE TABLE IF NOT EXISTS fact_vectors (
    fact_id INTEGER PRIMARY KEY,
    model   TEXT NOT NULL,
    hash    TEXT NOT NULL,
    vec     BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS episodes (
    session_id   TEXT PRIMARY KEY,
    directory    TEXT,
    title        TEXT,
    time_updated INTEGER,
    gist         TEXT NOT NULL,
    hash         TEXT NOT NULL,
    model        TEXT,
    vec          BLOB
);
CREATE INDEX IF NOT EXISTS idx_episodes_updated ON episodes(time_updated);
CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(
    title, gist, content='episodes', content_rowid='rowid', prefix='2 3 4'
);
CREATE TRIGGER IF NOT EXISTS episodes_ai AFTER INSERT ON episodes BEGIN
    INSERT INTO episodes_fts(rowid, title, gist) VALUES (new.rowid, new.title, new.gist);
END;
CREATE TRIGGER IF NOT EXISTS episodes_ad AFTER DELETE ON episodes BEGIN
    INSERT INTO episodes_fts(episodes_fts, rowid, title, gist) VALUES ('delete', old.rowid, old.title, old.gist);
END;
CREATE TRIGGER IF NOT EXISTS episodes_au AFTER UPDATE OF title, gist ON episodes BEGIN
    INSERT INTO episodes_fts(episodes_fts, rowid, title, gist) VALUES ('delete', old.rowid, old.title, old.gist);
    INSERT INTO episodes_fts(rowid, title, gist) VALUES (new.rowid, new.title, new.gist);
END;
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
"""


def ensure_schema(con: sqlite3.Connection) -> None:
    with contextlib.suppress(sqlite3.Error):
        con.execute("PRAGMA busy_timeout = 15000")
    con.executescript(SCHEMA)


# ------------------------------------------------------------------ vectors

def pack(vec: list[float]) -> bytes:
    return struct.pack(f"<{len(vec)}f", *vec)


def unpack(blob: bytes | None) -> list[float] | None:
    if not blob or len(blob) % 4 != 0:
        return None
    return list(struct.unpack(f"<{len(blob) // 4}f", blob))


def _norm(v: list[float]) -> list[float]:
    n = sum(x * x for x in v) ** 0.5 or 1.0
    return [x / n for x in v]


# (query prefix, document prefix) each model was trained with; keep in sync with embed.mjs
PREFIXES = {
    "nomic-embed-text": ("search_query: ", "search_document: "),
    "embeddinggemma": ("task: search result | query: ", "title: none | text: "),
    "embeddinggemma:300m-qat-q8_0": ("task: search result | query: ", "title: none | text: "),
    "embeddinggemma:300m-qat-q4_0": ("task: search result | query: ", "title: none | text: "),
    "qwen3-embedding:0.6b": (("Instruct: Given a user's message to a coding assistant, retrieve the stored "
                              "memories and past conversations relevant to it\nQuery: "), ""),
    "granite-embedding:278m": ("", ""),
    "all-minilm": ("", ""),
}


# per-model thresholds from memory-calibration.json (tools/recall_eval.py --write); the
# plugin reads the same file. Defaults are the nomic-embed-text calibration.
CALIBRATION_FILE = os.path.join(os.path.dirname(os.path.dirname(os.path.realpath(__file__))), "memory-calibration.json")
_DEFAULT_CAL = {
    "fact_min": 0.58, "episode_min": 0.58, "rel_gap": 0.08,
    "duplicate": 0.895, "related": 0.643, "kw_relief": 0.0,
    "kw_cover": 0.5, "kw_only_cover": 0.6, "kw_only_rel": 0.5,
}
_CAL_MTIME: float | None = None
_CAL_RAW: dict[str, Any] = {}


def _load_calibration_raw() -> tuple[dict[str, Any], bool]:
    global _CAL_MTIME, _CAL_RAW
    try:
        mtime = os.path.getmtime(CALIBRATION_FILE)
    except OSError:
        changed = _CAL_MTIME is not None
        _CAL_MTIME = None
        _CAL_RAW = {}
        return _CAL_RAW, changed
    if _CAL_MTIME == mtime:
        return _CAL_RAW, False
    try:
        with open(CALIBRATION_FILE, encoding="utf-8") as _f:
            loaded = json.load(_f)
        _CAL_RAW = loaded if isinstance(loaded, dict) else {}
        _CAL_MTIME = mtime
        return _CAL_RAW, True
    except (OSError, ValueError, TypeError):
        return _CAL_RAW, False


def calibration(model: str | None = None) -> dict:
    raw, changed = _load_calibration_raw()
    active = os.environ.get("OPENCODE_EMBED_MODEL") or raw.get("_active") or "embeddinggemma"
    target = model if model is not None else active
    cal = dict(_DEFAULT_CAL)
    cal.update(raw.get("_keyword", {}))  # model-independent keyword-only thresholds
    cal.update(raw.get(target, {}))
    if model is None and (changed or active != EMBED_MODEL or cal != _CAL):
        _apply_active_calibration(active, cal)
    return cal


def _apply_active_calibration(active: str, cal: dict) -> None:
    global EMBED_MODEL, _CAL, FACT_MIN_COS, FACT_REL_GAP, EPISODE_MIN_COS, DUPLICATE_COS, RELATED_COS
    if active != EMBED_MODEL:
        _QUERY_CACHE.clear()
    EMBED_MODEL = active
    _CAL = dict(cal)
    FACT_MIN_COS = _CAL["fact_min"]
    FACT_REL_GAP = _CAL["rel_gap"]
    EPISODE_MIN_COS = _CAL["episode_min"]
    DUPLICATE_COS = _CAL["duplicate"]
    RELATED_COS = _CAL["related"]


_QUERY_CACHE: dict[tuple[str, str], list[float]] = {}
_CAL: dict[str, Any] = dict(_DEFAULT_CAL)
FACT_MIN_COS = _CAL["fact_min"]
FACT_REL_GAP = _CAL["rel_gap"]
EPISODE_MIN_COS = _CAL["episode_min"]
DUPLICATE_COS = _CAL["duplicate"]
RELATED_COS = _CAL["related"]
calibration()


def embed(texts: list[str], kind: str = "doc", timeout: float = 60.0) -> list[list[float]] | None:
    """Normalized embeddings, or None when Ollama is unavailable or lexical-only mode is enabled."""
    if os.environ.get("OPENCODE_LEXICAL_ONLY") == "1" or os.environ.get("OPENCODE_NO_EMBED") == "1":
        return None
    if not texts:
        return []
    calibration()
    if kind == "query" and len(texts) == 1 and (OLLAMA, texts[0]) in _QUERY_CACHE:
        return [_QUERY_CACHE[(OLLAMA, texts[0])]]
    ollama_url = _ollama_base()
    if kind == "query" and len(texts) == 1 and (ollama_url, texts[0]) in _QUERY_CACHE:
        return [_QUERY_CACHE[(ollama_url, texts[0])]]
    pq, pd = PREFIXES.get(EMBED_MODEL, ("", ""))
    prefix = pq if kind == "query" else pd
    body = json.dumps({"model": EMBED_MODEL, "input": [prefix + t[:6000] for t in texts],
                       "keep_alive": "20m", "truncate": True}).encode("utf-8", "replace")
    req = urllib.request.Request(f"{ollama_url}/api/embed", body, {"content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = json.load(r)
        out = [_norm(e) for e in data.get("embeddings", [])]
        if kind == "query" and len(texts) == 1 and out:
            if len(_QUERY_CACHE) > 256:
                _QUERY_CACHE.pop(next(iter(_QUERY_CACHE)))
            _QUERY_CACHE[(ollama_url, texts[0])] = out[0]
        return out
    except (OSError, ValueError, TypeError):
        return None


def dot(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    return sum(x * y for x, y in zip(a, b, strict=False))


def fact_hash(title: str, content: str) -> str:
    return hashlib.sha256(f"{EMBED_MODEL}\n{title}\n{content}".encode("utf-8", "replace")).hexdigest()[:24]


def _facts_columns(con: sqlite3.Connection) -> set[str]:
    try:
        return {r[1] for r in con.execute("PRAGMA table_info(facts)").fetchall()}
    except sqlite3.Error:
        return set()


def _active_fact_where(con: sqlite3.Connection, include_historical: bool = False, alias: str = "f") -> str:
    cols = _facts_columns(con)
    prefix = f"{alias}." if alias else ""
    if include_historical:
        return f"{prefix}deleted = 0"
    clause = f"{prefix}superseded_by IS NULL AND {prefix}deleted = 0"
    if "valid_until" in cols:
        clause += f" AND {prefix}valid_until IS NULL"
    return clause


def index_facts(con: sqlite3.Connection, batch: int = 32) -> int:
    """Embed active facts whose vector is missing or stale. Returns count embedded."""
    calibration()
    ensure_schema(con)
    active_where = _active_fact_where(con, include_historical=False, alias="f")
    rows = con.execute(f"""
        SELECT f.id, f.title, f.content, v.hash
        FROM facts f LEFT JOIN fact_vectors v ON v.fact_id = f.id
        WHERE {active_where}
    """).fetchall()
    todo = [(r[0], r[1], r[2]) for r in rows if r[3] != fact_hash(r[1], r[2])]
    done = 0
    for i in range(0, len(todo), batch):
        chunk = todo[i:i + batch]
        vecs = embed([f"{t}\n{c}" for _, t, c in chunk])
        if not vecs:
            break
        con.executemany(
            "INSERT INTO fact_vectors(fact_id, model, hash, vec) VALUES (?,?,?,?) "
            "ON CONFLICT(fact_id) DO UPDATE SET model=excluded.model, hash=excluded.hash, vec=excluded.vec",
            [(fid, EMBED_MODEL, fact_hash(t, c), pack(v)) for (fid, t, c), v in zip(chunk, vecs, strict=False)])
        done += len(chunk)
    # vectors of facts that are no longer active are dead weight
    inactive_clause = "superseded_by IS NOT NULL OR deleted = 1"
    if "valid_until" in _facts_columns(con):
        inactive_clause += " OR valid_until IS NOT NULL"
    con.execute(f"DELETE FROM fact_vectors WHERE fact_id IN (SELECT id FROM facts WHERE {inactive_clause})")
    con.commit()
    return done


# ----------------------------------------------------------------- episodes

def _text_parts(data: dict) -> str:
    if isinstance(data.get("text"), str):
        return data["text"]
    out = []
    for p in data.get("content") or []:
        if isinstance(p, dict) and p.get("type") == "text" and isinstance(p.get("text"), str):
            out.append(p["text"])
    return "\n".join(out)


def _session_part_schema(src: sqlite3.Connection) -> tuple[bool, bool]:
    """Return (message_has_id, has_session_part_table) for backwards compatibility with <= v2.3.2 & test DBs."""
    try:
        cols = {str(r[1]) for r in src.execute("PRAGMA table_info(session_message)").fetchall()}
        has_id = "id" in cols
        if not has_id:
            return False, False
        part_tbl = src.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_part'"
        ).fetchone()
        return has_id, bool(part_tbl)
    except sqlite3.Error:
        return False, False


def _hydrated_message_text(
    src: sqlite3.Connection,
    msg_id: str | None,
    data: dict,
    has_parts: bool,
) -> str:
    inline = _text_parts(data)
    if inline.strip() or not has_parts or not msg_id:
        return inline
    try:
        rows = src.execute(
            "SELECT data FROM session_part WHERE message_id=? AND type='text' ORDER BY ordinal",
            (msg_id,),
        ).fetchall()
    except sqlite3.Error:
        return inline
    texts: list[str] = []
    for (pdata,) in rows:
        pd = _loads_dict(pdata)
        t = pd.get("text")
        if isinstance(t, str) and t:
            texts.append(t)
    return "\n".join(texts) if texts else inline


_SECRET_RES = [
    re.compile(r"-----BEGIN[ A-Z]*PRIVATE KEY-----[\s\S]*?(?:-----END[ A-Z]*PRIVATE KEY-----|$)"),
    re.compile(r"\b(?:sk|pk|rk)-[A-Za-z0-9_\-]{16,}"),
    re.compile(r"\b(?:fal_sk|hf|ghp|gho|ghs|github_pat|glpat|xox[abpr]|AIza|nvapi|gsk|xai)[_-][A-Za-z0-9_:\-]{16,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9_\-.=]{20,}"),
]
# NAME=value where NAME looks like a credential; the name is kept for context
_SECRET_ASSIGN = re.compile(r"(?i)\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD))(\s*[=:]\s*)[\"']?[^\s\"']{8,}")
_LONG_TOKEN = re.compile(r"[A-Za-z0-9+_\-:]{28,}")


def _entropy(t: str) -> float:
    return -sum(t.count(c) / len(t) * math.log2(t.count(c) / len(t)) for c in set(t))


def _looks_random(t: str) -> bool:
    # hex digests (commits, checksums) stay below 4.3 bits/char; random keys mix cases and digits
    return _entropy(t) > 4.3 and any(c.isdigit() for c in t) and any(c.isalpha() for c in t)


def redact(text: str) -> str:
    """Replace credentials with [REDACTED] before anything reaches the index."""
    text = str(text or "").encode("utf-8", "replace").decode("utf-8")
    for rx in _SECRET_RES:
        text = rx.sub("[REDACTED]", text)
    text = _SECRET_ASSIGN.sub(lambda m: f"{m.group(1)}{m.group(2)}[REDACTED]", text)
    return _LONG_TOKEN.sub(lambda m: "[REDACTED]" if _looks_random(m.group(0)) else m.group(0), text)


def _clip(s: str, n: int) -> str:
    s = re.sub(r"\s+", " ", s or "").strip()
    return s if len(s) <= n else s[: n - 1] + "…"


def build_gist(src: sqlite3.Connection, session_id: str, title: str) -> str | None:
    """Title + newest compaction summary, else first request + last answer."""
    if not (title or "").strip():
        return None  # interactive sessions always get a title; untitled ones are bench/probe runs
    has_id, has_parts = _session_part_schema(src)
    summary_row = src.execute(
        "SELECT data FROM session_message WHERE session_id=? AND type='compaction' "
        "ORDER BY seq DESC LIMIT 1", (session_id,)).fetchone()
    summary_data = _loads_dict(summary_row[0]) if summary_row else {}
    if not str(summary_data.get("summary") or "").strip():
        summary_data = {}
    msg_select = "SELECT id, data FROM session_message" if has_id else "SELECT NULL, data FROM session_message"
    first_row = src.execute(
        f"{msg_select} WHERE session_id=? AND type='user' ORDER BY seq LIMIT 1",
        (session_id,)).fetchone()
    first_data = _loads_dict(first_row[1]) if first_row else {}
    if not first_row and not summary_data:
        return None
    if not summary_data:
        # one-shot probes ("add2 function for a+b": 1-2 replies) are recall noise;
        # a real task, even from a single request, takes several assistant steps
        steps = src.execute("SELECT count(*) FROM session_message WHERE session_id=? AND type='assistant'",
                            (session_id,)).fetchone()[0]
        if steps < 4:
            return None
    parts = [title or ""]
    first_text = _hydrated_message_text(src, first_row[0], first_data, has_parts) if first_row else ""
    if first_row:
        parts.append("Request: " + _clip(first_text, 500))
    if summary_data:
        parts.append("Summary: " + _clip(str(summary_data.get("summary") or ""), 1400))
    else:
        last = src.execute(
            f"{msg_select} WHERE session_id=? AND type='assistant' "
            "ORDER BY seq DESC LIMIT 3", (session_id,)).fetchall()
        answer = next(
            (t for t in (_hydrated_message_text(src, r[0], _loads_dict(r[1]), has_parts) for r in last) if t.strip()),
            "",
        )
        if answer:
            parts.append("Outcome: " + _clip(answer, 700))
    if not summary_data and first_row and len(first_text.strip()) < 40:
        return None  # "say OK in 1 word" probes
    gist = redact("\n".join(p for p in parts if p))
    return gist if len(gist) > 40 else None


def index_episodes(con: sqlite3.Connection, src_path: str = OPENCODE_DB,
                   max_sessions: int = 400, settle_ms: int = 10 * 60 * 1000) -> dict:
    """Incrementally index finished top-level sessions. A session counts as
    finished once it has been quiet for `settle_ms`; later activity re-indexes it."""
    ensure_schema(con)
    stats = {"indexed": 0, "embedded": 0}
    # vectors from another embedding model are not comparable: queue them for re-embedding
    con.execute("UPDATE episodes SET vec = NULL, model = NULL WHERE vec IS NOT NULL AND model IS NOT ?", (EMBED_MODEL,))
    if not os.path.exists(src_path):
        return stats
    try:
        hydration_ver = (con.execute("SELECT value FROM kv WHERE key='episodes_hydration_version'").fetchone() or [""])[0]
    except sqlite3.Error:
        hydration_ver = ""
    if hydration_ver not in ("2", "2-in-progress"):
        con.execute(
            "INSERT INTO kv(key,value) VALUES('episodes_watermark','0') "
            "ON CONFLICT(key) DO UPDATE SET value='0'"
        )
        con.execute(
            "INSERT INTO kv(key,value) VALUES('episodes_hydration_version','2-in-progress') "
            "ON CONFLICT(key) DO UPDATE SET value='2-in-progress'"
        )
        hydration_ver = "2-in-progress"
    need_hydration_backfill = hydration_ver == "2-in-progress"
    try:
        mark = int((con.execute("SELECT value FROM kv WHERE key='episodes_watermark'").fetchone() or ["0"])[0])
    except (TypeError, ValueError):
        mark = 0
    cutoff = int(time.time() * 1000) - settle_ms
    src = sqlite3.connect(_ro_sqlite_uri(src_path), uri=True, timeout=10)
    try:
        rows = src.execute("""
            SELECT id, directory, title, time_updated FROM session_v2
            WHERE parent_id IS NULL AND title IS NOT NULL AND trim(title) != ''
              AND time_updated > ? AND time_updated <= ?
            ORDER BY time_updated LIMIT ?""", (mark, cutoff, max_sessions)).fetchall()
        new_mark = mark
        for sid, directory, title, updated in rows:
            new_mark = max(new_mark, updated or 0)
            if directory and SKIP_DIR_RE.match(directory):
                continue
            gist = build_gist(src, sid, title or "")
            if not gist:
                continue
            h = hashlib.sha256(f"{EMBED_MODEL}\n{gist}".encode("utf-8", "replace")).hexdigest()[:24]
            con.execute("""
                INSERT INTO episodes(session_id, directory, title, time_updated, gist, hash)
                VALUES (?,?,?,?,?,?)
                ON CONFLICT(session_id) DO UPDATE SET directory=excluded.directory, title=excluded.title,
                  time_updated=excluded.time_updated, gist=excluded.gist, hash=excluded.hash,
                  vec=CASE WHEN episodes.hash=excluded.hash THEN episodes.vec ELSE NULL END""",
                        (sid, directory, title, updated, gist, h))
            stats["indexed"] += 1
        con.execute("INSERT INTO kv(key,value) VALUES('episodes_watermark',?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (str(new_mark),))
        if need_hydration_backfill and len(rows) < max_sessions:
            con.execute(
                "INSERT INTO kv(key,value) VALUES('episodes_hydration_version','2') "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value"
            )
        con.commit()
    finally:
        src.close()

    pending = con.execute("SELECT session_id, gist FROM episodes WHERE vec IS NULL LIMIT 512").fetchall()
    for i in range(0, len(pending), 16):
        chunk = pending[i:i + 16]
        vecs = embed([g for _, g in chunk])
        if not vecs:
            break
        con.executemany("UPDATE episodes SET vec=?, model=? WHERE session_id=?",
                        [(pack(v), EMBED_MODEL, sid) for (sid, _), v in zip(chunk, vecs, strict=False)])
        stats["embedded"] += len(chunk)
    con.commit()
    return stats


# ------------------------------------------------------------- extraction

_DEFAULT_GATEWAY = "http://127.0.0.1:20128/v1"


def _normalize_gateway_v1(raw: str) -> str:
    base = (raw or "").strip().rstrip("/") or _DEFAULT_GATEWAY
    return base if base.endswith("/v1") else f"{base}/v1"


GATEWAY = _normalize_gateway_v1(os.environ.get("OMNIROUTE_URL", _DEFAULT_GATEWAY))
EXTRACT_MODEL = os.environ.get("MEMORY_EXTRACT_MODEL", "omni-quick")
EXTRACT_PER_PASS = 5


def _resolve_config_dir() -> str:
    env_dir = (os.environ.get("OPENCODE_CONFIG_DIR") or "").strip()
    if env_dir:
        return os.path.abspath(env_dir)
    repo_cfg = os.path.dirname(os.path.dirname(os.path.realpath(__file__)))
    if os.path.isfile(os.path.join(repo_cfg, "oclib.py")):
        return repo_cfg
    return os.path.expanduser("~/.config/opencode")


def _load_oclib() -> Any | None:
    try:
        import oclib
        return oclib
    except ImportError:
        for cand in (
            _resolve_config_dir(),
            os.path.dirname(os.path.dirname(os.path.realpath(__file__))),
            os.path.expanduser("~/.config/opencode"),
        ):
            if cand and os.path.isfile(os.path.join(cand, "oclib.py")):
                if cand not in sys.path:
                    sys.path.insert(0, cand)
                try:
                    import oclib
                    return oclib
                except ImportError:
                    continue
    return None


def _extract_wire_model() -> str:
    raw = (os.environ.get("MEMORY_EXTRACT_MODEL") or EXTRACT_MODEL or "omni-quick").strip()
    return raw.removeprefix("omniroute/")


def _gateway_v1_url() -> str:
    env_url = (os.environ.get("OMNIROUTE_URL") or "").strip()
    if env_url:
        return _normalize_gateway_v1(env_url)
    if GATEWAY and GATEWAY != _DEFAULT_GATEWAY:
        return _normalize_gateway_v1(GATEWAY)
    oclib = _load_oclib()
    if oclib is not None and hasattr(oclib, "omniroute_v1_url"):
        cfg_dir = os.environ.get("OPENCODE_CONFIG_DIR") or oclib.CONFIG_DIR
        return oclib.omniroute_v1_url(config_dir=cfg_dir)
    return _DEFAULT_GATEWAY


def _omniroute_api_key() -> str:
    env_key = (os.environ.get("OMNIROUTE_API_KEY") or "").strip()
    if env_key and not env_key.startswith(("sk-your-", "nvapi-your-", "omni-your-", "your-")):
        return env_key
    oclib = _load_oclib()
    if oclib is not None and hasattr(oclib, "env_secret"):
        cfg_dir = os.environ.get("OPENCODE_CONFIG_DIR") or oclib.CONFIG_DIR
        return oclib.env_secret("OMNIROUTE_API_KEY", config_dir=cfg_dir)
    return ""
JUDGE_PROMPT = """Two memory entries about the same user. OLD was stored earlier; NEW comes from a later conversation.
OLD: {old}
NEW: {new}
Answer with exactly one word:
UPDATE    - both describe the SAME attribute (e.g. which desktop, which default browser, a stated limit)
            and NEW gives a different or corrected value for it; a related but different topic is NOT an update
DUPLICATE - NEW says nothing OLD does not already say
DIFFERENT - they are about different things and both should be kept"""
EXTRACT_PROMPT = """You maintain a coding assistant's long-term memory about ONE user.
From the conversation excerpt below (the user's own messages, then the session summary), extract
at most 3 facts that will still be true and useful in future, unrelated sessions:
- the user's stated preferences and working style ("prefers X", "never wants Y")
- decisions the user made or confirmed about their setup, tools or projects
- durable facts about their machine, accounts or environment the user stated or that were verified
Rules: no secrets, keys, tokens or passwords; nothing about the task in progress, file contents,
file paths, package or plugin names, config values, code structure, error messages or one-off steps
(those go stale and the repo records them); no prices, stock, shop listings or purchase
recommendations (market data goes stale within days); no guesses. User messages often paste a
prompt or brief written for another agent: a device, account or plan named there is the user's own
only if the user says so (they may be helping a friend), so leave such facts out unless the user's
own words make ownership clear. Write each fact self-contained in one or two sentences. This conversation took place on {date}: date any decision "as of {date}", never with another date.
If nothing qualifies, return an empty list. Answer with JSON only:
{{"facts": [{{"domain": "coding|documents|media|images|academic|web|gamedev|general", "title": "<= 8 words", "content": "..."}}]}}

--- excerpt ---
{excerpt}"""


def _session_excerpt(src: sqlite3.Connection, session_id: str, limit: int = 6000) -> str:
    has_id, has_parts = _session_part_schema(src)
    msg_select = "SELECT id, data FROM session_message" if has_id else "SELECT NULL, data FROM session_message"
    users = [
        _hydrated_message_text(src, mid, _loads_dict(d), has_parts)
        for mid, d in src.execute(f"{msg_select} WHERE session_id=? AND type='user' ORDER BY seq", (session_id,))
    ]
    summary_row = src.execute("SELECT data FROM session_message WHERE session_id=? AND type='compaction' "
                              "ORDER BY seq DESC LIMIT 1", (session_id,)).fetchone()
    parts = ["User: " + _clip(u, 700) for u in users if u.strip()]
    text = "\n".join(parts)[: limit - 1500]
    if summary_row:
        sum_text = str(_loads_dict(summary_row[0]).get("summary") or "")
        if sum_text.strip():
            text += "\n\nSummary: " + _clip(sum_text, 1500)
    return redact(text)


def extraction_allowed() -> bool:
    oclib = _load_oclib()
    if oclib is None:
        return False
    env_dir = (os.environ.get("OPENCODE_CONFIG_DIR") or "").strip()
    wire_model = _extract_wire_model()
    if env_dir and os.path.abspath(env_dir) != os.path.abspath(oclib.CONFIG_DIR):
        orig_dir = oclib.CONFIG_DIR
        try:
            oclib.CONFIG_DIR = os.path.abspath(env_dir)
            policy = oclib.routing_policy()
        finally:
            oclib.CONFIG_DIR = orig_dir
    else:
        policy = oclib.routing_policy()
    return bool(
        oclib.route_allowed(f"omniroute/{wire_model}", "chore", policy)
        or oclib.route_allowed(f"omniroute/{wire_model}", "background", policy)
    )


def _chat(prompt: str, timeout: float = 180, max_tokens: int = 8192) -> str | None:
    # omni-quick may route to a thinking model that spends thousands of tokens
    # reasoning before emitting content; a 700-token cap returned no answer at all.
    key = _omniroute_api_key()
    if not key or not extraction_allowed():
        return None
    wire_model = _extract_wire_model()
    gateway_url = _gateway_v1_url()
    body = json.dumps({"model": wire_model, "temperature": 0, "max_tokens": max_tokens,
                       "messages": [{"role": "user", "content": prompt}]}).encode("utf-8", "replace")
    req = urllib.request.Request(f"{gateway_url}/chat/completions", body,
                                 {"content-type": "application/json", "authorization": f"Bearer {key}"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)["choices"][0]["message"]["content"] or ""
    except (OSError, ValueError, TypeError, KeyError, IndexError):
        return None


def _parse_facts(text: str) -> list[dict]:
    m = re.search(r"\{[\s\S]*\}", text or "")
    if not m:
        return []
    try:
        facts = json.loads(m.group(0)).get("facts", [])
    except (ValueError, TypeError):
        return []
    out = []
    for f in facts[:3]:
        if not isinstance(f, dict):
            continue
        title, content = str(f.get("title", "")).strip(), str(f.get("content", "")).strip()
        if 3 <= len(title) <= 120 and 15 <= len(content) <= 600:
            out.append({"domain": f.get("domain") if f.get("domain") in ("coding", "documents", "media", "images",
                        "academic", "web", "gamedev", "general") else "general", "title": title, "content": content})
    return out


def _set_source(db_path: str, fact_id: int, session_id: str) -> None:
    """Record which session an auto fact came from, so it can be checked against what the user said."""
    with contextlib.closing(sqlite3.connect(db_path, timeout=10)) as con:
        con.execute("PRAGMA busy_timeout = 10000")
        if "source_session" not in {r[1] for r in con.execute("PRAGMA table_info(facts)")}:
            con.execute("ALTER TABLE facts ADD COLUMN source_session TEXT")
        con.execute("UPDATE facts SET source_session = ? WHERE id = ?", (session_id, fact_id))
        con.commit()


def extract_facts(db_path: str, src_path: str = OPENCODE_DB, per_pass: int = EXTRACT_PER_PASS) -> dict:
    """Turn finished sessions into durable facts with a small gateway model.
    Each session is processed once; duplicates of existing facts are skipped."""
    calibration()
    stats = {"sessions": 0, "added": 0, "duplicates": 0, "rejected": 0}
    if not extraction_allowed() or not _omniroute_api_key() or not os.path.exists(src_path):
        return stats
    with contextlib.closing(sqlite3.connect(db_path, timeout=10)) as con:
        con.execute("PRAGMA busy_timeout = 10000")
        con.execute("CREATE TABLE IF NOT EXISTS extraction_log (session_id TEXT PRIMARY KEY, at INTEGER, added INTEGER, status TEXT)")
        # oldest first, so a later session's fact supersedes an earlier one
        todo = con.execute("""SELECT e.session_id, e.time_updated FROM episodes e LEFT JOIN extraction_log x ON x.session_id = e.session_id
                              WHERE x.session_id IS NULL ORDER BY e.time_updated ASC LIMIT ?""", (per_pass,)).fetchall()
    if not todo:
        return stats
    import agy_memory_engine as E
    eng = E.AGYMemoryEngine(os.path.dirname(db_path))
    with contextlib.closing(sqlite3.connect(_ro_sqlite_uri(src_path), uri=True, timeout=10)) as src:
        for sid, updated in todo:
            date = _safe_date_ymd(updated)
            reply = _chat(EXTRACT_PROMPT.format(date=date, excerpt=_session_excerpt(src, sid)))
            if reply is None:
                break  # gateway down or rate-limited: retry this session next pass
            stats["sessions"] += 1
            added = 0
            for f in _parse_facts(reply):
                if E.VOLATILE_RE.search(f"{f['title']} {f['content']}"):
                    stats["rejected"] += 1  # prices/stock/recommendations are not durable facts
                    continue
                with contextlib.closing(sqlite3.connect(db_path, timeout=10)) as con:
                    con.execute("PRAGMA busy_timeout = 10000")
                    near = hybrid_facts(con, f"{f['title']}\n{f['content']}", limit=1)
                cos = near[0].get("cos", 0) if near else 0
                if cos >= DUPLICATE_COS:
                    stats["duplicates"] += 1
                    continue
                verdict = "DIFFERENT"
                if cos >= RELATED_COS:
                    old = near[0]
                    verdict = (_chat(JUDGE_PROMPT.format(old=f"{old['title']}: {old['content']}",
                                                         new=f"{f['title']}: {f['content']}"), timeout=45) or "").strip().upper()
                    verdict = next((v for v in ("UPDATE", "DUPLICATE", "DIFFERENT") if v in verdict[:20]), "DIFFERENT")
                try:
                    if verdict == "DUPLICATE":
                        stats["duplicates"] += 1
                        continue
                    # user-stated and checked facts are never overwritten automatically
                    if verdict == "UPDATE" and near[0].get("origin") not in ("user-statement", "verified-fact"):
                        fid = eng.supersede_fact(near[0]["id"], f["domain"], f["title"], f["content"], origin="auto-extracted", verified=0)
                        stats["superseded"] = stats.get("superseded", 0) + 1
                    else:
                        fid = eng.add_fact(f["domain"], f["title"], f["content"], origin="auto-extracted", verified=0)
                    _set_source(db_path, fid, sid)
                    added += 1
                except ValueError:
                    stats["rejected"] += 1  # secret scanner or validation refused it
            stats["added"] += added
            with contextlib.closing(sqlite3.connect(db_path, timeout=10)) as con:
                con.execute("PRAGMA busy_timeout = 10000")
                con.execute("INSERT OR REPLACE INTO extraction_log VALUES (?,?,?,?)", (sid, int(time.time()), added, "ok"))
                con.commit()
    return stats


def refresh(db_path: str, extract: bool = True) -> dict:
    """One indexing pass: facts, episodes, then fact extraction. Safe to call from a loop."""
    con = sqlite3.connect(db_path, timeout=10)
    try:
        con.execute("PRAGMA busy_timeout = 10000")
        con.execute("PRAGMA journal_mode=WAL")
        out: dict = {"facts": index_facts(con)}
        out.update(index_episodes(con))
    finally:
        con.close()
    if extract:
        out["extracted"] = extract_facts(db_path)
    return out


# ------------------------------------------------------------------- search



_KW_CACHE: dict[str, tuple[tuple, tuple[KeywordIndex, dict]]] = {}


def _kw_index(con: sqlite3.Connection, kind: str, sql: str, params: tuple, stamp_sql: str) -> tuple[KeywordIndex, dict]:
    """Keyword index over facts or episodes, rebuilt only when the rows change (long-lived MCP/sentinel)."""
    db_list = tuple(con.execute("PRAGMA database_list"))
    is_in_memory = any(not row[2] for row in db_list)
    db_ident = (db_list, id(con)) if is_in_memory else db_list
    stamp = (db_ident, sql, params, tuple(con.execute(stamp_sql).fetchone() or ()))
    hit = _KW_CACHE.get(kind)
    if hit and hit[0] == stamp:
        return hit[1]
    rows = {r[0]: dict(r) for r in con.execute(sql, params)}  # first column is the key (id / session_id)
    field = "content" if kind.startswith("facts") else "gist"
    built = (KeywordIndex([(k, f"{r['title']}\n{r['title']}\n{r[field]}\n{r.get('domain') or ''}") for k, r in rows.items()]), rows)
    if len(_KW_CACHE) > 32:
        _KW_CACHE.pop(next(iter(_KW_CACHE)))
    _KW_CACHE[kind] = (stamp, built)
    return built


def _kw_gate(query: str, hits: list[dict], semantic: bool) -> list[dict]:
    """Keyword-only results must explain most of the query and sit near the best score (as memory.mjs)."""
    if semantic or not hits:
        return hits
    top, need = hits[0]["score"], min(2, len(tokenize(query)))
    return [h for h in hits if h["cover"] >= _CAL["kw_only_cover"] and len(h["terms"]) >= need
            and h["score"] >= top * _CAL["kw_only_rel"]]


_PROCEDURAL_QUERY_RE = re.compile(
    r"\b(bug|fix|error|fail(?:ed|ing|ure)?|crash|debug|traceback|exception|broken|"
    r"workaround|guardrail|workflow|how\s+to|deploy|build|compile|test|lint|refactor|"
    r"script|code|coding|python|rust|typescript|bash|systemd|docker|git|sql|troubleshoot)\b",
    re.IGNORECASE,
)
PROCEDURAL_BOOST = 1.35


def is_procedural_query(query: str) -> bool:
    """Return True when the query looks like debugging, error recovery, or coding work."""
    return bool(_PROCEDURAL_QUERY_RE.search(query or ""))


def ppr_expand(
    con: sqlite3.Connection,
    seed_weights: dict[str, float],
    damping: float = 0.85,
    iterations: int = 15,
    include_historical: bool = False,
    max_nodes: int = 2000,
) -> dict[str, float]:
    """Pure-Python Personalized PageRank over memory_edges (HippoRAG 2 associative recall)."""
    seeds: dict[str, float] = {}
    for k, v in (seed_weights or {}).items():
        try:
            fv = float(v)
        except (TypeError, ValueError):
            continue
        if math.isfinite(fv) and fv > 0.0:
            seeds[str(k)] = fv
    if not seeds or max_nodes <= 0:
        return {}
    total_seed = sum(seeds.values())
    if not math.isfinite(total_seed) or total_seed <= 0.0:
        return {}
    try:
        df = float(damping)
    except (TypeError, ValueError):
        df = 0.85
    damping = min(1.0, max(0.0, df if math.isfinite(df) else 0.85))

    try:
        has_edges = con.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_edges'"
        ).fetchone()
        if not has_edges:
            return {}
        edge_cols = {r[1] for r in con.execute("PRAGMA table_info(memory_edges)").fetchall()}
        sql = "SELECT src_id, dst_id, weight FROM memory_edges"
        if not include_historical and "valid_until" in edge_cols:
            sql += " WHERE valid_until IS NULL"
        edge_rows = con.execute(sql).fetchall()
    except sqlite3.Error:
        return {}
    if not edge_rows:
        return {}

    adj: dict[str, list[tuple[str, float]]] = {}
    out_sum: dict[str, float] = {}
    for src, dst, raw_w in edge_rows:
        if src is None or dst is None or raw_w is None:
            continue
        s, d = str(src), str(dst)
        if not s or not d or s == d:
            continue
        try:
            w = float(raw_w)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(w) or w <= 0.0:
            continue
        new_nodes = (0 if s in adj else 1) + (0 if d in adj else 1)
        if len(adj) + new_nodes > max_nodes:
            continue
        adj.setdefault(s, []).append((d, w))
        out_sum[s] = out_sum.get(s, 0.0) + w
        # Reverse traversal with 0.7x damping supports undirected associative recall
        rev_w = w * 0.7
        adj.setdefault(d, []).append((s, rev_w))
        out_sum[d] = out_sum.get(d, 0.0) + rev_w

    if not adj:
        return {}

    personalization = {k: v / total_seed for k, v in seeds.items()}
    rank: dict[str, float] = dict(personalization)

    for _ in range(max(1, int(iterations or 1))):
        next_rank: dict[str, float] = {k: (1.0 - damping) * w for k, w in personalization.items()}
        dangling = 0.0
        for u, r_u in rank.items():
            total_w = out_sum.get(u, 0.0)
            if total_w <= 0.0 or not math.isfinite(total_w):
                dangling += r_u
                continue
            share = damping * r_u / total_w
            for v, w in adj[u]:
                next_rank[v] = next_rank.get(v, 0.0) + share * w
        if dangling > 0.0:
            for k, w in personalization.items():
                next_rank[k] = next_rank.get(k, 0.0) + damping * dangling * w
        rank = next_rank

    return rank


def hybrid_facts(con: sqlite3.Connection, query: str, domain: str | None = None,
                 limit: int = 5, qvec: list[float] | None = None,
                 include_historical: bool = False, use_ppr: bool = True) -> list[dict[str, Any]]:
    """Reciprocal-rank fusion of BM25 (agy_keywords), cosine, and PPR graph expansion.
    Filters to active (valid_until IS NULL) memories by default unless include_historical=True.
    Boosts procedural memories for debugging, error recovery, and coding queries."""
    calibration()
    ensure_schema(con)
    con.row_factory = sqlite3.Row
    cols = _facts_columns(con)
    where = _active_fact_where(con, include_historical=include_historical, alias="f")
    if domain:
        where += " AND f.domain = ?"
    dparams: tuple = (domain,) if domain else ()
    if qvec is None:
        got = embed([query], kind="query", timeout=5)
        qvec = got[0] if got else None

    fused: dict[int, float] = {}
    stamp_cols = "count(*), max(id), total(superseded_by), total(deleted), total(length(title)), total(length(content))"
    if "updated_at" in cols:
        stamp_cols += ", max(updated_at)"
    if "valid_until" in cols:
        stamp_cols += ", count(valid_until)"
    if "memory_kind" in cols:
        stamp_cols += ", count(memory_kind)"
    cache_key = f"facts:{int(include_historical)}:{domain or ''}"
    index, cached = _kw_index(con, cache_key, f"SELECT f.* FROM facts f WHERE {where}", dparams,
                              f"SELECT {stamp_cols} FROM facts")
    rows: dict[int, dict] = {k: dict(v) for k, v in cached.items()}
    hits = _kw_gate(query, index.search(query, 20), bool(qvec))
    strong = {h["id"] for h in hits if h["cover"] >= _CAL["kw_cover"]}
    for rank, h in enumerate(hits):
        fused[h["id"]] = fused.get(h["id"], 0) + 1 / (60 + rank)
    if qvec:
        scored = []
        for r in con.execute(f"SELECT f.*, v.vec AS _vec FROM facts f JOIN fact_vectors v ON v.fact_id = f.id "
                             f"AND v.model = ? WHERE {where}", (EMBED_MODEL, *dparams)):
            cos = dot(qvec, unpack(r["_vec"]) or [])
            d = dict(r)
            d.pop("_vec", None)
            d["cos"] = round(cos, 3)
            rows.setdefault(d["id"], d)["cos"] = d["cos"]
            scored.append((cos, d["id"]))
        scored.sort(reverse=True)
        for rank, (_cos, fid) in enumerate(scored[:20]):
            fused[fid] = fused.get(fid, 0) + 1 / (60 + rank)
        # semantic gate: close in meaning, or slightly less close but backed by a meaningful keyword.
        # When include_historical=True, historical/superseded facts have no row in fact_vectors (cos=None),
        # so allow keyword-matched historical rows to bypass the cosine floor even without PPR.
        best = scored[0][0] if scored else 0.0
        relief = _CAL["kw_relief"]
        kw_ids = {h["id"] for h in hits}
        fused_filtered: dict[int, float] = {}
        for fid, s in fused.items():
            row = rows[fid]
            cos_val = row.get("cos")
            is_hist_unembedded = (
                include_historical
                and cos_val is None
                and (row.get("superseded_by") is not None or row.get("valid_until") is not None)
            )
            if is_hist_unembedded and (fid in strong or fid in kw_ids):
                fused_filtered[fid] = s
                continue
            if cos_val is None and fid in strong:
                fused_filtered[fid] = s
                continue
            if (cos_val or 0.0) >= max(FACT_MIN_COS - (relief if fid in strong else 0.0), best - FACT_REL_GAP):
                fused_filtered[fid] = s
        fused = fused_filtered

    # Multi-hop associative expansion via Personalized PageRank over memory_edges
    if use_ppr and fused:
        seed_weights = {str(fid): score for fid, score in fused.items()}
        ppr_scores = ppr_expand(con, seed_weights, damping=0.85, iterations=15,
                                include_historical=include_historical)
        for node_id, ppr_val in ppr_scores.items():
            if ppr_val < 0.01:
                continue
            try:
                fid = int(node_id)
            except ValueError:
                continue
            if fid not in rows:
                continue
            rows[fid]["ppr"] = round(ppr_val, 4)
            fused[fid] = fused.get(fid, 0.0) + 0.025 * ppr_val

    # Boost procedural guardrails/workflows on debugging, error recovery, and coding queries
    if fused and is_procedural_query(query):
        for fid in list(fused):
            if rows[fid].get("memory_kind") == "procedural":
                fused[fid] *= PROCEDURAL_BOOST
                rows[fid]["procedural_boost"] = True

    order = sorted(fused, key=lambda i: -fused[i])[:limit]
    return [rows[i] for i in order]


def search_episodes(con: sqlite3.Connection, query: str, limit: int = 3,
                    qvec: list[float] | None = None) -> list[dict[str, Any]]:
    calibration()
    ensure_schema(con)
    con.row_factory = sqlite3.Row
    if qvec is None:
        got = embed([query], kind="query", timeout=5)
        qvec = got[0] if got else None
    out = []
    if qvec:
        for r in con.execute("SELECT session_id, directory, title, time_updated, gist, vec FROM episodes "
                             "WHERE vec IS NOT NULL AND model = ?", (EMBED_MODEL,)):
            cos = dot(qvec, unpack(r["vec"]) or [])
            if cos >= EPISODE_MIN_COS:
                d = dict(r)
                d.pop("vec")
                d["cos"] = round(cos, 3)
                out.append(d)
        out.sort(key=lambda d: -d["cos"])
        return out[:limit]
    index, eps = _kw_index(con, "episodes", "SELECT session_id, directory, title, time_updated, gist FROM episodes", (),
                           "SELECT count(*), max(time_updated), total(length(gist)) FROM episodes")
    return [dict(eps[h["id"]]) for h in _kw_gate(query, index.search(query, 20), False)[:limit]]


def embed_fact_now(db_path: str, fact_ids: Iterable[int]) -> None:
    """Best-effort immediate embedding after a write so recall sees it at once."""
    ids = list(fact_ids)
    if not ids:
        return
    try:
        calibration()
        with contextlib.closing(sqlite3.connect(db_path, timeout=5)) as con:
            con.execute("PRAGMA busy_timeout = 5000")
            ensure_schema(con)
            placeholders = ",".join("?" * len(ids))
            active_where = _active_fact_where(con, include_historical=False, alias="")
            rows = con.execute(
                f"SELECT id, title, content FROM facts WHERE id IN ({placeholders}) AND {active_where}",
                ids,
            ).fetchall()
            if rows:
                vecs = embed([f"{t}\n{c}" for _, t, c in rows], timeout=15)
                if vecs:
                    con.executemany(
                        "INSERT INTO fact_vectors(fact_id, model, hash, vec) VALUES (?,?,?,?) "
                        "ON CONFLICT(fact_id) DO UPDATE SET model=excluded.model, hash=excluded.hash, vec=excluded.vec",
                        [(fid, EMBED_MODEL, fact_hash(t, c), pack(v)) for (fid, t, c), v in zip(rows, vecs, strict=False)],
                    )
            inactive_clause = "superseded_by IS NOT NULL OR deleted = 1"
            if "valid_until" in _facts_columns(con):
                inactive_clause += " OR valid_until IS NOT NULL"
            con.execute(f"DELETE FROM fact_vectors WHERE fact_id IN (SELECT id FROM facts WHERE {inactive_clause})")
            con.commit()
    except (OSError, sqlite3.Error, ValueError, TypeError):
        return
