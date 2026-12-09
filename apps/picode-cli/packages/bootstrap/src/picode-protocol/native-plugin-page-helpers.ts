import { timingSafeEqual } from "node:crypto";
import {
  getPluginUiSlot,
  isPluginUiContribution,
  PLUGIN_UI_CONTRACT_VERSION,
  PLUGIN_TOOL_INTERACTION_RESPOND,
  PLUGIN_UI_KIND_VERSION,
  resolvePluginUiContribution,
  type PluginContribution,
} from "@picode/contracts";
import type { NativePluginGrantTarget } from "@picode/pi-host";
import {
  type NativePluginPageCloseInput,
  type NativePluginPageClientInput,
  type NativePluginPageHandle,
  type NativePluginPageInstanceErrorCode,
  type NativePluginPageInstanceFailure,
  type NativePluginPageOpenInput,
  type NativePluginPageOpenOutcome,
  type NativePluginPageReadInput,
  type NativePluginPageReadPreviewInput,
  type NativePluginPageRegisterPreviewInput,
  type NativePluginPageSettingsCommand,
  type NativePluginPageWorkspace,
  type PageCandidate,
  type PageInstance,
  type PageOwner,
} from "./native-plugin-page-types.js";
import type { NativePluginRuntimeAuthority } from "./native-plugin-runtime-authority.js";
import { resolveSurfaceEntry } from "./native-plugin-runtime-contract.js";

const APP_PAGE_DISPLAY_CAPABILITY_ID = "app.client.read";

const ERROR_MESSAGES: Readonly<Record<NativePluginPageInstanceErrorCode, string>> = {
  plugin_page_instance_denied: "Plugin page resource is not available",
  plugin_page_instance_detached: "Plugin page instance is not attached to this connection",
  plugin_page_instance_invalid: "Plugin page instance request is invalid",
  plugin_page_instance_limit: "Plugin page instance limit is reached",
  plugin_page_instance_not_granted: "Plugin page display permission has not been granted",
  plugin_page_instance_stale: "Plugin page install generation changed",
  plugin_page_instance_unavailable: "Plugin page is not available",
  plugin_page_instance_unsupported: "Plugin page is not supported",
};

export function collectPageCandidates(
  assembled: ReadonlyArray<{ pluginId: string; contributions: readonly PluginContribution[]; viewId: string }>,
  slotFilter?: ReadonlySet<string>,
  interactive=false,
): PageCandidate[] {
  const candidates: PageCandidate[] = [];
  for (const gen of assembled) {
    for (const c of gen.contributions) {
      // 调用专属页面不能在普通页面目录亮相；直接按贡献 ID 打开同样不签发实例。
      if (!isPluginUiContribution(c) || c.capabilities.includes(PLUGIN_TOOL_INTERACTION_RESPOND)!==interactive) continue;
      if (slotFilter && !slotFilter.has(c.slot)) continue;
      const slot = getPluginUiSlot(c.slot);
      if (!slot || !slot.renderers.includes("page")) continue;
      const res = resolvePluginUiContribution({
        contribution: c,
        host: { kindVersion: PLUGIN_UI_KIND_VERSION, renderers: slot.renderers },
      });
      if (res.status === "unsupported" || res.declaration.renderer !== "page") continue;
      const entry = resolveSurfaceEntry([c], c.id);
      if (entry === undefined || entry !== res.declaration.page.entry) continue;
      candidates.push({
        contributionId: c.id,
        entry,
        ...(res.declaration.page.previewBridge ? { previewBridge: res.declaration.page.previewBridge } : {}),
        pluginId: gen.pluginId,
        title: c.title ?? c.id,
        viewId: gen.viewId,
        scopeKind: c.scope === "resource" ? "workspace" : c.scope,
        ...(c.capabilities.includes("workspace.automations.runNow") || (c.capabilities.includes("navigation.open") && c.capabilities.includes("workspace.git.read"))?{inspectDomainRoutes:true}:{}),
        requiresAppClientRead: c.capabilities.includes(APP_PAGE_DISPLAY_CAPABILITY_ID),
      });
    }
  }
  return candidates.toSorted(
    (a, b) => a.pluginId.localeCompare(b.pluginId) || a.contributionId.localeCompare(b.contributionId),
  );
}

export function displayTarget(candidate: PageCandidate): NativePluginGrantTarget {
  return candidate.requiresAppClientRead
    ? { family: "capability", id: APP_PAGE_DISPLAY_CAPABILITY_ID, version: PLUGIN_UI_CONTRACT_VERSION }
    : { family: "self" };
}

export function displayScope(owner: PageOwner, candidate: PageCandidate) {
  return candidate.scopeKind === "app" && candidate.requiresAppClientRead
    ? { kind: "app" as const }
    : { kind: "workspace" as const, workspaceKey: owner.workspaceKey };
}

export function withTemporaryBinding<T>(
  runtime: NativePluginRuntimeAuthority,
  owner: PageOwner,
  candidate: PageCandidate,
  produce: () => T,
): T {
  const binding = runtime.issueBinding({
    attachmentId: owner.attachmentId,
    contributionId: candidate.contributionId,
    pluginId: candidate.pluginId,
    scope: displayScope(owner, candidate),
    target: displayTarget(candidate),
  });
  try {
    return produce();
  } finally {
    runtime.authority.releaseBinding(binding.bindingId);
  }
}

export function pageHandle(
  instance: PageInstance,
  intents: NonNullable<NativePluginPageHandle["scopedPlatformIntents"]>,
): Extract<NativePluginPageOpenOutcome, { status: "opened" }> {
  const allowPreview = intents.includes("untrusted-html-preview");
  return {
    status: "opened",
    instance: {
      contributionId: instance.contributionId,
      entry: instance.entry,
      generation: instance.binding.generation,
      instanceId: instance.instanceId,
      pluginId: instance.pluginId,
      ...(allowPreview && instance.previewBridgeToken
        ? { previewBridgeToken: instance.previewBridgeToken }
        : {}),
      ...(intents.length === 0 ? {} : { scopedPlatformIntents: intents }),
      token: instance.token,
    },
  };
}

export function failure(code: NativePluginPageInstanceErrorCode): NativePluginPageInstanceFailure {
  return { code, message: ERROR_MESSAGES[code], status: "error" };
}

export function isAttachedInstance(
  instance: PageInstance | undefined,
  owner: PageOwner,
  all: Map<string, PageInstance>,
): instance is PageInstance {
  return (
    !!instance &&
    !instance.closed &&
    all.get(instance.instanceId) === instance &&
    instance.attachmentId === owner.attachmentId &&
    instance.connectionGeneration === owner.connectionGeneration &&
    instance.workspaceKey === owner.workspaceKey
  );
}

export function isSettingsCommand(command: NativePluginPageSettingsCommand): boolean {
  if (!isRecord(command) || typeof command.instanceId !== "string" || command.instanceId.length === 0) {
    return false;
  }
  if (command.action === "subscribe" || command.action === "release") return true;
  if (command.action === "ack") return Number.isSafeInteger(command.sequence) && command.sequence > 0;
  if (command.action === "offer") {
    const rev = (command.event as { revision?: unknown } | undefined)?.revision;
    return typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 0;
  }
  return false;
}

export function instanceErrorCode(error: unknown): NativePluginPageInstanceErrorCode {
  const f = error as { code?: unknown; denial?: unknown } | undefined;
  if (f?.code === "plugin_authority_revoked") {
    return f.denial === "stale_install"
      ? "plugin_page_instance_stale"
      : f.denial === "unsupported"
        ? "plugin_page_instance_unsupported"
        : "plugin_page_instance_not_granted";
  }
  if (f?.code === "plugin_authority_stale_install") return "plugin_page_instance_stale";
  if (
    f?.code === "plugin_authority_lease" ||
    f?.code === "plugin_authority_binding" ||
    f?.code === "plugin_authority_attachment"
  ) {
    return "plugin_page_instance_detached";
  }
  if (
    f?.code === "plugin_authority_target" ||
    f?.code === "plugin_authority_scope" ||
    f?.code === "plugin_runtime_surface_unknown"
  ) {
    return "plugin_page_instance_unsupported";
  }
  return "plugin_page_instance_unavailable";
}

export function sameToken(a: string, b: string): boolean {
  const l = Buffer.from(a, "utf8");
  const r = Buffer.from(b, "utf8");
  return l.length === r.length && timingSafeEqual(l, r);
}

export function boundLimit(v: number | undefined, fallback: number): number {
  return v !== undefined && Number.isSafeInteger(v) && v >= 1 ? v : fallback;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseWorkspace(raw: unknown): NativePluginPageWorkspace | undefined {
  if (!isRecord(raw) || typeof raw.workspacePath !== "string" || !raw.workspacePath) return undefined;
  return {
    workspacePath: raw.workspacePath,
    ...(typeof raw.workspaceIdentity === "string" ? { workspaceIdentity: raw.workspaceIdentity } : {}),
    ...(typeof raw.remoteSessionId === "string" ? { remoteSessionId: raw.remoteSessionId } : {}),
  };
}

export function parseClientInput(
  raw: unknown,
  allowed: readonly string[],
): NativePluginPageClientInput | undefined {
  if (!isRecord(raw) || !Object.keys(raw).every((k) => allowed.includes(k))) return undefined;
  if (typeof raw.connectionAttachmentId !== "string" || !raw.connectionAttachmentId) return undefined;
  if (
    typeof raw.connectionGeneration !== "number" ||
    !Number.isSafeInteger(raw.connectionGeneration) ||
    raw.connectionGeneration < 1
  ) {
    return undefined;
  }
  const workspace = parseWorkspace(raw.workspace);
  return workspace
    ? { connectionAttachmentId: raw.connectionAttachmentId, connectionGeneration: raw.connectionGeneration, workspace }
    : undefined;
}

export function parseOpenInput(raw: unknown): NativePluginPageOpenInput | undefined {
  const input = parseClientInput(raw, [
    "connectionAttachmentId",
    "connectionGeneration",
    "workspace",
    "pluginId",
    "contributionId",
    "slot",
    "sessionId","interactionId",
  ]);
  if (!input || !isRecord(raw) || typeof raw.pluginId !== "string" || typeof raw.contributionId !== "string") {
    return undefined;
  }
  return {
    ...input,
    pluginId: raw.pluginId,
    contributionId: raw.contributionId,
    ...(typeof raw.interactionId==="string"?{interactionId:raw.interactionId}:{}),
    ...(typeof raw.slot === "string" ? { slot: raw.slot } : {}),
    ...(typeof raw.sessionId === "string" ? { sessionId: raw.sessionId } : {}),
  };
}

export function parseCloseInput(raw: unknown): NativePluginPageCloseInput | undefined {
  const input = parseClientInput(raw, ["connectionAttachmentId", "connectionGeneration", "workspace", "instanceId"]);
  if (!input || !isRecord(raw) || typeof raw.instanceId !== "string" || !raw.instanceId) return undefined;
  return { ...input, instanceId: raw.instanceId };
}

export function parseRegisterPreviewInput(
  raw: unknown,
): NativePluginPageRegisterPreviewInput | undefined {
  const input = parseClientInput(raw, [
    "connectionAttachmentId",
    "connectionGeneration",
    "workspace",
    "instanceId",
    "html",
  ]);
  if (
    !input ||
    !isRecord(raw) ||
    typeof raw.instanceId !== "string" ||
    !raw.instanceId ||
    typeof raw.html !== "string" ||
    raw.html.length === 0
  ) {
    return undefined;
  }
  return { ...input, instanceId: raw.instanceId, html: raw.html };
}

export function parseReadPreviewInput(raw: unknown): NativePluginPageReadPreviewInput | undefined {
  const allowed = ["asset", "instanceId", "signal", "token"];
  if (!isRecord(raw) || !Object.keys(raw).every((k) => allowed.includes(k))) return undefined;
  if (
    typeof raw.instanceId !== "string" ||
    typeof raw.token !== "string" ||
    (raw.asset !== "doc" && raw.asset !== "bridge")
  ) {
    return undefined;
  }
  if (raw.signal !== undefined && !(raw.signal instanceof AbortSignal)) return undefined;
  return {
    asset: raw.asset,
    instanceId: raw.instanceId,
    token: raw.token,
    ...(raw.signal ? { signal: raw.signal } : {}),
  };
}

export function parseReadInput(raw: unknown): NativePluginPageReadInput | undefined {
  const allowed = ["instanceId", "maxBytes", "relativePath", "signal", "token"];
  if (!isRecord(raw) || !Object.keys(raw).every((k) => allowed.includes(k))) return undefined;
  if (typeof raw.instanceId !== "string" || typeof raw.token !== "string" || typeof raw.relativePath !== "string") {
    return undefined;
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw.token)) return undefined;
  return {
    instanceId: raw.instanceId,
    token: raw.token,
    relativePath: raw.relativePath,
    ...(typeof raw.maxBytes === "number" ? { maxBytes: raw.maxBytes } : {}),
    ...(raw.signal ? { signal: raw.signal as AbortSignal } : {}),
  };
}
