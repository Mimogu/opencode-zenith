"""Copy the distributable bundle, never a checkout's credentials or runtime data."""
import fnmatch
import os
import shutil
import sys
from pathlib import Path

PRIVATE = (
    "backups", "archive", "state", "memory-vault", "node_modules", "__pycache__", "logs", "log",
    "*.pyc", "*.log*", "*.env*", "*.lock", "*.db*", "*.sqlite*", "*.pem", "*.key",
    "*.token", "*.bak*", "free-models.fish", "zenith-config.json", "opencode.json",
)


def linked(path: Path) -> bool:
    return path.is_symlink() or getattr(os.path, "isjunction", lambda _: False)(path)


def copy_bundle(source: Path, target: Path) -> None:
    if linked(target):
        raise ValueError(f"Refusing to deploy through a link: {target}")
    target.mkdir(exist_ok=True, parents=True)
    for item in source.iterdir():
        name = item.name
        if name.startswith(".") or any(fnmatch.fnmatch(name, pat) for pat in PRIVATE):
            continue
        if name == "skills" and source == ROOT:
            continue  # vault_sync installs skills without writing through core links
        dest = target / name
        if linked(item) or linked(dest):
            raise ValueError(f"Unexpected link in bundle or destination: {name}")
        if item.is_dir():
            copy_bundle(item, dest)
        else:
            shutil.copy2(item, dest)


if __name__ == "__main__":
    ROOT = Path(__file__).resolve().parent
    copy_bundle(ROOT, Path(sys.argv[1]))
