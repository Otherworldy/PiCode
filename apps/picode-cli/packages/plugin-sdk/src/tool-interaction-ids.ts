export const PLUGIN_TOOL_INTERACTION_RESPOND = "session.toolInteraction.respond";
export const PLUGIN_TOOL_INTERACTION_IMAGES = "session.toolInteraction.images";
export function isToolInteractionCapability(
  id: string,
): id is typeof PLUGIN_TOOL_INTERACTION_RESPOND | typeof PLUGIN_TOOL_INTERACTION_IMAGES {
  return id === PLUGIN_TOOL_INTERACTION_RESPOND || id === PLUGIN_TOOL_INTERACTION_IMAGES;
}
