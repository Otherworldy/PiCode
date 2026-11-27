import {
  createPiProviderAuthOperations,
  createProductionPiProviderAuth,
  workspaceKey,
} from "@picode/pi-host";
import {
  isRemoteWorkspaceIdentity,
  zcodePiProviderAuthEventSchema,
  zcodePiProviderAuthParamsSchema,
  type ZCodePiProviderAuthEvent,
  type ZCodePiProviderAuthListResult,
  type ZCodePiProviderAuthResult,
} from "@picode/shared";

export function createProtocolPiProviderAuth(
  emit: (event: ZCodePiProviderAuthEvent) => void,
  createAdapter: () => ReturnType<
    typeof createProductionPiProviderAuth
  > = createProductionPiProviderAuth,
) {
  let adapter: ReturnType<typeof createProductionPiProviderAuth> | undefined;
  function getAdapter() {
    adapter ??= createAdapter().catch((error: unknown) => {
      adapter = undefined;
      throw error;
    });
    return adapter;
  }
  const operations = createPiProviderAuthOperations({
    async login(providerId, interaction) {
      const auth = await getAdapter();
      return auth.login(providerId, interaction);
    },
    async logout(providerId) {
      const auth = await getAdapter();
      return auth.logout(providerId);
    },
  });
  const ok = { status: "ok" } as const;
  const invalid = { status: "error", code: "invalid-operation" } as const;

  return {
    async request(
      raw: unknown,
    ): Promise<ZCodePiProviderAuthResult | ZCodePiProviderAuthListResult> {
      const parsed = zcodePiProviderAuthParamsSchema.safeParse(raw);
      if (!parsed.success) return invalid;
      const params = parsed.data;
      const { attachmentId } = params;
      if (params.action === "detach") {
        operations.detach(attachmentId);
        return ok;
      }
      const { workspace } = params;
      if (
        workspace.remoteSessionId ||
        isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "")
      ) {
        return { status: "error", code: "local-only" };
      }
      const owner = {
        attachmentId,
        workspaceKey: workspaceKey(workspace.workspaceIdentity, workspace.workspacePath),
      };
      switch (params.action) {
        case "list":
          try {
            return await (await getAdapter()).list();
          } catch {
            return { status: "error", code: "status-failed" };
          }
        case "start":
          return operations.start(owner, params.providerId, (message, operationId) => {
            const event = zcodePiProviderAuthEventSchema.safeParse({
              ...message,
              attachmentId,
              workspace,
              operationId,
            });
            if (event.success) emit(event.data);
            else if (message.kind === "outcome") {
              emit({
                kind: "outcome",
                result: { status: "error", code: "login-failed" },
                attachmentId,
                workspace,
                operationId,
              });
            } else {
              throw new Error("Invalid Pi authorization interaction");
            }
          });
        case "activate":
          return operations.activate(owner, params.operationId) ? ok : invalid;
        case "answer":
          return operations.answer(owner, params.operationId, params.requestId, params.answer)
            ? ok
            : invalid;
        case "cancel":
          return operations.cancel(owner, params.operationId) ? ok : invalid;
        case "logout":
          try {
            return await operations.logout(params.providerId);
          } catch {
            return { status: "error", code: "logout-failed" };
          }
      }
    },
    disconnect: () => operations.detach(),
  };
}
