"""Offline release checks. Requires PyYAML. Never evaluate command bodies or print config values."""
from __future__ import annotations

import fnmatch
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

import yaml

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config"
if str(CONFIG) not in sys.path:
    sys.path.insert(0, str(CONFIG))

import deploy_bundle

errors: list[str] = []


def check(ok: object, label: object) -> None:
    if not ok:
        errors.append(str(label))


def validate_docs() -> None:
    command_docs = {ROOT / "README.md", ROOT / "docs/skills-catalog.md"}
    docs = [
        ROOT / "README.md",
        ROOT / "docs/skills-catalog.md",
        ROOT / "docs/GUIDE.md",
        CONFIG / "HARNESS.md",
        CONFIG / "AGENTS.md",
        CONFIG / "CONNECTORS.md",
        CONFIG / "docs/FULL_DIRECTIVE.md",
    ]
    count = 0
    for file in docs:
        check(file.is_file(), f"missing doc: {file.relative_to(ROOT)}")
        if not file.is_file():
            continue
        text = file.read_text(encoding="utf-8")
        stripped = re.sub(r"```.*?```", "", text, flags=re.DOTALL)
        for href in re.findall(r"\]\(([^)\s]+)\)", stripped):
            if re.match(r"^\w+:", href):
                continue
            count += 1
            path, _, fragment = unquote(href).partition("#")
            target = file.parent / path if path else file
            check(target.exists(), f"{file.name}: {href}")
            if fragment and target.is_file():
                body = target.read_text(encoding="utf-8")
                ids = set(re.findall(r'<a (?:id|name)="([^"]+)"', body))
                for title in re.findall(r"^#+ (.+)$", body, re.MULTILINE):
                    slug = re.sub(r"[^\w -]", "", title.lower()).replace(" ", "-")
                    ids.add(slug)
                    ids.add(slug.strip("-"))
                check(fragment in ids, f"{file.name}: {href}")
        if file in command_docs:
            for command in (CONFIG / "commands").glob("*.md"):
                check(f"/{command.stem}" in text, f"{file.name}: /{command.stem}")
    print("internal link occurrences:", count)


def validate_template_and_plugins() -> None:
    tpl_path = CONFIG / "opencode.json.template"
    escaped = json.dumps(str(CONFIG))[1:-1]
    rendered = tpl_path.read_text(encoding="utf-8").replace("{{CONFIG_DIR}}", escaped)
    data = json.loads(rendered)

    mcp_servers = (data.get("mcp") or {}).get("servers") or {}
    check(isinstance(mcp_servers, dict) and bool(mcp_servers), "opencode.json.template: mcp.servers")
    if isinstance(mcp_servers, dict):
        for name, scfg in mcp_servers.items():
            if not isinstance(scfg, dict) or scfg.get("type") != "local":
                continue
            cmd = scfg.get("command") or []
            for token in cmd if isinstance(cmd, list) else [str(cmd)]:
                tok = str(token)
                if tok.startswith(str(CONFIG)):
                    check(Path(tok).is_file(), f"opencode.json.template mcp.{name}: {tok}")

    for pkey in ("plugin", "plugins"):
        plist = data.get(pkey)
        if isinstance(plist, list):
            for entry in plist:
                s = str(entry)
                if s.startswith((".", "/", str(CONFIG))):
                    p = Path(s) if Path(s).is_absolute() else (CONFIG / s)
                    check(p.exists(), f"opencode.json.template {pkey}: {s}")

    providers = data.get("providers") or {}
    if isinstance(providers, dict):
        for pid, pcfg in providers.items():
            check(not deploy_bundle.is_retired_model(f"{pid}/x", str(pid)), f"retired provider in template: {pid}")
            models = pcfg.get("models") if isinstance(pcfg, dict) else None
            if isinstance(models, dict):
                for mid in models:
                    check(
                        not deploy_bundle.is_retired_model(str(mid), str(pid)),
                        f"retired model in opencode.json.template: {pid}/{mid}",
                    )

    plugins_dir = CONFIG / "plugins"
    plugin_count = 0
    for item in sorted(plugins_dir.iterdir()):
        if item.name.startswith(".") or item.name in ("node_modules", "package.json"):
            continue
        plugin_count += 1
        if item.is_file():
            check(item.suffix in (".js", ".mjs", ".ts"), f"plugins/{item.name}: unexpected file type")
        elif item.is_dir():
            has_entry = any((item / cand).is_file() for cand in ("index.js", "index.mjs", "index.ts"))
            pkg = item / "package.json"
            if not has_entry and pkg.is_file():
                pmeta = json.loads(pkg.read_text(encoding="utf-8"))
                entry_rel = pmeta.get("module") or pmeta.get("main") or ""
                has_entry = bool(entry_rel) and (item / str(entry_rel)).is_file()
            check(has_entry, f"plugins/{item.name}: missing entry point")
    check(plugin_count >= 11, f"plugins count too low: {plugin_count}")


def validate_installers_and_commands() -> None:
    install_sh = (ROOT / "install.sh").read_text(encoding="utf-8")
    uninstall_sh = (ROOT / "uninstall.sh").read_text(encoding="utf-8")
    install_ps1 = (ROOT / "windows/install.ps1").read_text(encoding="utf-8")

    # 1. Every executable in config/bin/* must be symlinked by install.sh, cleaned by uninstall.sh,
    #    and covered by windows/install.ps1 .cmd shim generation.
    check("Get-ChildItem -Path $binDir -File" in install_ps1, "windows/install.ps1: config/bin/*.cmd shim loop")
    bin_names: set[str] = set()
    for tool in sorted((CONFIG / "bin").iterdir()):
        if tool.name.startswith(".") or tool.is_dir():
            continue
        bin_names.add(tool.name)
        check(re.search(rf"\b{re.escape(tool.name)}\b", install_sh), f"install.sh missing bin/{tool.name}")
        check(re.search(rf"\b{re.escape(tool.name)}\b", uninstall_sh), f"uninstall.sh missing bin/{tool.name}")

    # 2. Every zenith-*:zenith_*.py pair in install.sh must exist in config/scripts, uninstall.sh, and windows/install.ps1.
    sh_pairs = dict(re.findall(r'"(zenith-[\w-]+):(zenith_[\w]+\.py)"', install_sh))
    un_pairs = dict(re.findall(r'"(zenith-[\w-]+):(zenith_[\w]+\.py)"', uninstall_sh))
    ps_pairs = dict(re.findall(r"'(zenith-[\w-]+)\.cmd'\s*=\s*'(zenith_[\w]+\.py)'", install_ps1))
    check(bool(sh_pairs), "install.sh: zenith-* script mappings")
    check(sh_pairs == un_pairs, f"install.sh vs uninstall.sh zenith-* mismatch: {sh_pairs} != {un_pairs}")
    check(sh_pairs == ps_pairs, f"install.sh vs windows/install.ps1 zenith-*.cmd mismatch: {sh_pairs} != {ps_pairs}")
    for cli_name, script_name in sh_pairs.items():
        check((CONFIG / "scripts" / script_name).is_file(), f"{cli_name} -> missing config/scripts/{script_name}")

    # 3. Validate script and CLI targets referenced inside config/commands/*.md.
    known_zenith_clis = bin_names | set(sh_pairs)
    for cmd_doc in sorted((CONFIG / "commands").glob("*.md")):
        body = cmd_doc.read_text(encoding="utf-8")
        for rel_py in re.findall(r"~/\.config/opencode/([\w./-]+\.py)", body):
            check((CONFIG / rel_py).is_file(), f"commands/{cmd_doc.name}: missing {rel_py}")
        for zcli in re.findall(r"\b(zenith-[a-z0-9-]+)(?!\.json)\b", body):
            if zcli in ("zenith-free-fallback", "zenith-node"):
                continue
            check(zcli in known_zenith_clis, f"commands/{cmd_doc.name}: unknown CLI {zcli}")

    # 4. Systemd unit parity across systemd/, install.sh, and uninstall.sh.
    for unit_path in sorted((ROOT / "systemd").iterdir()):
        if unit_path.suffix not in (".service", ".timer"):
            continue
        uname = unit_path.name
        check(uname in install_sh, f"install.sh missing systemd/{uname}")
        check(uname in uninstall_sh, f"uninstall.sh missing systemd/{uname}")
        if unit_path.suffix == ".timer":
            svc = unit_path.with_suffix(".service")
            check(svc.is_file(), f"systemd/{uname}: missing matching {svc.name}")

    # 5. Ensure no deploy_bundle.PRIVATE runtime/log/credential/db/vault files are tracked in git under config/.
    tracked_cfg = subprocess.check_output(["git", "ls-files", "-z", "config"], cwd=ROOT).decode().split("\0")
    for rel in tracked_cfg:
        if not rel:
            continue
        parts = Path(rel).parts[1:]  # relative to config/
        if parts and parts[0] == "vendor":
            continue
        leaked = any(
            any(fnmatch.fnmatch(seg, pat) for pat in deploy_bundle.PRIVATE)
            for seg in parts
        )
        check(not leaked, f"tracked private/runtime artifact in git: {rel}")


def inventory(config: Path, skills) -> set[str]:
    names: set[str] = set()
    for group, files in (
        ("skills", skills),
        ("commands", (config / "commands").glob("*.md")),
        ("agents", (config / "agents").glob("*.md")),
    ):
        count = 0
        for f in files:
            count += 1
            text = f.read_text(encoding="utf-8-sig")
            name = f.parent.name if group == "skills" else f.stem
            match = re.match(r"^---\n(.*?)\n---(?:\n|$)", text, re.DOTALL)
            try:
                meta = yaml.safe_load(match[1]) if match else None
            except yaml.YAMLError:
                meta = None
            if not isinstance(meta, dict) or not meta.get("description"):
                errors.append(f"{group}/{name}: invalid header")
                continue
            if group == "skills":
                check(meta.get("name") == name and name not in names, name)
                names.add(name)
            if group == "commands" and meta.get("agent"):
                check((config / "agents" / (str(meta["agent"]) + ".md")).exists(), name)
        print(group, count)
    retired = {s.partition("#")[0].strip() for s in (config / "retired-skills.txt").read_text(encoding="utf-8").splitlines()}
    routes = set(json.loads((config / "skill-routes.json").read_text(encoding="utf-8"))["routes"])
    check(not (retired & names), "retired skill still active")
    check(routes <= names, "unresolved skill routes")
    return names


def main() -> int:
    files = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0")
    count = 0
    for name in files:
        if not name:
            continue
        f = ROOT / name
        if f.suffix not in (".json", ".yaml", ".yml") and name != "config/opencode.json.template":
            continue
        count += 1
        try:
            if f.suffix in (".yaml", ".yml"):
                list(yaml.safe_load_all(f.read_text(encoding="utf-8")))
            else:
                json.loads(f.read_text(encoding="utf-8"))
        except (ValueError, yaml.YAMLError, OSError):
            errors.append(f"invalid: {name}")
    print("JSON/YAML/template files:", count)
    names = inventory(CONFIG, (CONFIG / "skills").glob("*/SKILL.md"))
    catalog = (ROOT / "docs/skills-catalog.md").read_text(encoding="utf-8")
    check(set(re.findall(r'id="skill-([\w-]+)"', catalog)) == names, "catalog anchors")
    validate_docs()
    validate_template_and_plugins()
    validate_installers_and_commands()
    if "--installed" in sys.argv:
        config = Path.home() / ".config/opencode"
        vault = Path.home() / ".agent-vault"
        installed = inventory(config, (vault / "skills").glob("*/*/SKILL.md"))
        check(names <= installed, "missing bundled skills")
        index = (vault / "INDEX.md").read_text(encoding="utf-8")
        for folder in (vault / "skills").iterdir():
            actual = sorted(p.parent.name for p in folder.glob("*/SKILL.md"))
            if actual:
                check(
                    f"**`{folder.name}/`** ({len(actual)}): " + ", ".join(actual) in index,
                    f"index: {folder.name}",
                )
        core = list((vault / "skills/core").glob("*/SKILL.md"))
        check(len(core) == 8, "core count")
        for path in core:
            live = config / "skills" / path.parent.name / "SKILL.md"
            check(live.is_file() and live.read_bytes() == path.read_bytes(), path.parent.name)
    print("errors:", len(errors))
    for error in errors:
        print(error)
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
