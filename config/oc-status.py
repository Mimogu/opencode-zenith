#!/usr/bin/env python3
"""oc-status — one-screen state of the OpenCode harness."""

from __future__ import annotations

import contextlib
import json
import os
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oclib
import subscription


def sh(cmd: list[str], *, timeout: int = 10) -> str:
    try:
        r = subprocess.run(cmd, check=False, capture_output=True, text=True, timeout=timeout, **oclib.NO_WINDOW)
        return r.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def _is_probe_timeout(exc: BaseException) -> bool:
    import urllib.error

    if isinstance(exc, TimeoutError):
        return True
    if isinstance(exc, urllib.error.URLError) and isinstance(exc.reason, TimeoutError):
        return True
    return "timed out" in str(exc).lower()


def probe_omniroute(omni_v1: str | None = None, *, timeout: float = 5.5) -> bool:
    """Probe OmniRoute `/v1/models` with a 5-6s timeout so CPU spikes do not cause false
    UNREACHABLE reports. On timeout only (never on ECONNREFUSED or HTTP 401/403), fall back
    to lightweight `/api/health`, `/health`, and one `/v1/models` retry."""
    import http.client
    import urllib.error
    import urllib.request

    v1 = (omni_v1 or oclib.omniroute_v1_url()).rstrip("/")
    base = v1
    for suffix in ("/api/v1", "/v1"):
        if v1.endswith(suffix):
            base = v1[: -len(suffix)].rstrip("/")
            break
    headers: dict[str, str] = {}
    omni_key = oclib.env_secret("OMNIROUTE_API_KEY")
    if omni_key:
        headers["Authorization"] = f"Bearer {omni_key}"

    try:
        req = urllib.request.Request(f"{v1}/models", headers=headers)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return getattr(resp, "status", 0) == 200
    except urllib.error.HTTPError as exc:
        with contextlib.suppress(OSError):
            exc.close()
        return False
    except (OSError, ValueError, http.client.HTTPException) as exc:
        if not _is_probe_timeout(exc):
            return False

    health_timeout = min(3.0, max(1.5, float(timeout) * 0.55))
    models_retry_timeout = max(3.0, float(timeout))
    for url, req_headers, step_timeout in (
        (f"{base}/api/health", headers, health_timeout),
        (f"{base}/health", headers, health_timeout),
        (f"{v1}/models", headers, models_retry_timeout),
    ):
        try:
            req = urllib.request.Request(url, headers=req_headers)
            with urllib.request.urlopen(req, timeout=step_timeout) as resp:
                if getattr(resp, "status", 0) == 200:
                    return True
        except urllib.error.HTTPError as exc:
            with contextlib.suppress(OSError):
                exc.close()
            continue
        except (OSError, ValueError, http.client.HTTPException) as exc:
            if not _is_probe_timeout(exc):
                return False
    return False


def _win_sentinel_active() -> bool:
    pid_file = os.path.join(oclib.CONFIG_DIR, "sentinel.pid")
    try:
        with open(pid_file, encoding="utf-8") as fh:
            pid = int(fh.read().strip())
    except (OSError, ValueError):
        return False
    if pid <= 0:
        return False
    is_live_python = False
    with contextlib.suppress(Exception):
        import ctypes
        from ctypes import wintypes

        k32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        open_proc = k32.OpenProcess
        open_proc.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        open_proc.restype = wintypes.HANDLE
        get_exit = k32.GetExitCodeProcess
        get_exit.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        get_exit.restype = wintypes.BOOL
        query_img = k32.QueryFullProcessImageNameW
        query_img.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
        query_img.restype = wintypes.BOOL
        close_h = k32.CloseHandle
        close_h.argtypes = [wintypes.HANDLE]
        close_h.restype = wintypes.BOOL

        handle = open_proc(0x1000, False, pid)
        if not handle:
            return False
        try:
            code = wintypes.DWORD(0)
            if not (get_exit(handle, ctypes.byref(code)) and code.value == 259):
                return False
            buf_len = wintypes.DWORD(1024)
            img_buf = ctypes.create_unicode_buffer(1024)
            if query_img(handle, 0, img_buf, ctypes.byref(buf_len)):
                exe_name = os.path.basename(img_buf.value).lower()
                if not exe_name.startswith("python"):
                    return False
            is_live_python = True
        finally:
            close_h(handle)
    if not is_live_python:
        return False
    if shutil.which("wmic"):
        cmdline = sh(
            ["wmic", "process", "where", f"ProcessId={pid}", "get", "CommandLine", "/value"],
            timeout=5,
        )
        if "commandline=" in cmdline.lower():
            return "sentinel.py" in cmdline.lower()
    cmdline = sh(
        [
            "powershell",
            "-NoProfile",
            "-Command",
            f"$p = Get-CimInstance Win32_Process -Filter 'ProcessId={pid}'; if ($p) {{ 'CommandLine=' + $p.CommandLine }}",
        ],
        timeout=15,
    )
    if "commandline=" in cmdline.lower():
        return "sentinel.py" in cmdline.lower()
    return False


def _win_omniroute_service_active(omni_v1: str, omni_ok: bool) -> bool:
    if omni_ok:
        return True
    import http.client
    import urllib.error
    import urllib.request

    base = (omni_v1 or oclib.omniroute_v1_url()).rstrip("/")
    for suffix in ("/api/v1", "/v1"):
        if base.endswith(suffix):
            base = base[: -len(suffix)].rstrip("/")
            break
    try:
        with urllib.request.urlopen(f"{base}/", timeout=1.5) as resp:
            return int(getattr(resp, "status", 0) or 0) > 0
    except urllib.error.HTTPError as exc:
        code = int(getattr(exc, "code", 0) or 0)
        with contextlib.suppress(OSError):
            exc.close()
        return code > 0
    except (OSError, ValueError, http.client.HTTPException):
        return False


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        reconf = getattr(stream, "reconfigure", None)
        if callable(reconf):
            with contextlib.suppress(OSError, ValueError):
                reconf(errors="replace")

    ladders = oclib.load_ladders()
    cfg = oclib.load_json(oclib.CONFIG_PATH, {}) or {}
    ledger = oclib.load_ledger()
    now = time.time()

    pkg = oclib.package_version_info(check_updates=False)
    ver_out = sh([*oclib.OPENCODE_CMD, "--version"], timeout=25) or str(pkg.get("installed") or "?")
    print(f"opencode   {ver_out}")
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

    omni_v1 = oclib.omniroute_v1_url()
    omni_display = omni_v1.replace("http://", "").replace("https://", "").removesuffix("/v1")
    omni_ok = probe_omniroute(omni_v1)

    if sys.platform != "win32":
        active = [
            name for name in ("opencode-sentinel", "camofox-browser", "omniroute")
            if sh(["systemctl", "--user", "is-active", name], timeout=3) == "active"
        ]
    else:
        active = []
        if _win_sentinel_active():
            active.append("opencode-sentinel")
        if _win_omniroute_service_active(omni_v1, omni_ok):
            active.append("omniroute")
    print(f"services   {', '.join(active) or 'none active'}")
    mcp = cfg.get('mcp') or {}
    mcp = mcp.get('servers', mcp) if isinstance(mcp.get('servers'), dict) else mcp   # v2 nests them under "servers"
    enabled_mcp = sum(
        1 for v in mcp.values()
        if isinstance(v, dict) and (v["enabled"] if "enabled" in v else not v.get("disabled", False))
    )
    print(f"mcp        {len(mcp)} configured, {enabled_mcp} enabled: {', '.join(sorted(mcp))}")

    # Gateway & Provider checks
    print(f"gateway    OmniRoute: {f'healthy ({omni_display})' if omni_ok else 'UNREACHABLE'}")

    policy = oclib.routing_policy()
    capped = oclib.opencode_free_capped(now, ledger)
    go_out = oclib.go_meter_exhausted(now)
    paid_first = policy.get("routingProfile") == "paid-first"
    print(f"\nrouting    {policy.get('routingProfile', 'invalid: blocked')}"
          + (" (opencode/*-free capped)" if capped else ""))
    print(f"go         {subscription.describe(policy, oclib.load_json(subscription.STATE) or {})}")
    print("category   effective lead                        healthy / listed -> cross-provider fallback")
    print("-" * 80)
    effective_leads: dict[str, str] = {}
    for cat in oclib.CATEGORIES:
        listed = ladders["categories"].get(cat) or []
        paid_cands = (
            oclib.paid_candidates_for_category(cat, ladders, policy, action="default" if cat == "build" else "subagent")
            if paid_first else []
        )
        free_chain = [
            m for m in listed
            if not oclib.RETIRED_MODEL_RE.search(m.partition("#")[0])
            and oclib.route_allowed(m, "fallback", policy)
        ]
        combined = list(dict.fromkeys([*paid_cands, *free_chain]))

        def _is_usable(m: str) -> bool:
            if capped and oclib.is_opencode_free(m, policy):
                return False
            if go_out and m.startswith("opencode-go/"):
                return False
            return oclib.ledger_available(ledger, m, now)

        healthy = [m for m in combined if _is_usable(m)]
        action = "default" if cat == "build" else ("chore" if cat == "quick" else "subagent")
        lead = (
            oclib.desired_category_lead(cat, ladders, policy, ledger, now, capped=capped, go_exhausted=go_out, action=action)
            or (healthy[0] if healthy else (combined[0] if combined else "-"))
        )
        effective_leads[cat] = lead
        fallback_pool = healthy if healthy else combined
        fallback = next((m for m in fallback_pool if m.partition("/")[0] != lead.partition("/")[0]), "-")
        total_listed = len(dict.fromkeys([*paid_cands, *listed]))
        print(f"{cat:<10} {lead:<37} {len(healthy)} / {total_listed} -> {fallback}")

    pinned = " [PINNED]" if cfg.get("pin_model") else ""
    cur_default = cfg.get("model")
    matched_cats = [c for c in oclib.CATEGORIES if cur_default and cur_default == effective_leads.get(c)]
    raw_heads = [c for c in oclib.CATEGORIES if cur_default == (ladders["categories"].get(c) or [None])[0]]
    if matched_cats:
        label = ("paid-first lead of " if paid_first and oclib.is_paid_model(str(cur_default), policy, ladders=ladders) else "effective lead of ") + matched_cats[0]
    elif raw_heads:
        label = "head of " + raw_heads[0]
    else:
        label = "custom"
    print(f"\ndefault    {cur_default}  ({label}{pinned})")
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
        print("\nlast lab   never run -- ./model_lab.py --smoke")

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
