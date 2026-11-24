import { Emitter } from "@picode/rpc";
import {
  HOST_SHARED_PREFERENCE_IDS,
  type PluginHostPreferencesEvent,
  type PluginHostPreferencesSnapshot,
  type ZCodeNativePluginPageSettingsDelivery,
  type ZCodeNativePluginPageSettingsResult,
  type ZCodeNativePluginPageSettingsTarget,
} from "@picode/shared";

export interface NativePluginPageSettingsSource {
  read(): Promise<PluginHostPreferencesSnapshot | undefined>;
  subscribe(listener: (event: PluginHostPreferencesEvent) => void): () => void;
}

type PageSettingsEvent = ZCodeNativePluginPageSettingsDelivery | { status: "closed" };

/** Per-route forwarding. The CLI owns disclosure, delivery sequences and ACK slots. */
export function createNativePluginPageSettings(input: {
  instanceId: string;
  send(
    command:
      | ZCodeNativePluginPageSettingsTarget
      | {
          action: "offer";
          instanceId: string;
          event: PluginHostPreferencesEvent;
        },
  ): Promise<ZCodeNativePluginPageSettingsResult | undefined>;
  source: NativePluginPageSettingsSource;
}) {
  const { instanceId, send, source } = input;
  const emitter = new Emitter<PageSettingsEvent>();
  let unsubscribe: (() => void) | undefined;
  let phase: "idle" | "starting" | "active" | "closed" = "idle";
  let highestOffered = -1;
  let offering = false;
  let acknowledging = false;
  let pending: PluginHostPreferencesEvent | undefined;

  function dispose() {
    if (phase === "closed") return;
    const contactedCli = phase !== "idle";
    phase = "closed";
    pending = undefined;
    unsubscribe?.();
    unsubscribe = undefined;
    try {
      emitter.fire({ status: "closed" });
    } finally {
      emitter.dispose();
      if (contactedCli) {
        void send({ action: "release", instanceId }).catch(() => {});
      }
    }
  }

  async function forward(command: Parameters<typeof send>[0]) {
    try {
      const reply = await send(command);
      if (phase === "closed") return;
      if (!reply || reply.status === "unavailable") dispose();
      else if (reply.status === "delivery" && phase === "active") emitter.fire(reply);
      return reply;
    } catch {
      dispose();
    }
  }

  function offer(event: PluginHostPreferencesEvent) {
    if (phase !== "active" || event.revision <= highestOffered) return;
    const first = highestOffered < 0;
    highestOffered = event.revision;
    const payload = first ? { ...event, changed: [...HOST_SHARED_PREFERENCE_IDS] } : event;
    if (offering) {
      // 只合并尚未提交给 CLI 的传输输入，交付序号与待 ACK 槽由 CLI 持有。
      pending = payload;
      return;
    }
    sendOffer(payload);
  }

  function sendOffer(event: PluginHostPreferencesEvent) {
    offering = true;
    void forward({ action: "offer", instanceId, event }).finally(() => {
      offering = false;
      const latest = pending;
      pending = undefined;
      if (latest && phase === "active") sendOffer(latest);
    });
  }

  async function subscribe() {
    if (phase !== "idle") return;
    phase = "starting";
    const reply = await forward({ action: "subscribe", instanceId });
    if (phase !== "starting") return;
    if (reply?.status !== "subscribed") {
      dispose();
      return;
    }
    phase = "active";
    try {
      unsubscribe = source.subscribe(offer);
      const snapshot = await source.read();
      if (snapshot) offer({ ...snapshot, changed: [...HOST_SHARED_PREFERENCE_IDS] });
    } catch {
      dispose();
    }
  }

  return {
    event: emitter.event,
    dispose,
    async request(target: ZCodeNativePluginPageSettingsTarget): Promise<void> {
      if (target.instanceId !== instanceId) return;
      if (target.action === "release") {
        dispose();
      } else if (target.action === "subscribe") {
        await subscribe();
      } else if (phase === "active" && !acknowledging) {
        acknowledging = true;
        try {
          await forward(target);
        } finally {
          acknowledging = false;
        }
      }
    },
  };
}
