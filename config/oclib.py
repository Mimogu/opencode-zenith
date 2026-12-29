"""
oclib.py — shared foundation for the OpenCode harness.

One source of truth for:
  * ladders.json (model rankings per agent category)
  * atomic, locked config rewrites that never clobber each other
  * model discovery from the live CLI
  * agent frontmatter synchronisation
  * rotating logs

Every other script in ~/.config/opencode imports this. Nothing writes
opencode.json or ladders.json directly any more.
"""

from __future__ import annotations

import base64
import contextlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

IS_WINDOWS = os.name == "nt"

# the config dir is wherever this file lives (~/.config/opencode here; elsewhere on Windows)
_INITIAL_CONFIG_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_DIR = _INITIAL_CONFIG_DIR
STATE_DIR = os.path.join(CONFIG_DIR, "state")
_INITIAL_STATE_DIR = STATE_DIR
AGENTS_DIR = os.path.join(CONFIG_DIR, "agents")
LADDERS_PATH = os.path.join(CONFIG_DIR, "ladders.json")
CONFIG_PATH = os.path.join(CONFIG_DIR, "opencode.json")
LEDGER_PATH = os.path.join(CONFIG_DIR, ".cooldown_state.json")
LAB_DB = os.path.join(STATE_DIR, "model_lab.db")
LAB_RESULTS = os.path.join(STATE_DIR, "lab_results.json")
# OpenCode's own data/state dirs. The Windows installer records the real locations
# (from `opencode debug paths`) in paths.json; elsewhere the XDG default holds.
_PATHS = {}
with contextlib.suppress(OSError, ValueError), open(os.path.join(CONFIG_DIR, "paths.json"), encoding="utf-8-sig") as _fh:
    _PATHS = json.load(_fh) or {}
DATA_DIR = _PATHS.get("data") or os.path.join(
    os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share"), "opencode")
OPENCODE_STATE_DIR = _PATHS.get("state") or os.path.join(
    os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state"), "opencode")
OPENCODE_DB = _PATHS.get("db") or os.path.join(DATA_DIR, "opencode.db")
OPENCODE_LOG = os.path.join(_PATHS.get("log") or os.path.join(DATA_DIR, "log"), "opencode.log")
_INITIAL_DATA_DIR = DATA_DIR
_INITIAL_OPENCODE_DB = OPENCODE_DB
_INITIAL_OPENCODE_LOG = OPENCODE_LOG


def _resolve_opencode_bin() -> str:
    for cand in ("/usr/share/opencode/opencode-cli", "/usr/lib/opencode-desktop/opencode-cli"):
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return (shutil.which("opencode") or _PATHS.get("bin")
            or os.path.expanduser("~/.local/bin/opencode"))


OPENCODE_BIN = _resolve_opencode_bin()
# how to launch OpenCode. On Windows npm installs a .cmd shim, and arguments
# passed through cmd.exe get mangled (quotes, &, |), so the installer records
# the real entry point in paths.json as "cmd" (e.g. ["node", ".../bin/opencode"]).
_cmd = _PATHS.get("cmd")
OPENCODE_CMD = [_cmd] if isinstance(_cmd, str) else list(_cmd or [OPENCODE_BIN])
# the interpreter the plugins and prompts should name ("python3" is a Store stub on Windows)
PYTHON_CMD = "python" if IS_WINDOWS else "python3"
# keep background (pythonw) runs from flashing a console window per child process
NO_WINDOW: dict[str, Any] = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if IS_WINDOWS else {}

CATEGORIES = ("build", "plan", "explore", "review", "quick")

# agent markdown file -> category
# Primary agents carry no model pin: they inherit the session model the user picked
# (paid or free), so commands like /goal never force-switch to the ladder head.
PRIMARY_AGENTS = {"build.md", "quick.md"}
AGENT_ROLES = {
    "build.md": "build",
    "build-error-resolver.md": "build",
    "refactor-cleaner.md": "build",
    "tdd-guide.md": "build",
    "e2e-runner.md": "build",
    "harness-optimizer.md": "build",
    "browser.md": "build",
    "architect.md": "plan",
    "planner.md": "plan",
    "explorer.md": "explore",
    "docs-lookup.md": "explore",
    "doc-updater.md": "explore",
    "verifier.md": "review",
    "code-reviewer.md": "review",
    "security-reviewer.md": "review",
    "database-reviewer.md": "review",
    "thermo-review.md": "review",
    "thermo-quality-review.md": "review",
    "comment-sicko.md": "review",
    "quick.md": "quick",
}


# ---------------------------------------------------------------- json + locks

_LOCK_STATE = threading.local()


def ro_sqlite_uri(path: str) -> str:
    return f"{Path(os.path.abspath(path)).as_uri()}?mode=ro"


_ENV_PLACEHOLDER_PREFIXES = ("sk-your-", "nvapi-your-", "omni-your-", "your-")


def env_secret(key: str, config_dir: str | None = None) -> str:
    val = (os.environ.get(key) or "").strip()
    if val and not val.startswith(_ENV_PLACEHOLDER_PREFIXES):
        return val
    cfg_dir = config_dir or CONFIG_DIR
    env_file = os.path.join(cfg_dir, "free-models.env")
    try:
        with open(env_file, encoding="utf-8") as fh:
            for raw_line in fh:
                line = raw_line.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith(("export ", "export\t")):
                    line = line[7:].strip()
                match = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$", line)
                if not match or match.group(1) != key:
                    continue
                rhs = match.group(2).strip()
                if rhs.startswith('"'):
                    qmatch = re.match(r'^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$', rhs)
                    rhs = re.sub(r'\\(["\\])', r"\1", qmatch.group(1)) if qmatch else rhs.strip('"')
                elif rhs.startswith("'"):
                    qmatch = re.match(r"^'([^']*)'(?:\s+#.*)?$", rhs)
                    rhs = qmatch.group(1) if qmatch else rhs.strip("'")
                elif "#" in rhs:
                    rhs = re.sub(r"\s+#.*$", "", rhs).strip()
                if rhs and not rhs.startswith(_ENV_PLACEHOLDER_PREFIXES):
                    return rhs
    except OSError:
        pass
    return ""


def omniroute_v1_url(config_dir: str | None = None) -> str:
    raw = env_secret("OMNIROUTE_URL", config_dir=config_dir) or "http://127.0.0.1:20128"
    base = raw.rstrip("/")
    return base if base.endswith("/v1") else f"{base}/v1"


@contextlib.contextmanager
def _locked(path: str):
    abs_target = os.path.abspath(path)
    os.makedirs(os.path.dirname(abs_target), exist_ok=True)
    lock_path = abs_target + ".lock"
    held: dict[str, int] = getattr(_LOCK_STATE, "held", None) or {}
    _LOCK_STATE.held = held
    if held.get(lock_path, 0) > 0:
        held[lock_path] += 1
        try:
            yield
        finally:
            held[lock_path] -= 1
        return
    with open(lock_path, "a+") as fh:
        if sys.platform != "win32":
            fcntl.flock(fh, fcntl.LOCK_EX)
            held[lock_path] = 1
            try:
                yield
            finally:
                held.pop(lock_path, None)
                fcntl.flock(fh, fcntl.LOCK_UN)
            return
        # Windows: lock one byte; LK_LOCK retries for ~10 s, so loop for longer waits
        fh.seek(0)
        while True:
            try:
                msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
                break
            except OSError:
                time.sleep(0.2)
        held[lock_path] = 1
        try:
            yield
        finally:
            held.pop(lock_path, None)
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)


def load_json(path: str, default: Any = None) -> Any:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError, TypeError):
        return default


def atomic_write_json(path: str, data: Any) -> None:
    abs_target = os.path.abspath(path)
    os.makedirs(os.path.dirname(abs_target), exist_ok=True)
    tmp = f"{abs_target}.tmp.{os.getpid()}.{threading.get_ident()}.{secrets.token_hex(4)}"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, abs_target)
    except BaseException:
        with contextlib.suppress(OSError):
            if os.path.exists(tmp):
                os.remove(tmp)
        raise


def update_config(mutator: Callable[[dict], None]) -> dict:
    """Read-modify-write opencode.json under a lock. Preserves every other key."""
    with _locked(CONFIG_PATH):
        existed = os.path.exists(CONFIG_PATH)
        cfg = load_json(CONFIG_PATH, {}) or {}
        before = json.dumps(cfg, sort_keys=True, ensure_ascii=False)
        mutator(cfg)
        after = json.dumps(cfg, sort_keys=True, ensure_ascii=False)
        if not existed or after != before:
            atomic_write_json(CONFIG_PATH, cfg)
        return cfg


# ------------------------------------------------------------------- ladders

def default_ladders() -> dict:
    seeds = {
        "build": [
            "opencode/muse-ember-1.1-free",
            "opencode/deepseek-v4.1-flash-free",
            "opencode/flint-v1.1-free",
            "opencode/nemotron-3.5-super-vl-free",
            "opencode/mimo-v2.6-flash-free",
            "opencode/nemotron-3.5-lightning-free",
            "openrouter/nvidia/nemotron-3.5-super-vl:free",
            "omniroute/omni-code",
            "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
            "omniroute/gemini/gemini-3-flash-preview",
            "omniroute/gemini/gemini-2.5-flash",
        ],
        "plan": [
            "opencode/deepseek-v4.1-flash-free",
            "opencode/muse-ember-1.1-free",
            "opencode/flint-v1.1-free",
            "opencode/nemotron-3.5-super-vl-free",
            "opencode/mimo-v2.6-flash-free",
            "opencode/nemotron-3.5-lightning-free",
            "openrouter/nvidia/nemotron-3.5-super-vl:free",
            "omniroute/omni-review",
            "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
            "omniroute/gemini/gemini-3-flash-preview",
            "omniroute/gemini/gemini-2.5-flash",
        ],
        "explore": [
            "opencode/nemotron-3.5-super-vl-free",
            "opencode/muse-ember-1.1-free",
            "opencode/flint-v1.1-free",
            "opencode/deepseek-v4.1-flash-free",
            "opencode/mimo-v2.6-flash-free",
            "opencode/nemotron-3.5-lightning-free",
            "openrouter/nvidia/nemotron-3.5-super-vl:free",
            "omniroute/omni-explore",
            "omniroute/gemini/gemini-3-flash-preview",
            "omniroute/gemini/gemini-2.5-flash",
            "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
        ],
        "review": [
            "opencode/deepseek-v4.1-flash-free",
            "opencode/muse-ember-1.1-free",
            "opencode/flint-v1.1-free",
            "opencode/nemotron-3.5-super-vl-free",
            "opencode/mimo-v2.6-flash-free",
            "opencode/nemotron-3.5-lightning-free",
            "openrouter/nvidia/nemotron-3.5-super-vl:free",
            "omniroute/omni-review",
            "omniroute/nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b",
            "omniroute/gemini/gemini-3-flash-preview",
            "omniroute/gemini/gemini-2.5-flash",
        ],
        "quick": [
            "opencode/mimo-v2.6-flash-free",
            "opencode/muse-ember-1.1-free",
            "opencode/flint-v1.1-free",
            "opencode/nemotron-3.5-lightning-free",
            "opencode/nemotron-3.5-super-vl-free",
            "opencode/deepseek-v4.1-flash-free",
            "openrouter/nvidia/nemotron-3.5-lightning:free",
            "omniroute/omni-quick",
            "omniroute/gemini/gemini-2.5-flash",
            "omniroute/gemini/gemini-3-flash-preview",
        ],
    }
    return {
        "schema_version": 2,
        "updated": None,
        "categories": {cat: list(seeds[cat]) for cat in CATEGORIES},
        "scores": {},
    }


def load_ladders() -> dict:
    data = load_json(LADDERS_PATH)
    if not isinstance(data, dict) or "categories" not in data:
        data = default_ladders()
    for cat in CATEGORIES:
        data["categories"].setdefault(cat, [])
        # never leave a category empty
        if not data["categories"][cat]:
            data["categories"][cat] = list(default_ladders()["categories"][cat])
    data.setdefault("scores", {})
    return data


def save_ladders(data: dict) -> None:
    data["updated"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    if data.get("paid", {}).get("categories", {}).get("build"):
        data["paid"]["at"] = data["updated"]
    with _locked(LADDERS_PATH):
        atomic_write_json(LADDERS_PATH, data)


def update_ladders(mutator: Callable[[dict], None]) -> dict:
    """Read-modify-write ladders.json atomically under LADDERS_PATH lock."""
    with _locked(LADDERS_PATH):
        data = load_ladders()
        mutator(data)
        save_ladders(data)
        return data


def ladder_head(category: str) -> str:
    ladders = load_ladders()
    policy = routing_policy()
    ledger = load_ledger()
    now = time.time()
    capped = opencode_free_capped(now, ledger)
    cats = ladders.get("categories") or {}

    candidates: list[str] = []
    seen: set[str] = set()

    def _add(m: Any) -> None:
        if not isinstance(m, str):
            return
        clean = m.strip()
        base = clean.partition("#")[0]
        if not clean or clean in seen or "/" not in base:
            return
        if NON_CHAT_RE.search(base) or RETIRED_MODEL_RE.search(base):
            return
        seen.add(clean)
        candidates.append(clean)

    for m in cats.get(category) or []:
        _add(m)
    for cat in CATEGORIES:
        if cat != category:
            for m in cats.get(cat) or []:
                _add(m)
    cfg = load_json(CONFIG_PATH, {}) or {}
    if isinstance(cfg, dict):
        providers_cfg = cfg.get("providers") or {}
        if isinstance(providers_cfg, dict):
            for prov, pdata in providers_cfg.items():
                models_map = (pdata or {}).get("models") if isinstance(pdata, dict) else None
                if isinstance(prov, str) and prov and isinstance(models_map, dict):
                    for mid in models_map:
                        if isinstance(mid, str) and mid:
                            _add(f"{prov}/{mid}")

    has_policy = type(policy.get("version")) is int and policy.get("version") == 1
    excluded = policy.get("excludedModels", []) if has_policy else list(DEFAULT_EXCLUDED_MODELS)
    go_out = go_meter_exhausted(now)

    if has_policy and policy.get("routingProfile") == "paid-first":
        paid_cands = paid_candidates_for_category(category, ladders, policy, action="default")
        paid_pick = _pick_usable_paid(paid_cands, ledger, now, go_out)
        if paid_pick:
            return paid_pick

    filtered = [
        m for m in candidates
        if not _listed(m, excluded) and not RETIRED_MODEL_RE.search(m.partition("#")[0])
    ]

    def _permitted(m: str) -> bool:
        if not has_policy:
            return True
        return is_free(m, policy) and (route_allowed(m, "default", policy) or route_allowed(m, "fallback", policy))

    # 1. Healthy, non-capped, policy-permitted candidate
    for m in filtered:
        if _permitted(m) and not (capped and is_opencode_free(m, policy)) and ledger_available(ledger, m, now):
            return m
    # 2. Non-capped, policy-permitted candidate (even if cooling down)
    for m in filtered:
        if _permitted(m) and not (capped and is_opencode_free(m, policy)):
            return m
    # 3. Healthy, non-capped candidate (when policy is missing/strict)
    for m in filtered:
        if not (capped and is_opencode_free(m, policy)) and ledger_available(ledger, m, now):
            return m
    # 4. Any non-capped candidate, or first available candidate
    for m in filtered:
        if not (capped and is_opencode_free(m, policy)):
            return m
    if filtered:
        return filtered[0]
    if isinstance(cfg, dict) and isinstance(cfg.get("model"), str) and "/" in cfg["model"]:
        return cfg["model"]
    fallback_chain = default_ladders()["categories"].get(category) or default_ladders()["categories"]["build"]
    return fallback_chain[0]


# -------------------------------------------------------------- model listing

def list_models() -> list[str]:
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        res = subprocess.run([*OPENCODE_CMD, "models"], capture_output=True, text=True, stdin=subprocess.DEVNULL,
                             timeout=20, check=False, **NO_WINDOW)
        if res.returncode == 0:
            return [ln.strip() for ln in res.stdout.splitlines() if "/" in ln.strip()]
    return []


DEFAULT_EXCLUDED_MODELS = (
    "opencode/subq-savant-1.4-free",
    "nvidia/nvidia/nemotron-3-ultra-550b-a55b",
    "openrouter/nvidia/nemotron-3-ultra-550b-a55b",
    "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
    "omniroute/nvidia/nvidia/nemotron-3-ultra-550b-a55b",
    "omniroute/openrouter/nvidia/nemotron-3-ultra-550b-a55b",
    "omniroute/openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
    "nvidia/stepfun-ai/step-5-preview",
    "nvidia/poolside/laguna-xs-2.1",
    "omniroute/nvidia/stepfun-ai/step-5-preview",
    "omniroute/nvidia/poolside/laguna-xs-2.1",
    "ddgw/*",
    "omniroute/ddgw/*",
)
RETIRED_PROVIDER_RE = re.compile(r"(?i)(?:^|/)ddgw/")
RETIRED_MODEL_RE = re.compile(
    r"(?i)(?:^|/)(?:ddgw/|.*(?:nemotron-3-ultra-550b-a55b|step-5-preview|laguna-xs-2\.1))"
)


_price_cache: tuple[str, int, int, tuple[str, ...]] = ("", 0, 0, ())


def _metered_models() -> tuple[str, ...]:
    global _price_cache
    path = os.path.join(CONFIG_DIR, "ladders.json")
    previous = _price_cache[3] if _price_cache[0] == path else ()
    try:
        stat = os.stat(path)
    except OSError:
        return previous
    stamp = (path, stat.st_mtime_ns, stat.st_size)
    if _price_cache[:3] == stamp:
        return previous
    data = load_json(path)
    if not isinstance(data, dict):
        return previous
    meta = data.get("meta")
    if not isinstance(meta, dict):
        return ()
    models = tuple(model for model in meta if has_positive_price(model, meta))
    _price_cache = (*stamp, models)
    return models


def routing_policy() -> dict:
    try:
        with open(os.path.join(CONFIG_DIR, "zenith-config.json"), encoding="utf-8-sig") as f:
            cfg = json.load(f)
        fields = ("providers", "localModels", "paidModels", "paidActions")
        opt_fields = ("nonFreeModels", "strongModels", "weakModels", "excludedModels", "goModels", "goEconomy")
        opt_ok = all(
            cfg.get(k) is None or (isinstance(cfg.get(k), list) and all(isinstance(v, str) for v in cfg[k]))
            for k in opt_fields
        )
        if isinstance(cfg, dict) and type(cfg.get("version")) is int and cfg["version"] == 1 and all(
            isinstance(cfg.get(k), list) and all(isinstance(v, str) for v in cfg[k]) for k in fields
        ) and opt_ok and cfg.get("routingProfile") in (
            "free-only", "subscription-saver", "balanced", "maximum-quality", "paid-first", "custom"
        ):
            if cfg.get("excludedModels") is None:
                cfg["excludedModels"] = list(DEFAULT_EXCLUDED_MODELS)
            for k in opt_fields:
                if cfg.get(k) is None:
                    cfg[k] = []
            cfg["nonFreeModels"] = list(dict.fromkeys([*cfg["nonFreeModels"], *_metered_models()]))
            return cfg
    except (OSError, ValueError):
        pass
    return {}


def _listed(model: str, entries) -> bool:
    """Exact-id or trailing `/*` prefix listing, honouring #variants: an entry naming
    the base id covers every variant, an entry naming one variant covers only that one."""
    if not isinstance(model, str):
        return False
    entries = entries or []
    trimmed = model.strip()
    base = trimmed.partition("#")[0]
    for entry in entries:
        if not isinstance(entry, str) or not entry:
            continue
        if entry in (trimmed, base):
            return True
        if entry.endswith("/*"):
            prefix = entry[:-1]
            if len(prefix) > 1 and base.startswith(prefix):
                return True
    return False


def explicit_nonfree(model: str, policy: dict | None = None) -> bool:
    pol = policy if policy is not None else routing_policy()
    return isinstance(model, str) and _listed(model, pol.get("nonFreeModels", []))


def route_allowed(model: str, action: str, policy: dict) -> bool:
    if not isinstance(model, str):
        return False
    base = model.partition("#")[0]
    if type(policy.get("version")) is not int or policy["version"] != 1 or "/" not in base:
        return False
    if RETIRED_PROVIDER_RE.search(base) or _listed(model, policy.get("excludedModels", [])):
        return False
    provider = base.partition("/")[0]
    if is_free(model, policy):
        providers = policy.get("providers", [])
        return provider in providers or (action in ("fallback", "subagent") and (
            _listed(model, policy.get("localModels", [])) or (policy.get("routingProfile") == "subscription-saver"
            and "opencode" in providers and provider == "openrouter")))
    # Background maintenance benchmarks/probes never spend paid quota under any profile.
    if action == "background":
        return False
    if action in ("default", "chore") and policy.get("routingProfile") != "paid-first":
        return False
    if provider not in policy.get("providers", []):
        return False
    actions = {
        "balanced": ("subagent",),
        "maximum-quality": ("subagent", "fallback"),
        "paid-first": ("default", "subagent", "chore", "fallback"),
        "custom": ("subagent", "fallback"),
    }
    if action not in actions.get(policy["routingProfile"], ()) or action not in policy.get("paidActions", []):
        return False
    if policy["routingProfile"] == "paid-first":
        explicit_paid = [
            *(policy.get("paidModels") or []),
            *(policy.get("goModels") or []),
            *(policy.get("goEconomy") or []),
        ]
        if explicit_paid:
            return _listed(model, explicit_paid)
        return is_paid_model(model, policy) and not explicit_nonfree(model, policy)
    return _listed(model, policy.get("paidModels", []))


def has_positive_price(model: str, meta: dict) -> bool:
    for key in (model, model.partition("#")[0]):
        entry = meta.get(key)
        if isinstance(entry, dict) and any(
            cost is not None and type(cost) in (int, float) and cost > 0
            for cost in (entry.get("cost_input"), entry.get("cost_output"))
        ):
            return True
    return False


def is_free(model: str, policy: dict | None = None) -> bool:
    if not isinstance(model, str):
        return False
    pol = policy if policy is not None else routing_policy()
    base = model.partition("#")[0]
    if ("/" not in base or base.startswith("opencode-go/")
            or RETIRED_PROVIDER_RE.search(base)
            or _listed(model, pol.get("excludedModels", []))
            or _listed(model, pol.get("nonFreeModels", []))
            or _listed(model, pol.get("paidModels", []))
            or _listed(model, pol.get("goModels", []))):
        return False
    if _listed(model, pol.get("localModels", [])):
        return True
    provider = base.partition("/")[0]
    return (provider in ("omniroute", "nvidia", "explabs")
            or base == "opencode/big-pickle"
            or bool(re.fullmatch(r"opencode/[^/]+-free|openrouter/.+:free", base)))


def free_models(models: list[str] | None = None) -> list[str]:
    models = models if models is not None else list_models()
    return [m for m in models if is_free(m)]


def is_opencode_free(model: str, policy: dict | None = None) -> bool:
    return isinstance(model, str) and model.partition("#")[0].startswith("opencode/") and is_free(model, policy)


# ------------------------------------------------ dynamic provider capabilities

KNOWN_PAID_PROVIDERS = frozenset({
    "google-ai-plan",
    "anthropic",
    "openai",
    "google",
    "opencode-go",
    "claude-agent",
    "github-copilot",
    "vertex",
    "google-vertex",
    "bedrock",
    "amazon-bedrock",
    "azure",
    "xai",
})
PAID_PROVIDER_SUFFIX_RE = re.compile(r"-(?:plan|pro|sub|subscription|copilot|enterprise)$", re.IGNORECASE)
KNOWN_NON_REASONING_RE = re.compile(
    r"(?:^|/)(?:omni-image|omni-quick|auto/(?:best-)?fast|gpt-4o(?:-mini)?|gpt-4-turbo|gpt-3\.5|"
    r"llama-3(?:\.\d+)?-\d+b-instruct|qwen2\.5-coder|lfm-\d|toolcall(?:-fast)?)(?:$|[-:#])",
    re.IGNORECASE,
)
KNOWN_REASONING_RE = re.compile(
    r"(?:^|/)(?:claude-(?:opus|sonnet|fable)|.*thinking.*|.*reason(?:er|ing).*|"
    r"gpt-[56][\w.-]*|o[134](?:-[\w.-]+)?|gemini-(?:2\.5|[34]|helium|neon|carbon|hydrogen|argon)[\w.-]*|"
    r"deepseek-(?:r\d|v[34])[\w.-]*|nemotron-3[\w.-]*|kimi-k\d[\w.-]*|qwen[34][\w.-]*|"
    r"glm-(?:4\.7|5)[\w.-]*|mimo-v2[\w.-]*|muse-(?:ember|wonder)[\w.-]*|flint[\w.-]*|"
    r"step-5[\w.-]*|hy4[\w.-]*|grok-4[\w.-]*|intellect-[\w.-]*|(?:subq-)?savant[\w.-]*|"
    r"omni-(?:code|review|explore)|auto/best-(?:reasoning|coding))",
    re.IGNORECASE,
)
REASONING_VARIANT_RE = re.compile(r"#(?:high|xhigh|max|thinking|medium)$", re.IGNORECASE)

_CONNECTED_DB_CACHE: dict[str, Any] = {"path": "", "mtime": -1.0, "at": 0.0, "data": {}}


def _host_db_usable() -> bool:
    return CONFIG_DIR == _INITIAL_CONFIG_DIR or OPENCODE_DB != _INITIAL_OPENCODE_DB


def _host_data_usable() -> bool:
    return CONFIG_DIR == _INITIAL_CONFIG_DIR or DATA_DIR != _INITIAL_DATA_DIR


def connected_providers(cfg: dict | None = None) -> dict[str, dict[str, str]]:
    """Dynamically discover connected providers across opencode.json, auth.json, and opencode.db
    (active OAuth / API / external integrations such as google-ai-plan/*) without reading secrets."""
    out: dict[str, dict[str, str]] = {}
    cfg_d = cfg if isinstance(cfg, dict) else (load_json(CONFIG_PATH, {}) or {})
    providers_cfg = cfg_d.get("providers") if isinstance(cfg_d, dict) else None
    if isinstance(providers_cfg, dict):
        for prov, pdata in providers_cfg.items():
            if isinstance(prov, str) and prov:
                base_url = str(((pdata or {}).get("settings") or {}).get("baseURL") or "") if isinstance(pdata, dict) else ""
                kind = "gateway" if ("127.0.0.1" in base_url or "localhost" in base_url) else "config"
                out[prov] = {"auth": kind, "source": "opencode.json"}

    if _host_data_usable():
        auth_data = load_json(os.path.join(DATA_DIR, "auth.json"), {})
        if isinstance(auth_data, dict):
            for prov, info in auth_data.items():
                if isinstance(prov, str) and prov:
                    atype = str(info.get("type") or "api") if isinstance(info, dict) else "api"
                    out[prov] = {"auth": atype, "source": "auth.json"}

    if _host_db_usable() and os.path.exists(OPENCODE_DB):
        now_s = time.time()
        try:
            mtime = os.path.getmtime(OPENCODE_DB)
        except OSError:
            mtime = -1.0
        cached = _CONNECTED_DB_CACHE
        if (cached["path"] == OPENCODE_DB and cached["mtime"] == mtime
                and 0 <= now_s - float(cached["at"]) < 30.0):
            db_provs = cached["data"]
        else:
            db_provs = {}
            with contextlib.suppress(sqlite3.Error, OSError), contextlib.closing(
                sqlite3.connect(ro_sqlite_uri(OPENCODE_DB), uri=True, timeout=2)
            ) as con:
                rows = con.execute(
                    "select integration_id, coalesce(json_extract(value, '$.type'), method_id, 'oauth')"
                    " from credential where active = 1 and integration_id is not null"
                ).fetchall()
                for prov, atype in rows:
                    if isinstance(prov, str) and prov:
                        db_provs[prov] = {"auth": str(atype or "oauth"), "source": "opencode.db"}
            _CONNECTED_DB_CACHE.update(path=OPENCODE_DB, mtime=mtime, at=now_s, data=db_provs)
        out.update(db_provs)
    return out


def is_paid_model(
    model: str,
    policy: dict | None = None,
    cfg: dict | None = None,
    ladders: dict | None = None,
) -> bool:
    """True if `model` is a paid, OAuth-plan, or subscription route (e.g. google-ai-plan/*,
    anthropic/*, openai/*, google/*, opencode-go/*, any paidModels/nonFreeModels entry, or any
    dynamically connected non-free OAuth/API provider in opencode.db / opencode.json)."""
    if not isinstance(model, str):
        return False
    base = model.strip().partition("#")[0]
    if "/" not in base:
        return False
    provider, model_id = base.split("/", 1)
    if not provider or not model_id:
        return False

    pol = policy if policy is not None else routing_policy()
    if RETIRED_PROVIDER_RE.search(base) or _listed(model, pol.get("excludedModels", [])):
        return False
    if (_listed(model, pol.get("paidModels", []))
            or _listed(model, pol.get("goModels", []))
            or explicit_nonfree(model, pol)):
        return True
    if _listed(model, pol.get("localModels", [])):
        return False

    if provider in KNOWN_PAID_PROVIDERS or PAID_PROVIDER_SUFFIX_RE.search(provider):
        return True
    if provider == "openrouter":
        return not base.endswith(":free")

    cfg_d = cfg if isinstance(cfg, dict) else None
    if cfg_d is not None:
        mcfg = (((cfg_d.get("providers") or {}).get(provider) or {}).get("models") or {}).get(model_id)
        if isinstance(mcfg, dict):
            cost = mcfg.get("cost")
            if isinstance(cost, dict):
                cin, cout = cost.get("input"), cost.get("output")
                if all(isinstance(c, (int, float)) and not isinstance(c, bool) and c == 0 for c in (cin, cout)):
                    return False
                if any(isinstance(c, (int, float)) and not isinstance(c, bool) and c > 0 for c in (cin, cout)):
                    return True
            if "free" in str(mcfg.get("name") or "").lower():
                return False

    if isinstance(ladders, dict):
        meta = ladders.get("meta")
        if isinstance(meta, dict):
            entry = meta.get(model) or meta.get(base)
            if isinstance(entry, dict):
                cin, cout = entry.get("cost_input"), entry.get("cost_output")
                if all(isinstance(c, (int, float)) and not isinstance(c, bool) and c == 0 for c in (cin, cout)):
                    return False
                if any(isinstance(c, (int, float)) and not isinstance(c, bool) and c > 0 for c in (cin, cout)):
                    return True
        paid = ladders.get("paid")
        if isinstance(paid, dict):
            for chain in (paid.get("categories") or {}).values():
                if isinstance(chain, list) and base in chain:
                    return True
            if base in (paid.get("unknown") or []):
                return True
        cats = ladders.get("categories")
        if isinstance(cats, dict):
            for chain in cats.values():
                if isinstance(chain, list) and (model in chain or base in chain):
                    return False

    if base == "opencode/big-pickle" or is_free(model, pol):
        return False
    if provider == "opencode":
        return True

    if provider in ("nvidia", "explabs"):
        return False

    connected = connected_providers(cfg_d)
    if provider not in ("opencode", "omniroute", "nvidia", "explabs") and provider in connected:
        return connected[provider].get("auth") != "gateway"
    return False


def is_reasoning_model(
    model: str,
    cfg: dict | None = None,
    ladders: dict | None = None,
) -> bool:
    """Detect reasoning/thinking capability dynamically from opencode.json, ladders.json meta,
    explicit thinking variant tags, or reasoning model family patterns."""
    if not isinstance(model, str) or not model.strip():
        return False
    clean = model.strip()
    if REASONING_VARIANT_RE.search(clean):
        return True
    base = clean.partition("#")[0]
    provider, _, model_id = base.partition("/")
    if not model_id:
        model_id = base
        provider = ""

    if isinstance(cfg, dict) and provider:
        mcfg = (((cfg.get("providers") or {}).get(provider) or {}).get("models") or {}).get(model_id)
        if isinstance(mcfg, dict):
            cap_r = (mcfg.get("capabilities") or {}).get("reasoning") if isinstance(mcfg.get("capabilities"), dict) else None
            if isinstance(cap_r, bool):
                return cap_r
            if isinstance(mcfg.get("reasoning"), bool):
                return bool(mcfg["reasoning"])

    if isinstance(ladders, dict) and isinstance(ladders.get("meta"), dict):
        meta = ladders["meta"]
        entry = meta.get(clean) or meta.get(base) or meta.get(model_id)
        if isinstance(entry, dict) and isinstance(entry.get("reasoning"), bool):
            return bool(entry["reasoning"])

    if KNOWN_NON_REASONING_RE.search(base):
        return False
    return bool(KNOWN_REASONING_RE.search(base))


# ------------------------------------------------------------- agent sync

FRONTMATTER_MODEL_RE = re.compile(r"(?m)^model:\s*.*$")
NON_CHAT_RE = re.compile(r"(?i)(?:^|/)(?:omni-image|.*(?:content-safety|guard|embed|moderation|rerank|whisper|tts|image-gen|imagen|flux|veo|seedance).*)")
_DEAD_OR_402_ERR_RE = re.compile(
    r"(?i)\b(?:402|card[_ ]required|payment[_ ]required|free_tier_requires_payment|"
    r"model(?:\s+is)?\s+(?:not\s+found|unavailable)|does\s+not\s+exist|probe\s+failed)\b"
)
_HEAVY_VL_QUICK_RE = re.compile(r"(?i)(?:120b|70b|397b|405b|550b|super-vl|-vl\b)")
_FAST_PAID_CHORE_RE = re.compile(r"(?i)\b(?:flash|mini|nano|haiku|lite|fast|instant)\b")


def paid_candidates_for_category(
    category: str,
    ladders: dict,
    policy: dict,
    *,
    action: str = "subagent",
) -> list[str]:
    """Ordered paid candidates for `category` when `routingProfile == 'paid-first'`."""
    if policy.get("routingProfile") != "paid-first":
        return []
    paid_cats = ((ladders.get("paid") or {}).get("categories") or {}) if isinstance(ladders, dict) else {}
    raw: list[str] = []
    if category == "quick":
        raw.extend(policy.get("goEconomy") or [])
        raw.extend(m for m in (policy.get("paidModels") or []) if isinstance(m, str) and _FAST_PAID_CHORE_RE.search(m))
    raw.extend(policy.get("paidModels") or [])
    raw.extend(policy.get("goModels") or [])
    raw.extend(paid_cats.get(category) or [])
    if category != "build":
        raw.extend(paid_cats.get("build") or [])

    out: list[str] = []
    seen: set[str] = set()
    excluded = policy.get("excludedModels", [])
    for item in raw:
        if not isinstance(item, str):
            continue
        clean = item.strip()
        base = clean.partition("#")[0]
        if not clean or clean in seen or "/" not in base:
            continue
        if NON_CHAT_RE.search(base) or RETIRED_MODEL_RE.search(base) or _listed(clean, excluded):
            continue
        if is_paid_model(clean, policy, ladders=ladders) and route_allowed(clean, action, policy):
            seen.add(clean)
            out.append(clean)
    return out


def _pick_usable_paid(
    candidates: list[str],
    ledger: dict,
    now: float,
    go_exhausted: bool,
    *,
    avoid: set[str] | None = None,
) -> str | None:
    skip = avoid or set()
    for m in candidates:
        if m in skip:
            continue
        if go_exhausted and m.startswith("opencode-go/"):
            continue
        if not ledger_available(ledger, m, now):
            continue
        return m
    return None


def _auto_slow_free_models(now: float) -> set[str]:
    """Detect free models exceeding live slow-step thresholds over the last 30 min."""
    if not _host_db_usable() or step_latency is not _ORIG_STEP_LATENCY:
        return set()
    recent = _ORIG_STEP_LATENCY(now - 1800, min_steps=5, until_s=now + 60)
    if not recent:
        return set()
    slow: set[str] = set()
    for m, sec in recent.items():
        if not isinstance(m, str) or "/" not in m:
            continue
        thresh = 90.0 if is_reasoning_model(m) else 25.0
        if sec >= thresh:
            slow.add(m)
            slow.add(m.partition("#")[0])
    return slow


def is_manual_primary_model(
    cur: Any,
    build_chain: list[str],
    policy: dict | None = None,
    ladders: dict | None = None,
) -> bool:
    pol = policy if policy is not None else routing_policy()
    if not isinstance(cur, str) or not cur:
        return False
    if pol.get("routingProfile") == "paid-first":
        lad = ladders if isinstance(ladders, dict) else {}
        paid_chain = paid_candidates_for_category("build", lad, pol, action="default")
        if cur in paid_chain or cur.partition("#")[0] in {m.partition("#")[0] for m in paid_chain}:
            return False
    return bool(
        cur not in build_chain
        and not explicit_nonfree(cur, pol)
        and not NON_CHAT_RE.search(cur)
    )


def _is_ledger_dead_or_402(ledger: dict, model: str) -> bool:
    info = ledger.get(model) or ledger.get(model.partition("#")[0])
    if not isinstance(info, dict):
        return False
    return bool(_DEAD_OR_402_ERR_RE.search(str(info.get("last_error") or "")))


def _configured_env_keys() -> dict[str, str]:
    out: dict[str, str] = {}
    env_file = os.path.join(CONFIG_DIR, "free-models.env")
    if os.path.isfile(env_file):
        with contextlib.suppress(OSError), open(env_file, encoding="utf-8", errors="replace") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith(("export ", "export\t")):
                    line = line[7:].strip()
                if "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip()
                if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
                    v = v[1:-1].strip()
                elif " #" in v or "\t#" in v:
                    v = re.split(r"[ \t]+#", v, maxsplit=1)[0].strip()
                if k and v and not v.upper().startswith("YOUR_"):
                    out[k] = v
    for k, v in os.environ.items():
        val = (v or "").strip()
        if val and not val.upper().startswith("YOUR_"):
            out[k] = val
    return out


def _provider_missing_env_key(prov: str, cfg: dict | None = None, env_keys: dict[str, str] | None = None) -> bool:
    if not prov or prov == "opencode":
        return False
    cfg_d = cfg if isinstance(cfg, dict) else (load_json(CONFIG_PATH, {}) if os.path.isfile(CONFIG_PATH) else {})
    if not isinstance(cfg_d, dict):
        return False
    provs = cfg_d.get("providers") or cfg_d.get("provider") or {}
    pdata = provs.get(prov) if isinstance(provs, dict) else None
    if not isinstance(pdata, dict):
        return False
    required: list[str] = []
    raw_env = pdata.get("env")
    if isinstance(raw_env, list):
        required.extend(str(e).strip() for e in raw_env if isinstance(e, str) and str(e).strip())
    for sec_name in ("options", "settings"):
        sec = pdata.get(sec_name)
        if isinstance(sec, dict):
            ak = sec.get("apiKey")
            if isinstance(ak, str) and ak.strip():
                s = ak.strip()
                m = re.fullmatch(r"\{env:([A-Za-z_][A-Za-z0-9_]*)\}", s)
                if m:
                    required.append(m.group(1))
                elif not s.startswith(("{env:", "${")) and not s.upper().startswith("YOUR_"):
                    return False
    if not required:
        return False
    keys = env_keys if env_keys is not None else _configured_env_keys()
    return not any(keys.get(k) for k in required)


def _pick_usable_free(
    eligible: list[str],
    ledger: dict,
    now: float,
    capped: bool,
    policy: dict,
    *,
    slow_models: set[str] | None = None,
    prefer_fast: bool = False,
) -> str | None:
    if not eligible:
        return None
    active_Eligible = [
        m for m in eligible
        if not RETIRED_MODEL_RE.search(m.partition("#")[0])
    ] or eligible
    slow = slow_models if slow_models is not None else _auto_slow_free_models(now)
    cfg_d = load_json(CONFIG_PATH, {}) if os.path.isfile(CONFIG_PATH) else {}
    env_keys = _configured_env_keys()
    missing_prov_cache: dict[str, bool] = {}

    def _missing_key(m: str) -> bool:
        prov = m.partition("#")[0].partition("/")[0]
        if prov not in missing_prov_cache:
            missing_prov_cache[prov] = _provider_missing_env_key(prov, cfg_d, env_keys)
        return missing_prov_cache[prov]

    def _is_clean(m: str, *, allow_slow: bool = False, allow_dead_ledger: bool = False, allow_heavy: bool = True) -> bool:
        if _missing_key(m):
            return False
        if capped and is_opencode_free(m, policy):
            return False
        if not ledger_available(ledger, m, now):
            return False
        if not allow_dead_ledger and _is_ledger_dead_or_402(ledger, m):
            return False
        if not allow_slow and (m in slow or m.partition("#")[0] in slow):
            return False
        return allow_heavy or not bool(_HEAVY_VL_QUICK_RE.search(m))

    if prefer_fast:
        fast_clean = next((m for m in active_Eligible if _is_clean(m, allow_heavy=False)), None)
        if fast_clean:
            return fast_clean
    clean = next((m for m in active_Eligible if _is_clean(m)), None)
    if clean:
        return clean
    if prefer_fast:
        fast_slow_ok = next((m for m in active_Eligible if _is_clean(m, allow_slow=True, allow_heavy=False)), None)
        if fast_slow_ok:
            return fast_slow_ok
    slow_ok = next((m for m in active_Eligible if _is_clean(m, allow_slow=True)), None)
    if slow_ok:
        return slow_ok
    any_avail = next((m for m in active_Eligible if _is_clean(m, allow_slow=True, allow_dead_ledger=True)), None)
    if any_avail:
        return any_avail
    uncapped = next(
        (m for m in active_Eligible if not _missing_key(m) and not (capped and is_opencode_free(m, policy))),
        None,
    )
    return uncapped or next((m for m in active_Eligible if not _missing_key(m)), None) or active_Eligible[0]


def desired_category_lead(
    category: str,
    ladders: dict,
    policy: dict,
    ledger: dict,
    now: float,
    *,
    capped: bool | None = None,
    go_exhausted: bool | None = None,
    action: str = "default",
    slow_models: set[str] | None = None,
) -> str | None:
    """Resolve the effective healthy lead for `category`, leading with paid models under `paid-first`
    and failing over to healthy free models when all paid routes are cooling/exhausted."""
    cap = opencode_free_capped(now, ledger) if capped is None else capped
    go_out = go_meter_exhausted(now) if go_exhausted is None else go_exhausted
    if policy.get("routingProfile") == "paid-first":
        paid_cands = paid_candidates_for_category(category, ladders, policy, action=action)
        paid_lead = _pick_usable_paid(paid_cands, ledger, now, go_out)
        if paid_lead:
            return paid_lead
    free_action = "background" if action == "chore" else action
    chain = (ladders.get("categories") or {}).get(category) or []
    free_eligible = [
        m for m in chain
        if is_free(m, policy) and (route_allowed(m, free_action, policy) or route_allowed(m, "fallback", policy))
    ]
    return _pick_usable_free(
        free_eligible,
        ledger,
        now,
        cap,
        policy,
        slow_models=slow_models,
        prefer_fast=(category == "quick"),
    )


def sync_agents(ladders: dict | None = None, *, slow_models: set[str] | None = None) -> int:
    ladders = ladders or load_ladders()
    policy = routing_policy()
    cfg = load_json(CONFIG_PATH, {}) or {}
    ledger = load_ledger()
    now = time.time()
    capped = opencode_free_capped(now, ledger)
    go_out = go_meter_exhausted(now)
    slow = slow_models if slow_models is not None else _auto_slow_free_models(now)
    env_keys = _configured_env_keys()
    paid_first = policy.get("routingProfile") == "paid-first"

    build_chain = ladders["categories"].get("build") or []
    build_paid = paid_candidates_for_category("build", ladders, policy, action="subagent") if paid_first else []
    build_lead = _pick_usable_paid(build_paid, ledger, now, go_out) if paid_first else None
    if not build_lead:
        build_eligible = [m for m in build_chain if is_free(m, policy) and route_allowed(m, "subagent", policy)]
        build_lead = _pick_usable_free(build_eligible, ledger, now, capped, policy, slow_models=slow)
    cfg_model = cfg.get("model") if isinstance(cfg.get("model"), str) else None
    avoid_review = {m for m in (build_lead, cfg_model) if m}
    changed = 0
    for filename, cat in AGENT_ROLES.items():
        if filename in PRIMARY_AGENTS:
            continue
        path = os.path.join(AGENTS_DIR, filename)
        if not os.path.isfile(path):
            continue
        chain = ladders["categories"].get(cat) or []
        paid_cands = paid_candidates_for_category(cat, ladders, policy, action="subagent") if paid_first else []
        if not chain and not paid_cands:
            continue

        lead: str | None = None
        if paid_first and paid_cands:
            if cat == "review":
                lead = _pick_usable_paid(paid_cands, ledger, now, go_out, avoid=avoid_review)
                if not lead and build_lead:
                    lead = _pick_usable_paid(paid_cands, ledger, now, go_out, avoid={build_lead})
            if not lead:
                lead = _pick_usable_paid(paid_cands, ledger, now, go_out)

        if not lead:
            eligible = [m for m in chain if is_free(m, policy) and route_allowed(m, "subagent", policy)]
            lead = _pick_usable_free(
                eligible,
                ledger,
                now,
                capped,
                policy,
                slow_models=slow,
                prefer_fast=(cat == "quick"),
            )
            if cat == "review" and lead and lead in avoid_review:
                diverse = next(
                    (m for m in eligible
                     if m not in avoid_review
                     and not RETIRED_MODEL_RE.search(m.partition("#")[0])
                     and not _provider_missing_env_key(m.partition("#")[0].partition("/")[0], cfg, env_keys)
                     and not (capped and is_opencode_free(m, policy))
                     and not _listed(m, policy.get("excludedModels", []))
                     and not _listed(m, policy.get("weakModels", []))
                     and not _is_ledger_dead_or_402(ledger, m)
                     and m not in slow
                     and ledger_available(ledger, m, now)),
                    None,
                )
                if not diverse and build_lead:
                    diverse = next(
                        (m for m in eligible
                         if m != build_lead
                         and not RETIRED_MODEL_RE.search(m.partition("#")[0])
                         and not _provider_missing_env_key(m.partition("#")[0].partition("/")[0], cfg, env_keys)
                         and not (capped and is_opencode_free(m, policy))
                         and not _listed(m, policy.get("excludedModels", []))
                         and not _listed(m, policy.get("weakModels", []))
                         and not _is_ledger_dead_or_402(ledger, m)
                         and m not in slow
                         and ledger_available(ledger, m, now)),
                        None,
                    )
                if diverse:
                    lead = diverse
        if not lead:
            continue
        with open(path, "r", encoding="utf-8") as f:
            content = f.read()
        new = FRONTMATTER_MODEL_RE.sub(f"model: {lead}", content, count=1)
        if new != content:
            tmp = f"{path}.tmp.{os.getpid()}.{threading.get_ident()}.{secrets.token_hex(4)}"
            try:
                with open(tmp, "w", encoding="utf-8") as f:
                    f.write(new)
                os.replace(tmp, path)
                changed += 1
            except BaseException:
                with contextlib.suppress(OSError):
                    if os.path.exists(tmp):
                        os.remove(tmp)
                raise
    return changed


def sync_config_models(ladders: dict | None = None, *, slow_models: set[str] | None = None) -> None:
    ladders = ladders or load_ladders()
    policy = routing_policy()
    ledger = load_ledger()
    now = time.time()
    capped = opencode_free_capped(now, ledger)
    go_out = go_meter_exhausted(now)
    slow = slow_models if slow_models is not None else _auto_slow_free_models(now)
    paid_first = policy.get("routingProfile") == "paid-first"

    def mutate(cfg: dict) -> None:
        build_chain = ladders["categories"].get("build", [])
        cur = cfg.get("model")
        if not is_manual_primary_model(cur, build_chain, policy, ladders=ladders):
            choice: str | None = None
            if paid_first:
                choice = _pick_usable_paid(
                    paid_candidates_for_category("build", ladders, policy, action="default"),
                    ledger,
                    now,
                    go_out,
                )
            if not choice:
                build_eligible = [m for m in build_chain if is_free(m, policy) and route_allowed(m, "default", policy)]
                choice = _pick_usable_free(build_eligible, ledger, now, capped, policy, slow_models=slow)
            if choice:
                cfg["model"] = choice

        quick_choice: str | None = None
        if paid_first:
            quick_choice = _pick_usable_paid(
                paid_candidates_for_category("quick", ladders, policy, action="chore"),
                ledger,
                now,
                go_out,
            )
        if not quick_choice:
            quick_chain = ladders["categories"].get("quick", [])
            quick_eligible = [m for m in quick_chain if is_free(m, policy) and route_allowed(m, "background", policy)]
            quick_choice = _pick_usable_free(
                quick_eligible,
                ledger,
                now,
                capped,
                policy,
                slow_models=slow,
                prefer_fast=True,
            )
        if quick_choice:
            if "small_model" in cfg:
                cfg["small_model"] = quick_choice
            agents = cfg.get("agents")
            title_agent = agents.get("title") if isinstance(agents, dict) else None
            if isinstance(title_agent, dict) and "model" in title_agent:
                title_agent["model"] = quick_choice

        agents = cfg.get("agents")
        comp_agent = agents.get("compaction") if isinstance(agents, dict) else None
        if isinstance(comp_agent, dict) and "model" in comp_agent:
            comp_choice: str | None = None
            if paid_first:
                comp_choice = _pick_usable_paid(
                    paid_candidates_for_category("explore", ladders, policy, action="chore"),
                    ledger,
                    now,
                    go_out,
                )
            if not comp_choice:
                explore_chain = ladders["categories"].get("explore", [])
                explore_eligible = [m for m in explore_chain if is_free(m, policy) and route_allowed(m, "background", policy)]
                comp_choice = _pick_usable_free(explore_eligible, ledger, now, capped, policy, slow_models=slow)
            if comp_choice:
                comp_agent["model"] = comp_choice

    update_config(mutate)


# ------------------------------------------------------------------ ledger

LEDGER_STALE_SECONDS = 86400


def load_ledger() -> dict:
    return load_json(LEDGER_PATH, {}) or {}


def _prune_ledger_dict(state: dict, now: float | None = None, max_age: float = LEDGER_STALE_SECONDS) -> int:
    now_s = time.time() if now is None else now
    stale = [
        k for k, v in list(state.items())
        if isinstance(v, dict)
        and isinstance(v.get("cooldown_until"), (int, float))
        and not isinstance(v.get("cooldown_until"), bool)
        and float(v["cooldown_until"]) > 0
        and (now_s - float(v["cooldown_until"])) > max_age
    ]
    for k in stale:
        state.pop(k, None)
    return len(stale)


def ledger_prune(now: float | None = None, max_age: float = LEDGER_STALE_SECONDS) -> int:
    """Purge cooldown entries that expired more than `max_age` seconds ago."""
    if not os.path.exists(LEDGER_PATH):
        return 0
    with _locked(LEDGER_PATH):
        state = load_json(LEDGER_PATH, {}) or {}
        removed = _prune_ledger_dict(state, now=now, max_age=max_age)
        if removed:
            atomic_write_json(LEDGER_PATH, state)
        return removed


def ledger_available(ledger_or_model: dict | str, model: str | None = None,
                     now: float | None = None) -> bool:
    if isinstance(ledger_or_model, str):
        ledger = load_ledger()
        target = ledger_or_model
    else:
        ledger = ledger_or_model
        target = model or ""
    if target not in ledger:
        return True
    info = ledger.get(target)
    if not isinstance(info, dict) or "cooldown_until" not in info:
        return False
    now_s = time.time() if now is None else now
    return now_s >= float(info.get("cooldown_until") or 0)


def ledger_record(
    model: str,
    ok: bool,
    error: str = "",
    retry_after: int | None = None,
    *,
    now: float | None = None,
) -> None:
    with _locked(LEDGER_PATH):
        now_s = time.time() if now is None else now
        state = load_json(LEDGER_PATH, {}) or {}
        _prune_ledger_dict(state, now=now_s)
        if ok:
            state.pop(model, None)
        else:
            raw_entry = state.get(model)
            m: dict[str, Any] = dict(raw_entry) if isinstance(raw_entry, dict) else {"failures": 0, "backoff": 60}
            prev_until = float(m.get("cooldown_until") or 0)
            prev_backoff = max(int(m.get("backoff", 60) or 60), 60)
            if prev_until > 0 and (now_s - prev_until) > max(prev_backoff * 2, 1800):
                m = {"failures": 0, "backoff": 60}
            m["failures"] = int(m.get("failures", 0)) + 1
            backoff = 60 if m["failures"] == 1 else min(int(m.get("backoff", 60)) * 2, 900)
            if retry_after:
                backoff = max(backoff, retry_after)
            computed_until = now_s + backoff
            if prev_until > now_s:
                m["backoff"] = max(prev_backoff, backoff)
                m["cooldown_until"] = max(prev_until, computed_until)
            else:
                m["backoff"] = backoff
                m["cooldown_until"] = computed_until
            m["status"] = "cooling_down"
            m["last_error"] = str(error)[:160]
            m["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now_s))
            state[model] = m
        atomic_write_json(LEDGER_PATH, state)


# --------------------------------------------------------------------- logs

def log(name: str, msg: str, max_bytes: int = 2 * 1024 * 1024, keep_lines: int = 2000) -> None:
    path = os.path.join(CONFIG_DIR, f"{name}.log")
    line = f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] [{name}] {msg}\n"
    print(line, end="", flush=True)
    with contextlib.suppress(OSError):
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        if os.path.exists(path) and os.path.getsize(path) > max_bytes:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                tail = f.readlines()[-keep_lines:]
            tmp = f"{path}.tmp.{os.getpid()}.{threading.get_ident()}.{secrets.token_hex(4)}"
            try:
                with open(tmp, "w", encoding="utf-8") as f:
                    f.writelines(tail)
                os.replace(tmp, path)
            except OSError:
                with contextlib.suppress(OSError):
                    if os.path.exists(tmp):
                        os.remove(tmp)
        with open(path, "a", encoding="utf-8") as f:
            f.write(line)


# -------------------------------------------------------------- token usage

def session_usage(session_id: str) -> dict:
    """Read token/cost accounting for a finished session."""
    if not session_id or not os.path.exists(OPENCODE_DB):
        return {"input": 0, "output": 0, "reasoning": 0, "cost": 0.0, "messages": 0}
    with contextlib.suppress(sqlite3.Error, OSError, TypeError, ValueError), contextlib.closing(
        sqlite3.connect(ro_sqlite_uri(OPENCODE_DB), uri=True, timeout=2)
    ) as con:
        row = con.execute(
            "select coalesce(tokens_input,0), coalesce(tokens_output,0),"
            " coalesce(tokens_reasoning,0), coalesce(cost,0)"
            " from session_v2 where id = ? limit 1",
            (session_id,),
        ).fetchone()
        msgs = con.execute(
            "select count(*) from session_message where session_id = ? and type = 'assistant'",
            (session_id,),
        ).fetchone()
        if row:
            return {"input": row[0], "output": row[1], "reasoning": row[2],
                    "cost": row[3], "messages": int(msgs[0]) if msgs else 0}
    return {"input": 0, "output": 0, "reasoning": 0, "cost": 0.0, "messages": 0}


def step_latency(since_s: float, min_steps: int = 6, until_s: float | None = None) -> dict[str, float]:
    """Median seconds per model step ("provider/model" -> s) in real sessions since `since_s`
    (epoch seconds), from OpenCode's own store, read-only. A step is one assistant message: the
    model's answer to one request, short replies dominate, so the median is what a user waits per
    step. 2026-11-06 the ladder head (deepseek-v4.1-flash-free) took 31 s/step over 123 steps
    while near-equal models took 2-5 s; the lab's task latencies never showed it."""
    out: dict[str, float] = {}
    if not os.path.exists(OPENCODE_DB):
        return out
    try:
        with contextlib.closing(sqlite3.connect(ro_sqlite_uri(OPENCODE_DB), uri=True, timeout=2)) as con:
            rows = con.execute(
                "select json_extract(data,'$.model.providerID')||'/'||json_extract(data,'$.model.id'),"
                " json_extract(data,'$.time.completed') - json_extract(data,'$.time.created')"
                " from session_message where type = 'assistant' and time_created >= ? and time_created < ?"
                " and json_extract(data,'$.time.completed') is not null",
                (int(since_s * 1000), int((until_s or time.time() + 60) * 1000)),
            ).fetchall()
    except (sqlite3.Error, OSError):
        return out
    per: dict[str, list[float]] = {}
    for model, ms in rows:
        if model and ms is not None and ms >= 0:
            per.setdefault(model, []).append(ms / 1000)
    for model, v in per.items():
        if len(v) >= min_steps:
            v.sort()
            out[model] = round(v[len(v) // 2], 1)
    return out


_ORIG_STEP_LATENCY = step_latency


def baseline_step_latency(
    now_s: float | None = None,
    window_s: float = 7 * 86400,
    exclude_recent_s: float = 1800,
    min_steps: int = 10,
) -> dict[str, float]:
    """Historical per-model median step seconds excluding the current window, for dynamic slow thresholds."""
    if not _host_db_usable() or step_latency is not _ORIG_STEP_LATENCY:
        return {}
    end_s = (time.time() if now_s is None else now_s) - max(0.0, exclude_recent_s)
    start_s = end_s - max(3600.0, window_s)
    return _ORIG_STEP_LATENCY(start_s, min_steps=min_steps, until_s=end_s)


def recent_model_completions(since_s: float) -> dict[str, float]:
    """Latest successful assistant turn completion epoch seconds per model since `since_s`."""
    out: dict[str, float] = {}
    if not _host_db_usable() or step_latency is not _ORIG_STEP_LATENCY or not os.path.exists(OPENCODE_DB):
        return out
    try:
        with contextlib.closing(sqlite3.connect(ro_sqlite_uri(OPENCODE_DB), uri=True, timeout=2)) as con:
            rows = con.execute(
                "select json_extract(data,'$.model.providerID')||'/'||json_extract(data,'$.model.id'),"
                " max(json_extract(data,'$.time.completed'))"
                " from session_message where type = 'assistant' and time_created >= ?"
                " and json_extract(data,'$.time.completed') is not null"
                " and coalesce(json_extract(data,'$.finish'), '') != 'error'"
                " group by 1",
                (int(since_s * 1000),),
            ).fetchall()
        for model, completed_ms in rows:
            if isinstance(model, str) and "/" in model and isinstance(completed_ms, (int, float)) and completed_ms > 0:
                out[model] = float(completed_ms) / 1000.0
    except (sqlite3.Error, OSError):
        return {}
    return out


_LOC_FIRST_SEEN: dict[str, float] = {}
_LOC_EVICTED_DB_TS: dict[str, int] = {}


def _active_client_info() -> tuple[set[str], bool]:
    """Return (active_client_cwds, has_desktop_client) for live interactive OpenCode UI/CLI clients."""
    if not _host_db_usable() or not os.path.isdir("/proc"):
        return set(), False
    uid = os.getuid() if hasattr(os, "getuid") else None
    cwds: set[str] = set()
    has_desktop = False
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        pdir = f"/proc/{entry}"
        try:
            if uid is not None and os.stat(pdir).st_uid != uid:
                continue
            with open(f"{pdir}/cmdline", "rb") as fh:
                raw_cmd = fh.read().decode("utf-8", "replace")
            args = raw_cmd.replace("\x00", " ").strip()
            if not args or "opencode" not in args:
                continue
            if any(
                skip in args
                for skip in ("opencode-stack", "sentinel.py", " serve ", "--service", "service status", "service stop", "service start")
            ):
                continue
            exe = os.readlink(f"{pdir}/exe").removesuffix(" (deleted)")
            base_exe = os.path.basename(exe)
            is_desktop_proc = "opencode-desktop" in base_exe or ("electron" in base_exe and "opencode-desktop" in args)
            is_cli_proc = base_exe in ("opencode", "opencode-cli") or (
                base_exe in ("node", "bun") and ("@opencode/cli" in args or "/opencode" in args)
            )
            if is_desktop_proc:
                if "--type=" in args:
                    continue
                has_desktop = True
            elif not is_cli_proc:
                continue
            cwd = os.path.realpath(f"{pdir}/cwd")
            if cwd:
                cwds.add(cwd)
        except OSError:
            continue
    return cwds, has_desktop


def service_api_request(method: str, path: str, timeout: float = 5) -> Any:
    """Direct HTTP call to the local OpenCode service daemon WITHOUT sending an
    x-opencode-directory / directory parameter (which would otherwise instantiate
    a ~200 MB workspace location + MCP servers for $PWD on every poll)."""
    candidates = [
        os.path.join(CONFIG_DIR, "service.json"),
        os.path.join(STATE_DIR, "service.json"),
    ]
    if CONFIG_DIR == _INITIAL_CONFIG_DIR or os.path.abspath(OPENCODE_STATE_DIR).startswith(os.path.abspath(CONFIG_DIR)):
        candidates.append(os.path.join(OPENCODE_STATE_DIR, "service.json"))
    info: dict[str, Any] = {}
    for cand in candidates:
        loaded = load_json(cand)
        if isinstance(loaded, dict):
            info.update(loaded)
    if not info:
        return None
    pid = info.get("pid")
    if isinstance(pid, int) and pid > 0 and os.path.isdir("/proc") and not os.path.exists(f"/proc/{pid}"):
        return None
    raw_url = info.get("url")
    if isinstance(raw_url, str) and raw_url.strip():
        base_url = raw_url.strip().rstrip("/")
    elif info.get("port"):
        host = str(info.get("hostname") or info.get("host") or "127.0.0.1").strip()
        try:
            base_url = f"http://{host}:{int(info['port'])}"
        except (TypeError, ValueError):
            return None
    elif CONFIG_DIR == _INITIAL_CONFIG_DIR and OPENCODE_BIN:
        try:
            st = subprocess.run(
                [OPENCODE_BIN, "service", "status"],
                capture_output=True, text=True, timeout=2, check=False,
            )
            cand_url = (st.stdout or "").strip().splitlines()[0].strip() if st.returncode == 0 and (st.stdout or "").strip() else ""
            if cand_url.startswith(("http://127.0.0.1:", "http://localhost:", "http://[::1]:")):
                base_url = cand_url.rstrip("/")
            else:
                return None
        except (OSError, subprocess.SubprocessError):
            return None
    else:
        return None
    parsed = urllib.parse.urlparse(base_url)
    if parsed.scheme not in ("http", "https") or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        return None
    rel = path if path.startswith("/") else "/" + path
    headers: dict[str, str] = {"Accept": "application/json"}
    if isinstance(info.get("password"), str) and info["password"]:
        user = str(info.get("username") or "opencode")
        creds = base64.b64encode(f"{user}:{info['password']}".encode()).decode("ascii")
        headers["Authorization"] = f"Basic {creds}"
    elif isinstance(info.get("token"), str) and info["token"]:
        headers["Authorization"] = f"Bearer {info['token']}"
    req = urllib.request.Request(base_url + rel, headers=headers, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace").strip()
            return json.loads(raw) if raw else {}
    except (OSError, ValueError):
        return None


def evict_idle_locations(idle_s: float = 1800) -> list[str]:
    """Dispose OpenCode location instances (one per working directory, each with its own full set of
    MCP servers, ~200 MB) that have no running session and no session activity for `idle_s`. The
    service never disposes them: 2026-11-06 twenty benchmark folders held ~4 GB of MCP servers and
    the laptop ran out of memory. The next use of a folder starts its servers again."""
    def api(method: str, path: str) -> Any:
        direct = service_api_request(method, path, timeout=5)
        if direct is not None:
            return direct
        try:
            r = subprocess.run([*OPENCODE_CMD, "api", method, path], capture_output=True, text=True,
                               timeout=60, stdin=subprocess.DEVNULL, cwd=tempfile.gettempdir(),
                               check=False, **NO_WINDOW)
            return json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else None
        except (OSError, subprocess.SubprocessError, ValueError):
            return None
    locs = api("GET", "/api/debug/location")
    active = api("GET", "/api/session/active")
    if locs is None or active is None:
        return []
    locs = locs.get("data", locs) if isinstance(locs, dict) else locs
    active_ids = set((active.get("data", active) or {}).keys()) if isinstance(active, dict) else set()
    evicted: list[str] = []
    if not os.path.exists(OPENCODE_DB):
        return []
    try:
        con = sqlite3.connect(ro_sqlite_uri(OPENCODE_DB), uri=True, timeout=2)
    except (sqlite3.Error, OSError):
        return []
    try:
        now_ms = time.time() * 1000
        client_cwds, has_desktop = _active_client_info()
        present_dirs = {(loc or {}).get("directory") for loc in (locs or []) if isinstance(loc, dict)}
        for stale_dir in list(_LOC_FIRST_SEEN):
            if stale_dir not in present_dirs:
                _LOC_FIRST_SEEN.pop(stale_dir, None)
        if not has_desktop:
            _LOC_EVICTED_DB_TS.clear()

        for loc in locs or []:
            d = (loc or {}).get("directory")
            if not d:
                continue
            is_temp_dir = d.startswith(("/tmp/", "/var/tmp/"))
            if not is_temp_dir and os.path.realpath(d) in client_cwds:
                continue
            rows = con.execute("select id, max(time_updated, coalesce(time_idle, 0)) from session_v2 where directory = ?",
                               (d,)).fetchall()
            if any(r[0] in active_ids for r in rows):
                continue
            db_last = int(max([r[1] or 0 for r in rows] or [0]))
            # If an open opencode-desktop tab re-subscribed to `d` after a prior eviction with no new DB session rows,
            # do not churn-kill and respawn its MCP servers every 10 minutes.
            if has_desktop and not is_temp_dir and d in _LOC_EVICTED_DB_TS and _LOC_EVICTED_DB_TS[d] == db_last:
                continue
            seen_since = _LOC_FIRST_SEEN.setdefault(d, now_ms)
            last = max(float(db_last), seen_since)
            if now_ms - last < idle_s * 1000:
                continue
            api("DELETE", "/api/debug/location?location%5Bdirectory%5D=" + urllib.parse.quote(d, safe=""))
            evicted.append(d)
            _LOC_FIRST_SEEN.pop(d, None)
            _LOC_EVICTED_DB_TS[d] = db_last
    except sqlite3.Error:
        return evicted
    finally:
        con.close()
    return evicted


def run_model(model: str, prompt: str, cwd: str, timeout: int = 180,
              agent: str = "build", files: list[str] | None = None) -> dict:
    """Run one headless OpenCode turn. Returns text, session id, usage, timing."""
    if not route_allowed(model, "background", routing_policy()):
        return {"ok": False, "text": "", "session": "", "latency": 0,
                "usage": {"input": 0, "output": 0, "reasoning": 0, "cost": 0.0},
                "error": "blocked by free-only maintenance policy", "error_kind": "blocked"}
    env = dict(os.environ)
    env["OPENCODE_NO_FAILOVER"] = "1"  # benchmark the raw model, not the ladder
    env["OPENCODE_NO_SKILL_ROUTER"] = "1"  # and without skill hints that change its workload
    env.setdefault("OPENCODE_DISABLE_CLAUDE_CODE_SKILLS", "1")  # same skill set as interactive sessions
    # benches measure the model, not the injected memory/skills; keeps scores comparable
    env.setdefault("OPENCODE_CONTEXT_ENGINE", "0")
    # subprocess(cwd=...) does not update PWD; the CLI resolves the session
    # directory from PWD, so without this every tool call runs in the parent's
    # working directory instead of the isolated one.
    env["PWD"] = cwd
    env["OLDPWD"] = cwd
    # Own the ID before launch: a timed-out probe may never emit a JSON event.
    session = "ses_" + secrets.token_hex(16)
    cmd = [*OPENCODE_CMD, "run", "--standalone", "--auto", "--archived", "--session", session,
           "--format", "json", "-m", model, "--agent", agent]
    for f in files or []:
        cmd += ["-f", f]
    cmd.append(prompt)
    t0 = time.time()
    latency = 0.0
    try:
        # `opencode run` reads a non-TTY stdin to EOF before starting; an inherited
        # open pipe/socket (any non-systemd caller) hangs it until the timeout
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL,
                             cwd=cwd, env=env, encoding="utf-8", errors="replace", check=False, **NO_WINDOW)
        latency = time.time() - t0
    except subprocess.TimeoutExpired:
        res = None
    finally:
        usage = session_usage(session)
        try:
            subprocess.run([*OPENCODE_CMD, "session", "delete", "--standalone", session],
                           capture_output=True, timeout=20, check=True, stdin=subprocess.DEVNULL,
                           cwd=cwd, env=env, **NO_WINDOW)
        except (OSError, subprocess.SubprocessError) as exc:
            missing = f"Session not found: {session}".encode()
            if not (isinstance(exc, subprocess.CalledProcessError) and
                    missing in ((exc.stderr or b"").strip(), (exc.stdout or b"").strip())):
                log("maintenance", f"Could not delete archived test session {session}: {exc}")
    if res is None:
        return {"ok": False, "text": "", "session": session, "latency": timeout,
                "usage": usage,
                "error": "timeout", "error_kind": "timeout"}
    texts = []
    err_from_events = []
    for line in res.stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        if ev.get("type") == "text":
            texts.append((ev.get("part") or {}).get("text", ""))
        elif ev.get("type") == "error":
            err_obj = ev.get("error") or {}
            err_msg = err_obj.get("message") or str(err_obj)
            err_from_events.append(err_msg)
    full_text = "\n".join(texts).strip()
    # Agents narrate before tool calls ("I'll read X first"); the answer is the
    # final text part, so graders and probes look at that, not the whole stream.
    finals = [t.strip() for t in texts if t and t.strip()]
    text = finals[-1] if finals else ""
    err = (res.stderr or "").strip()
    if err_from_events:
        err = ((err + " ") if err else "") + " ".join(err_from_events)
    # errors come from stderr and error events; the answer text is only searched for the free-tier cap
    # message, which some builds print as text. A correct answer that mentions "rate limit", "quota" or
    # "not available" is not an error (2026-11-18 review: such answers were scored as failures).
    err_l = err.lower()
    capped_text = text.lower().startswith(("free usage limit", "error: free usage limit", "opencode go is active"))

    kind = ""
    # explabs words its daily cap "free_limit_reached" (429); a Free account cannot spill onto credits
    if ("free usage limit" in err_l or "free-limit" in err_l or "free_limit_reached" in err_l
            or "opencode go is active" in err_l or "freelimitgoactiveerror" in err_l
            or "provider.go-active" in err_l or capped_text):
        kind = "free_limit"
    elif "rate limit" in err_l or "quota" in err_l or "429" in err_l:
        kind = "rate_limit"
    elif "model not found" in err_l or "unauthorized" in err_l or "not available" in err_l or "model unavailable" in err_l:
        kind = "unavailable"
    elif not text:
        # the CLI hides the account-wide free-tier cap in the server log
        if free_limit_since(t0):
            kind = "free_limit"
        elif res.returncode == 0:
            kind = "empty"

    return {
        "ok": res.returncode == 0 and bool(text) and not kind,
        "text": text,
        "full_text": full_text,
        "session": session,
        "latency": round(latency, 2),
        "usage": usage,
        "error": (err[:400] if err else ("free usage limit reached" if kind == "free_limit" else "")),
        "error_kind": kind,
    }


# -------------------------------------------------------------- free quota

FREE_LIMIT_MARKER = "Free usage limit reached"
FREE_LIMIT_MARKERS = (
    FREE_LIMIT_MARKER,
    "OpenCode Go is active",
    "This workspace has OpenCode Go",
    "FreeLimitGoActiveError",
    "provider.go-active",
)
ACCOUNT_LIMIT_SUBSTRINGS = (
    "account limit",
    "free usage limit",
    "free-limit",
    "free_limit",
    "opencode go is active",
    "this workspace has opencode go",
    "freelimitgoactiveerror",
    "provider.go-active",
)


def is_account_limit_error(error: Any) -> bool:
    err_l = str(error or "").lower()
    return any(s in err_l for s in ACCOUNT_LIMIT_SUBSTRINGS)


def free_limit_since(since: float) -> bool:
    """True if the server logged the free-tier cap after `since` (epoch seconds).

    The CLI swallows this error: stdout has no text and stderr is empty, so the
    only reliable signal is the server log. Only the tail is read.
    """
    if CONFIG_DIR != _INITIAL_CONFIG_DIR and OPENCODE_LOG == _INITIAL_OPENCODE_LOG:
        return False
    try:
        size = os.path.getsize(OPENCODE_LOG)
        with open(OPENCODE_LOG, "rb") as f:
            f.seek(max(0, size - 262144))
            tail = f.read().decode("utf-8", "replace")
    except OSError:
        return False

    for line in reversed(tail.splitlines()):
        if not any(marker in line for marker in FREE_LIMIT_MARKERS):
            continue
        m = re.match(r"timestamp=(\S+)", line)
        if not m:
            return True
        try:
            ts = datetime.strptime(m.group(1)[:19], "%Y-%m-%dT%H:%M:%S") \
                .replace(tzinfo=UTC).timestamp()
        except ValueError:
            return True
        return ts >= since - 1
    return False


def _state_path(filename: str, config_dir: str | None = None) -> str:
    if config_dir is not None:
        return os.path.join(config_dir, "state", filename)
    if CONFIG_DIR != _INITIAL_CONFIG_DIR and STATE_DIR == _INITIAL_STATE_DIR:
        return os.path.join(CONFIG_DIR, "state", filename)
    return os.path.join(STATE_DIR, filename)


def _num_ge(value: Any, threshold: float) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, (int, float)):
        return float(value) >= threshold
    try:
        return float(value) >= threshold
    except (TypeError, ValueError):
        return False


def go_meter_exhausted(
    now: float | None = None,
    config_dir: str | None = None,
) -> bool:
    """True when `state/subscription.json` (fresh within 15 min) reports an exhausted OpenCode Go meter."""
    sub_path = _state_path("subscription.json", config_dir=config_dir)
    if not os.path.exists(sub_path):
        return False
    sub = load_json(sub_path, None)
    if not isinstance(sub, dict):
        return False
    now_s = time.time() if now is None else float(now)
    now_ms = now_s * 1000.0
    raw_checked = sub.get("checked")
    if not isinstance(raw_checked, (int, float)) or isinstance(raw_checked, bool):
        return False
    val = float(raw_checked)
    checked_ms = val if val > 1e11 else val * 1000.0
    if checked_ms > now_ms or (now_ms - checked_ms) > 15 * 60_000:
        return False
    meters = sub.get("meters")
    if not isinstance(meters, list):
        return False
    for m in meters:
        if not isinstance(m, dict):
            continue
        exhausted = m.get("limited") is True or _num_ge(m.get("percent"), 100.0)
        if not exhausted:
            continue
        raw_reset = m.get("resetsAt")
        if isinstance(raw_reset, (int, float)) and not isinstance(raw_reset, bool):
            reset_ms = float(raw_reset) if float(raw_reset) > 1e11 else float(raw_reset) * 1000.0
            if reset_ms <= now_ms:
                continue
        return True
    return False


def subscription_free_capped(
    now: float | None = None,
    config_dir: str | None = None,
) -> bool:
    """True if `state/subscription.json` indicates OpenCode Go is active or the
    OpenCode free tier is permanently/explicitly capped."""
    sub_path = _state_path("subscription.json", config_dir=config_dir)
    if not os.path.exists(sub_path):
        return False
    sub = load_json(sub_path, None)
    if not isinstance(sub, dict):
        return False
    free_obj = sub.get("free")
    if (
        sub.get("freeCapped") is True
        or sub.get("free_capped") is True
        or sub.get("freeLimited") is True
        or sub.get("capped") is True
        or sub.get("opencodeFreeCapped") is True
        or sub.get("freeTierCapped") is True
        or sub.get("goActive") is True
        or sub.get("plan") == "go"
        or sub.get("tier") == "go"
        or sub.get("status") == "go-active"
        or (isinstance(free_obj, dict) and (free_obj.get("limited") is True or _num_ge(free_obj.get("percent"), 100.0)))
    ):
        return True

    now_s = time.time() if now is None else float(now)
    now_ms = now_s * 1000.0
    raw_checked = sub.get("checked")
    checked_ms: float | None = None
    if isinstance(raw_checked, (int, float)) and not isinstance(raw_checked, bool):
        val = float(raw_checked)
        if val > 1e11:
            checked_ms = val
        elif now_s > 1e8:
            checked_ms = val * 1000.0
        else:
            checked_ms = val if val > now_s * 100.0 else val * 1000.0
    fresh = checked_ms is not None and 0 <= now_ms - checked_ms <= 24 * 3600_000

    models = sub.get("models")
    has_go_models = isinstance(models, list) and any(
        isinstance(m, str) and m.startswith("opencode-go/") for m in models
    )
    meters = sub.get("meters")
    has_go_meters = isinstance(meters, list) and len(meters) > 0
    return bool(fresh and (has_go_models or has_go_meters))


def opencode_free_capped(
    now: float | None = None,
    ledger: dict | None = None,
    lookback_s: float = 1800,
    cleared_at: float = 0.0,
    config_dir: str | None = None,
) -> bool:
    """True if OpenCode shared free allowance or OpenCode Go free-tier block is active."""
    now_s = time.time() if now is None else now
    if subscription_free_capped(now=now_s, config_dir=config_dir):
        return True
    if (
        (config_dir is None or os.path.abspath(config_dir) == os.path.abspath(_INITIAL_CONFIG_DIR))
        and free_limit_since(max(now_s - lookback_s, cleared_at))
    ):
        return True
    if ledger is not None:
        led = ledger
    elif config_dir is not None:
        led = load_json(os.path.join(config_dir, ".cooldown_state.json"), {}) or {}
    else:
        led = load_ledger()
    if config_dir is not None:
        zpath = os.path.join(config_dir, "zenith-config.json")
        raw_pol = load_json(zpath, {}) or {}
        policy = raw_pol if isinstance(raw_pol, dict) and raw_pol.get("version") == 1 else {}
    else:
        policy = routing_policy()
    for model, info in (led or {}).items():
        if not is_opencode_free(model, policy) or not isinstance(info, dict):
            continue
        if not is_account_limit_error(info.get("last_error")):
            continue
        until = float(info.get("cooldown_until") or 0)
        if cleared_at <= 0 or until > cleared_at:
            return True
    return False


# ------------------------------------------------------------- model metadata

MODELS_DEV_URL = "https://models.dev/api.json"
_MODEL_LOOSE_SUFFIX_RE = re.compile(
    r"(?:-\d+b(?:-a\d+b)?|-(?:preview|latest|instruct|it|fast|chat|thinking|low|medium|high|xhigh|max))+$",
    re.IGNORECASE,
)
_VISION_MODEL_RE = re.compile(
    r"(?:(?:^|[-_/])vl(?:\b|[-_])|nemotron-3\.5-super-vl)",
    re.IGNORECASE,
)
_NEMOTRON_LIGHTNING_RE = re.compile(r"nemotron-3\.5-lightning", re.IGNORECASE)
NEMOTRON_LIGHTNING_CONTEXT = 262144


def _normalized_model_keys(model_id: str) -> list[str]:
    """Return ordered normalized base keys (most specific to loosest) for cross-provider matching."""
    base = str(model_id or "").strip().partition("#")[0].lower()
    if not base:
        return []
    tail = base.rsplit("/", 1)[-1].split(":", 1)[0].strip()
    if not tail:
        return []
    stem = re.sub(r"-free$", "", tail)
    loose = _MODEL_LOOSE_SUFFIX_RE.sub("", stem)
    keys: list[str] = []
    for k in (tail, stem, loose):
        if k and k not in keys:
            keys.append(k)
    return keys


def _vision_calibrated_sets(vision_state: dict | None = None) -> tuple[set[str], set[str]]:
    """Extract verified vision-capable model IDs and normalized keys from state/vision-models.json."""
    if vision_state is None:
        vpath = _state_path("vision-models.json")
        vision_state = load_json(vpath, {}) if os.path.exists(vpath) else {}
    if not isinstance(vision_state, dict):
        return set(), set()

    exact: set[str] = set()
    keys: set[str] = set()

    def _record(mid: str) -> None:
        clean = mid.strip().partition("#")[0].lower()
        if not clean or clean in ("auto", "auto/vision", "auto/best-vision"):
            return
        exact.add(clean)
        if not clean.startswith("omniroute/"):
            exact.add(f"omniroute/{clean}")
        for k in _normalized_model_keys(clean)[:2]:
            keys.add(k)

    models_map = vision_state.get("models")
    if isinstance(models_map, dict):
        for mid, info in models_map.items():
            if not isinstance(mid, str) or not isinstance(info, dict):
                continue
            if info.get("supportsVision") is True or info.get("attachment") is True:
                _record(mid)
                continue
            runs = info.get("runs")
            if isinstance(runs, list) and any(
                isinstance(r, dict)
                and isinstance(r.get("score"), (int, float))
                and not isinstance(r.get("score"), bool)
                and float(r["score"]) > 0
                for r in runs
            ):
                _record(mid)

    ranking = vision_state.get("ranking")
    if isinstance(ranking, list):
        for item in ranking:
            if not isinstance(item, dict):
                continue
            mid = item.get("model")
            score = item.get("score", 0)
            if (
                isinstance(mid, str)
                and isinstance(score, (int, float))
                and not isinstance(score, bool)
                and float(score) > 0
            ):
                _record(mid)
    return exact, keys


def _declared_model_specs(cfg: dict | None = None) -> dict[str, dict[str, Any]]:
    """Extract declared model metadata from opencode.json providers.*.models."""
    if cfg is None:
        cfg = load_json(CONFIG_PATH, {}) if os.path.exists(CONFIG_PATH) else {}
    if not isinstance(cfg, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    provs = cfg.get("providers") or cfg.get("provider") or {}
    if not isinstance(provs, dict):
        return out
    for prov, pdata in provs.items():
        if not isinstance(prov, str) or not prov or not isinstance(pdata, dict):
            continue
        models_map = pdata.get("models")
        if not isinstance(models_map, dict):
            continue
        for mid, mcfg in models_map.items():
            if not isinstance(mid, str) or not mid or not isinstance(mcfg, dict):
                continue
            full_id = f"{prov}/{mid}"
            raw_limits = mcfg.get("limit")
            limits: dict[str, Any] = raw_limits if isinstance(raw_limits, dict) else {}
            raw_cost = mcfg.get("cost")
            cost: dict[str, Any] = raw_cost if isinstance(raw_cost, dict) else {}
            raw_caps = mcfg.get("capabilities")
            caps: dict[str, Any] = raw_caps if isinstance(raw_caps, dict) else {}
            raw_modalities = mcfg.get("modalities")
            modalities: dict[str, Any] = raw_modalities if isinstance(raw_modalities, dict) else {}
            raw_mod_in = modalities.get("input")
            mod_in: list[Any] = raw_mod_in if isinstance(raw_mod_in, list) else []

            att: bool | None = None
            if isinstance(mcfg.get("attachment"), bool):
                att = mcfg["attachment"]
            elif isinstance(caps.get("vision"), bool):
                att = caps["vision"]
            elif "image" in mod_in:
                att = True

            reas: bool | None = None
            if isinstance(caps.get("reasoning"), bool):
                reas = caps["reasoning"]
            elif isinstance(mcfg.get("reasoning"), bool):
                reas = mcfg["reasoning"]

            out[full_id] = {
                "context": int(limits.get("context") or limits.get("input") or 0),
                "output": int(limits.get("output") or 0),
                "cost_input": cost.get("input") if "input" in cost else None,
                "cost_output": cost.get("output") if "output" in cost else None,
                "reasoning": reas,
                "tool_call": mcfg.get("tool_call") if isinstance(mcfg.get("tool_call"), bool) else None,
                "attachment": att,
                "is_non_chat": mcfg.get("type") == "image" or bool(NON_CHAT_RE.search(full_id)),
            }
    return out


def _apply_model_meta_corrections(model_id: str, entry: dict[str, Any], *, explicit_att: bool | None = None) -> dict[str, Any]:
    """Apply ground-truth modality and context-window corrections for known upstream metadata bugs."""
    base = str(model_id or "").strip().partition("#")[0]
    res = dict(entry)
    if NON_CHAT_RE.search(base):
        res["attachment"] = False
        return res
    if _NEMOTRON_LIGHTNING_RE.search(base):
        # Real context window of Nemotron 3.5 Lightning is 262,144 tokens (NOT 1M)
        res["context"] = NEMOTRON_LIGHTNING_CONTEXT
        if explicit_att is None:
            res["attachment"] = False
    elif _VISION_MODEL_RE.search(base):
        res["attachment"] = True
    return res


def enrich_model_meta(
    meta: dict | None = None,
    *,
    cfg: dict | None = None,
    vision_state: dict | None = None,
    model_ids: Any = None,
    ladders: dict | None = None,
) -> dict:
    """Enrich model metadata by matching normalized base IDs across models.dev,
    state/vision-models.json, and opencode.json, and fixing known metadata bugs."""
    base_meta: dict[str, dict[str, Any]] = {
        k: dict(v) for k, v in (meta or {}).items()
        if isinstance(k, str) and isinstance(v, dict)
    }

    # Index existing (models.dev / previous) metadata by normalized base keys
    by_key: dict[str, dict[str, Any]] = {}
    for mid, entry in base_meta.items():
        for idx, key in enumerate(_normalized_model_keys(mid)):
            existing = by_key.get(key)
            if existing is None:
                by_key[key] = dict(entry)
            elif idx <= 1:
                merged = dict(existing)
                if not merged.get("context") and entry.get("context"):
                    merged["context"] = entry["context"]
                if not merged.get("output") and entry.get("output"):
                    merged["output"] = entry["output"]
                if entry.get("attachment") is True:
                    merged["attachment"] = True
                if entry.get("reasoning") is True:
                    merged["reasoning"] = True
                if entry.get("tool_call") is True:
                    merged["tool_call"] = True
                by_key[key] = merged

    vision_exact, vision_keys = _vision_calibrated_sets(vision_state)
    declared = _declared_model_specs(cfg)

    targets: list[str] = list(base_meta.keys())
    seen: set[str] = set(targets)

    def _add_target(mid: Any) -> None:
        if isinstance(mid, str) and "/" in mid and mid not in seen:
            seen.add(mid)
            targets.append(mid)

    for mid in declared:
        _add_target(mid)
    if model_ids is not None:
        for mid in model_ids:
            _add_target(mid)
    lad = ladders
    if lad is None and os.path.exists(LADDERS_PATH):
        lad = load_json(LADDERS_PATH, {})
    if isinstance(lad, dict):
        for chain in (lad.get("categories") or {}).values():
            if isinstance(chain, list):
                for mid in chain:
                    _add_target(mid)

    enriched: dict[str, dict[str, Any]] = {}
    for mid in targets:
        raw = base_meta.get(mid)
        inherited: dict[str, Any] | None = None
        if raw is None:
            for key in _normalized_model_keys(mid):
                if key in by_key:
                    inherited = by_key[key]
                    break

        src = raw if raw is not None else (inherited or {})
        entry: dict[str, Any] = {
            "context": int(src.get("context") or 0),
            "output": int(src.get("output") or 0),
            "cost_input": src.get("cost_input") if raw is not None else (0 if is_free(mid) else src.get("cost_input")),
            "cost_output": src.get("cost_output") if raw is not None else (0 if is_free(mid) else src.get("cost_output")),
            "reasoning": bool(src.get("reasoning")) if "reasoning" in src else is_reasoning_model(mid, cfg=cfg),
            "tool_call": bool(src.get("tool_call")) if "tool_call" in src else not bool(NON_CHAT_RE.search(mid)),
            "attachment": bool(src.get("attachment")),
        }

        explicit_att: bool | None = None
        decl = declared.get(mid)
        if decl:
            if decl.get("is_non_chat"):
                entry["tool_call"] = False
                entry["attachment"] = False
            if decl["context"] > 0 and (not entry["context"] or raw is None):
                entry["context"] = decl["context"]
            if decl["output"] > 0 and (not entry["output"] or raw is None):
                entry["output"] = decl["output"]
            if decl["cost_input"] is not None:
                entry["cost_input"] = decl["cost_input"]
            if decl["cost_output"] is not None:
                entry["cost_output"] = decl["cost_output"]
            if isinstance(decl["reasoning"], bool):
                entry["reasoning"] = decl["reasoning"]
            if isinstance(decl["tool_call"], bool):
                entry["tool_call"] = decl["tool_call"]
            if isinstance(decl["attachment"], bool):
                entry["attachment"] = decl["attachment"]
                explicit_att = decl["attachment"]

        mid_low = mid.strip().partition("#")[0].lower()
        stripped_omni = mid_low.removeprefix("omniroute/")
        norm_keys = _normalized_model_keys(mid)
        if (
            not NON_CHAT_RE.search(mid_low)
            and not _NEMOTRON_LIGHTNING_RE.search(mid_low)
            and (
                mid_low in vision_exact
                or stripped_omni in vision_exact
                or any(k in vision_keys for k in norm_keys[:2])
            )
        ):
            entry["attachment"] = True
            if explicit_att is None:
                explicit_att = True

        # Only include models that came from base_meta, opencode.json, matched models.dev/vision, or corrections
        has_signal = (
            raw is not None
            or decl is not None
            or inherited is not None
            or entry["attachment"]
            or bool(_NEMOTRON_LIGHTNING_RE.search(mid_low))
            or bool(_VISION_MODEL_RE.search(mid_low))
        )
        if has_signal:
            enriched[mid] = _apply_model_meta_corrections(mid, entry, explicit_att=explicit_att)
    return enriched


def fetch_model_meta(timeout: int = 25) -> dict:
    """Context limits, pricing, and vision metadata from models.dev enriched with
    normalized cross-provider matches, state/vision-models.json, and opencode.json."""
    import urllib.request

    meta: dict = {}
    data = None
    try:
        req = urllib.request.Request(
            MODELS_DEV_URL,
            headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) opencode-oclib/1.0",
                     "Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except (OSError, ValueError):
        # urllib is blocked at the edge for some user agents; curl is not
        try:
            out = subprocess.run(["curl", "-sSL", "-m", str(timeout), MODELS_DEV_URL],
                                 capture_output=True, text=True, timeout=timeout + 5, check=False)
            if out.returncode == 0 and out.stdout.strip().startswith("{"):
                data = json.loads(out.stdout)
        except (OSError, subprocess.SubprocessError, ValueError):
            data = None
    if not data:
        prev_ladders = load_json(LADDERS_PATH, {}) if os.path.exists(LADDERS_PATH) else {}
        prev_meta = prev_ladders.get("meta") if isinstance(prev_ladders, dict) and isinstance(prev_ladders.get("meta"), dict) else {}
        return enrich_model_meta(prev_meta)

    for provider, pdata in (data or {}).items():
        for mid, m in ((pdata or {}).get("models") or {}).items():
            limits = m.get("limit") or {}
            cost = m.get("cost") or {}
            raw_modalities = m.get("modalities")
            modalities: dict[str, Any] = raw_modalities if isinstance(raw_modalities, dict) else {}
            raw_mod_in = modalities.get("input")
            mod_in: list[Any] = raw_mod_in if isinstance(raw_mod_in, list) else []
            meta[f"{provider}/{mid}"] = {
                "context": limits.get("context") or 0,
                "output": limits.get("output") or 0,
                # a missing price is unknown, not zero: only an explicit 0 is free
                "cost_input": cost.get("input") if isinstance(cost, dict) else None,
                "cost_output": cost.get("output") if isinstance(cost, dict) else None,
                "reasoning": bool(m.get("reasoning")),
                "tool_call": bool(m.get("tool_call")),
                "attachment": bool(m.get("attachment")) or ("image" in mod_in),
            }
    return enrich_model_meta(meta)


# ------------------------------------------------------------ memory index

MEMORY_DB = os.path.expanduser("~/.local/share/opencode/upgraded_memory/l2_memory.db")


def refresh_memory_index() -> dict:
    """Embed new/changed facts and index finished sessions (agy_recall). Never raises."""
    try:
        import sys as _sys
        config_lib = os.path.join(CONFIG_DIR, "lib")
        if os.path.isdir(config_lib) and config_lib not in _sys.path:
            _sys.path.insert(0, config_lib)
        lib = os.path.expanduser("~/.local/lib")
        if lib not in _sys.path:
            _sys.path.insert(1, lib)
        import agy_recall  # pyright: ignore[reportMissingImports]
        bridge_script = os.path.join(CONFIG_DIR, "tools", "claude_memory_bridge.py")
        if os.path.isfile(bridge_script):
            with contextlib.suppress(OSError, subprocess.SubprocessError):  # mirror Claude Code's memory files first
                subprocess.run([_sys.executable, bridge_script],
                               capture_output=True, timeout=120, check=False)
        mem_db = os.environ.get("OPENCODE_MEMORY_DB") or MEMORY_DB
        return agy_recall.refresh(mem_db) if os.path.exists(mem_db) else {}
    except Exception as exc:  # noqa: BLE001
        return {"error": repr(exc)}


# --------------------------------------------------------------- autocommit

# Files the harness rewrites. ladders.json is machine-owned; the others are
# committed only when every changed line is a model assignment, so a manual
# edit in progress is never swept into an automatic commit.
_MODEL_LINE_RE = re.compile(r'^[+-]\s*("?(small_)?model"?\s*:)')


def _git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", CONFIG_DIR, *args], capture_output=True,
                          text=True, timeout=30, check=False, **NO_WINDOW)


def autocommit_models(reason: str = "routing") -> list[str]:
    """Commit harness-written model changes. Returns the committed paths."""
    if not os.path.isdir(os.path.join(CONFIG_DIR, ".git")) or not shutil.which("git"):
        return []
    try:
        changed = _git("diff", "--name-only").stdout.split()
        if _git("diff", "--cached", "--name-only").stdout.strip():
            return []  # the user is staging something; stay out of the way
        picks = []
        for path in changed:
            if path == "ladders.json":
                picks.append(path)
            elif path == "opencode.json" or (path.startswith("agents/") and path.endswith(".md")):
                lines = [line for line in _git("diff", "-U0", "--", path).stdout.splitlines()
                         if line[:1] in "+-" and not line.startswith(("+++", "---"))]
                if lines and all(_MODEL_LINE_RE.match(line) for line in lines):
                    picks.append(path)
        if not picks:
            return []
        _git("add", "--", *picks)
        r = _git("commit", "-q", "-m", f"auto: {reason} model update", "--", *picks)
        if r.returncode != 0:
            _git("reset", "-q", "--", *picks)
            return []
        return picks
    except (OSError, subprocess.SubprocessError):
        return []


# --------------------------------------------------------------- pkg upgrade

PACMAN_OPENCODE_PACKAGES = ("opencode", "opencode-bin", "opencode-desktop-bin")
_SEMVER_RE = re.compile(r"(?:^|(?<=\s)|v)(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)\b", re.IGNORECASE)


def _cli_opencode_version() -> str | None:
    cmds: list[list[str]] = [list(OPENCODE_CMD)]
    which_oc = shutil.which("opencode")
    if which_oc and [which_oc] not in cmds:
        cmds.append([which_oc])
    for cmd_prefix in cmds:
        if not cmd_prefix or not cmd_prefix[0]:
            continue
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            res = subprocess.run(
                [*cmd_prefix, "--version"],
                capture_output=True, text=True, stdin=subprocess.DEVNULL,
                timeout=10, check=False, **NO_WINDOW,
            )
            if res.returncode == 0 and (res.stdout or "").strip():
                first = res.stdout.strip().splitlines()[0].strip()
                m = _SEMVER_RE.search(first)
                return m.group(1) if m else first
    return None


PKG_VERSION_CACHE_TTL = 6 * 3600  # 6 hours


def package_version_info(
    *,
    check_updates: bool = True,
    cache_ttl: float = PKG_VERSION_CACHE_TTL,
    update_timeout: float = 2.0,
) -> dict:
    """Detect installed OpenCode package version across pacman (`opencode`, `opencode-bin`,
    `opencode-desktop-bin`) + `checkupdates` / `yay` / `paru`, falling back cleanly to
    `opencode --version` (`method: "cli"`) on non-pacman systems or standalone CLI installs.

    Uses a 6-hour file cache (`state/pkg-version-cache.json`) keyed by `(package, installed)`
    so status checks stay sub-second instead of blocking on network package managers.
    """
    has_pacman = bool(shutil.which("pacman"))
    if has_pacman:
        pkg_name: str | None = None
        installed_ver: str | None = None
        for candidate in PACMAN_OPENCODE_PACKAGES:
            with contextlib.suppress(OSError, subprocess.SubprocessError):
                res = subprocess.run(
                    ["pacman", "-Q", candidate],
                    capture_output=True, text=True, stdin=subprocess.DEVNULL,
                    timeout=5, check=False, **NO_WINDOW,
                )
                if res.returncode == 0 and (res.stdout or "").strip():
                    parts = res.stdout.split()
                    pkg_name = parts[0] if len(parts) >= 2 else candidate
                    installed_ver = parts[-1]
                    break

        if pkg_name and installed_ver:
            cache_path = _state_path("pkg-version-cache.json")
            now_s = time.time()
            if cache_ttl > 0 and os.path.exists(cache_path):
                cached = load_json(cache_path, None)
                if (
                    isinstance(cached, dict)
                    and cached.get("package") == pkg_name
                    and cached.get("installed") == installed_ver
                    and cached.get("method") == "pacman"
                    and isinstance(cached.get("ts"), (int, float))
                    and not isinstance(cached.get("ts"), bool)
                    and 0 <= (now_s - float(cached["ts"])) < cache_ttl
                ):
                    return {
                        "installed": cached["installed"],
                        "available": cached.get("available"),
                        "behind": bool(cached.get("behind")),
                        "method": "pacman",
                        "package": pkg_name,
                    }

            out: dict[str, Any] = {
                "installed": installed_ver,
                "available": None,
                "behind": False,
                "method": "pacman",
                "package": pkg_name,
            }
            if not check_updates:
                return out

            timed_out = False
            found_update = False
            if shutil.which("checkupdates"):
                try:
                    res = subprocess.run(
                        ["checkupdates"],
                        capture_output=True, text=True, stdin=subprocess.DEVNULL,
                        timeout=update_timeout, check=False, **NO_WINDOW,
                    )
                    for line in (res.stdout or "").splitlines():
                        parts = line.split()
                        if len(parts) >= 4 and parts[0] == pkg_name:
                            out["available"] = parts[3]
                            out["behind"] = True
                            found_update = True
                            break
                except subprocess.TimeoutExpired:
                    timed_out = True
                except (OSError, subprocess.SubprocessError):
                    pass

            if not found_update:
                for helper in ("yay", "paru"):
                    if not shutil.which(helper):
                        continue
                    try:
                        res = subprocess.run(
                            [helper, "-Qu", pkg_name],
                            capture_output=True, text=True, stdin=subprocess.DEVNULL,
                            timeout=update_timeout, check=False, **NO_WINDOW,
                        )
                        for line in (res.stdout or "").splitlines():
                            parts = line.split()
                            if len(parts) >= 2 and parts[0] == pkg_name:
                                out["available"] = parts[-1]
                                out["behind"] = True
                                break
                    except subprocess.TimeoutExpired:
                        timed_out = True
                    except (OSError, subprocess.SubprocessError):
                        pass
                    break

            if not timed_out:
                with contextlib.suppress(OSError):
                    atomic_write_json(cache_path, {**out, "ts": now_s})
            return out

    cli_ver = _cli_opencode_version()
    return {
        "installed": cli_ver,
        "available": None,
        "behind": False,
        "method": "cli" if (cli_ver or not has_pacman) else "pacman",
        "package": None,
    }
