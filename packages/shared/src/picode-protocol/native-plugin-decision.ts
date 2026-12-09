import {z} from "zod";
export const DECISION_READ="plugin.decisions.read",DECISION_WRITE="plugin.decisions.write";
const id=z.string().trim().min(1).max(128),version=z.literal(1),decisionRef=z.string().regex(/^pd_[0-9a-f-]{36}$/u);
const contentVersion=id,optionId=id;
const option=z.strictObject({id:optionId,label:z.string().trim().min(1).max(160)});
const options=z.array(option).min(2).max(8).refine(a=>new Set(a.map(o=>o.id)).size===a.length);
const summary=z.string().trim().min(1).max(4096).refine(t=>new TextEncoder().encode(t).length<=4096);
export const pluginDecisionRequestSchema=z.discriminatedUnion("op",[
 z.strictObject({version,op:z.literal("register"),businessKey:id,contentVersion,summary,options,replaces:decisionRef.optional()}),
 z.strictObject({version,op:z.literal("withdraw"),decisionRef,contentVersion}),
 z.strictObject({version,op:z.literal("get"),decisionRef}),
 z.strictObject({version,op:z.literal("list"),after:decisionRef.optional()})
]);
export const decisionAnswerSchema=z.strictObject({decisionRef,contentVersion,optionId});
export const pluginDecisionItemSchema=z.strictObject({decisionRef,businessKey:id,contentVersion,summary,options,
 state:z.enum(["pending","answered","withdrawn","superseded"]),selected:optionId.optional(),receiptId:z.uuid().optional()});
export type PluginDecisionItem=z.infer<typeof pluginDecisionItemSchema>;
export type PluginDecisionAnswer=z.infer<typeof decisionAnswerSchema>;
export const pluginDecisionReplySchema=z.discriminatedUnion("kind",[
 z.strictObject({kind:z.enum(["decision","settled"]),item:pluginDecisionItemSchema}),
 z.strictObject({kind:z.literal("pending"),items:z.array(pluginDecisionItemSchema).max(16),next:decisionRef.optional()}),
 z.strictObject({kind:z.enum(["conflict","invalid_request","unavailable","limit"])})
]);
export type PluginDecisionReply=z.infer<typeof pluginDecisionReplySchema>;
export const pageDecisionIntent=z.discriminatedUnion("op",[
 z.strictObject({op:z.literal("present"),after:decisionRef.optional()}),
 z.strictObject({op:z.literal("answer"),offerId:z.uuidv4(),...decisionAnswerSchema.shape})
]);
export type PageDecisionIntent=z.infer<typeof pageDecisionIntent>;
export type PageDecisionResult=z.infer<typeof pageDecisionResult>;
export const pageDecisionResult=z.strictObject({status:z.literal("decisionReview"),reply:pluginDecisionReplySchema,offerId:z.uuidv4().optional()});
