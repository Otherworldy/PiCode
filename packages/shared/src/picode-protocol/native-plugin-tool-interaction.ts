import { z } from "zod";
import {
  isInteractionDraftImageRef,
  isInteractionAnswerImageRef,
  isToolInteractionRequest,
  isToolInteractionAnswer,
  isToolInteractionResult,
  type InteractionDraftImageRef,
  type InteractionAnswerImageRef,
  type ToolInteractionRequest,
  type ToolInteractionAnswer,
  type ToolInteractionResult,
} from "@picode/plugin-sdk/tool-interaction";

export const interactionDraftImageRefSchema = z.custom<InteractionDraftImageRef>(
  isInteractionDraftImageRef,
);
export const interactionAnswerImageRefSchema = z.custom<InteractionAnswerImageRef>(
  isInteractionAnswerImageRef,
);
export const toolInteractionRequestSchema =
  z.custom<ToolInteractionRequest>(isToolInteractionRequest);
export const toolInteractionAnswerSchema = z.custom<ToolInteractionAnswer>(isToolInteractionAnswer);
const fieldId=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/);
const imageMime=z.enum(["image/png","image/jpeg","image/webp"]);
const uploadId=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const draft=z.discriminatedUnion("status",[
  z.strictObject({status:z.literal("cancelled")}),
  z.strictObject({status:z.literal("submitted"),answers:z.array(z.strictObject({fieldId,selected:z.array(fieldId).max(32).optional(),text:z.string().max(65536).optional(),images:z.array(interactionDraftImageRefSchema).max(8).optional()})).max(32)})
]);
export const interactionOfferSchema=z.strictObject({token:z.uuid(),submissionKey:z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),digest:z.string().regex(/^[a-f0-9]{64}$/)});
export const interactionPageIntent=z.discriminatedUnion("op",[
 z.strictObject({op:z.literal("read")}),
 z.strictObject({op:z.literal("review"),submissionKey:interactionOfferSchema.shape.submissionKey,answer:draft}),
 z.strictObject({op:z.literal("begin"),fieldId,uploadId,fileName:z.string().min(1).max(200),mime:imageMime,totalBytes:z.number().int().positive().max(20*1024*1024),totalChunks:z.number().int().positive().max(512),checksum:z.string().regex(/^sha256:[a-f0-9]{64}$/)}),
 z.strictObject({op:z.literal("chunk"),fieldId,uploadId,chunkIndex:z.number().int().nonnegative(),dataBase64:z.base64().max(700000)}),
 z.strictObject({op:z.enum(["abort","commit"]),fieldId,uploadId}),
 z.strictObject({op:z.literal("remove"),fieldId,ref:interactionDraftImageRefSchema})
]);
export const interactionPageReply=z.discriminatedUnion("kind",[
 z.strictObject({kind:z.literal("declaration"),request:toolInteractionRequestSchema,images:z.boolean()}),
 z.strictObject({kind:z.literal("offer"),proof:interactionOfferSchema}),
 z.strictObject({kind:z.literal("stage"),nextChunkIndex:z.number().int().nonnegative(),ref:interactionDraftImageRefSchema.optional()}),
 z.strictObject({kind:z.literal("ok")}),z.strictObject({kind:z.literal("unavailable"),code:z.string().max(80)})
]);
export type InteractionPageIntent=z.infer<typeof interactionPageIntent>;
export type InteractionPageReply=z.infer<typeof interactionPageReply>;
export type InteractionPageOffer=z.infer<typeof interactionOfferSchema>;
export type InteractionPageDraft=z.infer<typeof draft>;
export const toolInteractionResultSchema = z.custom<ToolInteractionResult>(isToolInteractionResult);
export type {
  InteractionDraftImageRef,
  InteractionAnswerImageRef,
  ToolInteractionRequest,
  ToolInteractionAnswer,
  ToolInteractionResult,
};
