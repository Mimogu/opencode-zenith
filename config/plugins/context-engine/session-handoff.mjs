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
    const metadata = { zenithHandoffFrom: sourceSessionID };
    const created = await retryOnce(() => session.create({
      id: sessionID, location: { directory: workDir }, metadata,
      title: `Zenith handoff · ${sourceSessionID.slice(-8)}`,
      ...(source.agent && { agent: source.agent }),
      ...(source.model && { model: source.model }),
      ...(source.permissions && { permissions: source.permissions }),
    }));
    const target = created?.data ?? created;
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
