OpenCode setup for Windows 10 / 11
==================================

What this installs
------------------
- OpenCode (the AI coding assistant for the terminal), plus Git, Node.js,
  Python, ripgrep and fd if they are missing (via winget, Windows may ask
  for permission).
- A ready-made OpenCode configuration: lean Tier-1 AGENTS.md (full directive in
  docs/FULL_DIRECTIVE.md), specialised agents, slash commands, a progressive-
  disclosure skill vault at %USERPROFILE%\.agent-vault (with the 8 core skills
  auto-loaded under skills\ and domain skills indexed in INDEX.md), and an
  auto-failover plugin (switches to the next model on rate limits, missing keys,
  or retired models).
- Automatic background tasks:
  * OpenCode Model Lab (daily 04:00): benchmarks and ranks free models.
  * OpenCode Dream (every 6 hours): consolidates episodic/semantic memory.
  * OpenCode Evolve (weekly Sunday 05:00): mines failure traces and builds
    the self-evolution report.
  A small background helper moves back to the better model when it recovers.
- Zenith CLI commands on your PATH: zenith-dream, zenith-loop, zenith-race,
  zenith-evolve, and zenith-swarm (installed alongside opencode / opencode2),
  plus .cmd shims for every bundled tool (see, zenith-doctor, oc-skills,
  undo-list, ...; bash tools run through Git Bash).
- OmniRoute, a local AI gateway on http://localhost:20128, used as a
  fallback when the free OpenCode models run out.

No API keys or accounts are included. You add your own during setup.

How to install
--------------
1. Right-click the zip > Extract All. Do not run it from inside the zip.
2. Open the extracted folder and double-click install.bat.
3. Answer the questions:
   - OmniRoute admin password (you choose it, at least 8 characters)
   - NVIDIA NIM API key: optional, free at https://build.nvidia.com
   - OpenRouter API key: optional, free at https://openrouter.ai/keys
   - OmniRoute API key: the dashboard opens in your browser. Log in, optionally
     add AI accounts under Providers, create a key under API Keys, paste it.
   Press Enter to skip any key; you can add it later.
4. When it says "Setup finished", open a NEW terminal and type:  opencode

Upgrading
---------
Run install.bat again from the latest extracted release. Setup backs up
the existing configuration and checks for OpenCode 2.6.7 or newer.
Your keys (free-models.env), zenith-config.json, memory-vault and memory
database are never overwritten; your own opencode.json providers, models,
MCP servers and default model are kept. Providers whose keys are set are
enabled in zenith-config.json automatically, unless you customized it.
Use /img and /video for native media generation and /loop and /stop for
native automation. These commands require the corresponding tools in
your OpenCode session. Domain skills are synced into the shared skill vault
at %USERPROFILE%\.agent-vault\skills\<domain>\ (indexed by INDEX.md), while
only the 8 universal core skills stay auto-loaded in skills\.

Adding a key later
------------------
Open PowerShell and run (replace the value):
  [Environment]::SetEnvironmentVariable('NVIDIA_API_KEY', 'your-key', 'User')
  [Environment]::SetEnvironmentVariable('OPENROUTER_API_KEY', 'your-key', 'User')
  [Environment]::SetEnvironmentVariable('OMNIROUTE_API_KEY', 'your-key', 'User')
Then open a new terminal.

Useful
------
- Model ranking status:   python "%USERPROFILE%\.config\opencode\oc-status.py"
- Zenith harness CLIs:    zenith-dream, zenith-loop, zenith-race, zenith-evolve, zenith-swarm
- OmniRoute dashboard:    http://localhost:20128
- Setup log:              shown at the end of setup (in your TEMP folder)

Removing it
-----------
Double-click uninstall.bat. It removes the background parts and, if you
confirm, the OpenCode config folder, the saved keys, and the local
embedding model (embeddinggemma). Run "uninstall.bat -y" to answer yes to
every question. The installed programs stay; remove
them from Settings > Apps if you want.
