"""Offline release checks. Requires PyYAML. Never evaluate command bodies or print config values."""
from __future__ import annotations

import fnmatch
import json
import os
import re
import shutil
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

VALID_ROUTING_PROFILES = frozenset({
    "free-only",
    "subscription-saver",
    "balanced",
    "maximum-quality",
    "paid-first",
    "custom",
})
BROWSE_TIMEOUT_KEYS = ("startup", "catalog", "execution")
MIN_PLUGINS = 12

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


def _is_valid_browse_timeout(val: object) -> bool:
    return isinstance(val, dict) and all(
        isinstance(val.get(k), int) and not isinstance(val.get(k), bool) and val[k] > 0
        for k in BROWSE_TIMEOUT_KEYS
    )


def _validate_plugin_dir(plugins_dir: Path, label_prefix: str) -> None:
    check(plugins_dir.is_dir(), f"{label_prefix}: missing plugins directory")
    if not plugins_dir.is_dir():
        return
    entries: list[tuple[str, Path]] = []
    for item in sorted(plugins_dir.iterdir()):
        if item.name.startswith(".") or item.name in ("node_modules", "package.json"):
            continue
        if item.is_file():
            ok_ext = item.suffix in (".js", ".mjs", ".ts")
            check(ok_ext, f"{label_prefix}/{item.name}: unexpected file type")
            if ok_ext:
                entries.append((item.name, item))
        elif item.is_dir():
            entry: Path | None = None
            for cand in ("index.js", "index.mjs", "index.ts"):
                cand_path = item / cand
                if cand_path.is_file():
                    entry = cand_path
                    break
            pkg = item / "package.json"
            if entry is None and pkg.is_file():
                pmeta = json.loads(pkg.read_text(encoding="utf-8"))
                entry_rel = pmeta.get("module") or pmeta.get("main") or ""
                cand_path = item / str(entry_rel)
                if entry_rel and cand_path.is_file():
                    entry = cand_path
            check(entry is not None, f"{label_prefix}/{item.name}: missing entry point")
            if entry is not None:
                entries.append((item.name, entry))
    check(len(entries) >= MIN_PLUGINS, f"{label_prefix}: plugins count too low ({len(entries)} < {MIN_PLUGINS})")

    bun_bin = shutil.which("bun")
    if bun_bin and entries:
        probe_js = (
            "const items = JSON.parse(process.argv[1]);\n"
            "const errs = [];\n"
            "for (const [name, p] of items) {\n"
            "  try {\n"
            "    const mod = await import(p);\n"
            "    const d = mod?.default;\n"
            "    if (!d || typeof d !== 'object' || typeof d.id !== 'string' || !d.id.trim() || typeof d.setup !== 'function') {\n"
            "      errs.push(`${name}: invalid OpenCode v2 plugin export (id=${typeof d?.id}, setup=${typeof d?.setup})`);\n"
            "    }\n"
            "  } catch (e) {\n"
            "    errs.push(`${name}: import failed: ${e?.message || e}`);\n"
            "  }\n"
            "}\n"
            "if (errs.length) { console.error(errs.join('\\n')); process.exit(1); }\n"
        )
        payload = json.dumps([[name, str(path.resolve())] for name, path in entries])
        res = subprocess.run([bun_bin, "-e", probe_js, payload], capture_output=True, text=True, check=False)
        if res.returncode != 0:
            detail = (res.stderr or res.stdout).strip() or f"exit {res.returncode}"
            for line in detail.splitlines():
                check(False, f"{label_prefix} bun import: {line}")


def _validate_mcp_servers(
    mcp_servers: object,
    label: str,
    *,
    config_root: Path | None = None,
    check_runnable: bool = False,
) -> None:
    check(isinstance(mcp_servers, dict) and bool(mcp_servers), f"{label}: mcp.servers")
    if not isinstance(mcp_servers, dict):
        return
    for name, scfg in mcp_servers.items():
        if not isinstance(scfg, dict):
            check(False, f"{label} mcp.{name}: must be an object")
            continue
        stype = scfg.get("type")
        if name == "browse":
            check(
                _is_valid_browse_timeout(scfg.get("timeout")),
                f"{label} mcp.browse: timeout must be object {{startup, catalog, execution}}",
            )
        enabled = bool(scfg["enabled"]) if "enabled" in scfg else not bool(scfg.get("disabled", False))
        if stype == "local":
            cmd = scfg.get("command")
            ok_cmd = isinstance(cmd, list) and bool(cmd) and all(isinstance(t, str) and bool(t.strip()) for t in cmd)
            check(ok_cmd, f"{label} mcp.{name}: local server requires non-empty command array")
            if ok_cmd and isinstance(cmd, list):
                if config_root is not None:
                    for token in cmd:
                        if token.startswith(str(config_root)):
                            check(Path(token).is_file(), f"{label} mcp.{name}: {token}")
                if check_runnable and enabled:
                    exe = cmd[0]
                    if os.path.isabs(exe):
                        check(
                            Path(exe).is_file() and os.access(exe, os.X_OK),
                            f"{label} mcp.{name}: local command not executable: {exe}",
                        )
                    else:
                        check(shutil.which(exe) is not None, f"{label} mcp.{name}: command not found in PATH: {exe}")
        elif stype == "remote":
            url = scfg.get("url")
            check(
                isinstance(url, str) and url.startswith(("http://", "https://")),
                f"{label} mcp.{name}: remote server requires http(s) url",
            )
        else:
            check(False, f"{label} mcp.{name}: unsupported type {stype!r}")


def _validate_providers_block(providers: object, label: str) -> None:
    if not isinstance(providers, dict):
        return
    for pid, pcfg in providers.items():
        check(not deploy_bundle.is_retired_model(f"{pid}/x", str(pid)), f"retired provider in {label}: {pid}")
        models = pcfg.get("models") if isinstance(pcfg, dict) else None
        if not isinstance(models, dict):
            continue
        for mid, mcfg in models.items():
            check(
                not deploy_bundle.is_retired_model(str(mid), str(pid)),
                f"retired model in {label}: {pid}/{mid}",
            )
            if isinstance(mcfg, dict) and mcfg.get("attachment") is True:
                mods = mcfg.get("modalities")
                inp = mods.get("input") if isinstance(mods, dict) else None
                check(
                    isinstance(inp, list) and "image" in inp,
                    f"{label} {pid}/{mid}: attachment=true requires 'image' in modalities.input",
                )


def validate_template_and_plugins() -> None:
    tpl_path = CONFIG / "opencode.json.template"
    escaped = json.dumps(str(CONFIG))[1:-1]
    rendered = tpl_path.read_text(encoding="utf-8").replace("{{CONFIG_DIR}}", escaped)
    data = json.loads(rendered)

    check(data.get("$schema") == "https://opencode.ai/config.json", "opencode.json.template: $schema")
    mcp_servers = (data.get("mcp") or {}).get("servers")
    _validate_mcp_servers(mcp_servers, "opencode.json.template", config_root=CONFIG, check_runnable=False)

    for pkey in ("plugin", "plugins"):
        plist = data.get(pkey)
        if isinstance(plist, list):
            for entry in plist:
                s = str(entry)
                if s.startswith((".", "/", str(CONFIG))):
                    p = Path(s) if Path(s).is_absolute() else (CONFIG / s)
                    check(p.exists(), f"opencode.json.template {pkey}: {s}")

    _validate_providers_block(data.get("providers"), "opencode.json.template")
    _validate_plugin_dir(CONFIG / "plugins", "plugins")


def validate_scripts_and_ps51() -> None:
    bash_bin = shutil.which("bash")
    if bash_bin:
        shell_scripts = (
            ROOT / "install.sh",
            ROOT / "uninstall.sh",
            ROOT / "scripts/opencode-stack",
            ROOT / "scripts/smoke-linux.sh",
            CONFIG / "bin/zenith-doctor",
        )
        for spath in shell_scripts:
            check(spath.is_file(), f"missing shell script: {spath.relative_to(ROOT)}")
            if not spath.is_file():
                continue
            res = subprocess.run([bash_bin, "-n", str(spath)], capture_output=True, text=True, check=False)
            check(res.returncode == 0, f"bash -n failed for {spath.relative_to(ROOT)}: {res.stderr.strip()}")

    ps1_files = sorted((ROOT / "windows").glob("*.ps1"))
    check(bool(ps1_files), "windows/*.ps1: missing PowerShell scripts")
    for ps1 in ps1_files:
        rel = ps1.relative_to(ROOT)
        lines = ps1.read_text(encoding="utf-8").splitlines()
        in_here: str | None = None
        depth = 0
        tls12_top_level = False
        for lineno, line in enumerate(lines, 1):
            check("??" not in line, f"{rel}:{lineno}: PS7-only `??` operator")
            check("?." not in line, f"{rel}:{lineno}: PS7-only `?.` operator")
            stripped = line.strip()
            if in_here is not None:
                if line == in_here:
                    in_here = None
                continue
            if stripped.endswith("@'"):
                in_here = "'@"
                continue
            if stripped.endswith('@"'):
                in_here = '"@'
                continue
            if stripped.startswith("#"):
                continue
            scrub = re.sub(r"'[^']*'|\"(?:[^\"`]|`.)*\"", '"S"', line)
            scrub = re.sub(r"#.*$", "", scrub)
            check("&&" not in scrub, f"{rel}:{lineno}: PS7-only `&&` pipeline chain operator")
            check("||" not in scrub, f"{rel}:{lineno}: PS7-only `||` pipeline chain operator")
            check(not re.search(r"-AsHashtable\b", scrub, re.IGNORECASE), f"{rel}:{lineno}: PS7-only -AsHashtable")
            check(
                not re.search(r"-AdditionalChildPath\b", scrub, re.IGNORECASE),
                f"{rel}:{lineno}: PS7-only -AdditionalChildPath",
            )
            check(
                not re.search(r"-Encoding\s+utf8NoBOM\b", scrub, re.IGNORECASE),
                f"{rel}:{lineno}: PS7-only -Encoding utf8NoBOM",
            )
            if re.search(r"\bGet-Content\b", scrub, re.IGNORECASE):
                check(
                    re.search(r"-Encoding\s+UTF8\b", scrub, re.IGNORECASE) is not None,
                    f"{rel}:{lineno}: Get-Content missing -Encoding UTF8",
                )
            if re.search(r"\b(?:Invoke-WebRequest|Invoke-RestMethod|irm|iwr)\b", scrub, re.IGNORECASE):
                check(
                    re.search(r"-UseBasicParsing\b", scrub, re.IGNORECASE) is not None,
                    f"{rel}:{lineno}: web request missing -UseBasicParsing",
                )
            if (
                ps1.name == "install.ps1"
                and depth == 0
                and "SecurityProtocol" in scrub
                and "Tls12" in scrub
            ):
                tls12_top_level = True
            depth += scrub.count("{") - scrub.count("}")
        if ps1.name == "install.ps1":
            check(tls12_top_level, f"{rel}: missing unconditional top-level TLS 1.2 SecurityProtocol setup")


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


def validate_installed(config: Path, vault: Path, names: set[str]) -> None:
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

    oc_path = config / "opencode.json"
    check(oc_path.is_file(), f"installed opencode.json missing: {oc_path}")
    if oc_path.is_file():
        try:
            oc_data = json.loads(oc_path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as exc:
            oc_data = None
            check(False, f"installed opencode.json invalid JSON: {exc}")
        if isinstance(oc_data, dict):
            check(oc_data.get("$schema") == "https://opencode.ai/config.json", "installed opencode.json: $schema")
            mcp = oc_data.get("mcp")
            servers = mcp.get("servers", mcp) if isinstance(mcp, dict) else None
            _validate_mcp_servers(servers, "installed opencode.json", check_runnable=True)
            for field in ("model", "small_model"):
                val = oc_data.get(field)
                if isinstance(val, str) and val.strip():
                    check(not deploy_bundle.is_retired_model(val), f"installed opencode.json retired {field}: {val}")
            agents = oc_data.get("agents")
            if isinstance(agents, dict):
                for aname, acfg in agents.items():
                    if isinstance(acfg, dict) and isinstance(acfg.get("model"), str):
                        check(
                            not deploy_bundle.is_retired_model(acfg["model"]),
                            f"installed opencode.json retired agents.{aname}: {acfg['model']}",
                        )
            _validate_providers_block(oc_data.get("providers"), "installed opencode.json")
        elif oc_data is not None:
            check(False, "installed opencode.json root must be a JSON object")

    z_path = config / "zenith-config.json"
    check(z_path.is_file(), f"installed zenith-config.json missing: {z_path}")
    if z_path.is_file():
        try:
            z_data = json.loads(z_path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError) as exc:
            z_data = None
            check(False, f"installed zenith-config.json invalid JSON: {exc}")
        if isinstance(z_data, dict):
            check(z_data.get("version") == 1, f"installed zenith-config.json version: {z_data.get('version')!r}")
            check(
                z_data.get("routingProfile") in VALID_ROUTING_PROFILES,
                f"installed zenith-config.json invalid routingProfile: {z_data.get('routingProfile')!r}",
            )
        elif z_data is not None:
            check(False, "installed zenith-config.json root must be a JSON object")

    _validate_plugin_dir(config / "plugins", "installed plugins")

    if sys.platform.startswith("linux"):
        stack_live = Path.home() / ".local/bin/opencode-stack"
        stack_repo = ROOT / "scripts/opencode-stack"
        check(stack_live.is_file() and os.access(stack_live, os.X_OK), f"installed opencode-stack missing/non-exec: {stack_live}")
        if stack_live.is_file():
            bash_bin = shutil.which("bash")
            if bash_bin:
                res = subprocess.run([bash_bin, "-n", str(stack_live)], capture_output=True, text=True, check=False)
                check(res.returncode == 0, f"installed opencode-stack bash -n failed: {res.stderr.strip()}")
            if stack_repo.is_file():
                check(
                    stack_live.read_bytes() == stack_repo.read_bytes(),
                    "installed ~/.local/bin/opencode-stack differs from scripts/opencode-stack",
                )
        systemd_user = Path.home() / ".config/systemd/user"
        systemd_repo = ROOT / "systemd"
        if systemd_user.is_dir() and systemd_repo.is_dir():
            repo_units = {
                p.name: p for p in systemd_repo.iterdir()
                if p.suffix in (".service", ".timer") and p.is_file()
            }
            installed_zenith_units = [uname for uname in sorted(repo_units) if (systemd_user / uname).is_file()]
            if installed_zenith_units:
                for uname in installed_zenith_units:
                    check(
                        (systemd_user / uname).read_bytes() == repo_units[uname].read_bytes(),
                        f"installed systemd unit differs from repo: {uname}",
                    )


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
    validate_scripts_and_ps51()
    validate_installers_and_commands()
    if "--installed" in sys.argv:
        validate_installed(Path.home() / ".config/opencode", Path.home() / ".agent-vault", names)
    print("errors:", len(errors))
    for error in errors:
        print(error)
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
