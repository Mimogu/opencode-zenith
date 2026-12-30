# Connectors

## Web and browser routing

- Start with native `websearch` for discovery and Code Mode `fetch()` (gated by the `webfetch` permission; standalone `webfetch` was replaced in OpenCode `v2.7.0`) for known URLs. Use Exa `web_search_exa` for advanced queries and `web_fetch_exa` for batch reads.
- For interactive pages check the live tool list and `search({ namespace: "browser" })`. Use native `browser` tools when available, `browse` for a connected personal browser, and `rune` for the Rune UI. The `browser` subagent requires authorized delegation and does not imply native tool availability.
- Stop if the requested tool or browser is unavailable. Ask before switching. Inspect selected Rune tabs in place.
- Check Code Mode `search({ namespace: "browse" })` (or `rune`, `exa`) for current signatures. Respect explicit browser choices, work in a new tab and close only that tab. Follow the login, challenge and publishing gates in `docs/FULL_DIRECTIVE.md`.

## How Tool References Work

OpenCode data skill files use `~~category` as a placeholder for whatever tool the user connects in that category. For example, `~~data warehouse` might mean Snowflake, BigQuery, or any other warehouse with an MCP server.

These skills are **tool-agnostic** — they describe workflows in terms of categories (data warehouse, notebook, product analytics, etc.) rather than specific products. Any configured MCP server in that category works.

## Connectors for Data Skills

| Category | Placeholder | Included Servers | Other Supported Options |
|---|---|---|---|
| Data warehouse | `~~data warehouse` | BigQuery, Definite | Snowflake, Redshift, PostgreSQL, MySQL, ClickHouse |
| Notebook | `~~notebook` | Hex | Jupyter, Deepnote, Observable |
| Product analytics | `~~product analytics` | Amplitude | Mixpanel, Heap, PostHog |
| Project tracker | `~~project tracker` | Atlassian (Jira/Confluence) | Linear, Asana, GitHub Issues |
