import { resolve } from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

const CATALOG_NOTIFY_DEBOUNCE_MS = 25;

type CatalogChangeListener = () => void;

const listeners = new Set<CatalogChangeListener>();
const observedRuntimes = new WeakSet<ModelRuntime>();
const warmupInFlight = new Map<string, Promise<void>>();
const warmupDone = new Set<string>();

function scopeKey(agentDir: string, cwd: string): string {
  return `${resolve(agentDir)}\0${resolve(cwd)}`;
}

export function subscribePiModelCatalogChanges(listener: CatalogChangeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function catalogFingerprint(runtime: ModelRuntime): string {
  const providers = runtime
    .getProviders()
    .map(
      (provider) =>
        `${provider.id}\0${provider.auth?.oauth ? "1" : "0"}\0${provider.auth?.apiKey ? "1" : "0"}`,
    )
    .sort()
    .join("\n");
  const registered = runtime.getRegisteredProviderIds().slice().sort().join("\n");
  const available = runtime
    .getAvailableSnapshot()
    .map((model) => `${model.provider}\0${model.id}\0${model.name}\0${model.api}`)
    .sort()
    .join("\n");
  return `${providers}\n--\n${registered}\n--\n${available}`;
}

/**
 * 观察 Pi ModelRuntime 的供应商注册、刷新与凭据变更。
 * 只要注册供应商或可用模型集合发生变化，就防抖通知协议层推送轻量目录快照。
 */
export function attachPiModelCatalogObserver(runtime: ModelRuntime): void {
  if (observedRuntimes.has(runtime)) return;
  observedRuntimes.add(runtime);

  let lastFingerprint = catalogFingerprint(runtime);
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const scheduleIfChanged = () => {
    const nextFingerprint = catalogFingerprint(runtime);
    if (nextFingerprint === lastFingerprint) return;
    lastFingerprint = nextFingerprint;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          // 单个订阅者异常不影响其他监听者
        }
      }
    }, CATALOG_NOTIFY_DEBOUNCE_MS);
    debounceTimer.unref?.();
  };

  const target = runtime as unknown as Record<string, (...args: unknown[]) => unknown>;
  const syncMethods = [
    "registerProvider",
    "registerNativeProvider",
    "unregisterProvider",
    "registerVirtualModel",
    "unregisterVirtualModel",
  ] as const;
  for (const method of syncMethods) {
    const original = target[method];
    if (typeof original !== "function") continue;
    target[method] = function (this: unknown, ...args: unknown[]) {
      try {
        return original.apply(this, args);
      } finally {
        scheduleIfChanged();
      }
    };
  }

  const asyncMethods = [
    "refresh",
    "login",
    "logout",
    "setRuntimeApiKey",
    "removeRuntimeApiKey",
    "getAvailable",
  ] as const;
  for (const method of asyncMethods) {
    const original = target[method];
    if (typeof original !== "function") continue;
    target[method] = function (this: unknown, ...args: unknown[]) {
      const result = original.apply(this, args);
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        return (result as Promise<unknown>).finally(() => {
          scheduleIfChanged();
        });
      }
      scheduleIfChanged();
      return result;
    };
  }
}

export function markPiExtensionProvidersLoaded(agentDir: string, cwd: string): void {
  warmupDone.add(scopeKey(agentDir, cwd));
}

export async function waitPiExtensionWarmupIfRunning(agentDir: string, cwd: string): Promise<void> {
  const running = warmupInFlight.get(scopeKey(agentDir, cwd));
  if (running) await running.catch(() => undefined);
}

/**
 * 在尚未开启任何会话前，后台非阻塞预注册已启用扩展的供应商声明（不触发 session_start）。
 * 同 (agentDir, cwd) 进程内最多执行一次，并可被后续真实会话的 extensionCache 复用。
 */
export function warmProductionExtensionProviders(input: {
  agentDir: string;
  cwd: string;
  run: () => Promise<void>;
}): void {
  const key = scopeKey(input.agentDir, input.cwd);
  if (warmupDone.has(key) || warmupInFlight.has(key)) return;
  const flight = Promise.resolve()
    .then(input.run)
    .then(
      () => {
        warmupDone.add(key);
      },
      () => {
        // 后台预热失败不阻塞目录读取，后续会话启动时仍会正常加载扩展。
      },
    )
    .finally(() => {
      if (warmupInFlight.get(key) === flight) {
        warmupInFlight.delete(key);
      }
    });
  warmupInFlight.set(key, flight);
}
