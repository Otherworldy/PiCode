import { randomUUID } from "node:crypto";
import { isPluginUiContribution } from "@picode/contracts";
import {
  pluginContextCandidatesSchema,
  pluginContextPreviewSchema,
  type PluginContextQuery,
  type PluginContextResponse,
} from "@picode/shared";
import {
  ensureGuiWorkspaceRunner,
  type GuiRunnerHandles,
  type NativePluginGuiRunnerPorts,
} from "./native-plugin-gui-runners.js";
import { guiRunnerKey } from "./native-plugin-runner-dispatch.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";

export async function queryContextReference(
  op: PluginContextQuery,
  route: {
    runtime: NativePluginRuntimeAuthority;
    runners: GuiRunnerHandles;
    runnerPorts?: NativePluginGuiRunnerPorts;
    workspaceKey: string;
    attachmentId: string;
    current(): boolean;
    onPreview?(current: () => boolean): void;
  },
): Promise<PluginContextResponse> {
  const { runtime, workspaceKey, attachmentId } = route,
    fail = (
      reason: Extract<PluginContextResponse, { kind: "unavailable" }>["reason"],
    ): PluginContextResponse => ({ kind: "unavailable", reason });
  await runtime.waitForAssembly();
  const generation = runtime.generationSnapshot(op.pluginId, workspaceKey);
  const assembly = runtime.assemblyId(op.pluginId, workspaceKey);
  if (!route.current() || !assembly || generation?.viewId !== op.viewId)
    return fail("stale_binding");
  const contribution = runtime
    .listAssembledContributions(workspaceKey)
    .find((g) => g.pluginId === op.pluginId && g.viewId === op.viewId)
    ?.contributions.find((c) => c.id === op.contributionId);
  if (
    !contribution ||
    !isPluginUiContribution(contribution) ||
    contribution.contextReferenceVersion !== 1 ||
    !contribution.runner
  )
    return fail("unavailable");
  const target =
    contribution.scope === "workspace"
      ? { scope: "workspace" as const, workspaceKey }
      : contribution.scope === "session" && op.sessionId
        ? { scope: "session" as const, workspaceKey, sessionId: op.sessionId }
        : undefined;
  if (!target) return fail("unavailable");
  const scope =
    target.scope === "session"
      ? { kind: "session" as const, workspaceKey, sessionId: target.sessionId }
      : undefined;
  const lease = scope && runtime.authority.readLease(scope);
  if (scope && !lease) return fail("unavailable");
  const current = () =>
    route.current() &&
    runtime.assemblyId(op.pluginId, workspaceKey) === assembly &&
    (!scope || runtime.authority.readLease(scope) === lease);
  const name = op.input.step === "search" ? "searchReferences" : "previewReference";
  const action = contribution.actions.find(
    (a) => a.id === name && a.access === "read" && !a.gesture && a.execution !== "job",
  );
  if (!action) return fail("unavailable");
  const handle = await ensureGuiWorkspaceRunner({
    ...route,
    sessionId: scope?.sessionId,
    workspace: op.workspace,
    pluginId: op.pluginId,
    contribution,
    viewId: op.viewId,
    copyId: generation.copyId,
  });
  if (!handle || !current()) return fail("stale_binding");
  const granted = () =>
    action.requires.every((id) => {
      const b = handle.bindings.find((b) => b.target.family === "capability" && b.target.id === id);
      if (!b) return false;
      try {
        runtime.authority.verifyBinding(b);
        return true;
      } catch {
        return false;
      }
    });
  if (!granted()) return fail("not_granted");
  try {
    const { step, ...params } = op.input;
    const result = await handle.runner.call({
      action: name,
      commandId: randomUUID(),
      input: { params },
      sessionId: scope?.sessionId,
      timeoutMs: 5000,
    });
    if (!current()) return fail("stale_binding");
    if (!granted()) return fail("not_granted");
    if (step === "search") {
      const candidates = pluginContextCandidatesSchema.safeParse(result);
      return candidates.success
        ? { kind: "candidates", items: candidates.data.items }
        : fail("invalid_result");
    }
    const preview = pluginContextPreviewSchema.safeParse(result);
    if (!preview.success) return fail("invalid_result");
    if (
      op.input.step !== "preview" ||
      preview.data.id !== op.input.id ||
      (op.input.version !== undefined && preview.data.version !== op.input.version)
    )
      return fail("changed");
    // 预览确认的是原装配/授权和租约；同 ID 会话重开不能用新 runner 兑现旧票据。
    const key = guiRunnerKey(
      attachmentId,
      workspaceKey,
      op.pluginId,
      contribution.id,
      scope?.sessionId,
    );
    route.onPreview?.(() => current() && route.runners.get(key) === handle && granted());
    return {
      kind: "preview",
      receipt: randomUUID(),
      reference: {
        format: 1,
        pluginId: op.pluginId,
        contributionId: op.contributionId,
        viewId: op.viewId,
        target,
        preview: preview.data,
      },
    };
  } catch {
    return fail(current() ? "unavailable" : "stale_binding");
  }
}
