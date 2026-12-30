// browsers: which browser a request should use, decided per user message.
//
//   the user names an installed browser ("in Firefox", "with chrome")   -> use that browser via browse
//   the user wants their own / a real browser driven, names none         -> ask which (question tool)
//   any other web task                                                   -> nothing added: native
//                                                                           websearch/webfetch stay default
// The installed list comes from `bin/browser-ctl list --json` (desktop entries, re-read live), cached
// for a minute, so installing or removing a browser is picked up without touching this file.
//   OPENCODE_NO_BROWSER_INTENT=1  off
import { execFile } from "child_process";

export const TTL_MS = 900_000; // 15 minutes
const BROWSER_INTENT_RE = /\b(browser|browsers|tab|tabs|url|urls|https?:|www\.|web|webpage|website|site|navigate|browse|firefox|chrome|chromium|brave|edge|safari|opera|gx|vivaldi|arc|zen|librewolf|waterfox|floorp|thorium|tor|falkon|epiphany|midori|camofox|rune|youtube|github|gmail|inbox|log ?in|open\s+(?:it|this|that|the|a|my)?\s*(?:\S+\s+){0,3}(?:in|with))\b/i;

export function hasBrowserIntent(text) {
  const s = String(text || "");
  if (!s) return false;
  return OWN_BROWSER.some((r) => r.test(s)) || BROWSER_INTENT_RE.test(s);
}
const OWN_BROWSER = [
  /\b(my|own|real|actual|personal|the user'?s|desktop|visible|regular|normal|everyday|default) (web ?)?browsers?\b(?!\s*(?:\(|routing|tools?|namespace|MCP|support|configuration))/i,
  /\b(automate|control|drive|operate|take over|use|run)\s+(?:the |a )?browser\b(?!\W+(search|tool|mcp|devtools|subagent|namespace))/i,
  /(?<!native )(?<!rune )\bbrowser automation\b/i,
  /\bin a (real|visible|headed|non-headless) browser\b/i,
  /\b(where|so) i can (see|watch)\b(\W+\w+){0,5}\W+browser\b/i,
];

// These are discovery hints, not a list of tools guaranteed to be connected.
const SHEETS = {
  browser: 'For interactive pages use native `browser` tools only when available. Check the live tool list and `search({ namespace: "browser" })` for Code Mode tools. The `browser` subagent requires authorized delegation. Use `browse` for a connected personal browser and `rune` for Rune UI. Respect explicit choices; never switch without permission.',
  browse: "Discover browse signatures in Code Mode with `search({ namespace: \"browse\" })`; use only returned paths/signatures. Confirm the requested browser is connected, work in a new tab and close only that tab.",
  rune: "Discover rune browser signatures in Code Mode with `search({ namespace: \"rune\", query: \"browser\" })`; use only returned paths/signatures and the tab the user selected.",
  exa: "Use Exa only for advanced search or batch reads: discover signatures with `search({ namespace: \"exa\" })` (`web_search_exa`, then `web_fetch_exa`). Native websearch and Code Mode `fetch()` (or `webfetch` on 2.6.x) stay first.",
};
export function browserSheet(server) { return Object.hasOwn(SHEETS, server) ? SHEETS[server] : ""; }
export const browserServers = () => Object.keys(SHEETS);
// Leaf tool names only (no signatures): lets toolhints tell a still-connecting server from a wrong
// name. Signatures themselves always come from live Code Mode `search(...)`.
const TOOL_NAMES = {
  browse: ["click", "console", "demonstrate", "dialog", "drag", "emulate", "eval", "fill", "handoff", "hover", "navigate", "network", "press", "recording", "screenshot", "screenshot_diff", "scroll", "select", "settings", "snapshot", "status", "tabs", "type", "upload", "wait_for", "webmcp"],
  rune: ["browser_cdp", "browser_close", "browser_evaluate", "browser_focus", "browser_highlight", "browser_navigate", "browser_open", "browser_screenshot", "browser_snapshot", "browser_tabs", "knobs_list", "knobs_reset", "knobs_set", "open_diff", "open_file", "open_terminal", "settings_get", "settings_set"],
  exa: ["web_fetch_exa", "web_search_exa"],
};
export const browserToolNames = (server) => TOOL_NAMES[server] || null;

export class Browsers {
  constructor({ bin, log }) {
    this.bin = bin;
    this.log = log || (() => {});
    this.list = null;
    this.at = 0;
    this.loading = null;
  }

  load() {
    if (this.list && Date.now() - this.at < TTL_MS) return Promise.resolve(this.list);
    if (this.loading) return this.loading;
    this.loading = new Promise((resolve) => {
      execFile(this.bin, ["list", "--json", "--no-state"], { timeout: 30_000, windowsHide: true }, (err, out) => {
        this.loading = null;
        try {
          if (err) throw err;
          this.list = JSON.parse(out);
          this.at = Date.now();
        } catch (e) {
          this.log(`browsers: ${e.message}`);
        }
        resolve(this.list || []);
      });
    });
    return this.loading;
  }

  named(text, list) {
    const t = ` ${text.toLowerCase().replace(/\s+/g, " ")} `;
    return list.filter((b) => (b.aliases || []).some((a) => {
      const esc = a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // "chrome devtools" / "firefox extension" development talk is not a browser choice
      return new RegExp(`(?<![\\w-])${esc}(?![\\w-])(?!\\s+(devtools|extension|web store|api|mcp|driver))`, "i").test(t);
    }));
  }

  async decide(text) {
    if (process.env.OPENCODE_NO_BROWSER_INTENT === "1" || !text) return null;
    const own = OWN_BROWSER.some((r) => r.test(text));
    const stale = !this.list || Date.now() - this.at >= TTL_MS;
    const cachedHits = Array.isArray(this.list) ? this.named(text, this.list) : [];
    const wantsBrowser = own || cachedHits.length > 0 || BROWSER_INTENT_RE.test(text);

    // Avoid blocking spawns on non-browser prompts:
    // - If cache already exists and is stale, refresh asynchronously in background.
    // - If cache is empty and prompt has no browser intent, do not block (return null immediately).
    if (!wantsBrowser) {
      if (this.list && stale && !this.loading) {
        this.load().catch(() => {});
      }
      return null;
    }

    let list = this.list;
    if (!list || stale) {
      let timer = null;
      list = await Promise.race([
        this.load(),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(this.list || []), own ? 5000 : 2000);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    const hits = this.named(text, list || []);
    const fmt = (b) => `${b.name} (id \`${b.id}\`, check its browse connection before use)`;
    if (hits.length) {
      const b = hits[0];
      return {
        why: `named:${b.id}`,
        text: b.automatable
          ? `If this needs a browser, use the user's ${b.name}: confirm that browser is the connected browse browser (check browse status); if it is not connected, stop and ask the user, never switch, stop or restart browsers without permission. Discover signatures in Code Mode with \`search({ namespace: "browse" })\` and use only returned paths/signatures, in a new tab; close only that tab. Use rune browser tools only for the Rune UI/current tab. Never enter credentials, payment details or 2FA codes; hand login/challenges to the user via handoff when available or stop and ask.\n${browserSheet("browse")}`
          : `The user named ${b.name}. If browser control is needed, stop and ask before using a different tool or browser.`,
      };
    }
    if (own) {
      const auto = list.filter((b) => b.automatable);
      return {
        why: "ask",
        text: `Before opening a personal browser, ask which one to use. ${auto.length ? `Installed candidates: ${auto.map(fmt).join("; ")}.` : "No installed candidates detected."} ${browserSheet("browse")} Rune browser tools are for the Rune UI only. Stop if unavailable; never switch, stop or restart browsers without permission.`,
      };
    }
    return null; // ordinary web task: native websearch/webfetch first, Exa for advanced/batch, browse/rune for interaction
  }
}
