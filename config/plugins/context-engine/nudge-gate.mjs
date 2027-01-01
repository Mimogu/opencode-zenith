// One nudge per finished turn across plugins.
//
// verify-claims and the context engine's answer check both run on `experimental.idle` and can send
// the agent back with session.synthetic. On the same idle, two nudges would mean two extra turns and
// two half-overlapping instructions. Each checker calls begin(ev) when its idle hook starts and
// tryClaim() right before sending: a claim fails if another checker already nudged this session
// after that start. The next idle (after the agent answered the first nudge) starts fresh, so the
// other checker still gets its turn then. State lives on globalThis because the plugins are
// separate modules in the same server process.
const G = (globalThis.__opencodeNudgeGate ??= new Map()); // sessionID -> { at, source }
const IDLE_TS = (globalThis.__opencodeIdleTimestamps ??= new WeakMap()); // idle event object -> shared startedAt

export function begin(ev) {
  if (ev && typeof ev === "object") {
    let ts = IDLE_TS.get(ev);
    if (!ts) {
      ts = Date.now();
      IDLE_TS.set(ev, ts);
    }
    return ts;
  }
  return Date.now();
}

const DEFAULT_SAME_SOURCE_DEDUP_MS = Object.freeze({
  "auto-failover": 3_000,
});

export function tryClaim(sessionID, source, startedAt, opts = null) {
  const now = Date.now();
  const prev = G.get(sessionID);
  const claimKey = opts && typeof opts === "object" && opts.claimKey != null ? String(opts.claimKey) : null;
  const dedupWindowMs = opts && typeof opts === "object" && Number.isFinite(Number(opts.dedupWindowMs))
    ? Math.max(0, Number(opts.dedupWindowMs))
    : (DEFAULT_SAME_SOURCE_DEDUP_MS[source] || 0);

  if (prev) {
    // Same idle / same start window: block duplicate nudges from both peer checkers and the same source.
    if (prev.at >= startedAt) {
      return { ok: false, by: prev.source };
    }
    // Same source claiming the exact same error/turn key: always deduplicate.
    if (prev.source === source && claimKey && prev.claimKey && prev.claimKey === claimKey) {
      return { ok: false, by: prev.source };
    }
    // Rapid same-source duplicate within dedupWindowMs (unless explicitly distinguished by a different claimKey).
    const hasDistinctClaimKey = Boolean(claimKey && prev.claimKey && claimKey !== prev.claimKey);
    if (prev.source === source && dedupWindowMs > 0 && !hasDistinctClaimKey && (now - prev.at) < dedupWindowMs) {
      return { ok: false, by: prev.source };
    }
  }

  G.set(sessionID, { at: now, source, claimKey });
  if (G.size > 1000) G.delete(G.keys().next().value);
  return { ok: true };
}

/** The checker that sent this session back after `startedAt`, if any (so "nothing to fix" is not
 *  announced while the other checker is already asking for a correction). */
export function claimedSince(sessionID, startedAt) {
  const prev = G.get(sessionID);
  return prev && prev.at >= startedAt ? prev.source : null;
}

// Active in-flight tracking per `${sessionID}:${source}` + completion timestamps.
// When OpenCode runs `experimental.idle` hooks concurrently, `waitDone()` waits ONLY while the peer
// check is genuinely in-flight. When hooks execute sequentially (or when the peer check skipped or
// has not started), `waitDone()` returns immediately in <1 ms instead of stalling for 20 s.
const DONE = (globalThis.__opencodeCheckDone ??= new Map());     // `${sessionID}:${source}` -> finish timestamp
const ACTIVE = (globalThis.__opencodeCheckActive ??= new Map()); // `${sessionID}:${source}` -> { count, startedAt, waiters: Set }
const MAX_INFLIGHT_AGE_MS = 180_000;

export function markStart(sessionID, source, startedAt = Date.now()) {
  if (!sessionID || !source) return startedAt;
  const key = `${sessionID}:${source}`;
  let entry = ACTIVE.get(key);
  if (!entry || Date.now() - entry.startedAt > MAX_INFLIGHT_AGE_MS) {
    entry = { count: 1, startedAt, waiters: new Set() };
    ACTIVE.set(key, entry);
  } else {
    entry.count += 1;
  }
  if (ACTIVE.size > 2000) {
    for (const [k, v] of ACTIVE) {
      if (v.count <= 0 || Date.now() - v.startedAt > MAX_INFLIGHT_AGE_MS) {
        ACTIVE.delete(k);
        if (ACTIVE.size <= 2000) break;
      }
    }
    if (ACTIVE.size > 2000) ACTIVE.delete(ACTIVE.keys().next().value);
  }
  return startedAt;
}

export function isInFlight(sessionID, source, maxAgeMs = MAX_INFLIGHT_AGE_MS) {
  if (!sessionID || !source) return false;
  const key = `${sessionID}:${source}`;
  const entry = ACTIVE.get(key);
  if (!entry || entry.count <= 0) return false;
  if (Date.now() - entry.startedAt > maxAgeMs) {
    ACTIVE.delete(key);
    return false;
  }
  return true;
}

export function markDone(sessionID, source) {
  if (!sessionID || !source) return;
  const key = `${sessionID}:${source}`;
  const now = Date.now();
  DONE.set(key, now);
  if (DONE.size > 2000) DONE.delete(DONE.keys().next().value);

  const entry = ACTIVE.get(key);
  if (entry) {
    entry.count = Math.max(0, entry.count - 1);
    if (entry.count === 0) {
      ACTIVE.delete(key);
      for (const resolve of entry.waiters) {
        try { resolve(true); } catch {}
      }
      entry.waiters.clear();
    }
  }
}

/** Resolves once `source` finishes a genuinely concurrent in-flight run (or immediately if `source`
 *  already finished at/after `startedAt`, or immediately with `false` when `source` is not in-flight). */
export async function waitDone(sessionID, source, startedAt, timeoutMs = 20_000) {
  if (!sessionID || !source) return false;
  const key = `${sessionID}:${source}`;
  if (!isInFlight(sessionID, source) && (DONE.get(key) || 0) >= startedAt) return true;

  // Yield one microtask so sibling hooks dispatched concurrently via Promise.all(...) in the same tick
  // always execute their synchronous markStart(...) preamble before we inspect ACTIVE.
  await Promise.resolve();

  if (!isInFlight(sessionID, source)) {
    return (DONE.get(key) || 0) >= startedAt;
  }

  const entry = ACTIVE.get(key);
  if (!entry || entry.count <= 0) {
    return (DONE.get(key) || 0) >= startedAt;
  }

  return await new Promise((resolve) => {
    let settled = false;
    const onFinish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      entry.waiters.delete(onFinish);
      resolve((DONE.get(key) || 0) >= startedAt);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      entry.waiters.delete(onFinish);
      resolve((DONE.get(key) || 0) >= startedAt);
    }, Math.max(0, timeoutMs));
    entry.waiters.add(onFinish);
  });
}

export function _resetNudgeGateForTest() {
  G.clear();
  DONE.clear();
  ACTIVE.clear();
}
