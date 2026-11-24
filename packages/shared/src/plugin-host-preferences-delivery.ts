import {
  pluginHostPreferencesEventSchema,
  type PluginHostPreferencesEvent,
} from "./plugin-host-preferences.js";

/** One delivery lease. The caller must authenticate the source and lease of each ACK. */
export function createPluginHostPreferencesDelivery(input: {
  canDeliver(): boolean;
  send(sequence: number, event: PluginHostPreferencesEvent): boolean;
}) {
  let closed = false;
  let sent = 0;
  let inFlight: number | undefined;
  let highestRevision = -1;
  let queued: PluginHostPreferencesEvent | undefined;

  function close(): void {
    closed = true;
    inFlight = undefined;
    queued = undefined;
  }

  function flush(): void {
    if (closed || inFlight !== undefined || !queued) return;
    const event = queued;
    queued = undefined;
    try {
      if (sent === Number.MAX_SAFE_INTEGER || !input.canDeliver()) {
        close();
        return;
      }
      // Recheck and send synchronously so a retired binding cannot cross an await boundary.
      inFlight = ++sent;
      if (!input.send(inFlight, event)) close();
    } catch {
      close();
    }
  }

  return {
    get closed() {
      return closed;
    },
    offer(value: unknown): boolean {
      if (closed) return false;
      const parsed = pluginHostPreferencesEventSchema.safeParse(value);
      if (!parsed.success || parsed.data.revision <= highestRevision) return false;
      highestRevision = parsed.data.revision;
      queued = parsed.data;
      flush();
      return !closed;
    },
    ack(sequence: number): boolean {
      if (closed || inFlight === undefined || inFlight !== sequence) return false;
      inFlight = undefined;
      flush();
      return true;
    },
    close,
  };
}
