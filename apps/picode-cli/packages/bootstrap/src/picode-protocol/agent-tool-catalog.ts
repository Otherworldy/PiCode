// 设置页按目标工作区即时扫描工具候选，不依赖活动会话。
import { randomUUID } from "node:crypto";
import {
  isRemoteWorkspaceIdentity,
  zcodeAgentToolCatalogParamsSchema,
  type ZCodeAgentToolCatalogResult,
} from "@picode/shared";
import {
  isChildToolName,
  listPiAgentTools,
  planZcodePluginSession,
  readProcessSshRemoteSpec,
} from "@picode/pi-host";
import { createPiCapabilityPorts } from "./pi-capabilities.js";
import { parseParams, type ZCodeProtocolAgentServerContext } from "./server-types.js";

export async function getAgentToolCatalog(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<ZCodeAgentToolCatalogResult> {
  const { workspace } = parseParams(zcodeAgentToolCatalogParamsSchema, rawParams);
  const { workspacePath: cwd, workspaceIdentity } = workspace;
  const pluginPlan = await planZcodePluginSession(cwd);
  const supportsNative =
    !workspace.remoteSessionId &&
    !isRemoteWorkspaceIdentity(workspaceIdentity ?? "") &&
    !readProcessSshRemoteSpec(cwd);
  const ports = createPiCapabilityPorts(() => context);
  const nativePlan = supportsNative
    ? await ports.nativePluginPiExtensions?.({
        cwd,
        workspaceIdentity,
        sessionId: `tool-catalog:${randomUUID()}`,
      })
    : undefined;
  try {
    const [tools, statusTools] = await Promise.all([
      listPiAgentTools(cwd, undefined, pluginPlan, nativePlan?.entries),
      supportsNative ? ports.nativePluginTools?.(cwd) : undefined,
    ]);
    const names = new Set(tools.map((tool) => tool.name));
    for (const binding of statusTools ?? []) {
      const { name } = binding.tool;
      if (binding.kind !== "status" || !isChildToolName(name) || names.has(name)) continue;
      names.add(name);
      tools.push({ name, source: "nativePlugin" });
    }
    return { tools: tools.sort((left, right) => left.name.localeCompare(right.name)) };
  } finally {
    nativePlan?.dispose();
  }
}
