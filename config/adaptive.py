"""Daily metadata only. Never send a prompt, credential, or model list to a leaderboard."""
import os
import re
import sqlite3
import subprocess
import time
import urllib.request
from collections import defaultdict
from statistics import median

import oclib

SOURCES = {
    "terminal": "https://www.tbench.ai/leaderboard/terminal-bench/2.0",
    "swe": "https://llm-stats.com/benchmarks/swe-bench-verified",
}
FILE = os.path.join(oclib.STATE_DIR, "adaptive.json")


def key(name):
    name = re.sub(r"^claude[ -]", "", name.lower())
    return re.sub(r"[ ._-]+", "-", name)


def parse(source, html):
    text = html.replace(r'\"', '"')
    if source == "terminal":
        rows = re.findall(r'"model_display":\{[^{}]*?"label":"([^"]+)"\}[^{}]{0,300}\},"metrics":\{"accuracy":([\d.]+)', text)
    else:
        rows = re.findall(r'"rank":\d+,"model_id":"([^"]+)"[^{}]{0,500}?"score":([\d.]+),', text)
    scores = defaultdict(list)
    for label, value in rows:
        score = float(value) * (100 if source == "swe" else 1)
        if 0 < score <= 100:
            scores[key(label)].append(score)
    return {name: round(median(vals), 2) for name, vals in scores.items()}


def _fetch_html(url: str, timeout: int = 12) -> str:
    ua = "OpenCode-Zenith/1.0 (public benchmark metadata)"
    try:
        request = urllib.request.Request(url, headers={"User-Agent": ua})
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.read(5_000_000).decode("utf-8", "replace")
    except OSError:
        try:
            out = subprocess.run(
                ["curl", "-fsSL", "-m", str(timeout), "-A",
                 "Mozilla/5.0 (X11; Linux x86_64) OpenCode-Zenith/1.0", url],
                check=False, capture_output=True, text=True, timeout=timeout + 5,
                stdin=subprocess.DEVNULL, **oclib.NO_WINDOW,
            )
            if out.returncode == 0 and out.stdout:
                return out.stdout[:5_000_000]
        except (OSError, subprocess.SubprocessError):
            pass
        raise


def public_scores(old, now):
    result = {}
    for source, url in SOURCES.items():
        if source in old and 0 <= now - old[source]["at"] < 86400:
            result[source] = old[source]
            continue
        try:
            scores = parse(source, _fetch_html(url, timeout=12))
            if len(scores) < 5:
                raise ValueError("incomplete leaderboard")
            result[source] = {"at": now, "scores": scores}
        except (OSError, ValueError) as exc:
            oclib.log("adaptive", f"{source} unavailable: {type(exc).__name__} {getattr(exc, 'code', '')}")
            if source in old and now - old[source]["at"] < 14 * 86400:
                result[source] = old[source]
    return result


NON_CHAT_RE = re.compile(r"(?i)(content-safety|guard|embed|moderation|rerank|whisper|tts|image-gen|omni-image|imagen|flux|veo|seedance)")


def classify(model, meta=None, local_models=(), non_free_models=None, excluded_models=None):
    """One automatic free/paid decision per catalog model.

    Free means positive evidence only: an operator local model, an
    omniroute/*, nvidia/*, explabs/*, opencode/big-pickle, or *-free/:free
    route, or models.dev pricing both inputs at an explicit zero. Unknown
    providers without a zero-cost meta entry are classified paid. Positive
    prices and nonFreeModels patterns override free assumptions;
    excludedModels and retired models are skipped outright so they never
    enter free or paid lists.
    """
    if not isinstance(model, str):
        return "skip"
    base = model.partition("#")[0]
    if "/" not in base or NON_CHAT_RE.search(model) or oclib.RETIRED_MODEL_RE.search(base):
        return "skip"
    pol = None
    if excluded_models is None:
        pol = oclib.routing_policy()
        excluded_models = pol.get("excludedModels", [])
    if oclib._listed(model, excluded_models):
        return "skip"
    if non_free_models is None:
        pol = pol if pol is not None else oclib.routing_policy()
        non_free_models = pol.get("nonFreeModels", [])
    nonfree_set = set(non_free_models or ())
    if oclib._listed(model, nonfree_set):
        return "paid"
    entry = (meta or {}).get(model) or (meta or {}).get(base) or {}
    costs = (entry.get("cost_input"), entry.get("cost_output"))
    if oclib.has_positive_price(model, meta or {}):
        return "paid"
    if oclib.is_free(model, {"localModels": list(local_models or ()),
                             "nonFreeModels": sorted(nonfree_set),
                             "excludedModels": list(excluded_models or ())} ):
        return "free"
    if all(type(c) in (int, float) and c == 0 for c in costs):
        return "free"
    return "paid"


def rank_catalog(catalog, sources, policy, meta=None):
    ranked, unknown, free = [], [], []
    policy = policy or {}
    excluded = policy.get("excludedModels", [])
    for model in sorted(set(catalog)):
        if oclib._listed(model, excluded):
            continue
        cls = classify(model, meta, local_models=policy.get("localModels", []),
                       non_free_models=policy.get("nonFreeModels", []) + policy.get("paidModels", []) + policy.get("goModels", []),
                       excluded_models=excluded)
        if cls == "skip":
            continue
        if cls == "free":
            free.append(model)
            continue
        name = key(model.split("/")[-1])
        scores = {k: v["scores"][name] for k, v in sources.items() if name in v["scores"]}
        if not scores:
            unknown.append(model)
            continue
        ranked.append({"model": model, "scores": scores})
    # Keep separate benchmark scales: prefer terminal results, SWE as tie-break or secondary pool.
    ranked.sort(key=lambda r: (-r["scores"].get("terminal", -1), -r["scores"].get("swe", -1)))
    return ranked, unknown, free


def adjustment(steps, errors, passed, failed, seconds):
    if steps < 10:
        return 0
    validation = (passed - failed) / (passed + failed + 6)
    return round(max(-5, min(3, 3 * validation - 12 * errors / steps
                             - min(2, max(0, seconds - 8) / 10))), 2)


CHECK = re.compile(r"^(?:(?:npm|pnpm|bun|yarn|cargo|go) (?:run )?(?:test|check|build|typecheck)|pytest|python3? -m (?:pytest|unittest)|tsc)\b")


def observations(db, now, free):
    stats = defaultdict(lambda: {"times": [], "errors": 0, "passed": 0, "failed": 0})
    rows = db.execute("""
        SELECT id, json_extract(data,'$.model.providerID')||'/'||json_extract(data,'$.model.id'),
          json_extract(data,'$.finish'),json_extract(data,'$.time.completed')-time_created
        FROM session_message WHERE type='assistant' AND time_created>=?
        ORDER BY time_created DESC LIMIT 6000""", (int((now - 7 * 86400) * 1000),))
    for mid, model, finish, ms in rows:
        if model not in free or finish not in ("stop", "tool-calls", "error") or not isinstance(ms, (int, float)) or ms < 0:
            continue
        row = stats[model]
        row["times"].append(ms / 1000)
        row["errors"] += finish == "error"
        if finish != "tool-calls":
            continue
        for cmd, code in db.execute("""
            SELECT json_extract(data,'$.state.input.command'),json_extract(data,'$.state.metadata.exit')
            FROM session_part WHERE message_id=? AND type='tool'
            AND json_extract(data,'$.name') IN ('shell','bash')""", (mid,)):
            if code in (0, 1, 2) and CHECK.match(cmd or "") and not re.search(r"[;&|\n]", cmd):
                row["passed" if code == 0 else "failed"] += 1
    for row in stats.values():
        times = row.pop("times")
        row.update(steps=len(times), seconds=round(median(times), 2))
        row["delta"] = adjustment(**row)
    return dict(stats)


def refresh():
    now = int(time.time())
    catalog = oclib.list_models()
    if not catalog:
        raise ValueError("no catalog; keeping previous snapshot")
    policy = oclib.routing_policy()
    old = oclib.load_json(FILE, {}) or {}
    sources = public_scores(old.get("sources", {}), now)
    try:
        meta = oclib.fetch_model_meta() or {}
    except (OSError, subprocess.SubprocessError, ValueError, TypeError) as exc:
        oclib.log("adaptive", f"model metadata unavailable: {exc!r}")
        meta = {}
    ranked, unknown, detected_free = rank_catalog(catalog, sources, policy, meta)
    free = set(detected_free)
    # Only observe actual Go work; no subscription benchmarks.
    excluded = policy.get("excludedModels", [])
    monitored = free | {m for m in policy.get("goModels", []) if m in catalog and not oclib._listed(m, excluded)}
    try:
        db = sqlite3.connect(oclib.ro_sqlite_uri(oclib.OPENCODE_DB), uri=True, timeout=2)
        try:
            observed = observations(db, now, monitored)
        finally:
            db.close()
    except (OSError, sqlite3.Error) as exc:
        oclib.log("adaptive", f"history unavailable: {exc}")
        observed = {}
    with oclib._locked(FILE):
        oclib.atomic_write_json(FILE, {
            "at": now,
            "sources": sources,
            "ranked": ranked,
            "unknown": unknown,
            "free": detected_free,
            "observed": observed,
        })
    print(f"catalog {len(catalog)}, free {len(detected_free)}, ranked {len(ranked)}, "
          f"unranked {len(unknown)}, observed {len(observed)}")


if __name__ == "__main__":
    refresh()
