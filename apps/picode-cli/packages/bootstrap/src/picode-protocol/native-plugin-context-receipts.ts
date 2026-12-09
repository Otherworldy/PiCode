import { createHash } from "node:crypto";
import type { PluginContextReference, PluginContextResponse } from "@picode/shared";
const LIMIT = 1024,
  TTL = 30 * 60_000;
type Origin = { attachmentId: string; generation: number };
type Command = {
  workspaceKey: string;
  sessionId: string | null;
  type: "createSession" | "sendText";
  commandId: string;
  clientId: string;
  text: string;
};
export type PluginContextAdmissionTarget = Command & { first: boolean };
const denied = () =>
  Object.assign(
    new Error("Plugin context changed or is no longer available; select it again or remove it."),
    { reasonCode: "guard.pluginContextReselect" },
  );
const digest = (values: unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("base64url");
const fingerprint = (r: PluginContextReference) =>
  digest([
    r.pluginId,
    r.contributionId,
    r.viewId,
    r.target.workspaceKey,
    r.target.scope,
    r.target.scope === "session" ? r.target.sessionId : null,
    r.preview.id,
    r.preview.version,
    r.preview.label,
    r.preview.content,
  ]);
const cmdKey = (c: Command) => JSON.stringify([c.clientId, c.commandId]);
const cmdHash = (c: Command, tickets: readonly string[]) =>
  digest([c.workspaceKey, c.sessionId, c.type, c.text, tickets]);
type Slot = {
  hash: string;
  expires: number;
  workspaceKey: string;
  sessionId?: string;
  origin: Origin;
  current: () => boolean;
  read: () => Promise<PluginContextResponse>;
};
function addBounded<V>(map: Map<string, V>, k: string, v: V, max: number) {
  if (!map.has(k) && map.size >= max) map.delete(map.keys().next().value!);
  map.set(k, v);
}
/** Only expiring preview/gesture proofs live here. CommandInbox owns admission and the accepted queue. */
export class PluginContextReceipts {
  private readonly slots = new Map<string, Slot>();
  private readonly handoffs = new Map<string, { hash: string; expires: number }>();
  remember(
    result: Extract<PluginContextResponse, { kind: "preview" }>,
    sessionId: string | undefined,
    origin: Origin,
    current: () => boolean,
    read: Slot["read"],
  ) {
    const { reference, receipt } = result;
    addBounded(
      this.slots,
      receipt,
      {
        hash: fingerprint(reference),
        expires: Date.now() + TTL,
        workspaceKey: reference.target.workspaceKey,
        sessionId,
        origin,
        current,
        read,
      },
      LIMIT,
    );
  }
  private select(tickets: readonly string[], to: Command) {
    if (!tickets.length || tickets.length > 4 || new Set(tickets).size !== tickets.length)
      throw denied();
    return tickets.map((ticket) => {
      const s = this.slots.get(ticket);
      if (
        !s ||
        s.workspaceKey !== to.workspaceKey ||
        (s.sessionId && s.sessionId !== to.sessionId) ||
        !s.current() ||
        s.expires <= Date.now()
      )
        throw denied();
      return s;
    });
  }
  authorize(tickets: readonly string[], to: Command, origin: Origin) {
    try {
      if (
        !this.select(tickets, to).every(
          (s) =>
            s.origin.attachmentId === origin.attachmentId &&
            s.origin.generation === origin.generation,
        )
      )
        return false;
      const key = cmdKey(to),
        hash = cmdHash(to, tickets),
        old = this.handoffs.get(key);
      if (old && old.expires > Date.now()) return old.hash === hash;
      addBounded(this.handoffs, key, { hash, expires: Date.now() + 60_000 }, 256);
      return true;
    } catch {
      return false;
    }
  }
  async resolve(
    tickets: readonly string[],
    to: PluginContextAdmissionTarget,
  ): Promise<PluginContextReference[]> {
    const handoff = this.handoffs.get(cmdKey(to));
    if (!handoff || handoff.expires <= Date.now() || handoff.hash !== cmdHash(to, tickets))
      throw denied();
    const selected = this.select(tickets, to);
    if (selected.some((s) => !s.sessionId && !to.first)) throw denied();
    const snapshots = await Promise.all(
      selected.map(async (s) => {
        const r = await s.read();
        if (r.kind !== "preview" || fingerprint(r.reference) !== s.hash) throw denied();
        return r.reference;
      }),
    );
    if (
      this.handoffs.get(cmdKey(to)) !== handoff ||
      handoff.expires <= Date.now() ||
      selected.some(
        (s, i) => this.slots.get(tickets[i]!) !== s || !s.current() || s.expires <= Date.now(),
      )
    )
      throw denied();
    return snapshots;
  }
  clear() {
    this.slots.clear();
    this.handoffs.clear();
  }
}
