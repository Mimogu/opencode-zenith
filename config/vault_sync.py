import os
import shutil
import sys
import tempfile

CORE = {
    "brainstorming", "code-review", "find-skills", "git-workflow",
    "plans", "skill-creator", "systematic-debugging", "verification-before-completion",
}
DOMAINS = {
    "academic": {
        "academic-paper", "academic-paper-reviewer", "academic-pipeline", "deep-research",
        "research-deep", "research-lookup", "research-report", "scientific-brainstorming",
        "scientific-critical-thinking", "scientific-slides", "scientific-visualization",
        "scientific-writing", "sr-screener", "statistical-analysis", "web-research",
    },
    "blender-3d": {
        "blender-animation", "blender-image-to-3d", "blender-modeling",
        "design-game-encounters", "story-sense",
    },
    "data-science": {
        "data-analyze", "data-build-dashboard", "data-context-extractor", "data-create-viz",
        "data-explore-data", "data-science-tutor", "data-sql-queries", "data-statistical-analysis",
        "data-validate-data", "data-visualization", "data-write-query", "docx",
        "experiment-and-inference", "markitdown", "ml-workflow", "pdf",
        "portfolio-project-builder", "pptx", "xlsx",
    },
    "design-creative": {
        "creative-direction", "desktop-ricing-design", "visual-design-taste",
    },
    "gamedev-core": {
        "ai-behavior-trees-utility-ai", "audio-design", "camera-systems", "create-game-assets",
        "dialogue-systems", "game-ai", "game-feel", "game-ui-ux", "game-visuals",
        "godogen-asset-gen", "godogen-engine-guide", "input-systems", "level-design",
        "performance-optimization", "physics-tuning", "procedural-gen", "procedural-sfx",
        "save-systems", "shader-programming",
    },
    "gamedev-genres": {
        "card-game", "fps-shooter", "platformer", "puzzle", "roguelike",
        "rpg", "survival-crafting", "tower-defense", "visual-novel",
    },
    "gamedev-workflows": {
        "game-docs", "game-jam", "game-loop", "itch-publish", "prototype-fast", "steam-publish",
        "web-game-playtest",
    },
    "godot": {
        "godot-2d-movement", "godot-3d-essentials", "godot-animation", "godot-audio",
        "godot-csharp", "godot-effekseer", "godot-export", "godot-gdscript",
        "godot-gdscript-headless-testing", "godot-jolt-physics", "godot-multiplayer",
        "godot-navigation-recast", "godot-nodes-scenes", "godot-physics", "godot-resources",
        "godot-shaders", "godot-signals-groups", "godot-terrain3d", "godot-tilemap",
        "godot-ui-control", "godot-voxel-tools", "godot4-dev",
    },
    "media-audio": {
        "algorithmic-art", "anime-fight-directing", "canvas-design", "edge-tts", "ffmpeg",
        "higgsfield-video-explainer", "hyperframes", "image-to-video",
        "kling-t2v-cinematography", "line-art-animation", "motion-doctrine",
        "remotion-best-practices", "remotion-create", "remotion-markup", "remotion-render",
        "remotion-studio", "reverse-any-video", "seedance-v2", "video-edit",
    },
    "minecraft": {
        "dual-viewport-ui", "mcfunction-builder", "minecraft-datapack",
        "minecraft-modding", "minecraft-resource-pack", "voxel-craft-cad",
    },
    "omniroute": {
        "cli-a2a", "cli-backup-sync", "cli-batches", "cli-chat", "cli-compression",
        "cli-contexts", "cli-cost-usage", "cli-eval", "cli-health", "cli-keys",
        "cli-mcp", "cli-models", "cli-plugins-skills", "cli-policy-audit", "cli-providers",
        "cli-resilience", "cli-routing", "cli-serve", "cli-setup", "cli-skill-collector",
        "cli-tunnel", "config-codex-cli", "omni-agents-a2a", "omni-api-keys", "omni-auth",
        "omni-budget", "omni-cache", "omni-cli-tools", "omni-combos-routing",
        "omni-compression", "omni-context-rtk", "omni-db-backups", "omni-github-skills",
        "omni-inference", "omni-mcp", "omni-models", "omni-providers", "omni-proxies",
        "omni-resilience", "omni-settings", "omni-sync-cloud", "omni-tunnels",
        "omni-usage-logs", "omni-version-manager", "omni-webhooks",
    },
    "other-engines": {"bevy-ecs", "defold-core", "ebitengine-game", "love2d-core", "pygame-core"},
    "productivity": {
        "incident-triage", "problem-decomposition", "shell-automation", "technical-writing",
    },
    "prompt-engineering": {
        "prompt-architect", "prompt-optimizer", "visual-media-prompting",
    },
    "roblox": {
        "roblox-characters", "roblox-datastores", "roblox-luau", "roblox-networking",
        "roblox-physics", "roblox-simulator-economy", "roblox-studio-dev",
        "roblox-studio-workflow", "roblox-ui",
    },
    "threejs": {
        "threejs-animation", "threejs-fundamentals", "threejs-geometry", "threejs-gltf-loading",
        "threejs-interaction", "threejs-lighting", "threejs-loaders", "threejs-materials",
        "threejs-materials-lighting", "threejs-postprocessing", "threejs-scene-setup",
        "threejs-shaders",
    },
    "token-efficiency": {
        "model-routing-economy", "prompt-cache-engineering", "token-budget-playbook",
    },
    "unity": {
        "unity-animation", "unity-build-pipeline", "unity-build-size", "unity-csharp-scripting",
        "unity-input-system", "unity-navmesh", "unity-physics", "unity-scriptableobjects",
        "unity-tilemap-2d",
    },
    "unreal": {
        "unreal-behavior-trees", "unreal-blueprints", "unreal-cpp-gameplay",
        "unreal-enhanced-input", "unreal-niagara", "unreal-packaging",
    },
    "verification-debugging": {
        "debugging-and-error-recovery", "debugging-strategies", "opencode-zenith-ops",
        "parallel-debugging", "playwright-best-practices", "test-driven-development",
        "verification-loop", "webapp-testing",
    },
    "web-dev": {
        "browser-automation", "create-design-md", "design-quality", "frontend-design",
        "modern-web-guidance", "schema-to-type", "supabase", "typescript-best-practices",
        "web-artifacts-builder", "web-design-guidelines",
    },
    "web-engines": {"phaser-arcade-physics", "phaser-core", "pixijs-rendering"},
}


def domain_for(name: str) -> str:
    if name in CORE:
        return "core"
    if name.startswith(("omni-", "cli-")) or name == "config-codex-cli":
        return "omniroute"
    for dom, names in DOMAINS.items():
        if name in names:
            return dom
    return "engineering"


def sync_vault(config_dir: str, bundled_dir: str, vault_dir: str) -> None:
    if not os.path.isdir(bundled_dir):
        return

    vault_skills = os.path.join(vault_dir, "skills")
    oc_skills = os.path.join(config_dir, "skills")
    for root in (vault_dir, vault_skills, oc_skills):
        if os.path.islink(root) or getattr(os.path, "isjunction", lambda _: False)(root):
            sys.exit(f"Refusing to overwrite linked directory: {root}")
    os.makedirs(vault_skills, exist_ok=True)
    os.makedirs(oc_skills, exist_ok=True)

    retired_file = os.path.join(config_dir, "retired-skills.txt")
    retired: set[str] = set()
    if os.path.isfile(retired_file):
        with open(retired_file, encoding="utf-8") as f:
            retired = {line.partition("#")[0].strip() for line in f}
    for entry in os.scandir(vault_skills):
        if not entry.is_dir(follow_symlinks=False) or getattr(os.path, "isjunction", lambda _: False)(entry.path):
            continue
        for name in retired:
            if not name.replace("-", "").replace("_", "").isalnum():
                continue
            old = os.path.join(entry.path, name)
            if os.path.isdir(old) and not os.path.islink(old):
                archive = os.path.join(vault_dir, "retired-" + name)
                if os.path.lexists(archive):
                    archive += "-" + str(os.getpid())
                if os.path.lexists(archive):
                    sys.exit(f"Cannot archive {old}: {archive} exists")
                os.rename(old, archive)
                print(f"  [i] Archived retired skill at {archive}")

    bundled_names = sorted(
        n for n in os.listdir(bundled_dir)
        if os.path.isfile(os.path.join(bundled_dir, n, "SKILL.md"))
    )

    backup = None
    for name in bundled_names:
        dom = domain_for(name)
        src = os.path.join(bundled_dir, name)
        dst = os.path.join(vault_skills, dom, name)
        parent = os.path.dirname(dst)
        if os.path.islink(parent) or getattr(os.path, "isjunction", lambda _: False)(parent):
            sys.exit(f"Linked domain: {parent}")
        os.makedirs(parent, exist_ok=True)
        if os.path.lexists(dst):
            if not backup:
                backup = tempfile.mkdtemp(prefix="previous-", dir=vault_dir)
            os.makedirs(os.path.join(backup, dom), exist_ok=True)
            os.rename(dst, os.path.join(backup, dom, name))
        ignore = shutil.ignore_patterns(
            "node_modules", "__pycache__", "*.pyc", "*.env", ".env*", "*.lock", "*.log", "backups", "archive"
        )
        shutil.copytree(src, dst, ignore=ignore)
        # Moving from the bundle into a domain changes relative document paths.
        skill_file = os.path.join(dst, "SKILL.md")
        with open(skill_file, encoding="utf-8") as f:
            content = f.read()
        try:
            relative = os.path.relpath(config_dir, dst).replace(os.sep, "/")
        except ValueError:
            relative = os.path.abspath(config_dir).replace(os.sep, "/")
        adjusted = content.replace("](../../CONNECTORS.md)", f"]({relative}/CONNECTORS.md)")
        adjusted = adjusted.replace("](../../vendor/", f"]({relative}/vendor/")
        if adjusted != content:
            with open(skill_file, "w", encoding="utf-8") as f:
                f.write(adjusted)

        live = os.path.join(oc_skills, name)
        if os.path.islink(live) or os.path.isfile(live):
            os.unlink(live)
        elif os.path.isdir(live):
            shutil.rmtree(live)

        if name in CORE:
            try:
                os.symlink(dst, live, target_is_directory=True)
            except OSError:
                if os.name != "nt":
                    raise
                shutil.copytree(dst, live)

    # Generate ~/.agent-vault/INDEX.md from everything currently in the vault
    lines = [
        "# Agent Skill Vault Index (~/.agent-vault/)",
        "",
        "Global auto-loaded skills are kept lean (`core/` only). Read any domain skill on-demand at:",
        "`~/.agent-vault/skills/<domain>/<skill-name>/SKILL.md`",
        "",
        "## Domains",
    ]
    for dom in sorted(os.listdir(vault_skills)):
        dom_dir = os.path.join(vault_skills, dom)
        if not os.path.isdir(dom_dir):
            continue
        items = sorted(n for n in os.listdir(dom_dir) if os.path.isfile(os.path.join(dom_dir, n, "SKILL.md")))
        if items:
            lines.append(f"- **`{dom}/`** ({len(items)}): " + ", ".join(items))

    with tempfile.NamedTemporaryFile(mode="w", dir=vault_dir, delete=False, encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    os.replace(f.name, os.path.join(vault_dir, "INDEX.md"))

    print(f"Skill vault ready at {vault_dir} ({len(bundled_names)} skills indexed; {len(CORE)} core skills auto-loaded).")


if __name__ == "__main__":
    if len(sys.argv) < 4:
        sys.exit("Usage: vault_sync.py <config_dir> <bundled_skills_dir> <vault_dir>")
    sync_vault(sys.argv[1], sys.argv[2], sys.argv[3])
