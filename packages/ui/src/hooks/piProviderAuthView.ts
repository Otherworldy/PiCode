import type { IZCodeAgentService } from "@picode/services";
import type {
  ZCodePiProviderAuthStatus,
  ZCodePiProviderAuthViewEvent,
  ZCodeWorkspaceRef,
} from "@picode/shared";

type Prompt = Extract<ZCodePiProviderAuthViewEvent, { kind: "prompt" }>;
type Notice = Extract<ZCodePiProviderAuthViewEvent, { kind: "notice" }>["event"];
export interface PiProviderAuthView {
  providers: ZCodePiProviderAuthStatus[] | null;
  prompts: Prompt[];
  notice?: Exclude<Notice, { type: "progress" }>;
  progress?: string;
  problem?: string;
  busy: boolean;
}

export const initialPiProviderAuthView: PiProviderAuthView = {
  providers: null,
  prompts: [],
  busy: false,
};

export function createPiProviderAuthView(
  service: Pick<
    IZCodeAgentService,
    "requestPiProviderAuth" | "onPiProviderAuthEvent" | "onAgentRuntimeLifecycle"
  >,
  workspace: ZCodeWorkspaceRef,
  render: (view: PiProviderAuthView) => void,
  refreshCatalog: () => void,
) {
  const request = service.requestPiProviderAuth?.bind(service);
  let view = initialPiProviderAuthView;
  let disposed = false;
  let runtimeEpoch = 0;
  let operationId: string | undefined;
  let cancelRequested = false;
  const patch = (next: Partial<PiProviderAuthView>) => {
    if (disposed) return;
    view = { ...view, ...next };
    render(view);
  };
  const sameWorkspace = (ref: ZCodeWorkspaceRef) =>
    (ref.workspaceIdentity?.trim() || ref.workspacePath) === workspace.workspaceKey;

  async function load() {
    const result = await request?.({ workspace, action: "list" }).catch(() => undefined);
    if (result?.status === "ok" && "providers" in result) patch({ providers: result.providers });
    else patch({ providers: [], problem: "status-failed" });
  }

  function finish(problem?: string) {
    operationId = undefined;
    cancelRequested = false;
    patch({ busy: false, prompts: [], notice: undefined, progress: undefined, problem });
  }

  const events = service.onPiProviderAuthEvent?.((event) => {
    if (
      disposed ||
      !operationId ||
      operationId !== event.operationId ||
      !sameWorkspace(event.workspace)
    )
      return;
    switch (event.kind) {
      case "prompt":
        if (!cancelRequested) patch({ prompts: [...view.prompts, event] });
        break;
      case "dismiss":
        patch({ prompts: view.prompts.filter(({ requestId }) => requestId !== event.requestId) });
        break;
      case "notice":
        if (!cancelRequested) {
          if (event.event.type === "progress") patch({ progress: event.event.message });
          else patch({ notice: event.event });
        }
        break;
      case "outcome":
        finish(
          event.result.status === "error"
            ? event.result.code
            : event.result.status === "ok"
              ? event.result.warning
              : "cancelled",
        );
        if (event.result.status === "ok") {
          void load();
          refreshCatalog();
        }
        break;
    }
  });
  const runtime = service.onAgentRuntimeLifecycle?.((event) => {
    if (
      event.workspaceKey === workspace.workspaceKey &&
      event.state === "unavailable" &&
      view.busy
    ) {
      runtimeEpoch++;
      finish("status-failed");
    }
  });

  async function cancel() {
    cancelRequested = true;
    patch({ prompts: [], notice: undefined, progress: undefined });
    if (!operationId) return;
    const id = operationId;
    const result = await request?.({ workspace, action: "cancel", operationId: id }).catch(
      () => undefined,
    );
    if (id === operationId && result?.status !== "ok") finish("status-failed");
  }

  return {
    load,
    async start(providerId: string) {
      if (view.busy || disposed) return;
      cancelRequested = false;
      const epoch = runtimeEpoch;
      patch({ busy: true, problem: undefined });
      const result = await request?.({ workspace, action: "start", providerId }).catch(
        () => undefined,
      );
      if (result?.status !== "accepted") {
        if (epoch === runtimeEpoch)
          finish(result?.status === "error" ? result.code : "login-failed");
        return;
      }
      if (disposed || cancelRequested || epoch !== runtimeEpoch) {
        await request?.({ workspace, action: "cancel", operationId: result.operationId }).catch(
          () => undefined,
        );
        if (epoch === runtimeEpoch) finish("cancelled");
        return;
      }
      operationId = result.operationId;
      const activated = await request?.({ workspace, action: "activate", operationId }).catch(
        () => undefined,
      );
      if (operationId === result.operationId && activated?.status !== "ok") {
        await cancel();
        if (operationId === result.operationId) finish("login-failed");
      }
    },
    async answer(requestId: string, answer: string) {
      if (!operationId || disposed || cancelRequested) return;
      const id = operationId;
      const result = await request?.({
        workspace,
        action: "answer",
        operationId: id,
        requestId,
        answer,
      }).catch(() => undefined);
      if (id !== operationId) return;
      if (result?.status === "ok")
        patch({ prompts: view.prompts.filter((prompt) => prompt.requestId !== requestId) });
      else if (view.prompts.some((prompt) => prompt.requestId === requestId))
        patch({ problem: "invalid-operation" });
    },
    cancel,
    async logout(providerId: string) {
      if (view.busy || disposed) return;
      patch({ busy: true, problem: undefined });
      const epoch = runtimeEpoch;
      const result = await request?.({ workspace, action: "logout", providerId }).catch(
        () => undefined,
      );
      if (disposed || epoch !== runtimeEpoch) return;
      finish(
        result?.status === "error"
          ? result.code
          : result?.status === "ok" && "warning" in result
            ? result.warning
            : undefined,
      );
      if (result?.status === "ok") {
        void load();
        refreshCatalog();
      }
    },
    dispose() {
      disposed = true;
      events?.dispose();
      runtime?.dispose();
      if (view.busy) void cancel();
    },
  };
}
