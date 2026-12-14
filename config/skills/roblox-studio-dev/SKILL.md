---
name: roblox-studio-dev
description: Build, script, debug, and playtest Roblox games in Roblox Studio (running under Vinegar Flatpak on Linux) via the native lazy-loaded `roblox-studio` MCP server. Use whenever creating or modifying Roblox games, Luau scripts, Studio scenes, or troubleshooting the Vinegar/StudioMCP connection.
---

# Roblox Studio Development (Vinegar + MCP)

## 1. Environment & MCP Connection
- **Roblox Studio:** Runs via Flatpak (`org.vinegarhq.Vinegar`, `renderer = "D3D11"`).
- **MCP Wrapper:** `~/.local/bin/roblox-mcp.sh` runs Roblox's official `StudioMCP.exe` using Vinegar's `kombucha` Wine in a dedicated headless prefix (`~/.local/share/roblox-mcp-wineprefix`) with `AppData/Local/Roblox` symlinked to `~/.var/app/org.vinegarhq.Vinegar/data/vinegar/appdata/Roblox` so it shares Studio's auth token and connects over `ws://127.0.0.1:13469` without deadlocking Vinegar's `wineserver`.
- **Lazy Token Efficiency:** Antigravity lazy-loads `roblox-studio` tool schemas from `~/.gemini/antigravity-cli/mcp/roblox-studio/*.json` on demand (~120 tokens upfront for all 41 tool names).
- **Zero-Overhead Toggle (When Not Doing Roblox):**
  - Disable: `agy mcp disable roblox-studio` (stops spawning Wine/`StudioMCP.exe` on non-Roblox sessions)
  - Enable: `agy mcp enable roblox-studio` (then restart/resume session with `agy --continue`)

## 2. Mandatory Startup Sequence in Every Roblox Session
1. Call `list_roblox_studios` first to get the active `studio_id` and confirm the open place name and mode (`Edit`/`Play`).
2. Call `list_roblox_skills` (and `get_roblox_skill` for relevant topics like `rbx-docs-search`, `rbx-unit-test`, `rbx-perf-profiling`, `rbx-scene-analysis`, `rbx-debug`) so all APIs and patterns match the current Roblox engine.
3. Read each MCP tool's schema file in `~/.gemini/antigravity-cli/mcp/roblox-studio/<toolName>.json` before calling it.

## 3. Studio Explorer Architecture & Best Practices
Organize every game cleanly with `Folder` instances instead of dumping scripts/parts loosely:
- `ReplicatedStorage/`: `Shared/` (shared ModuleScripts), `Remotes/` (RemoteEvents/RemoteFunctions), `Config/` (constants/tuning), `Assets/` (replicated models/VFX).
- `ServerScriptService/`: `Core/` (bootstrapper/init), `Services/` (data, economy, combat, progression), `Systems/` (world/gameplay loops).
- `ServerStorage/`: `Assets/` (server-only templates/maps), `Modules/` (server-only helpers).
- `StarterPlayer/StarterPlayerScripts/`: `Controllers/` (client input, camera, VFX), `UI/` (client UI controllers).
- `StarterGui/`: modular `ScreenGui`s.
- `Workspace/`: `Map/`, `Interactive/`, `Lighting/` (or `Lighting` service for atmosphere/sky/post-processing).

### Engineering Rules
- Use `--!strict` Luau typing on new ModuleScripts/Scripts where practical.
- Never trust the client: validate all damage, currency, purchases, and state mutations on the server.
- Prefer `multi_edit` for editing existing scripts and `execute_luau` for bulk instance/hierarchy creation.

## 4. Verification Loop (Always Verify Before Claiming Done)
1. Run `start_stop_play` to enter Play/Run mode.
2. Call `get_console_output` to verify zero runtime/syntax errors or infinite yield warnings.
3. Call `screen_capture` to visually inspect the viewport/UI.
4. Stop play mode with `start_stop_play` and save with `save_place` when appropriate.
