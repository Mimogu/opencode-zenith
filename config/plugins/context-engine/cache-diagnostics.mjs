// Cache invalidation diagnostics — lightweight, privacy-preserving.
// Tracks fingerprints of request components between consecutive model requests
// to identify what changed when cache reuse drops. Never logs raw content.
import { createHash } from "node:crypto";

const FP_LEN = 12; // chars of hash to keep

function fp(text) {
  if (text == null) return "null";
  if (typeof text !== "string") text = JSON.stringify(text);
  return createHash("sha1").update(text).digest("hex").slice(0, FP_LEN);
}

function fpList(items) {
  if (!Array.isArray(items)) return fp(items);
  return createHash("sha1").update(items.map(i => fp(i)).join("\0")).digest("hex").slice(0, FP_LEN);
}

// Per-session fingerprint state: previous request's component fingerprints.
// Keyed by sessionID -> { ts, system, messages, tools, skills, memory, model, provider, variant }
const prev = new Map();
const MAX_SESSIONS = 300;

function evictOld() {
  if (prev.size >= MAX_SESSIONS) {
    const first = prev.keys().next().value;
    prev.delete(first);
  }
}

// Build a component fingerprint snapshot from a context event.
export function snapshot(ev) {
  const systemTexts = JSON.stringify(ev.system ?? []);
  const tools = fpList(ev.tools ?? []);
  const model = ev.model ? `${ev.model.providerID || ""}/${ev.model.id || ""}#${ev.model.variant || ""}` : "";
  return {
    ts: Date.now(),
    system: fp(systemTexts),
    messages: fpList(ev.messages ?? []),
    tools,
    model,
    provider: ev.providerID || "",
    variant: ev.model?.variant || "",
    messageCount: Array.isArray(ev.messages) ? ev.messages.length : 0,
    systemChars: systemTexts.length,
  };
}

// Compare two snapshots and describe the first meaningful change.
export function diffSnapshots(prevSnap, curSnap) {
  if (!prevSnap) return { changed: false, firstChanged: null, unchangedPrefix: "none (no previous request)" };
  const checks = [
    { key: "system", label: "system instructions" },
    { key: "tools", label: "tool definitions" },
    { key: "messages", label: "conversation messages" },
    { key: "model", label: "model assignment" },
    { key: "provider", label: "provider" },
    { key: "variant", label: "reasoning variant" },
  ];
  for (const { key, label } of checks) {
    if (prevSnap[key] !== curSnap[key]) {
      return {
        changed: true,
        firstChanged: label,
        prevValue: prevSnap[key],
        curValue: curSnap[key],
        unchangedPrefix: "stable before " + label,
      };
    }
  }
  return { changed: false, firstChanged: null, unchangedPrefix: "all components stable" };
}

// Record the current snapshot for a session (call after building the request).
export function record(sessionID, snap) {
  evictOld();
  prev.set(sessionID, snap);
}

// Get and remove the previous snapshot for a session (call before building the request).
export function takePrevious(sessionID) {
  const p = prev.get(sessionID);
  prev.delete(sessionID);
  return p;
}

// Estimate cache health from token telemetry. Returns null when cache data unavailable.
export function cacheHealth(prevUncached, curUncached, prevCached, curCached) {
  if (![prevUncached, curUncached, prevCached, curCached].every(Number.isFinite)) return null;
  const ratio = prevUncached > 0 ? (curUncached - prevUncached) / prevUncached : 0;
  const cachedShare = (curUncached + curCached) > 0 ? curCached / (curUncached + curCached) : null;
  return { uncachedDelta: curUncached - prevUncached, uncachedDeltaPct: Math.round(ratio * 100), cachedShare };
}

export { prev as _sessionsForTest };

// First-divergence observer: hashes each system block and each message of the
// FINAL request view and reports the first position that differs from the
// previous request of the same session. Hashes and indexes only, never content.
// A divergence inside already-sent history is what truncates provider prompt
// cache reuse; pure appends at the end are normal and not reported for messages.
const observed = new Map();
const SKIP_AGENTS = new Set(["title", "summary", "compaction", "vision"]);

function hashOf(value) {
  try { return fp(JSON.stringify(value ?? null)); } catch { return "unhashable"; }
}

export function observeRequest(ev) {
  if (!ev?.sessionID || SKIP_AGENTS.has(ev.agent)) return null;
  const key = `${ev.sessionID}:${ev.agent || "default"}`;
  const sys = (Array.isArray(ev.system) ? ev.system : []).map(hashOf);
  const msgs = (Array.isArray(ev.messages) ? ev.messages : []).map((m) => [m?.role ?? null, hashOf(m?.content ?? m)]);
  const before = observed.get(key);
  observed.delete(key);
  observed.set(key, { sys, msgs });
  if (observed.size > MAX_SESSIONS) observed.delete(observed.keys().next().value);
  if (!before) return null;
  for (let i = 0; i < Math.max(sys.length, before.sys.length); i++) {
    if (sys[i] !== before.sys[i]) return { component: `system[${i}]`, sysBlocks: sys.length, prevSysBlocks: before.sys.length };
  }
  for (let i = 0; i < before.msgs.length; i++) {
    if (msgs[i]?.[1] !== before.msgs[i][1] || msgs[i]?.[0] !== before.msgs[i][0]) {
      return { component: `message[${i}] role=${msgs[i]?.[0] ?? before.msgs[i][0]}`, messages: msgs.length, prevMessages: before.msgs.length };
    }
  }
  return null;
}

export { observed as _observedForTest };
