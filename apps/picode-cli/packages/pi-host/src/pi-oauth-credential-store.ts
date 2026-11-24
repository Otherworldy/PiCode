import type { AuthOperationOptions, CredentialStore } from "@earendil-works/pi-ai";
import { AuthStorage } from "@earendil-works/pi-coding-agent";

export class PiOAuthCredentialConflict extends Error {}

export function createPiOAuthCredentialStore(authPath: string) {
  const storage = AuthStorage.create(authPath);
  const guards = new WeakMap<AbortSignal, { providerId: string; operation: "login" | "logout" }>();
  const credentials: CredentialStore = {
    read: (providerId, options) => storage.read(providerId, options),
    list: (options) => storage.list(options),
    modify(providerId, update, options) {
      const guard = options?.signal && guards.get(options.signal);
      if (guard?.providerId !== providerId || guard.operation !== "login") {
        return storage.modify(providerId, update, options);
      }
      // 预读之后共享目录还可能被其他窗口写入。必须在 Pi 的文件锁内再次检查。
      return storage.modify(
        providerId,
        (current) => {
          if (current?.type === "api_key") throw new PiOAuthCredentialConflict();
          return update(current);
        },
        options,
      );
    },
    delete(providerId, options) {
      const guard = options?.signal && guards.get(options.signal);
      if (guard?.providerId !== providerId || guard.operation !== "logout") {
        return storage.delete(providerId, options);
      }
      return storage.delete(providerId, options, (current) => {
        if (current?.type !== "oauth") throw new PiOAuthCredentialConflict();
      });
    },
  };
  return {
    credentials,
    async guarded<T>(
      providerId: string,
      operation: "login" | "logout",
      signal: AbortSignal,
      run: () => Promise<T>,
    ): Promise<T> {
      guards.set(signal, { providerId, operation });
      try {
        return await run();
      } finally {
        guards.delete(signal);
      }
    },
    list: (options?: AuthOperationOptions) => storage.list(options),
  };
}

export function isPiOAuthCredentialConflict(error: unknown): boolean {
  return (
    error instanceof PiOAuthCredentialConflict ||
    (error instanceof Error && error.cause instanceof PiOAuthCredentialConflict)
  );
}
