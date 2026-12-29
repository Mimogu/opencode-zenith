// Hydrate OpenCode v2.4.0+ `session_message` rows (`content: []`) from `session_part`,
// while falling back cleanly to `<= v2.3.2` inline `session_message.data.content` and
// minimal unit-test SQLite schemas without an `id` column or `session_part` table.
import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function safeJson(raw) {
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string" || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function openReadonlySqlite(file) {
  if (!file || !fs.existsSync(file)) throw new Error(`SQLite database not found: ${file}`);
  try {
    const { Database } = require("bun:sqlite");
    const db = new Database(file, { readonly: true });
    return {
      all: (sql, ...params) => db.query(sql).all(...params),
      get: (sql, ...params) => db.query(sql).get(...params),
      close: () => db.close(),
    };
  } catch (err) {
    try {
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(file, { readOnly: true });
      return {
        all: (sql, ...params) => db.prepare(sql).all(...params),
        get: (sql, ...params) => db.prepare(sql).get(...params),
        close: () => db.close(),
      };
    } catch {
      throw err;
    }
  }
}

function wrapDb(db) {
  if (typeof db?.all === "function" && typeof db?.get === "function") return db;
  if (typeof db?.query === "function") {
    return {
      all: (sql, ...params) => db.query(sql).all(...params),
      get: (sql, ...params) => db.query(sql).get(...params),
    };
  }
  if (typeof db?.prepare === "function") {
    return {
      all: (sql, ...params) => db.prepare(sql).all(...params),
      get: (sql, ...params) => db.prepare(sql).get(...params),
    };
  }
  throw new Error("Unsupported SQLite handle");
}

function detectSchema(conn) {
  const cols = new Set(
    (conn.all("PRAGMA table_info(session_message)") || [])
      .map((c) => String(c?.name || ""))
      .filter(Boolean),
  );
  const partRow = conn.get("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'session_part'");
  let partCols = new Set();
  if (partRow) {
    partCols = new Set(
      (conn.all("PRAGMA table_info(session_part)") || [])
        .map((c) => String(c?.name || ""))
        .filter(Boolean),
    );
  }
  const hasSessionPart =
    Boolean(partRow) &&
    cols.has("id") &&
    partCols.has("message_id") &&
    partCols.has("data");
  return {
    hasId: cols.has("id"),
    hasSeq: cols.has("seq"),
    hasTimeCreated: cols.has("time_created"),
    hasSessionPart,
    partHasSessionId: partCols.has("session_id"),
    partHasOrdinal: partCols.has("ordinal"),
    partHasType: partCols.has("type"),
  };
}

/**
 * Read `session_message` rows for `sessionID`, hydrating `data.content` from `session_part`
 * whenever inline `content` is empty/absent (OpenCode v2.4.0+).
 *
 * Accepts either an already-open SQLite connection or a database file path.
 * Returns `[{ id?, seq?, type, data: <parsed object> }, ...]`.
 */
export function readHydratedSessionMessages(dbOrFile, sessionID, { afterSeq = null, orderBy = "seq" } = {}) {
  const ownConn = typeof dbOrFile === "string" ? openReadonlySqlite(dbOrFile) : null;
  const conn = ownConn || wrapDb(dbOrFile);
  try {
    const schema = detectSchema(conn);
    const selectCols = [
      ...(schema.hasId ? ["id"] : []),
      ...(schema.hasSeq ? ["seq"] : []),
      "type",
      "data",
    ].join(", ");

    let orderClause = "rowid";
    if (orderBy === "time_created" && schema.hasTimeCreated) {
      orderClause = schema.hasSeq ? "time_created, seq" : "time_created";
    } else if (schema.hasSeq) {
      orderClause = "seq";
    } else if (schema.hasTimeCreated) {
      orderClause = "time_created";
    }

    const useAfter = afterSeq !== null && afterSeq !== undefined && schema.hasSeq;
    const sql = useAfter
      ? `SELECT ${selectCols} FROM session_message WHERE session_id = ? AND seq > ? ORDER BY ${orderClause}`
      : `SELECT ${selectCols} FROM session_message WHERE session_id = ? ORDER BY ${orderClause}`;
    const rawRows = useAfter ? conn.all(sql, sessionID, afterSeq) : conn.all(sql, sessionID);

    const rows = (rawRows || []).map((r) => ({
      ...(schema.hasId ? { id: r.id } : {}),
      ...(schema.hasSeq ? { seq: r.seq } : {}),
      type: r.type,
      data: safeJson(r.data) || {},
    }));

    if (!schema.hasSessionPart || !rows.length) return rows;

    const needIds = [];
    for (const r of rows) {
      if (!r.id) continue;
      if (!Array.isArray(r.data.content) || r.data.content.length === 0) {
        needIds.push(r.id);
      }
    }
    if (!needIds.length) return rows;

    const pSelect = [
      "message_id",
      ...(schema.partHasOrdinal ? ["ordinal"] : []),
      ...(schema.partHasType ? ["type"] : []),
      "data",
    ].join(", ");
    const pOrder = schema.partHasOrdinal ? "message_id, ordinal" : "rowid";

    const queryByMessageIds = (ids, withSession = false) => {
      const acc = [];
      const CHUNK = 400;
      for (let i = 0; i < ids.length; i += CHUNK) {
        const slice = ids.slice(i, i + CHUNK);
        const placeholders = slice.map(() => "?").join(", ");
        const batch = withSession
          ? conn.all(
              `SELECT ${pSelect} FROM session_part WHERE session_id = ? AND message_id IN (${placeholders}) ORDER BY ${pOrder}`,
              sessionID,
              ...slice,
            )
          : conn.all(
              `SELECT ${pSelect} FROM session_part WHERE message_id IN (${placeholders}) ORDER BY ${pOrder}`,
              ...slice,
            );
        if (batch?.length) acc.push(...batch);
      }
      return acc;
    };

    let partRows = [];
    if (useAfter && needIds.length <= 400) {
      partRows = queryByMessageIds(needIds, schema.partHasSessionId);
    } else if (schema.partHasSessionId) {
      partRows = conn.all(
        `SELECT ${pSelect} FROM session_part WHERE session_id = ? ORDER BY ${pOrder}`,
        sessionID,
      );
    } else {
      partRows = queryByMessageIds(needIds, false);
    }

    if (!partRows?.length) return rows;

    const byMessage = new Map();
    for (const pr of partRows) {
      const mid = pr?.message_id;
      if (!mid) continue;
      const pObj = safeJson(pr.data);
      if (!pObj || typeof pObj !== "object") continue;
      if (!pObj.type && pr.type) pObj.type = pr.type;
      let list = byMessage.get(mid);
      if (!list) {
        list = [];
        byMessage.set(mid, list);
      }
      list.push(pObj);
    }

    for (const r of rows) {
      if (!r.id || (Array.isArray(r.data.content) && r.data.content.length > 0)) continue;
      const hydrated = byMessage.get(r.id);
      if (!hydrated?.length) continue;
      r.data = { ...r.data, content: hydrated };
      if ((r.type === "user" || r.type === "synthetic") && typeof r.data.text !== "string") {
        const txt = hydrated
          .filter((p) => p?.type === "text" && typeof p.text === "string")
          .map((p) => p.text)
          .join("\n");
        if (txt) r.data.text = txt;
      }
    }

    return rows;
  } finally {
    if (ownConn) {
      try { ownConn.close(); } catch {}
    }
  }
}

/**
 * Convenience helper returning flattened `{ ...data, id?, seq?, type }` message objects
 * suitable for `tab-guard`, `approval-gate`, and `context-engine` `sessionRows`.
 */
export function queryHydratedMessages(dbOrFile, sessionID, afterSeq = null) {
  return readHydratedSessionMessages(dbOrFile, sessionID, { afterSeq }).map((r) => ({
    ...(r.data && typeof r.data === "object" ? r.data : {}),
    ...(r.id !== undefined ? { id: r.id } : {}),
    ...(r.seq !== undefined ? { seq: r.seq } : {}),
    type: r.type,
  }));
}
