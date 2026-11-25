import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

const refreshes = new WeakMap<ModelRuntime, Promise<void>>();
const AVAILABILITY_READ_TIMEOUT_MS = 2_000;

export function refreshPiModelAvailability(runtime: ModelRuntime): Promise<void> {
  const inFlight = refreshes.get(runtime);
  if (inFlight) return inFlight;
  // 外部 Pi 登录只写凭据文件。目录读取前重算可用性，失败时继续读取 SDK 的上次成功快照。
  const refresh = runtime
    .getAvailable(undefined, { signal: AbortSignal.timeout(AVAILABILITY_READ_TIMEOUT_MS) })
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(() => refreshes.delete(runtime));
  refreshes.set(runtime, refresh);
  return refresh;
}
