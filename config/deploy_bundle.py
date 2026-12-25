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
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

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
        return [v for v in value if not (isinstance(v, str) and is_retired_model(v))]
    if isinstance(value, dict):
        return {
            k: _strip_retired(v) for k, v in value.items()
            if not (isinstance(k, str) and "/" in k and is_retired_model(k))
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
        elif isinstance(val, dict) and isinstance(merged[key], dict) and key in ("categories", "settings"):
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
            val = qmatch.group(1) if qmatch else raw_val.strip('"')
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
    if "nemotron-3-ultra-550b-a55b" in base:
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
            "timeout": 60000,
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
    """Return True only when zenith-config.json matches untouched template defaults."""
    if cfg == example:
        return True
    if "goModels" in cfg or "goBalanceOff" in cfg:
        return False
    for key in ("version", "routingProfile", "providers", "localModels", "nonFreeModels", "paidModels", "paidActions"):
        if cfg.get(key) != example.get(key):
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
        "providers": ["opencode", "nvidia", "explabs"],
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


def align_opencode_models(
    config_dir: Path,
    *,
    environ: Mapping[str, str] | None = None,
) -> bool:
    """Align opencode.json default/title/compaction models with configured free/gateway keys."""
    oc_path = config_dir / "opencode.json"
    if not oc_path.is_file():
        return False
    try:
        oc_cfg = json.loads(oc_path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return False
    if not isinstance(oc_cfg, dict):
        return False

    env_map = _effective_env(config_dir, environ)
    has_nv = bool(env_map.get("NVIDIA_API_KEY"))
    has_or = bool(env_map.get("OPENROUTER_API_KEY"))
    has_omni = bool(env_map.get("OMNIROUTE_API_KEY"))
    fallback_model = (
        "openrouter/nvidia/nemotron-3.5-super-vl:free"
        if has_or
        else "opencode/muse-ember-1.1-free"
    )

    changed = False
    for field in ("model", "small_model"):
        cur = oc_cfg.get(field)
        if not isinstance(cur, str):
            continue
        if is_retired_model(cur) or (not has_nv and cur.startswith("nvidia/")) or (not has_omni and cur.startswith("omniroute/")):
            oc_cfg[field] = fallback_model
            changed = True

    agents = oc_cfg.setdefault("agents", {})
    if isinstance(agents, dict):
        if has_omni:
            title_cfg = agents.get("title")
            if isinstance(title_cfg, dict) and title_cfg.get("model") == "opencode/muse-ember-1.1-free":
                title_cfg["model"] = "omniroute/omni-quick"
                changed = True
            comp_cfg = agents.get("compaction")
            if isinstance(comp_cfg, dict) and comp_cfg.get("model") == "opencode/muse-ember-1.1-free":
                comp_cfg["model"] = "omniroute/omni-explore"
                changed = True
        else:
            for sub in ("title", "compaction"):
                sub_cfg = agents.get(sub)
                if isinstance(sub_cfg, dict):
                    sub_m = str(sub_cfg.get("model", ""))
                    if sub_m.startswith("omniroute/") or is_retired_model(sub_m):
                        sub_cfg["model"] = fallback_model
                        changed = True

    if changed:
        atomic_write_json(oc_path, oc_cfg)
    return changed


def _cli(argv: list[str]) -> int:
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
    args = parser.parse_args(argv[1:])

    if args.merge_opencode:
        cfg_dir = Path(args.merge_opencode)
        backup = Path(args.backup_json) if args.backup_json else None
        _, notes = render_and_merge_opencode_json(cfg_dir, backup, windows=args.windows)
        for line in notes:
            print(line)
        return 0

    if args.sync_providers:
        cfg_dir = Path(args.sync_providers)
        added = [p.strip() for p in args.added_providers.split(",") if p.strip()]
        if args.align_models and align_opencode_models(cfg_dir):
            print("  [✓] Aligned default models with configured provider keys.")
        providers, changed = sync_zenith_providers(
            cfg_dir,
            fresh=args.fresh_zenith_config,
            added_providers=added,
        )
        if changed:
            print("  [✓] Enabled configured providers in zenith-config.json: " + ", ".join(providers))
        return 0

    if args.target:
        copy_bundle(ROOT, Path(args.target))
        return 0

    parser.print_help(sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(_cli(sys.argv))
