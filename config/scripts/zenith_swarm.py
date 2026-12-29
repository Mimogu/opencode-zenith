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
import contextlib
import json
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from collections.abc import Callable
from contextlib import closing
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

_CONFIG_ROOT = Path(__file__).resolve().parent.parent
if str(_CONFIG_ROOT) not in sys.path:
    sys.path.insert(0, str(_CONFIG_ROOT))
import oclib


def _get_config_dir(config_dir: Path | None = None) -> Path:
    if config_dir is not None:
        return config_dir.expanduser()
    env_dir = os.environ.get("OPENCODE_CONFIG_DIR") or os.environ.get("OPENCODE_CFG_DIR")
    if env_dir:
        return Path(env_dir).expanduser()
    return Path.home() / ".config" / "opencode"


OPENCODE_CONFIG_DIR = _get_config_dir()

DEFAULT_BOARD_DIRNAME = ".zenith-swarm"
DEFAULT_BOARD_FILENAME = "board.db"
SQLITE_BUSY_TIMEOUT_MS = 15000
DEFAULT_WORKER_TIMEOUT = 240
DEFAULT_MAX_WORKERS = 4
DEFAULT_MAX_PER_PROVIDER = 2

_MENTION_RE = re.compile(r"@([a-zA-Z0-9][a-zA-Z0-9_-]*)")
_NUMERIC_STR_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$")
_WINDOWS_RESERVED_RE = re.compile(r"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$", re.IGNORECASE)
_KNOWN_PAID_PROVIDERS = frozenset(
    {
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
    }
)
_PAID_PROVIDER_SUFFIX_RE = re.compile(
    r"-(?:plan|pro|sub|subscription|copilot|enterprise)$",
    re.IGNORECASE,
)
_NON_CHAT_RE = re.compile(
    r"(?i)(?:^|/)(?:omni-image|.*(?:content-safety|guard|embed|moderation|rerank|whisper|tts|image-gen|imagen|flux|veo|seedance).*)"
)
_RETIRED_MODEL_RE = re.compile(
    r"(?i)(?:^|/)(?:ddgw/|.*(?:nemotron-3-ultra-550b-a55b|step-5-preview|laguna-xs-2\.1))"
)
_VENDOR_TAIL_PREFIXES = (
    "meta-",
    "google-",
    "nvidia-",
    "anthropic-",
    "openai-",
    "microsoft-",
    "alibaba-",
    "baidu-",
    "tencent-",
    "bytedance-",
    "mistralai-",
)

WorkerFn = Callable[[str | None, str, Path, dict[str, str], int, bool, list[Path] | None], subprocess.CompletedProcess[str]]
SynthesizerFn = Callable[[str | None, str, Path, int], subprocess.CompletedProcess[str]]


def _get_vault_observations_dir(config_dir: Path | None = None) -> Path:
    env_vault = os.environ.get("OPENCODE_MEMORY_VAULT")
    if env_vault and config_dir is None:
        return Path(env_vault).expanduser() / "observations"
    return _get_config_dir(config_dir) / "memory-vault" / "observations"


def utc_now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _slugify(text: str, max_len: int = 48) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "-", text or "")
    slug = re.sub(r"[^a-z0-9]+", "-", cleaned.lower()).strip("-. ")
    slug = (slug[:max_len].rstrip("-. ")) or "untitled"
    if _WINDOWS_RESERVED_RE.fullmatch(slug):
        slug = f"note-{slug}"
    return slug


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


def _load_env_defaults(env: dict[str, str], config_dir: Path | None = None) -> None:
    env_file = _get_config_dir(config_dir) / "free-models.env"
    if not env_file.is_file():
        return
    with contextlib.suppress(OSError, UnicodeDecodeError):
        for raw_line in env_file.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[7:].strip()
            if "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key and val:
                env.setdefault(key, val)


def _prepare_exec_env(
    cwd: Path,
    base_env: dict[str, str] | None = None,
    config_dir: Path | None = None,
) -> dict[str, str]:
    env = dict(base_env) if base_env is not None else os.environ.copy()
    _load_env_defaults(env, config_dir=config_dir)
    cwd_str = str(cwd.resolve())
    env["PWD"] = cwd_str
    env["OLDPWD"] = cwd_str
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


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
            proc.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            with contextlib.suppress(ProcessLookupError, PermissionError, OSError):
                os.killpg(proc.pid, signal.SIGKILL)
    with contextlib.suppress(OSError, subprocess.SubprocessError):
        proc.wait(timeout=2)


def _run_process_tree(
    cmd: list[str] | str,
    cwd: Path,
    env: dict[str, str],
    timeout: int,
    shell: bool = False,
) -> subprocess.CompletedProcess[str]:
    popen_kwargs: dict[str, Any] = {
        "cwd": str(cwd),
        "env": env,
        "shell": shell,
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

    proc = subprocess.Popen(cmd, **popen_kwargs)
    try:
        stdout, stderr = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        _terminate_process_tree(proc)
        out, err = proc.communicate()
        raise subprocess.TimeoutExpired(
            cmd=cmd,
            timeout=timeout,
            output=out or exc.output,
            stderr=err or exc.stderr,
        ) from exc
    except BaseException:
        _terminate_process_tree(proc)
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            proc.communicate(timeout=1)
        raise
    return subprocess.CompletedProcess(cmd, proc.returncode, stdout, stderr)


_BWRAP_USABLE_CACHE: bool | None = None


def _is_bwrap_usable() -> bool:
    global _BWRAP_USABLE_CACHE
    if _BWRAP_USABLE_CACHE is not None:
        return _BWRAP_USABLE_CACHE
    if os.name == "nt" or shutil.which("bwrap") is None:
        _BWRAP_USABLE_CACHE = False
        return False
    try:
        probe = subprocess.run(
            ["bwrap", "--ro-bind", "/", "/", "--", "true"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=5,
            check=False,
        )
        _BWRAP_USABLE_CACHE = probe.returncode == 0
    except (OSError, subprocess.SubprocessError):
        _BWRAP_USABLE_CACHE = False
    return _BWRAP_USABLE_CACHE


def _resolve_opencode_cmd(config_dir: Path | None = None) -> list[str]:
    """Resolve the OpenCode CLI command via oclib.OPENCODE_CMD (honoring explicit config_dir paths.json overrides)."""
    env_dir = os.environ.get("OPENCODE_CONFIG_DIR") or os.environ.get("OPENCODE_CFG_DIR")
    if config_dir is not None or env_dir:
        cfg_dir_str = os.path.expanduser(str(config_dir)) if config_dir is not None else os.path.expanduser(str(env_dir))
        paths_file = os.path.join(cfg_dir_str, "paths.json")
        if os.path.exists(paths_file):
            with contextlib.suppress(OSError, json.JSONDecodeError):
                with open(paths_file, encoding="utf-8-sig") as fh:
                    loaded = json.load(fh)
                if isinstance(loaded, dict):
                    cmd_val = loaded.get("cmd")
                    if isinstance(cmd_val, str) and cmd_val.strip():
                        return [cmd_val.strip()]
                    if isinstance(cmd_val, list) and cmd_val:
                        return [str(x) for x in cmd_val]
                    bin_val = loaded.get("bin")
                    if isinstance(bin_val, str) and bin_val.strip() and os.name != "nt":
                        return [bin_val.strip()]
        if os.name == "nt":
            return [shutil.which("opencode") or "opencode"]
    if os.name == "nt":
        return list(oclib.OPENCODE_CMD) if oclib.OPENCODE_CMD else [shutil.which("opencode") or "opencode"]
    return list(oclib.OPENCODE_CMD)


def model_family(model_id: str) -> str:
    base = model_id.strip().split("#", 1)[0].lower()
    parts = [p for p in base.split("/") if p]
    if not parts:
        return ""
    if "auto" in parts[:-1]:
        return "auto"
    tail = parts[-1].split(":", 1)[0]
    for prefix in _VENDOR_TAIL_PREFIXES:
        if tail.startswith(prefix) and len(tail) > len(prefix):
            tail = tail[len(prefix) :]
            break
    tok = re.split(r"[-_.]", tail, maxsplit=1)[0]
    m = re.fullmatch(r"([a-z]{3,})\d+", tok)
    if m:
        return m.group(1)
    return tok


def _listed(model: str, entries: list[str] | set[str]) -> bool:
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


def _is_paid_candidate(model: str, zcfg: dict[str, Any]) -> bool:
    base = model.strip().partition("#")[0]
    if "/" not in base:
        return False
    provider = base.partition("/")[0]
    if (
        _listed(model, zcfg.get("paidModels") or [])
        or _listed(model, zcfg.get("goModels") or [])
        or _listed(model, zcfg.get("nonFreeModels") or [])
    ):
        return True
    if _listed(model, zcfg.get("localModels") or []):
        return False
    if provider in _KNOWN_PAID_PROVIDERS or _PAID_PROVIDER_SUFFIX_RE.search(provider):
        return True
    if provider == "openrouter":
        return not base.endswith(":free")
    if base == "opencode/big-pickle" or re.fullmatch(r"opencode/[^/]+-free", base):
        return False
    return provider == "opencode"


def _is_model_permitted(model: str, zcfg: dict[str, Any]) -> bool:
    if not isinstance(model, str):
        return False
    clean = model.strip()
    base = clean.partition("#")[0]
    if "/" not in base or _NON_CHAT_RE.search(base) or _RETIRED_MODEL_RE.search(base):
        return False
    provider, _, model_name = base.partition("/")
    if not provider or not model_name:
        return False

    excluded = [str(m) for m in (zcfg.get("excludedModels") or [])]
    if _listed(clean, excluded):
        return False

    has_providers = isinstance(zcfg.get("providers"), list)
    providers = {str(p) for p in zcfg["providers"]} if has_providers else set()
    profile = zcfg.get("routingProfile") if isinstance(zcfg.get("routingProfile"), str) else None
    local_models = [str(m) for m in (zcfg.get("localModels") or [])]
    paid_models = [str(m) for m in (zcfg.get("paidModels") or [])]
    strong_models = [str(m) for m in (zcfg.get("strongModels") or [])]
    go_models = [str(m) for m in (zcfg.get("goModels") or [])]
    non_free = [str(m) for m in (zcfg.get("nonFreeModels") or [])]

    if not _is_paid_candidate(clean, zcfg):
        if not has_providers:
            return True
        if provider in providers or _listed(clean, local_models):
            return True
        return bool(
            profile == "subscription-saver"
            and "opencode" in providers
            and provider == "openrouter"
        )

    if has_providers and provider not in providers:
        return False
    if profile is None:
        if _listed(clean, non_free) and not (_listed(clean, paid_models) or _listed(clean, strong_models)):
            return False
        return not (
            zcfg.get("goBalanceOff") is False and (provider == "opencode-go" or _listed(clean, go_models))
        )
    if profile in ("free-only", "subscription-saver"):
        return False
    if _listed(clean, non_free) and not (_listed(clean, paid_models) or _listed(clean, strong_models)):
        return False

    is_go = provider == "opencode-go" or _listed(clean, go_models)
    if is_go:
        if zcfg.get("goBalanceOff") is False:
            return False
        if profile == "balanced" and "goBalanceOff" in zcfg and zcfg.get("goBalanceOff") is not True:
            return False

    raw_paid_actions = zcfg.get("paidActions")
    if isinstance(raw_paid_actions, list):
        paid_actions = {str(a) for a in raw_paid_actions}
        if not (paid_actions & {"default", "subagent", "primary", "race"}):
            return False

    if profile == "paid-first" and not paid_models and not strong_models and not go_models:
        return not _listed(clean, non_free)

    return bool(
        _listed(clean, paid_models)
        or _listed(clean, strong_models)
        or (is_go and _listed(clean, go_models) and (profile == "paid-first" or zcfg.get("goBalanceOff") is True))
    )


def _load_ladders_for(cfg_dir: Path) -> dict[str, Any]:
    ladders_path = cfg_dir / "ladders.json"
    if ladders_path.exists():
        loaded = oclib.load_json(str(ladders_path), None)
        if isinstance(loaded, dict):
            return loaded
    if cfg_dir.resolve() == Path(oclib.CONFIG_DIR).resolve():
        loaded = oclib.load_ladders()
        if isinstance(loaded, dict):
            return loaded
    return {}


def resolve_default_models(
    config_dir: Path | None = None,
    count: int = 3,
) -> tuple[list[str], str]:
    """Pick default healthy worker models and a synthesizer model respecting zenith-config.json, ladders.json, cooldowns, and free-tier caps."""
    cfg_dir = _get_config_dir(config_dir)
    zenith_cfg_path = cfg_dir / "zenith-config.json"
    opencode_cfg_path = cfg_dir / "opencode.json"

    zcfg: dict[str, Any] = {}
    if zenith_cfg_path.exists():
        with contextlib.suppress(OSError, json.JSONDecodeError):
            loaded = json.loads(zenith_cfg_path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                zcfg = loaded

    ocfg: dict[str, Any] = {}
    if opencode_cfg_path.exists():
        with contextlib.suppress(OSError, json.JSONDecodeError):
            loaded = json.loads(opencode_cfg_path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                ocfg = loaded

    ladders = _load_ladders_for(cfg_dir)
    ledger = oclib.load_json(str(cfg_dir / ".cooldown_state.json"), {}) or {}
    if not isinstance(ledger, dict):
        ledger = {}
    now = time.time()
    capped = oclib.opencode_free_capped(now=now, ledger=ledger, config_dir=str(cfg_dir))
    free_policy = zcfg if zcfg.get("version") == 1 else {}

    weak_models = [str(m) for m in (zcfg.get("weakModels") or [])]
    go_economy = {str(m) for m in (zcfg.get("goEconomy") or [])}
    pool: list[str] = []
    synth_raw: list[str] = []

    def _add(target: list[str], val: Any) -> None:
        if isinstance(val, str):
            m = val.strip()
            if m and m not in target:
                target.append(m)

    for key in ("strongModels", "paidModels"):
        for m in zcfg.get(key) or []:
            _add(pool, m)
            _add(synth_raw, m)
    for m in zcfg.get("goModels") or []:
        if isinstance(m, str) and m.strip() not in go_economy:
            _add(pool, m)
            _add(synth_raw, m)
    for m in zcfg.get("goModels") or []:
        _add(pool, m)
        _add(synth_raw, m)

    _add(pool, ocfg.get("model"))

    raw_cats = ladders.get("categories")
    categories: dict[str, Any] = raw_cats if isinstance(raw_cats, dict) else {}
    for cat in ("build", "plan", "explore", "review", "quick"):
        for m in categories.get(cat) or []:
            _add(pool, m)
    for cat in ("plan", "review", "build", "explore", "quick"):
        for m in categories.get(cat) or []:
            _add(synth_raw, m)
    _add(synth_raw, ocfg.get("model"))

    provs_obj = ocfg.get("providers") or ocfg.get("provider")
    if isinstance(provs_obj, dict):
        for prov, pdata in provs_obj.items():
            if not isinstance(prov, str) or not isinstance(pdata, dict):
                continue
            models_map = pdata.get("models")
            if isinstance(models_map, dict):
                for mid in models_map:
                    if isinstance(mid, str) and mid.strip():
                        full_id = f"{prov.strip()}/{mid.strip()}"
                        _add(pool, full_id)
                        _add(synth_raw, full_id)

    go_out = oclib.go_meter_exhausted(now=now, config_dir=str(cfg_dir))

    def _is_uncapped(m: str) -> bool:
        if capped and oclib.is_opencode_free(m, free_policy):
            return False
        return not (go_out and m.startswith("opencode-go/"))

    def _is_healthy(m: str) -> bool:
        return (
            _is_uncapped(m)
            and not oclib._is_ledger_dead_or_402(ledger, m)
            and oclib.ledger_available(ledger, m, now)
        )

    def _prefer_healthy(cands: list[str]) -> list[str]:
        healthy = [m for m in cands if _is_healthy(m)]
        if healthy:
            return healthy
        uncapped = [m for m in cands if _is_uncapped(m)]
        return uncapped if uncapped else cands

    permitted = [m for m in pool if _is_model_permitted(m, zcfg)]
    permitted_synth = [m for m in synth_raw if _is_model_permitted(m, zcfg)]
    non_weak = [m for m in permitted if not _listed(m, weak_models)]
    non_weak_synth = [m for m in permitted_synth if not _listed(m, weak_models)]
    base_workers = non_weak if non_weak else permitted
    base_synth = non_weak_synth if non_weak_synth else permitted_synth

    filtered = _prefer_healthy(base_workers)
    synth_candidates = _prefer_healthy(base_synth)

    selected: list[str] = []
    seen_families: set[str] = set()
    seen_providers: set[str] = set()

    def _spread_tier(tier_models: list[str]) -> None:
        # Pass 1: distinct provider AND distinct model family so workers spread across quotas
        for m in tier_models:
            if len(selected) >= count:
                return
            prov = m.partition("/")[0]
            fam = model_family(m)
            if m not in selected and prov and fam and prov not in seen_providers and fam not in seen_families:
                selected.append(m)
                seen_providers.add(prov)
                seen_families.add(fam)
        # Pass 2: distinct model family across any healthy provider in this tier
        for m in tier_models:
            if len(selected) >= count:
                return
            fam = model_family(m)
            if m not in selected and fam and fam not in seen_families:
                selected.append(m)
                seen_families.add(fam)
        # Pass 3: remaining healthy models in this tier
        for m in tier_models:
            if len(selected) >= count:
                return
            if m not in selected:
                selected.append(m)

    if zcfg.get("routingProfile") == "paid-first":
        paid_filtered = [m for m in filtered if _is_paid_candidate(m, zcfg)]
        free_filtered = [m for m in filtered if not _is_paid_candidate(m, zcfg)]
        _spread_tier(paid_filtered)
        if len(selected) < count:
            _spread_tier(free_filtered)
    else:
        _spread_tier(filtered)

    if len(selected) < count:
        for m in base_workers:
            if len(selected) >= count:
                break
            if m not in selected and _is_uncapped(m):
                fam = model_family(m)
                if fam and fam not in seen_families:
                    selected.append(m)
                    seen_families.add(fam)
        for m in base_workers:
            if len(selected) >= count:
                break
            if m not in selected and _is_uncapped(m):
                selected.append(m)

    if not selected:
        dyn_ladders = oclib.load_ladders()
        dyn_cats = dyn_ladders.get("categories") if isinstance(dyn_ladders, dict) else {}
        dyn_pool: list[str] = []
        if isinstance(dyn_cats, dict):
            for cat in ("build", "plan", "explore", "review", "quick"):
                for m in dyn_cats.get(cat) or []:
                    _add(dyn_pool, m)
        dyn_permitted = [m for m in dyn_pool if _is_model_permitted(m, zcfg)]
        dyn_candidates = _prefer_healthy(dyn_permitted if dyn_permitted else dyn_pool)
        target_count = max(1, count)
        for m in dyn_candidates:
            fam = model_family(m)
            if fam and fam not in seen_families:
                selected.append(m)
                seen_families.add(fam)
            if len(selected) >= target_count:
                break
        for m in dyn_candidates:
            if len(selected) >= target_count:
                break
            if m not in selected:
                selected.append(m)
        if not selected:
            selected = [oclib.ladder_head("build")]
        seen_families = {model_family(m) for m in selected}
        if not synth_candidates:
            synth_candidates = dyn_candidates

    synthesizer = selected[0]
    for m in synth_candidates:
        if model_family(m) not in seen_families:
            synthesizer = m
            break
    return selected, synthesizer


def git_run(args: list[str], cwd: Path, check: bool = False) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=check,
    )


def _normalize_include_pattern(raw_line: str) -> str | None:
    line = raw_line.strip().replace("\\", "/")
    if not line or line.startswith(("#", "!")):
        return None
    line = line.lstrip("/")
    if not line or re.match(r"^[a-zA-Z]:", line):
        return None
    parts = [p for p in line.split("/") if p]
    if not parts or ".." in parts or ".git" in parts:
        return None
    return "/".join(parts)


def copy_worktree_includes(repo_dir: Path, worktree_dir: Path) -> list[str]:
    """Copy .env and any safe relative patterns listed in .worktreeinclude into the worktree."""
    copied: list[str] = []
    repo_resolved = repo_dir.resolve()

    patterns: list[str] = [".env"]
    include_file = repo_resolved / ".worktreeinclude"
    if include_file.exists():
        for raw_line in include_file.read_text(encoding="utf-8").splitlines():
            norm_pat = _normalize_include_pattern(raw_line)
            if norm_pat and norm_pat not in patterns:
                patterns.append(norm_pat)

    for pattern in patterns:
        try:
            matches = list(repo_resolved.glob(pattern))
        except (OSError, ValueError, NotImplementedError):
            continue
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
    work_resolved = work_dir.resolve()
    work_str = str(work_resolved)
    home = Path.home()
    cfg_dir = _get_config_dir()
    xdg_data = Path(os.environ.get("XDG_DATA_HOME") or (home / ".local" / "share")).expanduser()
    xdg_state = Path(os.environ.get("XDG_STATE_HOME") or (home / ".local" / "state")).expanduser()
    xdg_cache = Path(os.environ.get("XDG_CACHE_HOME") or (home / ".cache")).expanduser()

    default_rw = [
        xdg_data / "opencode",
        xdg_state / "opencode",
        xdg_cache / "opencode",
        cfg_dir / "state",
        cfg_dir / "context-engine.log",
        cfg_dir / "failover.log",
        cfg_dir / ".cooldown_state.json",
    ]
    dot_git = work_resolved / ".git"
    if dot_git.is_file():
        with contextlib.suppress(OSError, UnicodeDecodeError):
            first = dot_git.read_text(encoding="utf-8").splitlines()[0].strip()
            if first.startswith("gitdir:"):
                raw_gd = Path(first[7:].strip())
                gd_path = (raw_gd if raw_gd.is_absolute() else (work_resolved / raw_gd)).resolve()
                if gd_path.is_dir():
                    default_rw.append(gd_path)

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
    ]

    for sens_name in (".ssh", ".gnupg", ".aws", ".kube"):
        sens_dir = home / sens_name
        with contextlib.suppress(OSError):
            if sens_dir.is_dir() and not sens_dir.is_symlink():
                sens_res = sens_dir.resolve()
                if sens_res != work_resolved and sens_res not in work_resolved.parents:
                    bwrap_cmd.extend(["--tmpfs", str(sens_res)])
    for sens_file_name in (".netrc", ".git-credentials"):
        sens_file = home / sens_file_name
        with contextlib.suppress(OSError):
            if sens_file.is_file() and not sens_file.is_symlink():
                bwrap_cmd.extend(["--ro-bind", "/dev/null", str(sens_file.resolve())])

    bwrap_cmd.extend(["--bind", work_str, work_str])

    seen: set[str] = {work_str}
    for path in rw_candidates:
        try:
            expanded = path.expanduser()
            if not expanded.exists():
                continue
            resolved = str(expanded.resolve())
        except OSError:
            continue
        if resolved not in seen:
            bwrap_cmd.extend(["--bind", resolved, resolved])
            seen.add(resolved)

    bwrap_cmd.extend(["--chdir", work_str, "--"])
    bwrap_cmd.extend(cmd)
    return bwrap_cmd


def extract_text_from_opencode_output(raw: str) -> str:
    """Extract final assistant text from opencode `--format json` JSONL (excluding reasoning/tool parts) or fall back to plain stdout."""
    if not raw:
        return ""
    blobs: list[str] = []
    saw_json_event = False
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
        saw_json_event = True
        outer_type = obj.get("type")
        if isinstance(outer_type, str) and outer_type != "text":
            continue
        part = obj.get("part")
        if isinstance(part, dict):
            part_type = part.get("type")
            if isinstance(part_type, str) and part_type != "text":
                continue
            if isinstance(part.get("text"), str):
                blobs.append(part["text"])
                continue
        if outer_type in (None, "text"):
            if isinstance(obj.get("text"), str):
                blobs.append(obj["text"])
            elif isinstance(obj.get("content"), str):
                blobs.append(obj["content"])
    non_empty = [b.strip() for b in blobs if isinstance(b, str) and b.strip()]
    if non_empty:
        if len(non_empty) > 1:
            total_chars = sum(len(x) for x in non_empty)
            if len(non_empty[-1]) >= 400 or len(non_empty[-1]) >= int(0.6 * total_chars):
                return non_empty[-1]
        return "\n".join(non_empty).strip()
    if saw_json_event:
        return ""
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
        self._write_lock = threading.RLock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(
            str(self.db_path),
            timeout=SQLITE_BUSY_TIMEOUT_MS / 1000.0,
            isolation_level=None,
        )
        conn.row_factory = sqlite3.Row
        conn.execute(f"PRAGMA busy_timeout={SQLITE_BUSY_TIMEOUT_MS};")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        return conn

    def _run_write(self, op: Callable[[sqlite3.Connection], Any]) -> Any:
        with self._write_lock:
            last_err: sqlite3.OperationalError | None = None
            for attempt in range(6):
                with closing(self._connect()) as conn:
                    try:
                        conn.execute("BEGIN IMMEDIATE")
                        result = op(conn)
                        conn.execute("COMMIT")
                        return result
                    except sqlite3.OperationalError as exc:
                        if conn.in_transaction:
                            with contextlib.suppress(sqlite3.Error):
                                conn.execute("ROLLBACK")
                        msg = str(exc).lower()
                        if ("locked" in msg or "busy" in msg) and attempt < 5:
                            last_err = exc
                            time.sleep(0.03 * (attempt + 1))
                            continue
                        raise
                    except BaseException:
                        if conn.in_transaction:
                            with contextlib.suppress(sqlite3.Error):
                                conn.execute("ROLLBACK")
                        raise
            assert last_err is not None
            raise last_err

    def _init_schema(self) -> None:
        with self._write_lock, closing(self._connect()) as conn:
            conn.execute("PRAGMA journal_mode=WAL;")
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
        self._run_write(
            lambda conn: conn.execute(
                """
                INSERT INTO swarms (swarm_id, goal, mode, repo_dir, status, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (sid, goal.strip(), mode, repo_str, "initialized", now, now),
            )
        )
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
        self._run_write(
            lambda conn: conn.execute(
                "UPDATE swarms SET status = ?, updated_at = ? WHERE swarm_id = ?",
                (status, now, swarm_id),
            )
        )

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
        self._run_write(
            lambda conn: conn.execute(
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
        )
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
        self._run_write(
            lambda conn: conn.execute(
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
        )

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

        def _insert(conn: sqlite3.Connection) -> int:
            cur = conn.execute(
                """
                INSERT INTO messages (swarm_id, sender, mentions, kind, body, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (swarm_id, sender, mentions_json, kind, body, now),
            )
            return int(cur.lastrowid or 0)

        return int(self._run_write(_insert))

    def read_board(
        self,
        since: int = 0,
        swarm_id: str | None = None,
        limit: int = 200,
        seqs: list[int] | None = None,
    ) -> list[dict[str, Any]]:
        safe_since = max(0, int(since))
        with closing(self._connect()) as conn:
            if seqs is not None:
                clean_seqs = sorted({int(s) for s in seqs if int(s) > 0})
                if not clean_seqs:
                    return []
                rows: list[sqlite3.Row] = []
                # Chunk IN (...) lists to stay well below SQLITE_MAX_VARIABLE_NUMBER
                for offset in range(0, len(clean_seqs), 500):
                    chunk = clean_seqs[offset : offset + 500]
                    placeholders = ",".join("?" for _ in chunk)
                    if swarm_id:
                        rows.extend(
                            conn.execute(
                                f"""
                                SELECT seq, swarm_id, sender, mentions, kind, body, created_at
                                FROM messages
                                WHERE swarm_id = ? AND seq IN ({placeholders})
                                ORDER BY seq ASC
                                """,
                                (swarm_id, *chunk),
                            ).fetchall()
                        )
                    else:
                        rows.extend(
                            conn.execute(
                                f"""
                                SELECT seq, swarm_id, sender, mentions, kind, body, created_at
                                FROM messages
                                WHERE seq IN ({placeholders})
                                ORDER BY seq ASC
                                """,
                                tuple(chunk),
                            ).fetchall()
                        )
                rows.sort(key=lambda r: int(r["seq"]))
            else:
                if int(limit) <= 0:
                    return []
                safe_limit = int(limit)
                if swarm_id:
                    rows = conn.execute(
                        """
                        SELECT seq, swarm_id, sender, mentions, kind, body, created_at
                        FROM messages
                        WHERE swarm_id = ? AND seq > ?
                        ORDER BY seq ASC
                        LIMIT ?
                        """,
                        (swarm_id, safe_since, safe_limit),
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
                        (safe_since, safe_limit),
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
    exec_env = _prepare_exec_env(work_dir, base_env=env)
    cmd = [*_resolve_opencode_cmd(), "run", "--archived", "--format", "json", "--auto"]
    if model:
        cmd.extend(["--model", model])
    cmd.append(prompt)

    if sandbox:
        if _is_bwrap_usable():
            cmd = build_bwrap_cmd(cmd, work_dir, extra_rw_paths=extra_rw_paths)
        else:
            print(
                "[zenith-swarm] Warning: --sandbox requested but `bwrap` is unavailable or restricted; running unsandboxed.",
                file=sys.stderr,
            )

    return _run_process_tree(cmd, cwd=work_dir, env=exec_env, timeout=timeout)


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

    env = _prepare_exec_env(work_dir)
    return _run_process_tree(cmd, cwd=work_dir, env=env, timeout=timeout)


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

    env = _prepare_exec_env(work_dir)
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
            vproc = _run_process_tree(
                task.verify_cmd,
                cwd=work_dir,
                env=env,
                timeout=timeout,
                shell=True,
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
        add_args = [
            "add",
            "-A",
            "--",
            ".",
            ":(exclude)__pycache__",
            ":(exclude)**/__pycache__",
            ":(exclude)*.pyc",
            ":(exclude)**/*.pyc",
        ]
        exclude_set: set[str] = set()
        for rel in copied_includes or ():
            norm = Path(rel).as_posix()
            if norm and norm not in exclude_set:
                exclude_set.add(norm)
        for secret_cand in (".env", ".env.local", ".worktreeinclude"):
            if secret_cand not in exclude_set and git_run(
                ["ls-files", "--error-unmatch", "--", secret_cand], cwd=work_dir
            ).returncode != 0:
                exclude_set.add(secret_cand)
        for norm in sorted(exclude_set):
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


def _clip_worker_report(text: str, max_chars: int = 8000) -> str:
    """Head + tail clip so trailing References / Citations sections are never chopped off."""
    clean = (text or "").strip()
    if len(clean) <= max_chars:
        return clean
    head_n = int(max_chars * 0.55)
    tail_n = max_chars - head_n
    omitted = len(clean) - head_n - tail_n
    return f"{clean[:head_n]}\n\n[... {omitted} chars omitted ...]\n\n{clean[-tail_n:]}"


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
        sections.append(_clip_worker_report(r.output or r.error or "(no output)"))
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
    max_per_provider: int = DEFAULT_MAX_PER_PROVIDER,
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
                created_worktrees.append((wt_dir, branch))
                add_proc = git_run(["worktree", "add", "-b", branch, str(wt_dir), "HEAD"], cwd=repo_dir)
                if add_proc.returncode != 0:
                    raise RuntimeError(f"Failed to create worktree {wt_dir}: {add_proc.stderr.strip()}")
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
        per_prov_limit = max(1, int(max_per_provider or DEFAULT_MAX_PER_PROVIDER))
        provider_semaphores: dict[str, threading.Semaphore] = {}
        sem_lock = threading.Lock()

        def _get_provider_sem(model_id: str | None) -> threading.Semaphore:
            prov = (model_id or "default").strip().partition("/")[0] or "default"
            with sem_lock:
                sem = provider_semaphores.get(prov)
                if sem is None:
                    sem = threading.Semaphore(per_prov_limit)
                    provider_semaphores[prov] = sem
                return sem

        def _guarded_worker(*w_args: Any) -> WorkerResult:
            spec_arg: TaskSpec = w_args[2]
            with _get_provider_sem(spec_arg.model):
                return _execute_worker(*w_args)

        results: list[WorkerResult] = []
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=pool_size)
        try:
            futs = [
                pool.submit(
                    _guarded_worker,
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
        except BaseException:
            pool.shutdown(wait=False, cancel_futures=True)
            raise
        else:
            pool.shutdown(wait=True)

        order = {spec.name: i for i, spec in enumerate(specs)}
        results.sort(key=lambda r: order.get(r.name, 999))

        all_ok = all(r.status == "done" for r in results)
        any_ok = any(r.status == "done" for r in results)

        # Synthesis pass: skip LLM synthesizer when 0 workers succeeded so it never hallucinates findings
        synthesis_text = ""
        if any_ok:
            synth_prompt = _build_synthesis_prompt(goal, mode, results)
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


def _write_research_output_safe(
    out_resolved: Path,
    content: str,
    swarm_id: str,
    *,
    overwrite: bool = False,
) -> tuple[Path, bool]:
    """Write `content` to `out_resolved` without clobbering an existing non-empty file unless `overwrite=True`.
    Returns `(written_path, was_redirected_to_sidecar)`."""
    out_resolved.parent.mkdir(parents=True, exist_ok=True)
    payload = content.rstrip() + "\n"
    if overwrite:
        out_resolved.write_text(payload, encoding="utf-8")
        return out_resolved, False

    try:
        fd = os.open(str(out_resolved), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
        return out_resolved, False
    except FileExistsError:
        try:
            if out_resolved.is_file() and out_resolved.stat().st_size == 0:
                out_resolved.write_text(payload, encoding="utf-8")
                return out_resolved, False
        except OSError:
            pass

    tag = re.sub(r"[^a-zA-Z0-9_-]+", "", swarm_id)[-8:] or uuid.uuid4().hex[:6]
    suffix = out_resolved.suffix or ".md"
    stem = out_resolved.stem if out_resolved.suffix else out_resolved.name
    sidecar = out_resolved.with_name(f"{stem}.swarm-{tag}{suffix}")
    if sidecar.exists():
        sidecar = out_resolved.with_name(f"{stem}.swarm-{tag}-{uuid.uuid4().hex[:4]}{suffix}")
    sidecar.write_text(payload, encoding="utf-8")
    return sidecar, True


def run_research(
    topic: str,
    angles: list[str] | None = None,
    model: str | None = None,
    max_workers: int = DEFAULT_MAX_WORKERS,
    max_per_provider: int = DEFAULT_MAX_PER_PROVIDER,
    out_path: Path | None = None,
    overwrite: bool = False,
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
        max_per_provider=max_per_provider,
        sandbox=False,
        worker_timeout=worker_timeout,
        dry_run=False,
        worker_fn=worker_fn,
        synthesizer_fn=synthesizer_fn,
        config_dir=config_dir,
    )

    report = str(swarm_result.get("synthesis") or "")
    run_ok = bool(swarm_result.get("ok"))
    saved_out: str | None = None
    out_protected: str | None = None
    if out_path is not None and run_ok:
        out_resolved = out_path.expanduser().resolve()
        written_path, redirected = _write_research_output_safe(
            out_resolved,
            report,
            str(swarm_result.get("swarm_id") or "research"),
            overwrite=overwrite,
        )
        saved_out = str(written_path)
        if redirected:
            out_protected = str(out_resolved)

    vault_path: str | None = None
    if save_to_vault and run_ok:
        vpath = save_research_to_vault(
            topic=clean_topic,
            angles=resolved_angles,
            report_markdown=report,
            swarm_id=str(swarm_result.get("swarm_id") or "research"),
            config_dir=config_dir,
        )
        vault_path = str(vpath)

    return {
        "ok": run_ok,
        "dry_run": False,
        "mode": "research",
        "swarm_id": swarm_result.get("swarm_id"),
        "status": swarm_result.get("status"),
        "topic": clean_topic,
        "angles": resolved_angles,
        "db_path": swarm_result.get("db_path"),
        "out": saved_out,
        "out_protected": out_protected,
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
    p_run.add_argument(
        "--max-per-provider",
        type=int,
        default=DEFAULT_MAX_PER_PROVIDER,
        help="Maximum concurrent workers targeting the same provider",
    )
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
    p_res.add_argument(
        "--max-per-provider",
        type=int,
        default=DEFAULT_MAX_PER_PROVIDER,
        help="Maximum concurrent workers targeting the same provider",
    )
    p_res.add_argument("--out", help="Write synthesized Markdown report to this file")
    p_res.add_argument(
        "--overwrite",
        "--force",
        dest="overwrite",
        action="store_true",
        help="Allow overwriting an existing non-empty --out file",
    )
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
                max_per_provider=args.max_per_provider,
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
            angles_list: list[str] | None = None
            if args.angles:
                raw_angles = args.angles.strip()
                if raw_angles.startswith("["):
                    parsed_angles = json.loads(raw_angles)
                    if isinstance(parsed_angles, list):
                        angles_list = [str(a).strip() for a in parsed_angles if str(a).strip()]
                if angles_list is None:
                    angles_list = [a.strip() for a in raw_angles.split(",") if a.strip()]
            result = run_research(
                topic=args.topic,
                angles=angles_list,
                model=args.model,
                max_workers=args.max_workers,
                max_per_provider=args.max_per_provider,
                out_path=Path(args.out) if args.out else None,
                overwrite=args.overwrite,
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
                if result.get("out_protected"):
                    print(
                        f"\n[zenith-swarm] Preserved existing non-empty file {result['out_protected']}; "
                        f"wrote synthesis to {result['out']} (pass --force / --overwrite to replace).",
                        file=sys.stderr,
                    )
                elif result.get("out"):
                    print(f"\n[zenith-swarm] Report written to: {result['out']}", file=sys.stderr)
                if result.get("vault_path"):
                    print(f"[zenith-swarm] Saved to memory vault: {result['vault_path']}", file=sys.stderr)
            return 0 if result["ok"] else 1

        if args.command == "board":
            board = SwarmBoard(Path(args.db))
            seq_list: list[int] | None = None
            if args.seqs is not None:
                seq_list = []
                for raw_tok in args.seqs.split(","):
                    tok = raw_tok.strip()
                    if not tok:
                        continue
                    if tok.startswith("#"):
                        tok = tok[1:].strip()
                    if not re.fullmatch(r"[+-]?\d+", tok):
                        raise ValueError(f"Invalid sequence number in --seqs: {raw_tok!r}")
                    seq_list.append(int(tok))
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
                        "body_chars": len(str(m["body"])),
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
