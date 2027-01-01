"""Copy the distributable bundle, never a checkout's credentials or runtime data."""
from __future__ import annotations

import argparse
import contextlib
import fnmatch
import json
import os
import re
import shutil
import sqlite3
import sys
import time
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

import oclib

ROOT = Path(__file__).resolve().parent

PRIVATE = (
    "backups", "archive", "state", "memory-vault", "upgraded_memory", "storage",
    "graphify-out", "node_modules", "__pycache__", "logs", "log",
    "*.pyc", "*.pyo", "*.log*", "*.env*", "*.lock", "*.db*", "*.sqlite*",
    "*.pem", "*.key", "*.token", "*.bak*", "*.tmp.*",
    "free-models.fish", "paths.json", "zenith-config.json", "opencode.json", "opencode.jsonc",
)

TEMPLATE_DEFAULT_PROVIDERS = frozenset({"opencode", "openrouter", "omniroute", "explabs", "nvidia"})
# Files the running harness rewrites (model_lab/sentinel ladders, recall_eval calibration). On upgrade the
# live copy wins; the bundle only contributes missing keys, and retired models are dropped from ladders.
PRESERVE_RUNTIME_JSON = frozenset({"ladders.json", "memory-calibration.json"})
PLACEHOLDER_KEY_PREFIXES = ("sk-your-", "nvapi-your-", "omni-your-", "your-", "<")
ENV_KEY_TO_PROVIDER: tuple[tuple[str, str], ...] = (
    ("OMNIROUTE_API_KEY", "omniroute"),
    ("OPENROUTER_API_KEY", "openrouter"),
    ("NVIDIA_API_KEY", "nvidia"),
    ("EXPLABS_API_KEY", "explabs"),
    ("OPENAI_API_KEY", "openai"),
    ("ANTHROPIC_API_KEY", "anthropic"),
    ("GEMINI_API_KEY", "google"),
    ("GOOGLE_GENERATIVE_AI_API_KEY", "google"),
    ("GOOGLE_API_KEY", "google"),
    ("GROQ_API_KEY", "groq"),
    ("XAI_API_KEY", "xai"),
)
PREFS = (
    "model", "small_model", "theme", "share", "autoupdate", "update",
    "username", "default_agent", "keybinds", "tui", "layout", "instructions_extra",
)
BROWSE_MCP_TIMEOUT: dict[str, int] = {
    "startup": 60000,
    "catalog": 60000,
    "execution": 600000,
}
CATEGORY_FALLBACKS: dict[str, tuple[str, ...]] = {
    "build": ("build", "plan", "explore", "quick"),
    "quick": ("quick", "explore", "build"),
    "explore": ("explore", "quick", "build"),
    "review": ("review", "build", "plan"),
    "plan": ("plan", "build", "review"),
    "vision": ("vision", "build", "explore", "quick"),
}
OPENCODE_FREE_MODEL_RE = re.compile(r"^opencode/[^/]+-free$")
ACCOUNT_LIMIT_ERR_RE = re.compile(
    r"account limit|free[-_ ]?(?:tier|usage|limit|cap)|go[-_ ]?active|FreeLimitGoActive",
    re.IGNORECASE,
)
VISION_MODEL_RE = re.compile(
    r"(?:-vl\b|vision|gemini-[234]|claude-(?:3|4|sonnet|opus|haiku|fable)|gpt-[456]|o[134])",
    re.IGNORECASE,
)
NON_VISION_MODEL_RE = re.compile(
    r"(?:nemotron-3\.5-lightning|flint-|deepseek-v4|minimax-m3)",
    re.IGNORECASE,
)
HEAVY_QUICK_MODEL_RE = re.compile(
    r"(?:120b|70b|397b|405b|550b|super-vl|-vl\b)",
    re.IGNORECASE,
)
LEGACY_TEMPLATE_ENV_DEFAULTS: dict[str, str] = {
    "OPENCODE_NO_SKILL_ROUTER": "1",
    "OPENCODE_NO_PLAYBOOKS": "1",
    "OPENCODE_PRUNE_KEEP": "6",
    "OPENCODE_PRUNE_CHUNK": "6",
    "OPENCODE_SILENT_EVERY": "7",
}


def _build_provider_env_keys() -> dict[str, tuple[str, ...]]:
    grouped: dict[str, list[str]] = {}
    for env_key, provider_id in ENV_KEY_TO_PROVIDER:
        grouped.setdefault(provider_id, []).append(env_key)
    return {k: tuple(v) for k, v in grouped.items()}


PROVIDER_ENV_KEYS: dict[str, tuple[str, ...]] = _build_provider_env_keys()


def linked(path: Path) -> bool:
    return path.is_symlink() or getattr(os.path, "isjunction", lambda _: False)(path)


def _ensure_executable_if_script(dest: Path, *, in_bin: bool = False) -> None:
    if os.name == "nt" or not dest.is_file():
        return
    needs_exec = in_bin
    if not needs_exec and dest.suffix in (".py", ".sh", ""):
        with contextlib.suppress(OSError), dest.open("rb") as fh:
            needs_exec = fh.read(2) == b"#!"
    if needs_exec:
        with contextlib.suppress(OSError):
            mode = dest.stat().st_mode
            exec_bits = (mode & 0o444) >> 2
            if (mode & exec_bits) != exec_bits:
                dest.chmod(mode | exec_bits)


def _strip_retired(value: Any) -> Any:
    if isinstance(value, list):
        return [
            _strip_retired(v) for v in value
            if not (isinstance(v, str) and is_retired_model(v))
        ]
    if isinstance(value, dict):
        return {
            k: _strip_retired(v) for k, v in value.items()
            if not (
                isinstance(k, str)
                and (("/" in k and is_retired_model(k)) or k.strip().lower() == "ddgw")
            )
        }
    return value


def merge_runtime_json(bundle_file: Path, live_file: Path) -> bool:
    """Keep the live runtime JSON, add top-level keys only the bundle has, drop retired models.
    Returns False (leaving the live file untouched) when either side is unreadable."""
    try:
        live = json.loads(live_file.read_text(encoding="utf-8-sig"))
        bundle = json.loads(bundle_file.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return False
    if not isinstance(live, dict) or not isinstance(bundle, dict):
        return False
    merged = dict(live)
    for key, val in bundle.items():
        if key not in merged:
            merged[key] = val
        elif isinstance(val, dict) and isinstance(merged[key], dict) and key in ("categories", "settings", "meta"):
            merged[key] = {**val, **merged[key]}
    if live_file.name == "ladders.json":
        merged = _strip_retired(merged)
    if merged != live:
        atomic_write_json(live_file, merged)
    return True


def copy_bundle(source: Path, target: Path, *, _is_root: bool = True) -> None:
    if linked(target):
        raise ValueError(f"Refusing to deploy through a link: {target}")
    target.mkdir(exist_ok=True, parents=True)
    in_bin = source.name == "bin"
    for item in source.iterdir():
        name = item.name
        if name.startswith(".") or any(fnmatch.fnmatch(name, pat) for pat in PRIVATE):
            continue
        if name == "skills" and (_is_root or source == ROOT):
            continue  # vault_sync installs skills without writing through core links
        dest = target / name
        if linked(item) or linked(dest):
            raise ValueError(f"Unexpected link in bundle or destination: {name}")
        if _is_root and name in PRESERVE_RUNTIME_JSON and dest.is_file():
            merge_runtime_json(item, dest)
            continue
        if item.is_dir():
            copy_bundle(item, dest, _is_root=False)
        else:
            shutil.copy2(item, dest)
            _ensure_executable_if_script(dest, in_bin=in_bin)


def atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / f".{path.name}.tmp.{os.getpid()}"
    with tmp.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def is_placeholder_key(val: str) -> bool:
    v = val.strip()
    if not v:
        return True
    low = v.lower()
    return low.startswith(PLACEHOLDER_KEY_PREFIXES) or (low.startswith("<") and low.endswith(">"))


def parse_env_keys(text: str) -> dict[str, str]:
    """Parse KEY=VALUE lines (supporting optional `export`, quotes, and inline `#` comments)."""
    out: dict[str, str] = {}
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith(("export ", "export\t")):
            line = line[7:].strip()
        match = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$", line)
        if not match:
            continue
        key, raw_val = match.group(1), match.group(2).strip()
        val = ""
        if raw_val.startswith('"'):
            qmatch = re.match(r'^"((?:[^"\\]|\\.)*)"(?:\s+#.*)?$', raw_val)
            val = re.sub(r'\\(["\\])', r"\1", qmatch.group(1)) if qmatch else raw_val.strip('"')
        elif raw_val.startswith("'"):
            qmatch = re.match(r"^'([^']*)'(?:\s+#.*)?$", raw_val)
            val = qmatch.group(1) if qmatch else raw_val.strip("'")
        else:
            val = re.sub(r"\s+#.*$", "", raw_val).strip()
        if val and not is_placeholder_key(val):
            out[key] = val
    return out


def _effective_env(config_dir: Path, environ: Mapping[str, str] | None = None) -> dict[str, str]:
    merged: dict[str, str] = {}
    env_file = config_dir / "free-models.env"
    if env_file.is_file():
        with contextlib.suppress(OSError):
            merged.update(parse_env_keys(env_file.read_text(encoding="utf-8", errors="replace")))
    if environ is None and sys.platform == "win32":
        with contextlib.suppress(OSError, ImportError):
            import winreg  # type: ignore[import-not-found]
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as reg_key:  # type: ignore[attr-defined]
                idx = 0
                while True:
                    try:
                        k, v, _ = winreg.EnumValue(reg_key, idx)  # type: ignore[attr-defined]
                        idx += 1
                        if isinstance(k, str) and isinstance(v, str) and not is_placeholder_key(v):
                            merged[k] = v.strip()
                    except OSError:
                        break
    src_env = os.environ if environ is None else environ
    for k, v in src_env.items():
        if isinstance(v, str) and not is_placeholder_key(v):
            merged[k] = v.strip()
    return merged


def is_retired_model(model_id: str, provider_id: str = "") -> bool:
    base = model_id.strip().partition("#")[0].lower()
    prov = provider_id.strip().lower()
    if not base:
        return False
    if any(tok in base for tok in ("nemotron-3-ultra-550b-a55b", "step-5-preview", "laguna-xs-2.1")):
        return True
    return prov == "ddgw" or base.startswith("ddgw/") or "/ddgw/" in base


def _mcp_servers(cfg: dict[str, Any]) -> dict[str, Any]:
    mcp = cfg.get("mcp")
    if not isinstance(mcp, dict):
        return {}
    inner = mcp.get("servers")
    return inner if isinstance(inner, dict) else mcp


def _mcp_runnable(cfg: dict[str, Any]) -> bool:
    cmd = cfg.get("command")
    if cfg.get("type") != "local" or not cmd:
        return True
    parts = cmd if isinstance(cmd, list) else str(cmd).split()
    if not parts:
        return True
    exe = str(parts[0])
    return os.path.isfile(exe) if os.path.isabs(exe) else shutil.which(exe) is not None


def _merge_provider_dict(dest_providers: dict[str, Any], src_providers: dict[str, Any]) -> None:
    for pid, pcfg in src_providers.items():
        if not isinstance(pid, str) or not pid or is_retired_model(f"{pid}/x", pid):
            continue
        if pid not in dest_providers:
            if isinstance(pcfg, dict) and isinstance(pcfg.get("models"), dict):
                cleaned = dict(pcfg)
                cleaned["models"] = {
                    mid: mcfg for mid, mcfg in pcfg["models"].items()
                    if not is_retired_model(str(mid), pid)
                }
                dest_providers[pid] = cleaned
            else:
                dest_providers[pid] = pcfg
        elif isinstance(pcfg, dict) and isinstance(dest_providers.get(pid), dict):
            if isinstance(pcfg.get("models"), dict):
                models = dest_providers[pid].setdefault("models", {})
                if isinstance(models, dict):
                    for mid, mcfg in pcfg["models"].items():
                        if not is_retired_model(str(mid), pid):
                            models.setdefault(mid, mcfg)
            for opt_key in ("options", "settings"):
                if isinstance(pcfg.get(opt_key), dict):
                    dest_opts = dest_providers[pid].setdefault(opt_key, {})
                    if isinstance(dest_opts, dict):
                        for sk, sv in pcfg[opt_key].items():
                            dest_opts.setdefault(sk, sv)


def merge_opencode_settings(data: dict[str, Any], old: dict[str, Any]) -> dict[str, Any]:
    """Merge user customizations from an existing opencode.json onto rendered template data."""
    for k, v in old.items():
        if k in ("mcp", "permission", "permissions"):
            continue
        if k in ("provider", "providers") and isinstance(v, dict):
            dest_providers = data.setdefault("providers", {})
            if isinstance(dest_providers, dict):
                _merge_provider_dict(dest_providers, v)
            continue
        if k == "agents" and isinstance(v, dict) and isinstance(data.get("agents"), dict):
            for agent_name, agent_cfg in v.items():
                if not isinstance(agent_cfg, dict):
                    continue
                m = agent_cfg.get("model")
                if isinstance(m, str) and is_retired_model(m):
                    continue
                if agent_name not in data["agents"] or not isinstance(data["agents"].get(agent_name), dict):
                    data["agents"][agent_name] = dict(agent_cfg)
                else:
                    data["agents"][agent_name].update(agent_cfg)
            continue
        if k in ("model", "small_model") and isinstance(v, str) and is_retired_model(v):
            continue
        if k in PREFS or k not in data:
            data[k] = v
    return data


def render_and_merge_opencode_json(
    config_dir: Path,
    backup_json: Path | None = None,
    *,
    windows: bool = False,
    check_mcp_commands: bool = True,
) -> tuple[dict[str, Any], list[str]]:
    """Render opencode.json.template into opencode.json while preserving user settings, providers, and MCPs."""
    notes: list[str] = []
    tpl_path = config_dir / "opencode.json.template"
    target_path = config_dir / "opencode.json"
    posix_cfg = str(config_dir).replace("\\", "/") if windows else str(config_dir)
    escaped_cfg = json.dumps(posix_cfg)[1:-1]
    text = tpl_path.read_text(encoding="utf-8").replace("{{CONFIG_DIR}}", escaped_cfg)
    if windows:
        text = text.replace('"python3"', '"python"')
    data: dict[str, Any] = json.loads(text)

    target_mcp = _mcp_servers(data)
    if "servers" in (data.get("mcp") or {}) or not target_mcp:
        data.setdefault("mcp", {}).setdefault("servers", target_mcp)
    if windows and "browse" not in target_mcp:
        target_mcp["browse"] = {
            "type": "local",
            "command": ["browse", "mcp"],
            "enabled": True,
            "timeout": dict(BROWSE_MCP_TIMEOUT),
        }

    old_full: dict[str, Any] = {}
    old_mcp: dict[str, Any] = {}
    old_candidates = [p for p in (target_path, backup_json) if p is not None and p.is_file()]
    for cand in old_candidates:
        try:
            loaded = json.loads(cand.read_text(encoding="utf-8-sig"))
            if isinstance(loaded, dict):
                old_full = loaded
                old_mcp = _mcp_servers(loaded)
                break
        except (OSError, ValueError) as exc:
            notes.append(f"  [!] Previous opencode.json unreadable ({exc}); using template defaults.")

    if old_full:
        merge_opencode_settings(data, old_full)
        notes.append("  [✓] Kept your own settings (default model, theme, your providers and models).")
    for name, cfg in old_mcp.items():
        if isinstance(cfg, dict):
            target_mcp[name] = cfg
    if old_mcp:
        notes.append(f"  [✓] Kept your {len(old_mcp)} MCP server(s): " + ", ".join(sorted(old_mcp)))

    browse_cfg = target_mcp.get("browse")
    if isinstance(browse_cfg, dict) and (
        "timeout" not in browse_cfg
        or browse_cfg.get("timeout") is None
        or (
            isinstance(browse_cfg.get("timeout"), (int, float))
            and not isinstance(browse_cfg.get("timeout"), bool)
        )
    ):
        browse_cfg["timeout"] = dict(BROWSE_MCP_TIMEOUT)

    if check_mcp_commands:
        for name, cfg in target_mcp.items():
            if isinstance(cfg, dict) and cfg.get("enabled", True) and not _mcp_runnable(cfg):
                cfg["enabled"] = False
                notes.append(f"  [i] MCP {name}: command not found, disabled (enable it after installing it).")

    atomic_write_json(target_path, data)
    return data, notes


def _provider_has_inline_key(pcfg: Any) -> bool:
    if not isinstance(pcfg, dict):
        return False
    for container in (pcfg, pcfg.get("options"), pcfg.get("settings")):
        if isinstance(container, dict):
            for key_name in ("apiKey", "api_key", "token"):
                val = container.get(key_name)
                if isinstance(val, str) and not is_placeholder_key(val):
                    return True
    return False


def _resolve_data_dir(config_dir: Path, home_dir: Path, environ: Mapping[str, str] | None) -> Path:
    paths_file = config_dir / "paths.json"
    if paths_file.is_file():
        with contextlib.suppress(OSError, ValueError):
            pdata = json.loads(paths_file.read_text(encoding="utf-8-sig"))
            if isinstance(pdata, dict) and isinstance(pdata.get("data"), str) and pdata["data"]:
                return Path(pdata["data"])
    src_env = os.environ if environ is None else environ
    xdg_data = src_env.get("XDG_DATA_HOME")
    if xdg_data:
        return Path(xdg_data) / "opencode"
    return home_dir / ".local" / "share" / "opencode"


def detect_configured_providers(
    config_dir: Path,
    *,
    home_dir: Path | None = None,
    environ: Mapping[str, str] | None = None,
    data_dir: Path | None = None,
) -> list[str]:
    """Return provider IDs configured via env/free-models.env, ~/.omniroute, opencode.json, or auth stores."""
    resolved_home = home_dir if home_dir is not None else Path.home()
    env_map = _effective_env(config_dir, environ)
    found: list[str] = []

    def add(prov: str) -> None:
        p = prov.strip()
        if p and p not in found and not is_retired_model(f"{p}/x", p):
            found.append(p)

    for env_key, provider_id in ENV_KEY_TO_PROVIDER:
        if env_map.get(env_key):
            if provider_id == "explabs":
                cooldown = _load_json_dict(config_dir / ".cooldown_state.json") or {}
                card_blocked = any(
                    isinstance(k, str)
                    and k.startswith("explabs/")
                    and isinstance(v, dict)
                    and re.search(r"card[_ ]required|402|payment", str(v.get("last_error") or ""), re.IGNORECASE)
                    for k, v in cooldown.items()
                )
                if card_blocked:
                    continue
            add(provider_id)

    if (resolved_home / ".omniroute").is_dir():
        add("omniroute")

    oc_path = config_dir / "opencode.json"
    if oc_path.is_file():
        with contextlib.suppress(OSError, ValueError):
            oc_cfg = json.loads(oc_path.read_text(encoding="utf-8-sig"))
            if isinstance(oc_cfg, dict):
                for pkey in ("providers", "provider"):
                    pblock = oc_cfg.get(pkey)
                    if isinstance(pblock, dict):
                        for pid, pcfg in pblock.items():
                            if not isinstance(pid, str) or not pid:
                                continue
                            if pid not in TEMPLATE_DEFAULT_PROVIDERS or _provider_has_inline_key(pcfg):
                                add(pid)
                model_refs: list[str] = []
                for field in ("model", "small_model"):
                    mval = oc_cfg.get(field)
                    if isinstance(mval, str) and "/" in mval:
                        model_refs.append(mval)
                agents = oc_cfg.get("agents")
                if isinstance(agents, dict):
                    for acfg in agents.values():
                        if isinstance(acfg, dict) and isinstance(acfg.get("model"), str) and "/" in acfg["model"]:
                            model_refs.append(acfg["model"])
                for mref in model_refs:
                    base = mref.strip().partition("#")[0]
                    prov = base.split("/", 1)[0]
                    if not prov:
                        continue
                    if prov not in TEMPLATE_DEFAULT_PROVIDERS:
                        add(prov)
                    elif prov == "omniroute" and (env_map.get("OMNIROUTE_API_KEY") or (resolved_home / ".omniroute").is_dir()):
                        add("omniroute")
                    elif prov == "openrouter" and env_map.get("OPENROUTER_API_KEY"):
                        add("openrouter")

    resolved_data = data_dir if data_dir is not None else _resolve_data_dir(config_dir, resolved_home, environ)
    auth_file = resolved_data / "auth.json"
    if auth_file.is_file():
        with contextlib.suppress(OSError, ValueError):
            auth_data = json.loads(auth_file.read_text(encoding="utf-8-sig"))
            if isinstance(auth_data, dict):
                for pid, info in auth_data.items():
                    if isinstance(pid, str) and pid and info:
                        add(pid)

    db_path = resolved_data / "opencode.db"
    if db_path.is_file():
        with contextlib.suppress(sqlite3.Error, OSError):
            con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2)
            try:
                rows = con.execute(
                    "SELECT integration_id FROM credential WHERE active = 1 AND integration_id IS NOT NULL"
                ).fetchall()
            finally:
                con.close()
            for (pid,) in rows:
                if isinstance(pid, str) and pid:
                    add(pid)

    return found


def _is_uncustomized_zenith_config(cfg: dict[str, Any], example: dict[str, Any]) -> bool:
    """Return True only when zenith-config.json matches untouched template defaults
    (including providers previously auto-appended onto the template prefix)."""
    if cfg == example:
        return True
    if "goModels" in cfg or "goBalanceOff" in cfg:
        return False
    for key in ("version", "routingProfile", "localModels", "nonFreeModels", "paidModels", "paidActions"):
        if cfg.get(key) != example.get(key):
            return False
    ex_provs = example.get("providers")
    cfg_provs = cfg.get("providers")
    if not isinstance(ex_provs, list) or not isinstance(cfg_provs, list):
        return False
    if cfg_provs[: len(ex_provs)] != ex_provs:
        return False
    if not all(isinstance(p, str) and p.strip() for p in cfg_provs):
        return False
    for opt_key in ("strongModels", "weakModels", "excludedModels"):
        val = cfg.get(opt_key, [])
        if val not in ([], example.get(opt_key, [])):
            return False
    extra_keys = set(cfg) - set(example)
    return not extra_keys


def sync_zenith_providers(
    config_dir: Path,
    *,
    fresh: bool = False,
    added_providers: Iterable[str] = (),
    home_dir: Path | None = None,
    environ: Mapping[str, str] | None = None,
    data_dir: Path | None = None,
) -> tuple[list[str], bool]:
    """Bootstrap or non-destructively update zenith-config.json providers without clobbering user edits."""
    example_path = config_dir / "zenith-config.example.json"
    target_path = config_dir / "zenith-config.json"

    default_example: dict[str, Any] = {
        "version": 1,
        "routingProfile": "subscription-saver",
        "providers": ["opencode", "nvidia"],
        "localModels": [],
        "nonFreeModels": [],
        "paidModels": [],
        "paidActions": [],
        "strongModels": [],
        "weakModels": [],
        "excludedModels": [],
        "cacheAwarePruning": True,
        "toolOutputCompression": True,
    }
    example_cfg = dict(default_example)
    if example_path.is_file():
        with contextlib.suppress(OSError, ValueError):
            loaded_ex = json.loads(example_path.read_text(encoding="utf-8-sig"))
            if isinstance(loaded_ex, dict):
                example_cfg = loaded_ex

    created = False
    if not target_path.exists():
        cfg = json.loads(json.dumps(example_cfg))
        created = True
        fresh = True
    else:
        try:
            loaded_cfg = json.loads(target_path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            return [], False
        if not isinstance(loaded_cfg, dict) or not isinstance(loaded_cfg.get("providers"), list):
            return [], False
        cfg = loaded_cfg

    uncustomized = fresh or _is_uncustomized_zenith_config(cfg, example_cfg)
    explicit_adds = [p.strip() for p in added_providers if isinstance(p, str) and p.strip()]
    if uncustomized:
        candidates = detect_configured_providers(
            config_dir, home_dir=home_dir, environ=environ, data_dir=data_dir
        )
        for p in explicit_adds:
            if p not in candidates:
                candidates.append(p)
        ex_excluded = example_cfg.get("excludedModels")
        if isinstance(ex_excluded, list) and cfg.get("excludedModels", []) == [] and ex_excluded:
            cfg["excludedModels"] = list(ex_excluded)
    else:
        candidates = explicit_adds

    providers: list[str] = [p for p in cfg.get("providers", []) if isinstance(p, str)]
    before = json.dumps(cfg, sort_keys=True)
    for prov in candidates:
        if prov and prov not in providers:
            providers.append(prov)
    cfg["providers"] = providers
    after = json.dumps(cfg, sort_keys=True)

    changed = created or (after != before)
    if changed:
        atomic_write_json(target_path, cfg)
    return providers, changed


def is_opencode_free_model(model_id: str) -> bool:
    base = model_id.strip().partition("#")[0]
    return bool(OPENCODE_FREE_MODEL_RE.match(base))


def _load_json_dict(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        loaded = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None
    return loaded if isinstance(loaded, dict) else None


def _timestamp_ms(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    val = float(value)
    return val * 1000.0 if val < 1e11 else val


def is_opencode_free_capped(
    config_dir: Path,
    *,
    now: float | None = None,
    zenith_cfg: Mapping[str, Any] | None = None,
) -> bool:
    """True when OpenCode Go or free-tier cap disables `opencode/*-free` models.
    Matches oclib.subscription_free_capped(): active fresh OpenCode Go state always
    caps `opencode/*-free` for config alignment so defaults never pin to dead free slots."""
    now_s = time.time() if now is None else float(now)
    now_ms = now_s * 1000.0
    _ = zenith_cfg

    sub = _load_json_dict(config_dir / "state" / "subscription.json")
    if sub is not None:
        free_info = sub.get("free")
        free_limited = isinstance(free_info, dict) and (
            free_info.get("limited") is True
            or (
                isinstance(free_info.get("percent"), (int, float))
                and not isinstance(free_info.get("percent"), bool)
                and float(free_info["percent"]) >= 100
            )
        )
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
            or free_limited
        ):
            return True

        checked_ms = _timestamp_ms(sub.get("checked"))
        fresh = checked_ms is not None and 0 <= now_ms - checked_ms <= 24 * 3600 * 1000
        models = sub.get("models")
        has_go_models = isinstance(models, list) and any(
            isinstance(m, str) and m.startswith("opencode-go/") for m in models
        )
        meters = sub.get("meters")
        has_go_meters = isinstance(meters, list) and len(meters) > 0
        meter_exhausted = False
        if isinstance(meters, list):
            for meter in meters:
                if not isinstance(meter, dict):
                    continue
                pct = meter.get("percent")
                pct_exhausted = (
                    isinstance(pct, (int, float))
                    and not isinstance(pct, bool)
                    and float(pct) >= 100
                )
                if not (meter.get("limited") is True or pct_exhausted):
                    continue
                resets_ms = _timestamp_ms(meter.get("resetsAt"))
                if resets_ms is None or resets_ms > now_ms:
                    meter_exhausted = True
                    break
        if fresh and (has_go_models or has_go_meters) and (meter_exhausted or sub.get("freeCapped") is not False):
            return True

    cooldown = _load_json_dict(config_dir / ".cooldown_state.json")
    if cooldown is not None:
        cooling_free = 0
        for model, info in cooldown.items():
            if not isinstance(model, str) or not is_opencode_free_model(model) or not isinstance(info, dict):
                continue
            until = info.get("cooldown_until")
            if isinstance(until, bool) or not isinstance(until, (int, float)) or float(until) <= now_s:
                continue
            cooling_free += 1
            if ACCOUNT_LIMIT_ERR_RE.search(str(info.get("last_error") or "")):
                return True
        if cooling_free >= 2:
            return True

    return False


def _is_go_meter_exhausted(config_dir: Path, *, now: float | None = None) -> bool:
    now_s = time.time() if now is None else float(now)
    now_ms = now_s * 1000.0
    sub = _load_json_dict(config_dir / "state" / "subscription.json")
    if sub is None:
        return False
    checked_ms = _timestamp_ms(sub.get("checked"))
    if checked_ms is None or checked_ms > now_ms or (now_ms - checked_ms) > 15 * 60_000:
        return False
    meters = sub.get("meters")
    if not isinstance(meters, list):
        return False
    for meter in meters:
        if not isinstance(meter, dict):
            continue
        pct = meter.get("percent")
        pct_out = isinstance(pct, (int, float)) and not isinstance(pct, bool) and float(pct) >= 100
        if not (meter.get("limited") is True or pct_out):
            continue
        resets_ms = _timestamp_ms(meter.get("resetsAt"))
        if resets_ms is None or resets_ms > now_ms:
            return True
    return False


def migrate_legacy_env_defaults(config_dir: Path) -> bool:
    """Comment out the legacy `.env.example` override block (NO_SKILL_ROUTER=1, NO_PLAYBOOKS=1, 6/6[/7])
    when matching the old template defaults, preserving every API key and 0600 permissions."""
    env_file = config_dir / "free-models.env"
    if not env_file.is_file():
        return False
    try:
        raw = env_file.read_text(encoding="utf-8")
    except OSError:
        return False
    parsed = parse_env_keys(raw)
    required_four = ("OPENCODE_NO_SKILL_ROUTER", "OPENCODE_NO_PLAYBOOKS", "OPENCODE_PRUNE_KEEP", "OPENCODE_PRUNE_CHUNK")
    if not all(parsed.get(k) == LEGACY_TEMPLATE_ENV_DEFAULTS[k] for k in required_four):
        return False
    silent_val = parsed.get("OPENCODE_SILENT_EVERY")
    if silent_val not in (None, "", LEGACY_TEMPLATE_ENV_DEFAULTS["OPENCODE_SILENT_EVERY"]):
        return False
    replacements = {
        "OPENCODE_NO_SKILL_ROUTER": "# OPENCODE_NO_SKILL_ROUTER=1",
        "OPENCODE_NO_PLAYBOOKS": "# OPENCODE_NO_PLAYBOOKS=1",
        "OPENCODE_PRUNE_KEEP": "# OPENCODE_PRUNE_KEEP=10",
        "OPENCODE_PRUNE_CHUNK": "# OPENCODE_PRUNE_CHUNK=10",
        "OPENCODE_SILENT_EVERY": "# OPENCODE_SILENT_EVERY=5",
    }
    new_lines: list[str] = []
    changed = False
    for line in raw.splitlines():
        stripped = line.strip()
        if stripped.startswith(("export ", "export\t")):
            stripped = stripped[7:].strip()
        m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$", stripped)
        if m and m.group(1) in replacements:
            new_lines.append(replacements[m.group(1)])
            changed = True
        else:
            new_lines.append(line)
    if not changed:
        return False
    updated = "\n".join(new_lines) + ("\n" if raw.endswith("\n") else "")
    tmp = env_file.parent / f".{env_file.name}.tmp.{os.getpid()}"
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(updated)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, env_file)
    if os.name != "nt":
        with contextlib.suppress(OSError):
            os.chmod(env_file, 0o600)
    return True


def _make_combo_model_entry(combo_name: str, index: int, model_str: str, existing: Mapping[str, Any] | None = None) -> dict[str, Any]:
    prov = model_str.split("/", 1)[0] if "/" in model_str else "unknown"
    slug = re.sub(r"[^a-z0-9]+", "-", model_str.lower()).strip("-")
    base: dict[str, Any] = dict(existing) if isinstance(existing, Mapping) else {}
    base["id"] = f"{combo_name}-model-{index}-{slug}"
    base.setdefault("kind", "model")
    base["model"] = model_str
    base["providerId"] = str(base.get("providerId") or prov)
    base.setdefault("weight", 0)
    return base


def reconcile_omniroute_combos(
    config_dir: Path,
    *,
    home_dir: Path | None = None,
    combos_file: Path | None = None,
    use_cli: bool = True,
) -> list[str]:
    """Non-destructively reconcile OmniRoute combos (strip retired models, add missing template
    fallbacks and missing combos such as `omni-vision`, while preserving user custom models & UUIDs)."""
    import subprocess
    import uuid
    from datetime import UTC, datetime

    resolved_home = home_dir if home_dir is not None else Path.home()
    cfile = combos_file
    if cfile is None:
        for cand in (config_dir / "omniroute-combos.json", ROOT / "omniroute-combos.json"):
            if cand.is_file():
                cfile = cand
                break
    if cfile is None or not cfile.is_file():
        return []
    try:
        raw_combos = json.loads(cfile.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return []
    if not isinstance(raw_combos, list):
        return []

    targets: list[dict[str, Any]] = []
    for item in raw_combos:
        if not isinstance(item, dict) or not isinstance(item.get("name"), str):
            continue
        cname = item["name"].strip()
        models = [
            str(m).strip()
            for m in (item.get("models") or [])
            if isinstance(m, str) and str(m).strip() and not is_retired_model(str(m))
        ]
        if cname and models:
            targets.append({
                "name": cname,
                "strategy": str(item.get("strategy") or "priority"),
                "models": models,
            })
    if not targets:
        return []

    reconciled: list[str] = []
    omni_db = resolved_home / ".omniroute" / "storage.sqlite"
    has_omni_cli = use_cli and shutil.which("omniroute") is not None

    if omni_db.is_file():
        try:
            con = sqlite3.connect(str(omni_db), timeout=10)
        except sqlite3.Error:
            con = None
        if con is not None:
            try:
                has_table = con.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='combos'"
                ).fetchone()
                if has_table:
                    rows = con.execute("SELECT id, name, data, sort_order FROM combos").fetchall()
                    by_name: dict[str, tuple[str, str, int]] = {
                        str(name): (str(cid), str(data_raw), int(sort_ord or 0))
                        for cid, name, data_raw, sort_ord in rows
                        if isinstance(name, str)
                    }
                    max_sort = max((info[2] for info in by_name.values()), default=0)
                    now_iso = datetime.now(UTC).isoformat().replace("+00:00", "Z")
                    target_names = {t["name"] for t in targets}

                    for t in targets:
                        cname = t["name"]
                        desired = t["models"]
                        strat = t["strategy"]
                        if cname in by_name:
                            cid, data_raw, _ = by_name[cname]
                            try:
                                parsed = json.loads(data_raw)
                            except ValueError:
                                parsed = {}
                            if not isinstance(parsed, dict):
                                parsed = {}
                            raw_models = parsed.get("models")
                            old_entries: list[Any] = raw_models if isinstance(raw_models, list) else []
                            kept_entries: list[tuple[str, Mapping[str, Any] | None]] = []
                            seen_models: set[str] = set()
                            had_retired = False
                            for entry in old_entries:
                                if isinstance(entry, Mapping):
                                    m_str = str(entry.get("model") or "").strip()
                                    p_str = str(entry.get("providerId") or "").strip()
                                    if not m_str or is_retired_model(m_str, p_str):
                                        had_retired = True
                                        continue
                                    if m_str not in seen_models:
                                        seen_models.add(m_str)
                                        kept_entries.append((m_str, entry))
                                elif isinstance(entry, str) and entry.strip():
                                    m_str = entry.strip()
                                    if is_retired_model(m_str):
                                        had_retired = True
                                        continue
                                    if m_str not in seen_models:
                                        seen_models.add(m_str)
                                        kept_entries.append((m_str, None))
                            added_missing = False
                            for dm in desired:
                                if dm not in seen_models:
                                    seen_models.add(dm)
                                    kept_entries.append((dm, None))
                                    added_missing = True
                            if had_retired or added_missing:
                                new_models = [
                                    _make_combo_model_entry(cname, idx, m_str, orig)
                                    for idx, (m_str, orig) in enumerate(kept_entries, start=1)
                                ]
                                parsed["name"] = cname
                                parsed["models"] = new_models
                                parsed.setdefault("strategy", strat)
                                parsed.setdefault("id", cid)
                                parsed["updatedAt"] = now_iso
                                con.execute(
                                    "UPDATE combos SET data = ?, updated_at = ? WHERE id = ?",
                                    (json.dumps(parsed, ensure_ascii=False), now_iso, cid),
                                )
                                reconciled.append(cname)
                        else:
                            max_sort += 1
                            new_id = str(uuid.uuid4())
                            payload = {
                                "name": cname,
                                "models": [
                                    _make_combo_model_entry(cname, idx, m_str)
                                    for idx, m_str in enumerate(desired, start=1)
                                ],
                                "strategy": strat,
                                "config": {},
                                "id": new_id,
                                "isHidden": False,
                                "sortOrder": max_sort,
                                "createdAt": now_iso,
                                "updatedAt": now_iso,
                                "version": 2,
                            }
                            con.execute(
                                "INSERT INTO combos (id, name, data, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                                (new_id, cname, json.dumps(payload, ensure_ascii=False), max_sort, now_iso, now_iso),
                            )
                            reconciled.append(cname)

                    # Also strip retired models from any non-template custom combos
                    for cname, (cid, data_raw, _) in by_name.items():
                        if cname in target_names:
                            continue
                        try:
                            parsed = json.loads(data_raw)
                        except ValueError:
                            continue
                        if not isinstance(parsed, dict) or not isinstance(parsed.get("models"), list):
                            continue
                        old_list = parsed["models"]
                        cleaned_list = [
                            e for e in old_list
                            if not (
                                (isinstance(e, Mapping) and is_retired_model(str(e.get("model") or ""), str(e.get("providerId") or "")))
                                or (isinstance(e, str) and is_retired_model(e))
                            )
                        ]
                        if cleaned_list and len(cleaned_list) != len(old_list):
                            parsed["models"] = cleaned_list
                            parsed["updatedAt"] = now_iso
                            con.execute(
                                "UPDATE combos SET data = ?, updated_at = ? WHERE id = ?",
                                (json.dumps(parsed, ensure_ascii=False), now_iso, cid),
                            )
                            reconciled.append(cname)

                    con.commit()
                    return reconciled
            except sqlite3.Error:
                pass
            finally:
                con.close()

    if has_omni_cli:
        existing_names: set[str] = set()
        with contextlib.suppress(OSError, subprocess.SubprocessError):
            res = subprocess.run(["omniroute", "combo", "list", "--output", "json"], capture_output=True, text=True, timeout=10, check=False)
            if not res.stdout.strip():
                res = subprocess.run(["omniroute", "combo", "list", "--json"], capture_output=True, text=True, timeout=10, check=False)
            raw_out = (res.stdout or "").strip()
            for cand in (raw_out, raw_out[raw_out.find("["):raw_out.rfind("]") + 1] if "[" in raw_out and "]" in raw_out else ""):
                if not cand:
                    continue
                with contextlib.suppress(ValueError):
                    parsed_cli = json.loads(cand)
                    items = parsed_cli if isinstance(parsed_cli, list) else (parsed_cli.get("combos", []) if isinstance(parsed_cli, dict) else [])
                    if isinstance(items, list):
                        existing_names.update(c["name"] for c in items if isinstance(c, dict) and isinstance(c.get("name"), str))
                        break
        for t in targets:
            if t["name"] in existing_names:
                continue
            with contextlib.suppress(OSError, subprocess.SubprocessError):
                c_res = subprocess.run(
                    ["omniroute", "combo", "create", t["name"], "--strategy", t["strategy"], "--models", ",".join(t["models"])],
                    capture_output=True,
                    text=True,
                    timeout=15,
                    check=False,
                )
                if c_res.returncode == 0:
                    reconciled.append(t["name"])
    return reconciled


def _load_cooling_models(config_dir: Path, *, now: float | None = None) -> set[str]:
    now_s = time.time() if now is None else float(now)
    cooldown = _load_json_dict(config_dir / ".cooldown_state.json")
    if cooldown is None:
        return set()
    cooling: set[str] = set()
    for model, info in cooldown.items():
        if not isinstance(model, str) or not isinstance(info, dict):
            continue
        until = info.get("cooldown_until")
        if not isinstance(until, bool) and isinstance(until, (int, float)) and float(until) > now_s:
            cooling.add(model)
            cooling.add(model.partition("#")[0])
    return cooling


def _model_matches_patterns(model_id: str, patterns: Iterable[Any]) -> bool:
    base = model_id.strip().partition("#")[0]
    for pat in patterns:
        if not isinstance(pat, str) or not pat.strip():
            continue
        p = pat.strip().partition("#")[0]
        if base == p or fnmatch.fnmatchcase(base, p):
            return True
    return False


def _declared_providers(oc_cfg: Mapping[str, Any] | None) -> dict[str, Any]:
    if not isinstance(oc_cfg, Mapping):
        return {}
    out: dict[str, Any] = {}
    for pkey in ("provider", "providers"):
        pblock = oc_cfg.get(pkey)
        if isinstance(pblock, Mapping):
            for pid, pcfg in pblock.items():
                if isinstance(pid, str) and pid:
                    out[pid] = pcfg
    return out


def _is_model_vision_capable(
    model_id: str,
    ladders: Mapping[str, Any] | None,
    oc_cfg: Mapping[str, Any] | None,
) -> bool:
    base = model_id.strip().partition("#")[0]
    if "/" not in base:
        return False
    prov, mid = base.split("/", 1)

    oc_providers = _declared_providers(oc_cfg)
    pcfg = oc_providers.get(prov)
    if isinstance(pcfg, Mapping):
        models = pcfg.get("models")
        if isinstance(models, Mapping):
            mcfg = models.get(mid)
            if isinstance(mcfg, Mapping):
                if isinstance(mcfg.get("attachment"), bool):
                    return mcfg["attachment"]
                caps = mcfg.get("capabilities")
                if isinstance(caps, Mapping) and isinstance(caps.get("vision"), bool):
                    return caps["vision"]
                mods = mcfg.get("modalities")
                if isinstance(mods, Mapping) and isinstance(mods.get("input"), list):
                    return "image" in mods["input"]

    meta = ladders.get("meta") if isinstance(ladders, Mapping) else None
    if isinstance(meta, Mapping):
        lookup_keys = [base]
        if prov == "omniroute" and "/" in mid:
            lookup_keys.append(mid)
        for key in lookup_keys:
            entry = meta.get(key)
            if isinstance(entry, Mapping):
                if isinstance(entry.get("attachment"), bool):
                    return entry["attachment"]
                if isinstance(entry.get("vision"), bool):
                    return entry["vision"]

    if NON_VISION_MODEL_RE.search(base):
        return False
    return bool(VISION_MODEL_RE.search(base))


def _is_model_authorized(
    model_id: str,
    *,
    env_map: Mapping[str, str],
    zenith_cfg: Mapping[str, Any] | None,
    oc_cfg: Mapping[str, Any] | None,
    free_capped: bool,
    cooling: set[str],
    allow_cooling: bool = False,
) -> bool:
    if not isinstance(model_id, str):
        return False
    base = model_id.strip().partition("#")[0]
    if "/" not in base:
        return False
    prov, _ = base.split("/", 1)
    if not prov or is_retired_model(base, prov):
        return False
    if not allow_cooling and (model_id in cooling or base in cooling):
        return False
    if free_capped and is_opencode_free_model(base):
        return False

    enabled_providers: set[str] | None = None
    if isinstance(zenith_cfg, Mapping):
        for blocked_key in ("excludedModels", "weakModels", "nonFreeModels"):
            blocked = zenith_cfg.get(blocked_key)
            if isinstance(blocked, list) and _model_matches_patterns(base, blocked):
                return False
        profile = str(zenith_cfg.get("routingProfile") or "subscription-saver")
        paid = zenith_cfg.get("paidModels")
        if profile in ("free-only", "subscription-saver") and isinstance(paid, list) and _model_matches_patterns(base, paid):
            return False
        raw_provs = zenith_cfg.get("providers")
        if isinstance(raw_provs, list) and raw_provs:
            enabled_providers = {p.strip() for p in raw_provs if isinstance(p, str) and p.strip()}
            if prov not in enabled_providers:
                return False

    oc_providers = _declared_providers(oc_cfg)
    if prov in PROVIDER_ENV_KEYS:
        if any(env_map.get(k) for k in PROVIDER_ENV_KEYS[prov]):
            return True
        return _provider_has_inline_key(oc_providers.get(prov))

    if prov == "opencode":
        return True
    if prov == "opencode-go":
        return enabled_providers is not None and "opencode-go" in enabled_providers
    return prov in oc_providers or (enabled_providers is not None and prov in enabled_providers)


def _vision_state_candidates(config_dir: Path, oc_providers: Mapping[str, Any]) -> list[str]:
    vision_state = _load_json_dict(config_dir / "state" / "vision-models.json")
    if not isinstance(vision_state, Mapping):
        return []
    models = vision_state.get("models")
    if not isinstance(models, Mapping):
        return []
    direct_provs = set(PROVIDER_ENV_KEYS) | set(oc_providers) | {"opencode", "opencode-go"}
    scored: list[tuple[float, str]] = []
    for raw_id, info in models.items():
        if not isinstance(raw_id, str) or not raw_id.strip():
            continue
        mid = raw_id.strip()
        if "/" in mid and mid.split("/", 1)[0] in direct_provs:
            full_id = mid
        else:
            full_id = f"omniroute/{mid}"
        avg = 0.0
        if isinstance(info, Mapping):
            runs = info.get("runs")
            if isinstance(runs, list):
                vals = [
                    float(r["score"]) for r in runs
                    if isinstance(r, Mapping)
                    and isinstance(r.get("score"), (int, float))
                    and not isinstance(r.get("score"), bool)
                ]
                if vals:
                    avg = sum(vals) / len(vals)
        scored.append((avg, full_id))
    scored.sort(key=lambda item: item[0], reverse=True)
    return [m for _, m in scored]


def resolve_best_model(
    config_dir: Path,
    category: str = "build",
    *,
    environ: Mapping[str, str] | None = None,
    ladders: Mapping[str, Any] | None = None,
    zenith_cfg: Mapping[str, Any] | None = None,
    oc_cfg: Mapping[str, Any] | None = None,
    now: float | None = None,
) -> str | None:
    """Resolve the best healthy, non-retired, authorized model for a category from ladders.json."""
    ladders_data = ladders if ladders is not None else (_load_json_dict(config_dir / "ladders.json") or {})
    z_cfg = zenith_cfg if zenith_cfg is not None else _load_json_dict(config_dir / "zenith-config.json")
    oc_data = oc_cfg if oc_cfg is not None else _load_json_dict(config_dir / "opencode.json")
    env_map = _effective_env(config_dir, environ)
    free_capped = is_opencode_free_capped(config_dir, now=now, zenith_cfg=z_cfg)
    cooling = _load_cooling_models(config_dir, now=now)

    cats = ladders_data.get("categories")
    cat_map: Mapping[str, Any] = cats if isinstance(cats, Mapping) else {}
    cat_order = CATEGORY_FALLBACKS.get(category, (category, "build", "explore", "quick"))

    candidates: list[str] = []
    seen: set[str] = set()

    def add_candidate(raw: Any) -> None:
        if isinstance(raw, str):
            m = raw.strip()
            if m and m not in seen:
                seen.add(m)
                candidates.append(m)

    if category == "vision":
        for item in cat_map.get("vision", []) if isinstance(cat_map.get("vision"), list) else []:
            add_candidate(item)
        for item in _vision_state_candidates(config_dir, _declared_providers(oc_data)):
            add_candidate(item)
        for cat_name in cat_order:
            if cat_name == "vision":
                continue
            entries = cat_map.get(cat_name)
            if isinstance(entries, list):
                for item in entries:
                    add_candidate(item)
    else:
        for cat_name in cat_order:
            entries = cat_map.get(cat_name)
            if isinstance(entries, list):
                for item in entries:
                    add_candidate(item)

    # Installing a provider key is not permission to spend on background/default slots
    # unless the user explicitly selected `paid-first` with authorized paidActions.
    meta = ladders_data.get("meta")
    prices = meta if isinstance(meta, dict) else {}
    policy = dict(z_cfg or {})
    profile = str(policy.get("routingProfile") or "subscription-saver")
    raw_paid_actions = policy.get("paidActions")
    paid_actions: list[Any] = raw_paid_actions if isinstance(raw_paid_actions, list) else []
    slot_action = "default" if category == "build" else ("chore" if category in ("quick", "explore") else "subagent")
    if profile == "paid-first" and slot_action in paid_actions:
        go_out = _is_go_meter_exhausted(config_dir, now=now)
        paid_cats = (ladders_data.get("paid") or {}).get("categories") if isinstance(ladders_data.get("paid"), Mapping) else {}
        paid_raw: list[str] = []
        if category == "quick":
            for gm in policy.get("goEconomy") or []:
                if isinstance(gm, str):
                    paid_raw.append(gm)
            for pm in policy.get("paidModels") or []:
                if isinstance(pm, str) and re.search(r"\b(?:flash|mini|nano|haiku|lite|fast)\b", pm, re.IGNORECASE):
                    paid_raw.append(pm)
        for key_name in ("paidModels", "goModels"):
            for pm in policy.get(key_name) or []:
                if isinstance(pm, str):
                    paid_raw.append(pm)
        if isinstance(paid_cats, Mapping):
            for pm in paid_cats.get(category) or []:
                if isinstance(pm, str):
                    paid_raw.append(pm)
            if category != "build":
                for pm in paid_cats.get("build") or []:
                    if isinstance(pm, str):
                        paid_raw.append(pm)
        seen_paid: set[str] = set()
        for pcand in paid_raw:
            pclean = pcand.strip()
            if not pclean or pclean in seen_paid:
                continue
            seen_paid.add(pclean)
            if go_out and pclean.startswith("opencode-go/"):
                continue
            if not oclib.is_paid_model(pclean, policy, cfg=dict(oc_data) if isinstance(oc_data, Mapping) else None, ladders=dict(ladders_data)):
                continue
            if not oclib.route_allowed(pclean, slot_action, policy):
                continue
            if not _is_model_authorized(
                pclean,
                env_map=env_map,
                zenith_cfg=z_cfg,
                oc_cfg=oc_data,
                free_capped=free_capped,
                cooling=cooling,
                allow_cooling=False,
            ):
                continue
            if category == "vision" and not _is_model_vision_capable(pclean, ladders_data, oc_data):
                continue
            return pclean

    for allow_cooling in (False, True):
        for skip_heavy_quick in ((True, False) if category == "quick" else (False,)):
            for cand in candidates:
                if skip_heavy_quick and HEAVY_QUICK_MODEL_RE.search(cand):
                    continue
                if not oclib.is_free(cand, policy) or oclib.has_positive_price(cand, prices):
                    continue
                if not _is_model_authorized(
                    cand,
                    env_map=env_map,
                    zenith_cfg=z_cfg,
                    oc_cfg=oc_data,
                    free_capped=free_capped,
                    cooling=cooling,
                    allow_cooling=allow_cooling,
                ):
                    continue
                if category == "vision" and not _is_model_vision_capable(cand, ladders_data, oc_data):
                    continue
                return cand
    return None


def resolve_category_models(
    config_dir: Path,
    *,
    environ: Mapping[str, str] | None = None,
    now: float | None = None,
) -> dict[str, str | None]:
    """Resolve best healthy, non-retired, authorized models for build/quick/explore/review/vision."""
    ladders_data = _load_json_dict(config_dir / "ladders.json") or {}
    z_cfg = _load_json_dict(config_dir / "zenith-config.json")
    oc_data = _load_json_dict(config_dir / "opencode.json")
    return {
        cat: resolve_best_model(
            config_dir,
            cat,
            environ=environ,
            ladders=ladders_data,
            zenith_cfg=z_cfg,
            oc_cfg=oc_data,
            now=now,
        )
        for cat in ("build", "quick", "explore", "review", "vision")
    }


def _template_default_models(config_dir: Path) -> dict[str, str]:
    tpl_data = _load_json_dict(config_dir / "opencode.json.template")
    if tpl_data is None:
        return {}
    defaults: dict[str, str] = {}
    for field in ("model", "small_model"):
        val = tpl_data.get(field)
        if isinstance(val, str) and val.strip():
            defaults[field] = val.strip()
    agents = tpl_data.get("agents")
    if isinstance(agents, Mapping):
        for sub in ("title", "compaction"):
            scfg = agents.get(sub)
            if isinstance(scfg, Mapping) and isinstance(scfg.get("model"), str) and scfg["model"].strip():
                defaults[f"agents.{sub}"] = scfg["model"].strip()
    return defaults


def align_opencode_models(
    config_dir: Path,
    *,
    environ: Mapping[str, str] | None = None,
    now: float | None = None,
) -> bool:
    """Dynamically align opencode.json default/small/title/compaction models using ladders.json + policy + env."""
    oc_path = config_dir / "opencode.json"
    oc_cfg = _load_json_dict(oc_path)
    if oc_cfg is None:
        return False

    ladders_data = _load_json_dict(config_dir / "ladders.json") or {}
    z_cfg = _load_json_dict(config_dir / "zenith-config.json")
    env_map = _effective_env(config_dir, environ)
    free_capped = is_opencode_free_capped(config_dir, now=now, zenith_cfg=z_cfg)
    cooling = _load_cooling_models(config_dir, now=now)
    tpl_defaults = _template_default_models(config_dir)

    resolved = {
        cat: resolve_best_model(
            config_dir,
            cat,
            environ=environ,
            ladders=ladders_data,
            zenith_cfg=z_cfg,
            oc_cfg=oc_cfg,
            now=now,
        )
        for cat in ("build", "quick", "explore")
    }
    cats = ladders_data.get("categories")
    cat_map: Mapping[str, Any] = cats if isinstance(cats, Mapping) else {}

    agents = oc_cfg.get("agents")
    slot_values: list[str] = []
    for f in ("model", "small_model"):
        v = oc_cfg.get(f)
        if isinstance(v, str) and v.strip():
            slot_values.append(v.strip())
    if isinstance(agents, Mapping):
        for sub in ("title", "compaction"):
            scfg = agents.get(sub)
            if isinstance(scfg, Mapping) and isinstance(scfg.get("model"), str) and scfg["model"].strip():
                slot_values.append(scfg["model"].strip())
    uniform_free_template = (
        not tpl_defaults
        and len(slot_values) >= 2
        and len(set(slot_values)) == 1
        and is_opencode_free_model(slot_values[0])
    )

    z_policy = dict(z_cfg) if isinstance(z_cfg, Mapping) else {}
    paid_first_align = z_policy.get("routingProfile") == "paid-first"
    paid_cats_align = (
        (ladders_data.get("paid") or {}).get("categories")
        if isinstance(ladders_data.get("paid"), Mapping)
        else {}
    )
    all_free_ladder_models: set[str] = set()
    for arr in cat_map.values():
        if isinstance(arr, list):
            for item in arr:
                if isinstance(item, str) and item.strip():
                    all_free_ladder_models.add(item.strip())
                    all_free_ladder_models.add(item.strip().partition("#")[0])

    def _ranks_better(best: str, cur: str, category: str) -> bool:
        if paid_first_align and isinstance(paid_cats_align, Mapping):
            p_entries = paid_cats_align.get(category) or paid_cats_align.get("build")
            if isinstance(p_entries, list) and best in p_entries:
                if cur not in p_entries:
                    return True
                return p_entries.index(best) < p_entries.index(cur)
        entries = cat_map.get(category)
        if not isinstance(entries, list):
            return best != cur
        try:
            best_idx = entries.index(best)
        except ValueError:
            return False
        try:
            cur_idx = entries.index(cur)
        except ValueError:
            return True
        return best_idx < cur_idx

    def _should_replace(cur: Any, category: str, default_key: str, best: str | None) -> bool:
        if not best:
            return False
        if not isinstance(cur, str) or not cur.strip():
            return True
        cur_s = cur.strip()
        if cur_s == best:
            return False
        if is_retired_model(cur_s):
            return True
        if free_capped and is_opencode_free_model(cur_s):
            return True
        if not _is_model_authorized(
            cur_s,
            env_map=env_map,
            zenith_cfg=z_cfg,
            oc_cfg=oc_cfg,
            free_capped=free_capped,
            cooling=cooling,
            allow_cooling=True,
        ):
            return True
        cur_base = cur_s.partition("#")[0]
        if (cur_s in cooling or cur_base in cooling) and best not in cooling and best.partition("#")[0] not in cooling:
            return True
        is_template_val = (default_key in tpl_defaults and cur_s == tpl_defaults[default_key]) or uniform_free_template
        if (
            paid_first_align
            and oclib.is_paid_model(best, z_policy, cfg=dict(oc_cfg), ladders=dict(ladders_data))
            and oclib.is_free(cur_s, z_policy)
            and (is_template_val or default_key != "model" or cur_s in all_free_ladder_models or cur_base in all_free_ladder_models)
        ):
            return True
        if is_template_val:
            return _ranks_better(best, cur_s, category)
        return False

    changed = False
    for field, category in (("model", "build"), ("small_model", "quick")):
        if field not in oc_cfg:
            continue
        best = resolved.get(category)
        if _should_replace(oc_cfg.get(field), category, field, best) and best is not None:
            oc_cfg[field] = best
            changed = True

    if isinstance(agents, dict):
        for sub, category in (("title", "quick"), ("compaction", "explore")):
            sub_cfg = agents.get(sub)
            if not isinstance(sub_cfg, dict) or "model" not in sub_cfg:
                continue
            best = resolved.get(category)
            if _should_replace(sub_cfg.get("model"), category, f"agents.{sub}", best) and best is not None:
                sub_cfg["model"] = best
                changed = True

    if changed:
        atomic_write_json(oc_path, oc_cfg)
    return changed


def _cli(argv: list[str]) -> int:
    for stream in (sys.stdout, sys.stderr):
        reconf = getattr(stream, "reconfigure", None)
        if callable(reconf):
            with contextlib.suppress(OSError, ValueError):
                reconf(errors="replace")

    if len(argv) == 2 and not argv[1].startswith("-"):
        copy_bundle(ROOT, Path(argv[1]))
        return 0

    parser = argparse.ArgumentParser(description="Deploy OpenCode Zenith bundle and sync configuration.")
    parser.add_argument("target", nargs="?", help="Target OpenCode configuration directory")
    parser.add_argument("--merge-opencode", metavar="CONFIG_DIR", help="Render opencode.json.template and merge user settings")
    parser.add_argument("--backup-json", default="", help="Optional backup opencode.json path for merge fallback")
    parser.add_argument("--windows", action="store_true", help="Apply Windows path/python normalization when rendering opencode.json")
    parser.add_argument("--sync-providers", metavar="CONFIG_DIR", help="Bootstrap or sync zenith-config.json configured providers")
    parser.add_argument("--fresh-zenith-config", action="store_true", help="Treat zenith-config.json as freshly bootstrapped")
    parser.add_argument("--added-providers", default="", help="Comma-separated providers explicitly added during setup")
    parser.add_argument("--align-models", action="store_true", help="Align opencode.json models with configured API keys")
    parser.add_argument("--reconcile-combos", action="store_true", help="Reconcile OmniRoute combos and migrate legacy template env defaults")
    parser.add_argument("--print-env", metavar="CONFIG_DIR", help="Print validated non-placeholder KEY=VALUE entries from free-models.env")
    args = parser.parse_args(argv[1:])

    if args.print_env:
        env_file = Path(args.print_env) / "free-models.env"
        if env_file.is_file():
            with contextlib.suppress(OSError):
                for k, v in parse_env_keys(env_file.read_text(encoding="utf-8", errors="replace")).items():
                    if re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", k) and not any(ch in v for ch in ("\r", "\n", "\x00", '"')):
                        print(f"{k}={v}")
        return 0

    if args.merge_opencode:
        cfg_dir = Path(args.merge_opencode)
        backup = Path(args.backup_json) if args.backup_json else None
        _, notes = render_and_merge_opencode_json(cfg_dir, backup, windows=args.windows)
        for line in notes:
            print(line)
        return 0

    if args.sync_providers:
        cfg_dir = Path(args.sync_providers)
        if migrate_legacy_env_defaults(cfg_dir):
            print("  [✓] Migrated legacy template flags in free-models.env (enabled Skill Router, Playbooks & 10/10 pruning).")
        added = [p.strip() for p in args.added_providers.split(",") if p.strip()]
        providers, changed = sync_zenith_providers(
            cfg_dir,
            fresh=args.fresh_zenith_config,
            added_providers=added,
        )
        if changed:
            print("  [✓] Enabled configured providers in zenith-config.json: " + ", ".join(providers))
        if args.reconcile_combos:
            updated_combos = reconcile_omniroute_combos(cfg_dir)
            if updated_combos:
                print("  [✓] Reconciled OmniRoute combos: " + ", ".join(updated_combos))
        if args.align_models and align_opencode_models(cfg_dir):
            print("  [✓] Aligned default models with configured provider keys.")
        return 0

    if args.reconcile_combos and args.target:
        cfg_dir = Path(args.target)
        migrate_legacy_env_defaults(cfg_dir)
        updated_combos = reconcile_omniroute_combos(cfg_dir)
        if updated_combos:
            print("  [✓] Reconciled OmniRoute combos: " + ", ".join(updated_combos))
        return 0

    if args.target:
        copy_bundle(ROOT, Path(args.target))
        return 0

    parser.print_help(sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(_cli(sys.argv))
