import { PLUGIN_TOOL_INTERACTION_RESPOND, PLUGIN_TOOL_INTERACTION_IMAGES, type PluginContribution } from "@picode/contracts";
import type {
  NativePluginAuthorityQuery,
  NativePluginAuthorityDescriptor,
  RegisteredToolInteraction,
} from "@picode/pi-host";

/** Attaching a page never registers, enables or hides the existing Pi tool. */
export function registeredToolInteractionTargets(input: {
  pluginId: string;
  workspaceKey: string;
  viewId: string;
  generation: string;
  contributions: readonly PluginContribution[];
  current(): boolean;
  read(query: NativePluginAuthorityQuery): NativePluginAuthorityDescriptor | undefined;
}): RegisteredToolInteraction[] {
  const targets = new Map<string, RegisteredToolInteraction | undefined>();
  for (const entry of input.contributions) {
    if (entry.kind !== "toolInteraction" || !entry.registeredTool) continue;
    const name = entry.registeredTool;
    if (targets.has(name)) {
      targets.set(name, undefined);
      continue;
    }
    const capture=(id:string)=> {
        let epoch: number | undefined;
        return () => {
          if (!input.current()) return "stale_binding";
          const grant = input.read({
            pluginId: input.pluginId,
            workspaceKey: input.workspaceKey,
            attachmentWorkspaceKey: input.workspaceKey,
            target: { family: "capability", id, version: 1 },
          });
          if (
            !grant ||
            grant.pluginId !== input.pluginId ||
            grant.assemblyId !== input.generation ||
            grant.viewId !== input.viewId
          )
            return "stale_binding";
          if (!grant.granted)
            return grant.denial === "unsupported" ? "unsupported_route" : "not_granted";
          if (epoch !== undefined && epoch !== grant.epoch) return "stale_binding";
          epoch = grant.epoch;
          return "available";
        };
      };
    targets.set(name,{toolName:name,surfaceId:entry.surfaceId,generation:input.generation,captureAccess:()=>capture(PLUGIN_TOOL_INTERACTION_RESPOND),captureImageAccess:()=>input.contributions.some(p=>p.kind==="ui"&&p.id===entry.surfaceId&&p.capabilities.includes(PLUGIN_TOOL_INTERACTION_IMAGES))?capture(PLUGIN_TOOL_INTERACTION_IMAGES):()=>"not_granted"});
  }
  return [...targets.values()].filter(
    (item): item is RegisteredToolInteraction => item !== undefined,
  );
}
