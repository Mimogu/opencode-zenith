"""Offline release checks. Requires PyYAML. Never evaluate command bodies or print config values."""
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote

import yaml

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config"
errors = []


def check(ok, label):
    if not ok:
        errors.append(str(label))


def validate_docs():
    docs = [ROOT / "README.md", ROOT / "docs/skills-catalog.md"]
    count = 0
    for file in docs:
        text = file.read_text()
        for href in re.findall(r"\]\(([^)\s]+)\)", text):
            if re.match(r"^\w+:", href):
                continue
            count += 1
            path, _, fragment = unquote(href).partition("#")
            target = file.parent / path if path else file
            check(target.exists(), href)
            if fragment and target.is_file():
                body = target.read_text()
                ids = set(re.findall(r'<a (?:id|name)="([^"]+)"', body))
                for title in re.findall(r"^#+ (.+)$", body, re.M):
                    ids.add(re.sub(r"[^\w -]", "", title.lower()).replace(" ", "-"))
                check(fragment in ids, href)
        for command in (CONFIG / "commands").glob("*.md"):
            check(f"/{command.stem}" in text, f"{file.name}: /{command.stem}")
    print("internal link occurrences:", count)


def inventory(config, skills):
    names = set()
    for group, files in (("skills", skills), ("commands", (config / "commands").glob("*.md")),
                         ("agents", (config / "agents").glob("*.md"))):
        count = 0
        for f in files:
            count += 1
            text = f.read_text(encoding="utf-8-sig")
            name = f.parent.name if group == "skills" else f.stem
            match = re.match(r"^---\n(.*?)\n---(?:\n|$)", text, re.S)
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
                check((config / "agents" / (meta["agent"] + ".md")).exists(), name)
        print(group, count)
    retired = {s.partition("#")[0].strip() for s in (config / "retired-skills.txt").read_text().splitlines()}
    routes = set(json.loads((config / "skill-routes.json").read_text())["routes"])
    check(not (retired & names), "retired skill still active")
    check(routes <= names, "unresolved skill routes")
    return names


def main():
    files = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0")
    count = 0
    for name in files:
        f = ROOT / name
        if f.suffix not in (".json", ".yaml", ".yml") and name != "config/opencode.json.template":
            continue
        count += 1
        try:
            if f.suffix in (".yaml", ".yml"):
                list(yaml.safe_load_all(f.read_text()))
            else:
                json.loads(f.read_text())
        except (ValueError, yaml.YAMLError, OSError):
            errors.append(f"invalid: {name}")
    print("JSON/YAML/template files:", count)
    names = inventory(CONFIG, (CONFIG / "skills").glob("*/SKILL.md"))
    catalog = (ROOT / "docs/skills-catalog.md").read_text()
    check(set(re.findall(r'id="skill-([\w-]+)"', catalog)) == names, "catalog anchors")
    validate_docs()
    if "--installed" in sys.argv:
        config = Path.home() / ".config/opencode"
        vault = Path.home() / ".agent-vault"
        installed = inventory(config, (vault / "skills").glob("*/*/SKILL.md"))
        check(names <= installed, "missing bundled skills")
        index = (vault / "INDEX.md").read_text()
        for folder in (vault / "skills").iterdir():
            actual = sorted(p.parent.name for p in folder.glob("*/SKILL.md"))
            if actual:
                check(f"**`{folder.name}/`** ({len(actual)}): " + ", ".join(actual) in index,
                      f"index: {folder.name}")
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
