---
name: browser-automation
description: Navigate sites, inspect pages, and fill forms in OpenCode's in-app browser or the user's connected desktop browser.
---

# Browser automation

Use `websearch` and `webfetch` for ordinary research. For interactive pages,
discover available tools via `search({ namespace: "browser" })` in Code Mode.
Use the returned paths and argument schemas, not names from another browser.

## Choose a session

- Use `browser` for in-app work when available. Always specify the tab ID.
- Use `browse` for a requested personal browser or an existing login. Check
  `tools.browse.status()` first. If disconnected, explain the reported next
  step; do not restart a browser, switch profiles or install extensions silently.
- Use `rune` for Rune-specific UI tasks. If a requested connection is unavailable,
  ask before changing to a different browser or account.

## Work in one tab

1. Open a new task tab. Record its ID and use it for each subsequent action.
2. Read a snapshot, act on current element refs and verify the result. Refresh
   refs after navigation. Use screenshots for visual checks.
3. Leave credentials, security codes, payment details and challenges to the user.
   On Browse, call `tools.browse.handoff({ tab, message: "Please complete sign-in." })`.
   Check the returned status and take a fresh snapshot before continuing.
4. Show the prepared content and destination and obtain explicit approval before
   publishing, sending, submitting or purchasing. Never retry an uncertain
   submission until you have checked whether it succeeded.
5. Close only the tab you opened, unless the user wants it left open. Never
   close or navigate away from the user's other tabs.
