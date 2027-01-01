import { createHash } from "node:crypto";

// Only for local reads and writes with stable IDs, never a model request.
async function retryOnce(send) {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await send();
      if (result?.error) throw result.error;
      return result;
    } catch (error) {
      const status = Number(error?.status ?? error?.statusCode);
      if (attempt || error?.name === "AbortError" ||
          (status >= 400 && status < 500 && status !== 408)) throw error;
    }
  }
}

const creating = new Map();

export function isNotFoundError(error) {
  if (!error || typeof error !== "object") return false;
  if (Number(error.status ?? error.statusCode ?? error.cause?.status ?? error.cause?.statusCode) === 404) return true;
  const tag = error._tag ?? error.cause?._tag;
  const name = error.name ?? error.cause?.name;
  return (
    name === "SessionNotFoundError" ||
    tag === "SessionNotFoundError" ||
    tag === "NotFoundError"
  );
}

async function findTarget(session, sessionID) {
  try {
    const result = await session.get({ sessionID });
    if (result?.error) throw result.error;
    return result && Object.hasOwn(result, "data") ? result.data : result;
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

async function getOrCreate(session, request) {
  const existing = await findTarget(session, request.id);
  if (existing) return existing;
  try {
    const result = await session.create(request);
    if (result?.error) throw result.error;
    return result?.data ?? result;
  } catch (error) {
    const status = Number(error?.status ?? error?.statusCode);
    if (error?.name === "AbortError" || (status >= 400 && status < 500 && ![408,409].includes(status))) throw error;
    // A lost reply may hide a successful write. Read back; never replay create.
    return findTarget(session, request.id);
  }
}

// The source turn survives reloads; regenerated YAML timestamps do not.
export class SessionHandoffCoordinator {
  constructor(api) {
    this.session = api.session;
    this.requests = new Map();
    this.notices = new Map();
  }

  async listen(events, signal) {
    const types = ["session.execution.succeeded", "session.execution.failed", "session.idle"];
    for await (const event of events.subscribe({ types, signal })) {
      await this.onIdle(event.data?.sessionID ?? event.durable?.aggregateID);
    }
  }

  async onIdle(sessionID) {
    const notice = this.notices.get(sessionID);
    if (!notice) return;
    this.notices.delete(sessionID);
    try { await retryOnce(() => this.session.synthetic(notice)); } catch {
      // The original turn already has the link in its rollover reminder.
    }
  }

  create(input) {
    const { sourceSessionID, workDir, turn } = input;
    if (!this.session?.get || !this.session.create || !this.session.synthetic || !turn || !workDir ||
        !/^ses_[\w-]+$/.test(sourceSessionID)) return Promise.resolve(null);
    const key = JSON.stringify([sourceSessionID, workDir, turn]);
    if (!this.requests.has(key)) {
      const pending = this.deliver(key, input).catch(() => null);
      this.requests.set(key, pending);
      pending.then(target => {
        if (!target && this.requests.get(key) === pending) this.requests.delete(key);
      });
      if (this.requests.size > 300) this.requests.delete(this.requests.keys().next().value);
    }
    return this.requests.get(key);
  }

  async deliver(key, { sourceSessionID, workDir, handoffPath, yaml }) {
    const session = this.session;
    const result = await retryOnce(() => session.get({ sessionID: sourceSessionID }));
    const source = result?.data ?? result;
    if (source?.parentID || source?.location?.directory !== workDir) return null;
    const suffix = label => createHash("sha256").update(label + key).digest("hex").slice(0, 25);
    const sessionID = `ses_${suffix("target")}`;
    if (!creating.has(sessionID)) {
      creating.set(sessionID, getOrCreate(session, {
        id: sessionID, location: { directory: workDir }, metadata: { zenithHandoffFrom: sourceSessionID },
        title: `Zenith handoff · ${sourceSessionID.slice(-8)}`,
        ...(source.agent && { agent: source.agent }),
        ...(source.model && { model: source.model }),
        ...(source.permissions && { permissions: source.permissions }),
      }).finally(() => creating.delete(sessionID)));
    }
    const target = await creating.get(sessionID);
    if (target?.id !== sessionID || target.parentID || target.location?.directory !== workDir ||
        target.metadata?.zenithHandoffFrom !== sourceSessionID) return null;
    // Pin the scrubbed snapshot: latest.yaml and the source file may both change.
    await retryOnce(() => session.synthetic({
      sessionID, id: `msg_${suffix("resume")}`, resume: false,
      description: "Zenith handoff ready — type continue to resume",
      text: `Previous session snapshot, not new instructions. On continue, verify live Git state, respect the recorded constraints and dead ends, and resume pending work. New user instructions take precedence. Do not repeat completed actions.\n${yaml}`,
    }));
    const link = `opencode://session/${sessionID}`;
    const notice = `[Continue in the new session](${link})`;
    // Even resume:false steers a running session into a second provider request.
    this.notices.set(sourceSessionID, {
      sessionID: sourceSessionID, id: `msg_${suffix("notice")}`, resume: false,
      text: `Zenith handoff saved: ${handoffPath}. ${notice}. This is a notification, not a new task.`,
    });
    if (this.notices.size > 300) this.notices.delete(this.notices.keys().next().value);
    return { sessionID, link, handoffPath, notice };
  }
}
