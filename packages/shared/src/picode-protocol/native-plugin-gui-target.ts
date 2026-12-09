import { z } from "zod";
import {
  NATIVE_PLUGIN_GUI_CONTRIBUTION_ID_MAX_CHARS,
  NATIVE_PLUGIN_GUI_ID_MAX_CHARS,
} from "./native-plugin-gui-slots.js";

export const guiId = z.string().min(1).max(NATIVE_PLUGIN_GUI_ID_MAX_CHARS);
export const guiContributionId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u)
  .max(NATIVE_PLUGIN_GUI_CONTRIBUTION_ID_MAX_CHARS);

export const zcodeNativePluginGuiWorkspaceSchema = z.strictObject({
  workspacePath: z.string().min(1).max(4096),
  workspaceIdentity: z.string().trim().min(1).max(4096).optional(),
  remoteSessionId: guiId.optional(),
});

/** 仅由可信 UI 的物理挂载产生；不属于 iframe 动作协议。 */
export const observeSessionSurfaceSchema = z.strictObject({
  kind: z.literal("observeSessionSurface"),
  action: z.enum(["retain", "release"]),
  workspace: zcodeNativePluginGuiWorkspaceSchema,
  pluginId: guiId,
  contributionId: guiContributionId,
  viewId: guiId,
  sessionId: guiId,
  mountId: guiId,
});
