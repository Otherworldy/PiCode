import {createHash} from "node:crypto";

/** Stable across Host/client restarts but not across workspace or install generations. */
export function installedOwnerKey(o:{workspaceKey:string; pluginId:string; installIdentity:string; installDigest:string}):string {
  return createHash("sha256").update(JSON.stringify([o.workspaceKey,o.pluginId,o.installIdentity,o.installDigest])).digest("hex");
}
