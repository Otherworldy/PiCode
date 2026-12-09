import { z } from "zod";

// 非法的会话引用也不能回落到普通文件路径解析。
export const SSH_CHAT_REF_PREFIX = "ssh-chat:";
export const sshChatRefSchema = z.string().regex(/^ssh-chat:[a-f0-9]{32}$/u);
export const SSH_CHAT_UPLOAD_PREFIX = "ssh-chat-";
export const sshChatUploadIdSchema = z.string().regex(/^ssh-chat-[a-f0-9]{32}$/u);
export const SSH_CHAT_TRANSFER_TIMEOUT_MS = 10 * 60_000;
export const sshChatOperationIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/u);
const nonEmpty = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\r\n]+$/u)
  .refine((value) => !value.includes("\0"));
const target = {
  workspaceIdentity: nonEmpty,
  remoteSessionId: nonEmpty,
  sessionId: nonEmpty,
  operationId: sshChatOperationIdSchema,
};
const binding = { ...target, version: z.literal(1), connectionId: nonEmpty };
const file = {
  fileName: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^/\\\r\n]+$/u)
    .refine((value) => !value.includes("\0")),
  mime: z
    .string()
    .min(3)
    .max(255)
    .regex(/^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+$/u),
};
export const sshChatRequestSchema = z.discriminatedUnion("action", [
  z.object({ ...binding, ...file, action: z.literal("path"), localPath: nonEmpty }).strict(),
  z.object({ ...binding, ...file, action: z.literal("reserve") }).strict(),
  z.object({ ...binding, action: z.literal("release") }).strict(),
]);
export type SshChatRequest = z.infer<typeof sshChatRequestSchema>;

export const sshChatPreparedSchema = z
  .object({
    kind: z.literal("ssh-chat-v1"),
    ...target,
    staged: z.literal(false),
    ref: sshChatRefSchema,
    bytes: z.number().int().nonnegative().safe(),
  })
  .strict();
export type SshChatPrepared = z.infer<typeof sshChatPreparedSchema>;
export const sshChatReservedSchema = z
  .object({
    kind: z.literal("reserved"),
    uploadId: sshChatUploadIdSchema,
  })
  .strict();
export const sshChatResultSchema = z.discriminatedUnion("kind", [
  sshChatPreparedSchema,
  sshChatReservedSchema,
  z.object({ kind: z.literal("released") }).strict(),
]);
export type SshChatResult = z.infer<typeof sshChatResultSchema>;
