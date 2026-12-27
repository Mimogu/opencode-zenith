#!/usr/bin/env python3
"""oc-status — one-screen state of the OpenCode harness."""

from __future__ import annotations

import contextlib
import json
import os
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oclib
import subscription


def sh(cmd: list[str]) -> str:
    try:
        r = subprocess.run(cmd, check=False, capture_output=True, text=True, timeout=10, **oclib.NO_WINDOW)
        return r.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def main() -> int:
    ladders = oclib.load_ladders()
    cfg = oclib.load_json(oclib.CONFIG_PATH, {}) or {}
    ledger = oclib.load_ledger()
    now = time.time()

    print(f"opencode   {sh([*oclib.OPENCODE_CMD, '--version']) or '?'}")
    pkg = oclib.package_version_info(check_updates=False)
    method = pkg.get("method") or "pacman"
    pkg_label = pkg.get("package")
    if pkg.get("behind"):
        up = f"update available {pkg['installed']} -> {pkg['available']}" + (f" ({pkg_label})" if pkg_label else "")
    elif method == "pacman":
        detail = f"{pkg_label}, pacman, current" if pkg_label else "pacman, current"
        up = f"{pkg.get('installed') or '?'} ({detail})"
    else:
        up = f"{pkg.get('installed') or '?'} ({method})"
    print(f"package    {up}")

    active = [name for name in ("opencode-sentinel", "camofox-browser", "omniroute")
              if sh(["systemctl", "--user", "is-active", name]) == "active"]
    print(f"services   {', '.join(active) or 'none active'}")
    mcp = cfg.get('mcp') or {}
    mcp = mcp.get('servers', mcp) if isinstance(mcp.get('servers'), dict) else mcp   # v2 nests them under "servers"
    enabled_mcp = sum(
        1 for v in mcp.values()
        if isinstance(v, dict) and (v["enabled"] if "enabled" in v else not v.get("disabled", False))
    )
    print(f"mcp        {len(mcp)} configured, {enabled_mcp} enabled: {', '.join(sorted(mcp))}")

    # Gateway & Provider checks
    omni_ok = False
    omni_v1 = oclib.omniroute_v1_url()
    omni_display = omni_v1.replace("http://", "").replace("https://", "").removesuffix("/v1")
    with contextlib.suppress(OSError, ValueError):
        import urllib.request
        headers = {}
        omni_key = oclib.env_secret("OMNIROUTE_API_KEY")
        if omni_key:
            headers["Authorization"] = f"Bearer {omni_key}"
        req = urllib.request.Request(f"{omni_v1}/models", headers=headers)
        with urllib.request.urlopen(req, timeout=2) as resp:
            omni_ok = resp.status == 200
    print(f"gateway    OmniRoute: {f'healthy ({omni_display})' if omni_ok else 'UNREACHABLE'}")

    policy = oclib.routing_policy()
    print(f"\nrouting    {policy.get('routingProfile', 'invalid: blocked')}")
    print(f"go         {subscription.describe(policy, oclib.load_json(subscription.STATE) or {})}")
    print("category   allowed lead                          eligible / listed -> cross-provider fallback")
    print("-" * 78)
    for cat in oclib.CATEGORIES:
        listed = ladders["categories"].get(cat) or []
        chain = list(dict.fromkeys(m for m in listed if oclib.route_allowed(m, "fallback", policy)))
        lead = chain[0] if chain else "-"
        fallback = next((m for m in chain if m.partition("/")[0] != lead.partition("/")[0]), "-")
        print(f"{cat:<10} {lead:<37} {len(chain)} / {len(listed)} -> {fallback}")

    pinned = " [PINNED]" if cfg.get("pin_model") else ""
    hours = [m for m in ("build", "plan", "explore", "review", "quick")
             if cfg.get("model") == (ladders["categories"].get(m) or [None])[0]]
    print(f"\ndefault    {cfg.get('model')}  ({'head of ' + hours[0] if hours else 'custom'}{pinned})")
    print(f"small      {cfg.get('small_model')}")

    live = [(m, v) for m, v in ledger.items()
            if isinstance(v, dict) and float(v.get("cooldown_until", 0) or 0) > now]
    if live:
        print("\ncooldown")
        for m, v in sorted(live):
            print(f"  {m:<50} {int(v['cooldown_until'] - now):>5}s")
    else:
        print("\ncooldown   none")

    results = oclib.load_json(oclib.LAB_RESULTS, {}) or {}
    if results:
        quota = "quota hit" if results.get("quota_hit") else "complete"
        raw_scored = results.get("scores") or {}
        excluded = policy.get("excludedModels") if policy else list(oclib.DEFAULT_EXCLUDED_MODELS)
        weak = policy.get("weakModels", []) if policy else []
        scored = {
            m: sc for m, sc in raw_scored.items()
            if isinstance(m, str)
            and isinstance(sc, dict) and sc
            and not oclib.RETIRED_MODEL_RE.search(m.partition("#")[0])
            and not oclib._listed(m, excluded)
            and not oclib._listed(m, weak)
        } if isinstance(raw_scored, dict) else {}
        print(f"\nlast lab   {results.get('ts')}  spent={results.get('spent', '?')}  "
              f"{quota}  models={len(scored)}")
        best = sorted(scored.items(), key=lambda kv: -max(kv[1].values()))[:5]
        for model, sc in best:
            top = max(sc, key=lambda k: float(sc.get(k, 0.0)))
            print(f"  {model:<48} best={sc[top]:5.1f} ({top})")
    else:
        print("\nlast lab   never run — ./model_lab.py --smoke")

    memory_status()
    return 0


def memory_status() -> None:
    """Memory store, indexer, extraction and context-engine latency."""
    import re
    import sqlite3
    import statistics
    import urllib.request
    db = os.environ.get("OPENCODE_MEMORY_DB") or oclib.MEMORY_DB
    print("\nmemory")
    try:
        with contextlib.closing(sqlite3.connect(oclib.ro_sqlite_uri(db), uri=True, timeout=2)) as con:
            def q(sql: str) -> int:
                row = con.execute(sql).fetchone()
                return int(row[0] or 0) if row else 0

            cols = {r[1] for r in con.execute("PRAGMA table_info(facts)").fetchall()}
            active = "superseded_by IS NULL AND deleted = 0"
            if "valid_until" in cols:
                active += " AND valid_until IS NULL"
            auto = q(f"SELECT count(*) FROM facts WHERE {active} AND origin = 'auto-extracted'")
            print(f"  facts      {q(f'SELECT count(*) FROM facts WHERE {active}')} active ({auto} auto-extracted), "
                  f"{q(f'SELECT count(*) FROM facts f WHERE {active} AND NOT EXISTS (SELECT 1 FROM fact_vectors v WHERE v.fact_id = f.id)')} without vector")
            print(f"  sessions   {q('SELECT count(*) FROM episodes')} indexed, "
                  f"{q('SELECT count(*) FROM episodes WHERE vec IS NULL')} waiting for an embedding")
            try:
                done = q("SELECT count(*) FROM extraction_log")
                last = q("SELECT max(at) FROM extraction_log")
                backlog = q("SELECT count(*) FROM episodes e WHERE NOT EXISTS (SELECT 1 FROM extraction_log x WHERE x.session_id = e.session_id)")
                when = time.strftime("%Y-%m-%d %H:%M", time.localtime(last)) if last else "never"
                print(f"  extraction {done} sessions processed, {backlog} in backlog, last {when}")
            except sqlite3.OperationalError:
                print("  extraction not started yet")
    except (OSError, sqlite3.Error, ValueError) as e:
        print(f"  store unreadable: {e}")
    with contextlib.suppress(ImportError, OSError, ValueError, TypeError, KeyError):
        lib_dir = os.path.join(oclib.CONFIG_DIR, "lib")
        if lib_dir not in sys.path:
            sys.path.insert(0, lib_dir)
        import agy_recall as R
        if not R.extraction_allowed():
            print("  policy     gateway fact extraction blocked; local recall/indexing unaffected")
        cal = R.calibration()
        m = cal.get("measured", {})
        print(f"  model      {R.EMBED_MODEL}  thresholds fact/session {cal['fact_min']}/{cal['episode_min']}"
              + (f"  (eval: hit@1 {m['hit1']:.2f}, P {m['precision']:.2f}, R {m['recall']:.2f})" if m else "  (uncalibrated defaults)"))
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/ps", timeout=2) as r:
            loaded = [x["name"] for x in json.load(r).get("models", [])]
        print(f"  ollama     up, loaded: {', '.join(loaded) or 'none (starts/loads on first OpenCode message)'}")
    except (OSError, ValueError, KeyError, TypeError):
        print("  ollama     stopped (OpenCode starts it on demand)")
    log = os.path.join(oclib.CONFIG_DIR, "context-engine.log")
    try:
        with open(log, encoding="utf-8", errors="replace") as fh:
            lines = fh.read().splitlines()[-400:]
        ms = [int(x) for x in re.findall(r" (\d+)ms ", "\n".join(lines))]
        if ms:
            ms.sort()
            print(f"  decisions  last {len(ms)}: p50 {statistics.median(ms):.0f} ms, p95 {ms[int(len(ms) * .95) - 1] if len(ms) > 1 else ms[0]} ms")
        learned = sum(1 for line in lines if "learned:" in line)
        pruned = [int(x) for x in re.findall(r"pruned ~(\d+) tok", "\n".join(lines))]
        if pruned or learned:
            print(f"  savings    pruned ~{sum(pruned)} tok over {len(pruned)} turns; {learned} skill prompts learned")
    except OSError:
        pass


if __name__ == "__main__":
    sys.exit(main())
