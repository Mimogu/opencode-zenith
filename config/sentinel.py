#!/usr/bin/env python3
"""
sentinel.py — per-category health watchdog and failback for the model ladders.

Every POLL_SECONDS it works out, for each category (build, plan, explore,
review, quick), the first model in that category's ladder that is usable right
now, and points the category's agents (and the default/small model) at it:

  * a model with a ledger entry (recent 429/5xx/timeout) is skipped until its
    backoff ends and a probe succeeds; the probe clears the entry
  * while the OpenCode shared free allowance is exhausted, every opencode/*-free
    model is skipped, so new sessions start on the gateway instead of failing first
  * models ranked above the current pick are probed (at most once per
    PROBE_INTERVAL each, MAX_PROBES per loop); a healthy probe moves the
    category back up the ladder

The ladders themselves are owned by model_lab.py; this only chooses where in
each ladder to start. All writes go through oclib's locked updaters.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oclib

POLL_SECONDS = 60
MEMORY_INDEX_SECONDS = 600
LOCATION_IDLE_SECONDS = 1800  # a folder with no session activity this long gets its MCP servers closed
PROBE_INTERVAL = 900   # per model
AFFINITY_S = 1200      # keep a healthy working lead for 20 min to avoid flapping
RECOVERY_PROBES = 2    # consecutive healthy probes required before promoting a previously failed route over a healthy lead
CAP_PROBE_INTERVAL = 3600  # minimum interval (1 h) between free-cap recovery probes after a capped result
CAP_PROBE_MAX_S = 21600    # max exponential backoff (6 h) for repeated capped free-tier probes
MAX_PROBES = 3         # per loop, so a recovering provider cannot burn quota in a burst
PROBE_TIMEOUT = 90
CAP_LOOKBACK = 1800    # a free-limit marker this recent means the cap is still on
_GO_ACTIVE_SUBSTRINGS = (
    "opencode go is active",
    "this workspace has opencode go",
    "freelimitgoactiveerror",
    "provider.go-active",
)
# live speed: a free pick whose real-session steps (last SLOW_WINDOW s, at least SLOW_MIN_STEPS)
# exceed its dynamic capability-aware threshold is passed over for SLOW_HOLD s, then tried again.
# Paid / OAuth-plan / subscription models are exempt (only fail over on real errors/quotas);
# free/gateway reasoning models use >= 90 s; fast non-reasoning free models use >= 25 s.
SLOW_S = 25.0
REASONING_SLOW_S = 90.0
SLOW_BASELINE_MULT = 2.5
SLOW_WINDOW = 1800
SLOW_MIN_STEPS = 5
SLOW_HOLD = 1200
# strong routes (the models own-machine work, research and the reply reviewer run on): when every one
# has stayed in the failover ledger this long, tell the user. 2026-11-07 OmniRoute's Antigravity
# client version was rejected ("This version of Antigravity is no longer supported") from 00:37;
# sessions silently fell back to weak free models for 11 h and the ledger only said "stream ended
# without finish_reason".
STRONG_PROBE_S = 600  # at most one re-test of an expired strong route per 10 min
STRONG_DOWN_ALERT_S = 1800
STRONG_NAME = re.compile(r"\bclaude-(?:sonnet|opus|fable)|^omniroute/omni-code$", re.IGNORECASE)
FRONTIER_NAME = re.compile(
    r"(?:^|/)(?:claude-(?:opus|sonnet|fable)|"
    r"gpt-[56](?:\.\d+)?(?:-(?:astra|sol|terra|codex|pro))?(?:$|[-#])|"
    r"o[134](?:-pro)?(?:$|[-#])|"
    r"gemini-(?:[34](?:\.\d+)?-(?:pro|carbon|neon|helium|hydrogen|argon|ultra)|helium|neon|carbon)|"
    r"deepseek-(?:r\d|v4-pro)|kimi-k\d(?:\.\d+)?(?:-pro)?|qwen[34](?:\.\d+)?-max)",
    re.IGNORECASE,
)
WEAK_TIER_NAME = re.compile(
    r"(?:(?:-|:)free$|\b(?:free|flash|lite|mini|nano|haiku|small|tiny|micro|quick|explore)\b)",
    re.IGNORECASE,
)
_DEFAULT_GATEWAY_CHAT = "http://127.0.0.1:20128/v1/chat/completions"
GATEWAY = _DEFAULT_GATEWAY_CHAT
# never let a probe write into the config dir
_PROBE_SUBDIR = f"opencode-{os.getuid()}" if hasattr(os, "getuid") else "opencode"
PROBE_DIR = (f"/var/tmp/pip-scratch/{_PROBE_SUBDIR}" if os.path.isdir("/var/tmp/pip-scratch")
             else os.path.join(tempfile.gettempdir(), _PROBE_SUBDIR))
_ORIG_LEDGER_RECORD = oclib.ledger_record


def _record_ledger(
    model: str,
    ok: bool,
    error: str = "",
    retry_after: int | None = None,
    now: float | None = None,
) -> None:
    if oclib.ledger_record is _ORIG_LEDGER_RECORD:
        oclib.ledger_record(model, ok, error, retry_after, now=now)
    elif retry_after is not None:
        oclib.ledger_record(model, ok, error, retry_after)
    elif error:
        oclib.ledger_record(model, ok, error)
    else:
        oclib.ledger_record(model, ok)


def is_opencode_free(model: str) -> bool:
    return oclib.is_opencode_free(model)


def probe(model: str) -> str:
    """Re-check authorization at dispatch, including manual probe invocations."""
    if not oclib.route_allowed(model, "background", oclib.routing_policy()):
        return "blocked"
    if is_opencode_free(model) and (
        oclib.subscription_free_capped()
        or oclib.free_limit_since(time.time() - CAP_LOOKBACK)
    ):
        return "capped"
    os.makedirs(PROBE_DIR, exist_ok=True)
    r = oclib.run_model(model, "Reply with the single word OK.", PROBE_DIR,
                        timeout=PROBE_TIMEOUT, agent="build")
    if r.get("error_kind") == "free_limit":
        return "capped"  # account-wide: not this model's fault, do not poison the ledger
    ok = r["ok"] and "ok" in (r["text"] or "").lower()
    oclib.ledger_record(model, ok, r.get("error", "probe failed"))
    return "ok" if ok else "fail"


class State:
    def __init__(self) -> None:
        self.capped = False
        self.cap_cleared_at = 0.0  # a probe found the cap gone: older free-limit markers no longer count
        self.last_probe: dict[str, float] = {}
        self.last_cap_probe = 0.0  # the cap is account-wide: one probe per backoff window in total
        self.cap_probe_backoff = 0.0  # exponential backoff after repeated capped probes
        self.last_effective: dict[str, str] = {}
        self.effective_since: dict[str, float] = {}
        self.slow_until: dict[str, float] = {}
        self.strong_down_since = 0.0
        self.strong_alerted = False
        self.strong_probe_at = 0.0
        self.probe_failed_until: dict[str, float] = {}
        self.demoted: set[str] = set()  # routes that failed and need RECOVERY_PROBES before promotion
        self.probe_passes: dict[str, int] = {}  # consecutive healthy probe count for demoted routes
        self.last_desired_targets: dict[str, str] = {}


def usable(model: str, st: State, ledger: dict, now: float | None = None) -> bool:
    """True if `model` is not capped, has not just failed a probe, and its
    cooldown in `ledger` (if any) has expired."""
    if st.capped and is_opencode_free(model):
        return False
    now_s = time.time() if now is None else now
    if st.probe_failed_until.get(model, 0.0) > now_s:
        return False
    return oclib.ledger_available(ledger, model, now_s)


def backoff_over(model: str, ledger: dict, now: float) -> bool:
    return now >= float((ledger.get(model) or {}).get("cooldown_until", 0) or 0)


def _account_cap_backoff_over(ledger: dict, now: float) -> bool:
    return not any(
        is_opencode_free(k)
        and isinstance(v, dict)
        and oclib.is_account_limit_error(v.get("last_error"))
        and float(v.get("cooldown_until") or 0) > now
        for k, v in ledger.items()
    )


def _go_active_in_ledger(ledger: dict) -> bool:
    for k, v in ledger.items():
        if not is_opencode_free(k) or not isinstance(v, dict):
            continue
        err_l = str(v.get("last_error") or "").lower()
        if any(s in err_l for s in _GO_ACTIVE_SUBSTRINGS):
            return True
    return False


def _in_probation(model: str, st: State) -> bool:
    return model in st.demoted and st.probe_passes.get(model, 0) < RECOVERY_PROBES


def pick(chain: list[str], st: State, ledger: dict, now: float | None = None, current: str = "", since: float = 0) -> str:
    now = now or time.time()
    # Bounded session affinity: keep a working, fast default briefly (its prompt cache
    # stays warm) instead of flapping back the moment a higher route recovers.
    if current in chain and usable(current, st, ledger, now) and st.slow_until.get(current, 0) <= now \
            and since > 0 and 0 <= now - since < AFFINITY_S:
        return current
    for fast_only in (True, False):  # a slow model only when nothing else is usable
        for m in chain:
            if usable(m, st, ledger, now) and not (fast_only and st.slow_until.get(m, 0) > now):
                return m
    return ""  # keep existing defaults while all routes are unavailable


def slow_threshold_s(
    model: str,
    cfg: dict | None = None,
    ladders: dict | None = None,
    history_medians: dict[str, float] | None = None,
) -> float | None:
    """Dynamic capability-aware slow-step threshold in seconds, or None if exempt.

    - Paid / OAuth-plan / subscription models (google-ai-plan/*, anthropic/*, openai/*,
      google/*, opencode-go/*, or any paid route via oclib): None (never latency-benched).
    - Free / gateway reasoning models: max(90.0, 2.5 * baseline).
    - Fast non-reasoning free models: max(25.0, 2.5 * baseline).
    """
    if not isinstance(model, str) or "/" not in model:
        return None
    cfg_d = cfg if isinstance(cfg, dict) else {}
    policy = oclib.routing_policy()
    if oclib.is_paid_model(model, policy=policy, cfg=cfg_d, ladders=ladders):
        return None
    base = model.partition("#")[0]
    meds = history_medians or {}
    raw_base = meds.get(model) if model in meds else meds.get(base, 0.0)
    baseline = max(0.0, float(raw_base or 0.0)) if isinstance(raw_base, (int, float)) and not isinstance(raw_base, bool) else 0.0
    if oclib.is_reasoning_model(model, cfg=cfg_d, ladders=ladders):
        return max(REASONING_SLOW_S, round(SLOW_BASELINE_MULT * baseline, 2))
    return max(SLOW_S, round(SLOW_BASELINE_MULT * baseline, 2))


def mark_slow(
    st: State,
    now: float,
    recent: dict[str, float],
    cfg: dict | None = None,
    ladders: dict | None = None,
    history_medians: dict[str, float] | None = None,
) -> None:
    cfg_d = cfg if isinstance(cfg, dict) else (oclib.load_json(oclib.CONFIG_PATH, {}) or {})
    for m, sec in recent.items():
        threshold = slow_threshold_s(m, cfg_d, ladders=ladders, history_medians=history_medians)
        if threshold is None:
            st.slow_until.pop(m, None)
            continue
        if sec >= threshold and st.slow_until.get(m, 0) <= now:
            st.slow_until[m] = now + SLOW_HOLD
            oclib.log("sentinel", f"{m}: {sec:.0f} s per step over the last {SLOW_WINDOW // 60} min "
                                  f"(threshold {threshold:.0f} s); "
                                  f"new sessions use the next model for {SLOW_HOLD // 60} min")


def _is_strong_candidate(
    model: str,
    mcfg: dict | None,
    policy: dict,
    ranked: set[str],
    paid_ranked: set[str],
) -> bool:
    base = model.partition("#")[0]
    if oclib._listed(model, policy.get("excludedModels", [])) or oclib._listed(model, policy.get("weakModels", [])):
        return False
    if oclib._listed(model, policy.get("strongModels", [])):
        return True
    if isinstance(mcfg, dict) and isinstance(mcfg.get("capabilities"), dict) and mcfg["capabilities"].get("strong") is True:
        return True
    if STRONG_NAME.search(base) or base in ranked:
        return True
    return bool(not WEAK_TIER_NAME.search(base) and (FRONTIER_NAME.search(base) or base in paid_ranked))


def strong_routes(cfg: dict, ladders: dict | None = None) -> list[str]:
    """Dynamic strong-model pool across all configured providers, active primary model,
    reviewer rankings (>= 0.8), and paid frontier rankings."""
    policy = oclib.routing_policy()
    declared: dict[str, dict] = {}
    providers_cfg = (cfg.get("providers") or {}) if isinstance(cfg, dict) else {}
    if isinstance(providers_cfg, dict):
        for prov, pdata in providers_cfg.items():
            models_map = (pdata or {}).get("models") if isinstance(pdata, dict) else None
            if isinstance(prov, str) and prov and isinstance(models_map, dict):
                for mid, mcfg in models_map.items():
                    if isinstance(mid, str) and mid:
                        declared[f"{prov}/{mid}"] = mcfg if isinstance(mcfg, dict) else {}
    cur_model = cfg.get("model") if isinstance(cfg, dict) else None
    if isinstance(cur_model, str) and "/" in cur_model:
        declared.setdefault(cur_model.partition("#")[0], {})

    ranked: set[str] = set()
    with contextlib.suppress(OSError, ValueError, TypeError, KeyError):
        r = oclib.load_json(os.path.join(oclib.CONFIG_DIR, "state/reviewer-ranking.json"), {}) or {}
        for x in (r.get("ranking") or []) if isinstance(r, dict) else []:
            if not isinstance(x, dict):
                continue
            raw_score = x.get("score", 0)
            score = (raw_score / 100.0 if raw_score > 1 else float(raw_score)) if isinstance(raw_score, (int, float)) else 0.0
            rm = x.get("model")
            if score < 0.8 or not isinstance(rm, str) or not rm:
                continue
            if ":" in rm and not rm.endswith(":free"):
                prov_part, rest = rm.split(":", 1)
                if prov_part and rest:
                    ranked.add(f"{prov_part}/{rest}")
            if "/" in rm:
                ranked.add(rm)
            ranked.add(f"omniroute/{rm}")

    paid_ranked: set[str] = set()
    if isinstance(ladders, dict) and isinstance(ladders.get("paid"), dict):
        for chain in (ladders["paid"].get("categories") or {}).values():
            if isinstance(chain, list):
                for m in chain:
                    if isinstance(m, str):
                        paid_ranked.add(m.partition("#")[0])

    return sorted(
        m for m, mcfg in declared.items()
        if _is_strong_candidate(m, mcfg, policy, ranked, paid_ranked)
    )


_ORIG_STRONG_ROUTES = strong_routes


def gateway_says(model: str) -> str:
    """What the gateway answers right now (status + first words): the ledger's error is often a
    generic stream error that hides the provider's real message."""
    key = oclib.env_secret("OMNIROUTE_API_KEY")
    endpoint = GATEWAY if GATEWAY != _DEFAULT_GATEWAY_CHAT else f"{oclib.omniroute_v1_url()}/chat/completions"
    body = json.dumps({"model": model.split("/", 1)[1], "max_tokens": 20,
                       "messages": [{"role": "user", "content": "Reply with just: OK"}]}).encode()
    req = urllib.request.Request(endpoint, body, {"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            d = json.load(r)
        text = ((d.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
        return f"answered: {text.strip()[:160]}"
    except urllib.error.HTTPError as e:
        try:
            msg = json.load(e).get("error", {}).get("message", "")
        except (OSError, ValueError, AttributeError):
            msg = ""
        return f"HTTP {e.code}: {str(msg)[:160]}"
    except (OSError, ValueError) as e:
        return f"unreachable: {e!r}"[:180]


def notify(summary: str, body: str, urgency: str = "critical") -> None:
    if sys.platform == "win32" or not shutil.which("notify-send"):
        return
    try:
        subprocess.run(["notify-send", "-a", "OpenCode", "-u", urgency, "-h",
                        "string:x-dunst-stack-tag:opencode-strong-models", summary, body],
                       timeout=10, check=False)
    except (OSError, subprocess.SubprocessError) as exc:
        oclib.log("sentinel", f"notify failed: {exc!r}")


def check_strong(st: State, cfg: dict, ledger: dict, now: float, ladders: dict | None = None) -> None:
    """Desktop alert when every strong route has been failing for STRONG_DOWN_ALERT_S, and when one
    works again. A ledger entry stays until a success, so "in the ledger" = not working."""
    policy = oclib.routing_policy()
    all_strong = (
        strong_routes(cfg, ladders=ladders)
        if strong_routes is _ORIG_STRONG_ROUTES
        else strong_routes(cfg)
    )
    cur_model = (cfg.get("model") or "").partition("#")[0] if isinstance(cfg, dict) and isinstance(cfg.get("model"), str) else ""
    if cur_model and cur_model in all_strong and oclib.ledger_available(ledger, cur_model, now) and cur_model not in ledger:
        if st.strong_alerted:
            oclib.log("sentinel", f"strong models back: {cur_model}")
            notify("OpenCode: strong models are back", f"{cur_model} answered again.", "normal")
        st.strong_down_since, st.strong_alerted = 0.0, False
        return
    routes = [m for m in all_strong if oclib.route_allowed(m, "background", policy)]
    if not routes:
        return
    # Strong routes sit below the ladder pick, so the failback probes never reach them and their entries
    # stayed for good (2026-11-18 review: four routes 14.6 h past their cooldown, ALERTs followed by
    # "answered: OK"). When every one looks down, re-test one whose cooldown is over.
    if all(m in ledger for m in routes) and now - st.strong_probe_at >= STRONG_PROBE_S:
        expired = [
            m for m in routes
            if m.startswith("omniroute/") and float((ledger.get(m) or {}).get("cooldown_until", 0) or 0) <= now
        ]
        if expired:
            st.strong_probe_at = now
            said = gateway_says(expired[0])
            if said.startswith("answered:") and re.search(r"\bOK\b", said, re.IGNORECASE):
                _record_ledger(expired[0], True, now=now)
                ledger = {k: v for k, v in ledger.items() if k != expired[0]}
                oclib.log("sentinel", f"strong probe: {expired[0]} {said[:60]}; cleared from the ledger")
    down = all(m in ledger for m in routes)
    if not down:
        if st.strong_alerted:
            ok = [m for m in routes if m not in ledger]
            oclib.log("sentinel", f"strong models back: {', '.join(ok)}")
            notify("OpenCode: strong models are back", f"{', '.join(ok)} answered again.", "normal")
        st.strong_down_since, st.strong_alerted = 0.0, False
        return
    st.strong_down_since = st.strong_down_since or now
    if st.strong_alerted or now - st.strong_down_since < STRONG_DOWN_ALERT_S:
        return
    st.strong_alerted = True
    sample = (
        gateway_says(routes[0])
        if routes[0].startswith("omniroute/")
        else str((ledger.get(routes[0]) or {}).get("last_error") or "cooling down")[:160]
    )
    since = time.strftime("%H:%M", time.localtime(st.strong_down_since))
    oclib.log("sentinel", f"ALERT every strong route failing since {since} ({len(routes)} routes); {routes[0]} {sample}")
    notify("OpenCode: strong models are down",
           f"Since {since} every strong route fails, so sessions and reply reviews run on weak free models.\n"
           f"{routes[0]} {sample}\nCheck: omniroute logs / oc-status.py")


def _clear_recovered_paid_ledger(ledger: dict, policy: dict, now: float) -> set[str]:
    """Paid / OAuth routes are never background-probed; clear expired ledger entries once
    OpenCode's session store records a real completed assistant turn after the failure."""
    candidates: dict[str, float] = {}
    for model, info in list(ledger.items()):
        if not isinstance(info, dict) or oclib.route_allowed(model, "background", policy):
            continue
        until = float(info.get("cooldown_until") or 0)
        if until > now:
            continue
        backoff = max(float(info.get("backoff") or 60), 60.0)
        failed_at = max(0.0, until - backoff) if until > 0 else max(0.0, now - 86400)
        candidates[model] = failed_at
    if not candidates:
        return set()
    completions = oclib.recent_model_completions(min(candidates.values()))
    cleared: set[str] = set()
    for model, failed_at in candidates.items():
        if completions.get(model, 0.0) > failed_at:
            _record_ledger(model, True, now=now)
            ledger.pop(model, None)
            cleared.add(model)
            oclib.log("sentinel", f"{model}: real session turn succeeded after cooldown; cleared from ledger")
    return cleared


def tick(st: State, now: float | None = None) -> dict[str, str]:
    now = now or time.time()
    raw_ladders = oclib.load_ladders()
    policy = oclib.routing_policy()
    cats = {cat: [m for m in chain if oclib.route_allowed(m, "background", policy)]
            for cat, chain in (raw_ladders.get("categories") or {}).items()}
    if not any(cats.values()):
        return st.last_effective
    ladders = {**raw_ladders, "categories": cats}
    cfg = oclib.load_json(oclib.CONFIG_PATH, {}) or {}
    if cfg.get("pin_model"):
        return st.last_effective

    ledger = oclib.load_ledger()
    _clear_recovered_paid_ledger(ledger, policy, now)

    sub_capped = oclib.subscription_free_capped(now)
    free_log_capped = oclib.free_limit_since(max(now - CAP_LOOKBACK, st.cap_cleared_at))
    go_ledger_capped = _go_active_in_ledger(ledger)
    if not st.capped and (
        sub_capped or free_log_capped or go_ledger_capped
        or oclib.opencode_free_capped(now, ledger, CAP_LOOKBACK, st.cap_cleared_at)
    ):
        st.capped = True
        reason = "OpenCode Go active / subscription cap" if (sub_capped or go_ledger_capped) else "OpenCode free allowance exhausted"
        oclib.log("sentinel", f"{reason} — routing new sessions past opencode/*-free")

    # Any model currently in the failure ledger (other than account-limit-only free caps)
    # is demoted and must pass RECOVERY_PROBES consecutive healthy probes before promotion.
    known_models = {m for chain in cats.values() for m in chain}
    for m, info in ledger.items():
        if is_opencode_free(m) and isinstance(info, dict) and oclib.is_account_limit_error(info.get("last_error")):
            continue
        st.demoted.add(m)
        st.probe_passes.pop(m, None)
    for stale in list(st.demoted):
        if stale not in ledger and stale not in known_models:
            st.demoted.discard(stale)
            st.probe_passes.pop(stale, None)

    try:
        check_strong(st, cfg, ledger, now, ladders=raw_ladders)
    except (OSError, ValueError, TypeError, KeyError) as exc:
        oclib.log("sentinel", f"strong check error: {exc!r}")
    mark_slow(
        st,
        now,
        oclib.step_latency(now - SLOW_WINDOW, SLOW_MIN_STEPS),
        cfg=cfg,
        ladders=raw_ladders,
        history_medians=oclib.baseline_step_latency(now),
    )

    # failback: probe the best-ranked models that still carry a ledger entry, probation, or account cap
    wanted: list[str] = []
    for cat in oclib.CATEGORIES:
        chain = cats.get(cat) or []
        for m in chain:
            if m not in ledger and not _in_probation(m, st) and not (st.capped and is_opencode_free(m)):
                break
            if m not in wanted:
                wanted.append(m)
    probes = 0
    capped_probe_done = False
    cleared: set[str] = set()
    skip_cap_probes = sub_capped or free_log_capped or go_ledger_capped
    for m in wanted:
        if probes >= MAX_PROBES:
            break
        if now - st.last_probe.get(m, 0) < PROBE_INTERVAL:
            continue
        capped_free = st.capped and is_opencode_free(m)
        in_probation = _in_probation(m, st)
        if (not capped_free and not in_probation and m not in ledger) or not backoff_over(m, ledger, now):
            continue  # already usable once cap lifted, or still inside its backoff
        if capped_free:
            cap_wait = max(PROBE_INTERVAL, st.cap_probe_backoff)
            if skip_cap_probes:
                continue  # Go subscription or active free-tier cap: never burn probes on opencode/*-free
            if (capped_probe_done or now - st.last_cap_probe < cap_wait
                    or not _account_cap_backoff_over(ledger, now)):
                continue  # the cap is account-wide: one probe per backoff window answers for every free model
            capped_probe_done = True
            st.last_cap_probe = now
        st.last_probe[m] = now
        probes += 1
        res = probe(m)
        if res == "capped" and is_opencode_free(m):
            st.capped = True
            st.last_cap_probe = now
            st.cap_probe_backoff = (
                CAP_PROBE_INTERVAL
                if st.cap_probe_backoff <= 0
                else min(CAP_PROBE_MAX_S, st.cap_probe_backoff * 2)
            )
            _record_ledger(m, False, "account limit", int(st.cap_probe_backoff), now=now)
            oclib.log("sentinel", f"probe {m}: free tier still capped (next probe >= {int(st.cap_probe_backoff // 60)} min)")
        elif res == "ok":
            st.probe_failed_until.pop(m, None)
            cleared.add(m)
            ledger.pop(m, None)
            if is_opencode_free(m) and st.capped:
                st.capped = False
                st.cap_cleared_at = now
                st.cap_probe_backoff = 0.0
                st.demoted.discard(m)
                st.probe_passes.pop(m, None)
                for k, v in list(ledger.items()):
                    if is_opencode_free(k) and isinstance(v, dict) and oclib.is_account_limit_error(v.get("last_error")):
                        cleared.add(k)
                        ledger.pop(k, None)
                        st.probe_failed_until.pop(k, None)
                        st.demoted.discard(k)
                        st.probe_passes.pop(k, None)
                        _record_ledger(k, True, now=now)
                oclib.log("sentinel", "OpenCode free allowance is back")
                oclib.log("sentinel", f"probe {m}: healthy")
            elif m in st.demoted:
                passes = st.probe_passes.get(m, 0) + 1
                if passes < RECOVERY_PROBES:
                    st.probe_passes[m] = passes
                    oclib.log(
                        "sentinel",
                        f"probe {m}: healthy ({passes}/{RECOVERY_PROBES}; waiting for confirmation before promotion)",
                    )
                else:
                    st.demoted.discard(m)
                    st.probe_passes.pop(m, None)
                    oclib.log("sentinel", f"probe {m}: healthy ({passes}/{RECOVERY_PROBES}; promoted)")
            else:
                oclib.log("sentinel", f"probe {m}: healthy")
        else:
            st.demoted.add(m)
            st.probe_passes.pop(m, None)
            st.probe_failed_until[m] = now + PROBE_INTERVAL
            oclib.log("sentinel", f"probe {m}: still failing")
    if probes:
        ledger = oclib.load_ledger()
        for k in cleared:
            ledger.pop(k, None)
    # Any model still carrying an unverified ledger entry or waiting on confirmation probes
    # stays deferred while a clean route exists; once confirmed or when only fallback routes remain, usable() decides.
    unverified_ledger = {
        k: ({**v, "cooldown_until": max(float(v.get("cooldown_until") or 0), now + 1)} if isinstance(v, dict) else v)
        for k, v in ledger.items()
    }
    for m in st.demoted:
        if _in_probation(m, st) and m not in unverified_ledger:
            unverified_ledger[m] = {"cooldown_until": now + 1}
    effective: dict[str, str] = {}
    for cat in oclib.CATEGORIES:
        chain = cats.get(cat) or []
        cur = st.last_effective.get(cat, "")
        since = st.effective_since.get(cat, 0)
        chosen = pick(chain, st, unverified_ledger, now, cur, since)
        if not chosen:
            chosen = pick(chain, st, ledger, now, cur, since)
        effective[cat] = chosen

    apply(effective, ladders, cfg, st, now)
    return effective


def apply(effective: dict[str, str], ladders: dict, cfg: dict, st: State, now: float = 0) -> None:
    now_s = now or time.time()
    policy = oclib.routing_policy()
    build_chain = (ladders.get("categories") or {}).get("build") or []
    rotated = {
        **ladders,
        "categories": {cat: [effective[cat]] + [m for m in chain if m != effective[cat]]
                       for cat, chain in (ladders.get("categories") or {}).items()
                       if effective.get(cat)},
    }
    slow_now = {m for m, until in st.slow_until.items() if until > now_s}
    ledger = oclib.load_ledger()
    paid_first = policy.get("routingProfile") == "paid-first"
    desired_build = (
        oclib.desired_category_lead("build", rotated, policy, ledger, now_s, action="default", slow_models=slow_now)
        if paid_first else effective.get("build")
    ) or effective.get("build")
    desired_quick = (
        oclib.desired_category_lead("quick", rotated, policy, ledger, now_s, action="chore", slow_models=slow_now)
        if paid_first else (
            oclib.desired_category_lead("quick", rotated, policy, ledger, now_s, action="chore", slow_models=slow_now)
            or effective.get("quick")
        )
    ) or effective.get("quick")
    desired_targets = {
        cat: (
            oclib.desired_category_lead(cat, rotated, policy, ledger, now_s, action="subagent", slow_models=slow_now)
            or effective.get(cat, "")
        )
        for cat in oclib.CATEGORIES
    }

    manual_primary = oclib.is_manual_primary_model(cfg.get("model"), build_chain, policy, ladders=rotated)
    title_agent = ((cfg.get("agents") or {}).get("title") if isinstance(cfg.get("agents"), dict) else None)
    need_model = bool(desired_build and not manual_primary and cfg.get("model") != desired_build)
    need_small = bool(desired_quick and "small_model" in cfg and cfg.get("small_model") != desired_quick)
    need_title = bool(desired_quick and isinstance(title_agent, dict) and "model" in title_agent
                      and title_agent.get("model") != desired_quick)
    compaction = (cfg.get("agents") or {}).get("compaction") if isinstance(cfg.get("agents"), dict) else None
    desired_compaction = (
        oclib.desired_category_lead("explore", rotated, policy, ledger, now_s, action="chore", slow_models=slow_now)
        if isinstance(compaction, dict) and "model" in compaction else None
    )
    need_compaction = bool(desired_compaction and isinstance(compaction, dict)
                           and compaction.get("model") != desired_compaction)
    quick_agent = (cfg.get("agents") or {}).get("quick") if isinstance(cfg.get("agents"), dict) else None
    need_quick = (paid_first and "chore" not in policy.get("paidActions", []) and bool(desired_quick)
                  and isinstance(cfg.get("agents"), dict)
                  and (quick_agent is None or isinstance(quick_agent, dict) and quick_agent.get("model") != desired_quick))
    need_sync = need_model or need_small or need_title or need_compaction or need_quick
    targets_changed = paid_first and desired_targets != st.last_desired_targets
    if effective == st.last_effective and not need_sync and not targets_changed:
        return
    try:
        oclib.sync_agents(rotated, slow_models=slow_now)
    except TypeError:
        oclib.sync_agents(rotated)
    if need_sync:
        try:
            oclib.sync_config_models(rotated, slow_models=slow_now)
        except TypeError:
            oclib.sync_config_models(rotated)
    for cat, m in effective.items():
        prev = st.last_effective.get(cat)
        if prev != m:
            st.effective_since[cat] = now_s
        if prev and m and prev != m:
            head = (ladders["categories"].get(cat) or [m])[0]
            direction = "back to head" if m == head else "failover"
            oclib.log("sentinel", f"{cat}: {prev} -> {m} ({direction})")
    st.last_effective = dict(effective)
    st.last_desired_targets = desired_targets


def run_loop() -> None:
    import subscription
    write_pid()
    oclib.log("sentinel", f"started (pid {os.getpid()}) — ladder: {oclib.LADDERS_PATH}")
    st = State()
    last_index = 0.0
    try:
        while True:
            try:
                oclib.ledger_prune()
                tick(st)
                subscription.refresh(oclib.routing_policy())
                oclib.autocommit_models("sentinel")
                if time.time() - last_index >= MEMORY_INDEX_SECONDS:
                    last_index = time.time()
                    gone = oclib.evict_idle_locations(LOCATION_IDLE_SECONDS)
                    if gone:
                        oclib.log("sentinel", f"closed {len(gone)} idle folder instance(s) and their MCP servers: "
                                              + ", ".join(os.path.basename(g) or g for g in gone)[:300])
                    res = oclib.refresh_memory_index()
                    if res.get("error") or res.get("facts") or res.get("indexed"):
                        oclib.log("sentinel", f"memory index: {res}")
            except KeyboardInterrupt:
                break
            except Exception as exc:  # noqa: BLE001 - never die on a transient error
                oclib.log("sentinel", f"loop error: {exc!r}")
            time.sleep(POLL_SECONDS)
    finally:
        remove_pid()


def is_sentinel(pid: int) -> bool:
    """True only if pid is a running sentinel.py. PIDs are reused (quickly on
    Windows), so a stale pid file must never make us kill an unrelated process."""
    try:
        if os.path.isdir("/proc"):
            with open(f"/proc/{pid}/cmdline", "rb") as fh:
                return b"sentinel.py" in fh.read()
        if oclib.IS_WINDOWS:
            out = subprocess.run(
                ["powershell", "-NoProfile", "-Command",
                 f"(Get-CimInstance Win32_Process -Filter 'ProcessId={int(pid)}').CommandLine"],
                capture_output=True, text=True, timeout=15, check=False, **oclib.NO_WINDOW).stdout
            return "sentinel.py" in out
    except (OSError, subprocess.SubprocessError, ValueError):
        return False
    return False


def write_pid() -> None:
    pid_file = os.path.join(oclib.CONFIG_DIR, "sentinel.pid")
    with contextlib.suppress(OSError):
        if os.path.exists(pid_file):
            with contextlib.suppress(OSError, ValueError):
                with open(pid_file, encoding="utf-8") as fh:
                    old = int(fh.read().strip())
                if old != os.getpid() and is_sentinel(old):
                    os.kill(old, 15)
                    time.sleep(0.5)
        with open(pid_file, "w", encoding="utf-8") as f:
            f.write(str(os.getpid()))


def remove_pid() -> None:
    with contextlib.suppress(OSError):
        os.remove(os.path.join(oclib.CONFIG_DIR, "sentinel.pid"))


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "probe":
        model = sys.argv[2] if len(sys.argv) > 2 else oclib.ladder_head("build")
        res = probe(model)
        print(f"Probe {model}: {res.upper()}")
        sys.exit(0 if res == "ok" else 1)
    run_loop()
