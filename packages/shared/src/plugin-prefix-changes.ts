import {z} from "zod";

export const FILE_CHANGES_EVENT="workspace.files.changed";
export const PREFIX_CHANGE_LIMITS=Object.freeze({prefixes:8,files:512,changes:32,watchers:16});
export function validPluginChangePath(p:string){
  return p.length>0&&p.length<=512&&p===p.trim()&&!/[\\:<>"|?*\p{Cc}]/u.test(p)&&p.split("/").every(s=>!!s&&s!=="."&&s!==".."&&s.toLowerCase()!==".git"&&!/[. ]$/u.test(s)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(s));
}
const path=z.string().min(1).max(512).refine(validPluginChangePath);
const prefixList=z.array(path).min(1).max(PREFIX_CHANGE_LIMITS.prefixes);
// 页面需要原样传回水位，不能占用 GUI 保留的宿主代次或身份字段。
const cursor=z.uuidv4();
export const pluginFileChangesInput=z.strictObject({op:z.literal("changes"),prefixes:prefixList.optional(),cursor:cursor.optional(),close:z.literal(true).optional()});
export const prefixChangesFrame=z.strictObject({workspace:z.strictObject({workspacePath:z.string().min(1),workspaceIdentity:z.string().min(1).optional()}),lease:z.string().min(1).max(256),op:z.enum(["read","release"]),prefixes:prefixList,cursor:cursor.optional()});
export const prefixChangesReply=z.discriminatedUnion("kind",[
 z.strictObject({kind:z.literal("watching"),cursor}),
 z.strictObject({kind:z.literal("batch"),cursor,reset:z.boolean(),changes:z.array(z.strictObject({path,kind:z.enum(["added","deleted","modified"])})).max(PREFIX_CHANGE_LIMITS.changes)}),
 z.strictObject({kind:z.enum(["closed","unavailable"])}),
]);
export type PrefixChangesFrame=z.infer<typeof prefixChangesFrame>;
export type PrefixChangesReply=z.infer<typeof prefixChangesReply>;
