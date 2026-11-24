import { HOST_SHARED_PREFERENCE_IDS, type PluginHostPreferencesEvent } from "@picode/shared";
import type { NativePluginRuntimeUiRunner } from "./native-plugin-runtime-runner.js";

type Runner = NativePluginRuntimeUiRunner["runner"];
type WorkspaceWatch = Pick<Runner, "watchHostWorkspaceChanges">;

/** 在 runner 握手完成前只保留最新快照，握手后的队列由 Pi Host runner 持有。 */
export function createNativePluginSettingsRunner(input: {
  create(): Promise<Pick<NativePluginRuntimeUiRunner, "dispose"> & {
    runner: Pick<Runner, "invoke" | "watchHostSettings"> & Partial<WorkspaceWatch>;
  }>;
  watchSettings?: boolean;
  watchWorkspaceChanges?(watch: NonNullable<WorkspaceWatch["watchHostWorkspaceChanges"]>): Promise<(() => void) | undefined>;
  onClose(closing: Promise<void>): void;
}) {
  let closed = false;
  let pending: PluginHostPreferencesEvent | undefined;
  let runner: Awaited<ReturnType<typeof input.create>> | undefined;
  let lease: Awaited<ReturnType<NativePluginRuntimeUiRunner["runner"]["watchHostSettings"]>>;
  let releaseWorkspaceChanges: (() => void) | undefined;
  let creating: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  function close() {
    if (closing) return closing;
    closed = true;
    pending = undefined;
    lease?.release();
    releaseWorkspaceChanges?.();
    const disposing = runner?.dispose();
    closing = Promise.allSettled([creating, disposing]).then(() => undefined);
    input.onClose(closing);
    return closing;
  }

  function begin() {
    creating ??= input.create().then(async (created) => {
      if (closed) {
        await created.dispose();
        return;
      }
      runner = created;
      if (input.watchWorkspaceChanges && created.runner.watchHostWorkspaceChanges) {
        const watch = created.runner.watchHostWorkspaceChanges.bind(created.runner);
        const release = await input.watchWorkspaceChanges(watch).catch(() => undefined);
        if (closed) {
          release?.();
          return;
        }
        releaseWorkspaceChanges = release;
      }
      if (input.watchSettings === false) return;
      const opened = await runner.runner.watchHostSettings();
      if (closed) {
        opened?.release();
        return;
      }
      lease = opened;
      if (!lease) return;
      const latest = pending;
      pending = undefined;
      if (latest) lease.offer({ ...latest, changed: [...HOST_SHARED_PREFERENCE_IDS] });
    }).catch(() => { void close(); });
  }

  return {
    get closed() { return closed; },
    offer(event: PluginHostPreferencesEvent) {
      if (closed || input.watchSettings === false) return;
      if (lease) {
        lease.offer(event);
        if (lease.closed) close();
        return;
      }
      if (!pending || event.revision > pending.revision) pending = event;
      begin();
    },
    async invoke(actionId: string, value: unknown) {
      if (closed) throw new Error("Settings runner closed");
      begin();
      await creating;
      if (closed || !runner) throw new Error("Settings runner unavailable");
      await runner.runner.invoke(actionId, value);
    },
    close,
  };
}
