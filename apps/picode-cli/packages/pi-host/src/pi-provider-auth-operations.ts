import { randomUUID } from "node:crypto";
import type { AuthEvent, AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import type { PiProviderAuthOutcome } from "./pi-provider-auth.js";

export type PiProviderAuthMessage =
  | {
      kind: "prompt";
      requestId: string;
      prompt:
        | Omit<Exclude<AuthPrompt, { type: "select" }>, "signal">
        | Omit<Extract<AuthPrompt, { type: "select" }>, "signal">;
    }
  | { kind: "dismiss"; requestId: string }
  | { kind: "notice"; event: AuthEvent }
  | { kind: "outcome"; result: PiProviderAuthOutcome };

interface Owner {
  attachmentId: string;
  workspaceKey: string;
}

interface PendingPrompt {
  answer(value: string): boolean;
}

interface Operation {
  owner: Owner;
  providerId: string;
  controller: AbortController;
  prompts: Map<string, PendingPrompt>;
  active: boolean;
  emit?: (message: PiProviderAuthMessage, operationId: string) => void;
}

const busy = { status: "error", code: "busy" } as const;

export function createPiProviderAuthOperations(adapter: {
  login(providerId: string, interaction: AuthInteraction): Promise<PiProviderAuthOutcome>;
  logout(providerId: string): Promise<PiProviderAuthOutcome>;
}) {
  const operations = new Map<string, Operation>();
  const busyProviders = new Set<string>();

  function release(id: string, operation: Operation) {
    operations.delete(id);
    busyProviders.delete(operation.providerId);
  }

  function owned(owner: Owner, id: string) {
    const operation = operations.get(id);
    return operation?.owner.attachmentId === owner.attachmentId &&
      operation.owner.workspaceKey === owner.workspaceKey
      ? operation
      : undefined;
  }

  function cancelOperation(id: string, operation: Operation) {
    operation.controller.abort();
    if (!operation.active) release(id, operation);
  }

  async function run(id: string, operation: Operation) {
    const signal = operation.controller.signal;
    let result: PiProviderAuthOutcome;
    try {
      result = await adapter.login(operation.providerId, {
        signal,
        async prompt({ signal: promptSignal, ...prompt }) {
          signal.throwIfAborted();
          promptSignal?.throwIfAborted();
          const requestId = randomUUID();
          const pending = Promise.withResolvers<string>();
          const abort = () => {
            if (!operation.prompts.delete(requestId)) return;
            pending.reject(signal.aborted ? signal.reason : promptSignal?.reason);
            operation.emit?.({ kind: "dismiss", requestId }, id);
          };
          operation.prompts.set(requestId, {
            answer(value) {
              if (prompt.type === "select" && !prompt.options.some(({ id }) => id === value))
                return false;
              operation.prompts.delete(requestId);
              pending.resolve(value);
              return true;
            },
          });
          signal.addEventListener("abort", abort, { once: true });
          promptSignal?.addEventListener("abort", abort, { once: true });
          try {
            operation.emit?.({ kind: "prompt", requestId, prompt }, id);
            return await pending.promise;
          } finally {
            operation.prompts.delete(requestId);
            signal.removeEventListener("abort", abort);
            promptSignal?.removeEventListener("abort", abort);
          }
        },
        notify(event) {
          if (!signal.aborted) operation.emit?.({ kind: "notice", event }, id);
        },
      });
    } catch {
      result = { status: "error", code: "login-failed" };
    }
    operation.controller.abort();
    release(id, operation);
    operation.emit?.({ kind: "outcome", result }, id);
  }

  return {
    start(owner: Owner, providerId: string, emit: NonNullable<Operation["emit"]>) {
      if (busyProviders.has(providerId)) return busy;
      const operationId = randomUUID();
      busyProviders.add(providerId);
      operations.set(operationId, {
        owner,
        providerId,
        controller: new AbortController(),
        active: false,
        prompts: new Map(),
        emit,
      });
      return { status: "accepted", operationId } as const;
    },
    activate(owner: Owner, id: string): boolean {
      const operation = owned(owner, id);
      if (!operation || operation.controller.signal.aborted || operation.active) return false;
      operation.active = true;
      void run(id, operation);
      return true;
    },
    answer(owner: Owner, id: string, requestId: string, value: string): boolean {
      return owned(owner, id)?.prompts.get(requestId)?.answer(value) ?? false;
    },
    cancel(owner: Owner, id: string): boolean {
      const operation = owned(owner, id);
      if (!operation) return false;
      cancelOperation(id, operation);
      return true;
    },
    detach(attachmentId?: string) {
      for (const [id, operation] of operations) {
        if (attachmentId !== undefined && operation.owner.attachmentId !== attachmentId) continue;
        operation.emit = undefined;
        cancelOperation(id, operation);
      }
    },
    async logout(providerId: string) {
      if (busyProviders.has(providerId)) return busy;
      busyProviders.add(providerId);
      try {
        return await adapter.logout(providerId);
      } finally {
        busyProviders.delete(providerId);
      }
    },
  };
}
