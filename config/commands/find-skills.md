---
description: "Discover, vet, and safely install Agent Skills: check local ~/.agent-vault/INDEX.md first, search via non-interactive oc-skills find, and install with security scanning."
agent: build
---

# /find-skills: Discover & Safely Install Agent Skills

Find, vet, and install specialized agent skills for: $ARGUMENTS

## Protocol

1. **Check Local Vault First**:
   - Inspect `~/.agent-vault/INDEX.md` and local installed skills first so you do not duplicate a skill that is already available locally.

2. **Search Non-Interactively (`oc-skills`)**:
   - Never run interactive `npx skills add` (it hangs non-interactive shells). Use the Zenith wrapper instead:
     ```bash
     oc-skills find <query>
     oc-skills list-remote <owner/repo>
     ```

3. **Vet Quality & Trust Before Recommending**:
   - Verify install count (prefer well-adopted skills), source reputation (official/known maintainers), and repository quality.
   - Present candidate options clearly: skill name, capability summary, source/popularity, and exact install command.

4. **Install Only Named Skills (Security-Scanned)**:
   - Never install an entire repository blindly (each installed skill consumes catalog context).
   - With user approval, install only the requested skill(s):
     ```bash
     oc-skills add <owner/repo> <skill-name>
     ```
   - `oc-skills add` installs globally, runs `skillspector` security scanning, and refreshes routing examples. If any HIGH/CRITICAL finding is reported, surface it immediately and offer `oc-skills remove <skill-name>`.
