import {z} from "zod";
export const NAVIGATION_OPEN="navigation.open";
export const AUTOMATION_RUN="workspace.automations.runNow";
const label=z.string().min(1).max(512);
const ref=z.uuidv4();
const line=z.int().min(1).max(1_000_000);
const id=z.string().min(1).max(256);
export const resourceSelection=z.discriminatedUnion("kind",[
 z.strictObject({kind:z.literal("file"),path:label}),
 z.strictObject({kind:z.literal("diff"),path:label,staged:z.boolean()}),
 z.strictObject({kind:z.literal("session")}),
 z.strictObject({kind:z.literal("message"),messageId:id.optional()}),
 z.strictObject({kind:z.literal("automation"),automationId:id}),
]);
export const resourceUse=z.strictObject({resourceRef:ref,startLine:line.optional(),endLine:line.optional(),actionKey:z.uuidv7().optional()}).refine(p=>p.endLine===undefined||(p.startLine!==undefined&&p.endLine>=p.startLine&&p.endLine-p.startLine<=1000));
export const pageResourceIntent=z.discriminatedUnion("op",[
 z.strictObject({op:z.literal("issue"),selection:resourceSelection}),
 z.strictObject({op:z.enum(["preview","confirm","lookup"]),use:resourceUse}),
]);
export const manualActionReply=z.discriminatedUnion("status",[
 z.strictObject({status:z.literal("accepted"),runRef:z.string().min(1).max(256),expiresAt:z.int().positive()}),
 z.strictObject({status:z.enum(["unavailable","conflict","pending_verification"])}),
]);
export const manualActionFrame=z.strictObject({
 workspace:z.strictObject({workspacePath:z.string().trim().min(1).max(4096),workspaceIdentity:z.string().min(1).max(4096).optional()}),
 owner:z.string().regex(/^[a-f0-9]{64}$/u),automationId:id,key:z.uuidv7(),op:z.enum(["lookup","run"]),expectedUpdatedAt:z.int().nonnegative().optional()
});
const destination=z.discriminatedUnion("kind",[
 z.strictObject({kind:z.literal("session"),sessionId:id}),
 z.strictObject({kind:z.literal("message"),sessionId:id,messageId:id,query:z.string().min(1).max(256)}),
 z.strictObject({kind:z.literal("file"),title:label,content:z.string().max(131072),startLine:line,endLine:line}),
 z.strictObject({kind:z.literal("diff"),title:label,patch:z.string().max(65536)}),
]);
export const pageResourceReply=z.discriminatedUnion("kind",[
 z.strictObject({kind:z.literal("reference"),resourceRef:ref}),
 z.strictObject({kind:z.literal("preview"),label,action:z.enum(["navigate","run"])}),
 z.strictObject({kind:z.literal("destination"),destination}),
 z.strictObject({kind:z.literal("receipt"),receipt:manualActionReply}),
 z.strictObject({kind:z.enum(["stale","unavailable","denied"])}),
]);
export const pageResourceResult=z.strictObject({status:z.literal("pageResource"),reply:pageResourceReply});
export type ResourceSelection=z.infer<typeof resourceSelection>;
export type ResourceUse=z.infer<typeof resourceUse>;
export type ResourceIntent=z.infer<typeof pageResourceIntent>;
export type ResourceReply=z.infer<typeof pageResourceReply>;
export type ResourceDestination=z.infer<typeof destination>;
export type ManualActionFrame=z.infer<typeof manualActionFrame>;
export type ManualActionReply=z.infer<typeof manualActionReply>;
