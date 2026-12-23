---
name: prompt-cache-engineering
description: Structure system prompts, tool catalogs, and multi-turn agent workflows to maximize provider prompt-cache hit rates and cut input token costs by 60–90%.
---

# Prompt Cache Engineering

Provider prompt caches match **exact byte-for-byte prefixes** from the start of the request. A single mutated byte near the top invalidates the entire cached prefix.

## 1. Static-First Ordering
Always order request blocks from most stable to most volatile:
1. **Static system instructions & rules** (rarely changes)
2. **Tool definitions & schemas** (keep alphabetically sorted and stable; never shuffle or conditionally drop/re-add tools mid-session)
3. **Long-lived reference docs / skills** (injected once per turn or pinned at session start)
4. **Conversation history** (append-only; avoid mutating earlier turns)
5. **Volatile per-turn metadata** (current timestamp, git status, active file, user query — ALWAYS at the very end)

## 2. Common Cache-Busters to Eliminate
- **Timestamps in system prompts:** Put `Current time: ...` in the latest user turn or metadata block, never in the top system prompt.
- **Dynamic skill/MCP churn:** Loading/unloading tools or rewriting system prompt blocks mid-turn breaks prefix caching for every subsequent step of that turn.
- **Per-step history pruning:** If you prune old tool outputs, advance the prune boundary in discrete chunks (e.g., every 8–10 steps) so intermediate steps keep an identical prefix.
- **Model flapping:** Switching models mid-turn loses the warm KV/prefix cache on the previous provider; keep bounded affinity when a route is healthy.

## 3. Measuring Cache Health
- Track `cache_read / (input + cache_read)` across multi-step turns.
- Healthy agentic loops should hit **≥ 75–90% cache read ratio** after step 1.
- If cache reads drop to 0% on step 2+, diff the exact serialized request payload between step 1 and step 2 to find the first diverging byte.
