// OpenSpec `add-native-plugin-platform` 3.4 的附件投影：元数据、预览与字节分权。
//
// - 元数据只来自权威投影，不携带路径、资产 ref 或字节。
// - `attachmentId` 是绑定引用：读取时重新从投影证明来源，插件不能提供路径、
//   mime 或上限；跨会话、伪造部件、被隐藏/被 rewind 掉的消息一律拒绝。
// - 预览只放行 image/video/pdf 并沿用 V4 预览上限；字节走内容资产所有者的通用上限。
// - 读取前、投影后、异步读取完成后都复核授权，读取期间撤权不会交付字节。
import { PROTOCOL_V4_LIMITS } from "@picode/shared/picode-protocol-v4";
import type { FilePart, MessageWithParts } from "@picode/contracts";
import { shouldHideInvalidToolCallFromProduct } from "../tool-call-product-visibility.js";
import {
  PluginSessionContentError,
  assertAuthorized,
  openContentView,
  pluginMetadataOf,
  requireVisibleMessage,
  type PluginSessionContentOptions,
} from "./plugin-session-content-shared.js";
import {
  encodeToolReference,
  decodeAttachmentReference,
  encodeAttachmentReference,
} from "./plugin-session-content-refs.js";

/** 单条消息最多列出的附件条目数。 */
export const PLUGIN_SESSION_CONTENT_MAX_ATTACHMENTS_PER_MESSAGE = 32;
/** 附件文件名的展示上限。 */
const MAX_FILE_NAME_CHARS = 200;

export type PluginSessionAttachmentKind = "image" | "video" | "pdf" | "file";

export type PluginSessionAttachmentOwner =
  | { kind: "message"; partId: string }
  | { kind: "toolResult"; partId: string; toolCallId: string };

export interface PluginSessionAttachmentMetadata {
  /** 宿主签发的绑定引用：只编码投影身份，不是路径、不是资产 ref。 */
  attachmentId: string;
  messageId: string;
  owner: PluginSessionAttachmentOwner;
  kind: PluginSessionAttachmentKind;
  fileName: string;
  mime: string;
  /** 已知的附件字节数；未知时为 null，读取时再按实际字节判定。 */
  sizeBytes: number | null;
  sha256: string | null;
  /** 媒体 MIME 且已知大小未超预览上限时，可单独申请预览。 */
  previewAvailable: boolean;
  /** 已知大小超过任意读取路径的上限：元数据可见，读取会被拒绝。 */
  exceedsReadLimit: boolean;
  /** 仅当前插件自己的私有字段切片；宿主调用或非本人字段时为 undefined。 */
  pluginMetadata?: unknown;
}

export interface PluginSessionMessageAttachments {
  sessionId: string;
  messageId: string;
  branchGeneration: number;
  attachments: PluginSessionAttachmentMetadata[];
  totalAttachments: number;
  attachmentsTruncated: boolean;
}

export interface PluginSessionAttachmentChunk {
  sessionId: string;
  attachmentId: string;
  mediaType: string;
  /** 资产所有者报告的完整字节数（不是分片长度）。 */
  totalBytes: number;
  /** 下一段的 offset；已到末尾时为 null。 */
  nextOffset: number | null;
  bytes: Uint8Array;
}

/**
 * 内容资产所有者的读取面（与 `readSessionAttachment` 形状一致）。
 * 只收投影里证明过的 ref 与 mime，不收路径；插件永远拿不到该端口。
 */
export interface PluginSessionAttachmentContentPort {
  read(input: {
    sessionId: string;
    ref: string;
    mime: string;
    maxBytes: number;
    messageId: string;
    attachmentIndex: number;
  }): Promise<{ bytes: Uint8Array; mediaType: string }>;
}

export interface PluginSessionMessageContentInput extends PluginSessionContentOptions {
  sessionId: string;
  messageId: string;
}

export interface PluginSessionAttachmentReadInput extends PluginSessionContentOptions {
  attachments: PluginSessionAttachmentContentPort;
  sessionId: string;
  attachmentId: string;
  offset: number;
  limit: number;
}

interface ResolvedAttachment {
  attachmentId: string;
  messageId: string;
  owner: PluginSessionAttachmentOwner;
  kind: PluginSessionAttachmentKind;
  fileName: string;
  mime: string;
  sizeBytes: number | null;
  sha256: string | null;
  pluginMetadata: unknown;
  /** 只交给内容资产所有者，不出现在任何 DTO 中。 */
  ref: string;
  attachmentIndex: number;
}

export async function listPluginSessionMessageAttachments(
  input: PluginSessionMessageContentInput,
): Promise<PluginSessionMessageAttachments> {
  const view = await openContentView(input, input.sessionId, {
    kind: "attachment-metadata",
    messageId: input.messageId,
  });
  const message = requireVisibleMessage(view, input.messageId, "content_message_not_found");
  const resolved = collectMessageAttachments(view.sessionId, message, input.pluginId);
  const page = resolved.slice(0, PLUGIN_SESSION_CONTENT_MAX_ATTACHMENTS_PER_MESSAGE);

  return {
    sessionId: view.sessionId,
    messageId: String(message.info.id),
    branchGeneration: view.branchGeneration,
    attachments: page.map(attachmentMetadataOf),
    totalAttachments: resolved.length,
    attachmentsTruncated: resolved.length > page.length,
  };
}

/** 已发送 image/video/pdf 预览：媒体 MIME 与预览上限，与 V4 `attachmentRead` 对齐。 */
export function readPluginSessionAttachmentPreview(
  input: PluginSessionAttachmentReadInput,
): Promise<PluginSessionAttachmentChunk> {
  return readAttachmentChunk(input, "preview");
}

/** 任意已授权附件字节（share 语义）：不改变媒体预览的授权范围。 */
export function readPluginSessionAttachmentBytes(
  input: PluginSessionAttachmentReadInput,
): Promise<PluginSessionAttachmentChunk> {
  return readAttachmentChunk(input, "bytes");
}

function collectMessageAttachments(
  sessionId: string,
  message: MessageWithParts,
  pluginId: string | undefined,
): ResolvedAttachment[] {
  const messageId = String(message.info.id);
  const resolved: ResolvedAttachment[] = [];
  let attachmentIndex = 0;

  for (const part of message.parts) {
    if (part.type === "file") {
      resolved.push(
        resolvedAttachment(
          sessionId,
          messageId,
          part,
          { kind: "message", partId: String(part.id) },
          attachmentIndex++,
          pluginId,
        ),
      );
      continue;
    }
    if (part.type !== "tool" || part.state.status !== "completed") continue;
    if (shouldHideInvalidToolCallFromProduct(part.tool, part.metadata)) continue;
    const toolCallId = encodeToolReference({ sessionId, messageId, partId: String(part.id) });
    for (const attachment of part.state.attachments ?? []) {
      resolved.push(
        resolvedAttachment(
          sessionId,
          messageId,
          attachment,
          { kind: "toolResult", partId: String(part.id), toolCallId },
          attachmentIndex++,
          pluginId,
        ),
      );
    }
  }

  return resolved;
}

function resolvedAttachment(
  sessionId: string,
  messageId: string,
  part: FilePart,
  owner: PluginSessionAttachmentOwner,
  attachmentIndex: number,
  pluginId: string | undefined,
): ResolvedAttachment {
  return {
    attachmentId: encodeAttachmentReference({
      sessionId,
      messageId,
      partId: String(part.id),
      index: attachmentIndex,
    }),
    messageId,
    owner,
    kind: attachmentKindOf(part.mime),
    fileName: displayFileName(part),
    mime: part.mime,
    sizeBytes: knownSizeBytes(part),
    sha256: knownSha256(part),
    pluginMetadata: pluginMetadataOf(part.metadata, pluginId),
    // 资产 ref 只来自权威投影，插件不能提供；它不出现在 DTO 中。
    ref: part.url,
    attachmentIndex,
  };
}

function attachmentMetadataOf(attachment: ResolvedAttachment): PluginSessionAttachmentMetadata {
  const previewable = attachment.kind !== "file";
  return {
    attachmentId: attachment.attachmentId,
    messageId: attachment.messageId,
    owner: attachment.owner,
    kind: attachment.kind,
    fileName: attachment.fileName,
    mime: attachment.mime,
    sizeBytes: attachment.sizeBytes,
    sha256: attachment.sha256,
    previewAvailable:
      previewable &&
      (attachment.sizeBytes === null || attachment.sizeBytes <= previewMaxBytes(attachment.mime)),
    exceedsReadLimit: exceedsReadLimit(attachment.sizeBytes),
    ...(attachment.pluginMetadata === undefined
      ? {}
      : { pluginMetadata: attachment.pluginMetadata }),
  };
}

async function readAttachmentChunk(
  input: PluginSessionAttachmentReadInput,
  mode: "preview" | "bytes",
): Promise<PluginSessionAttachmentChunk> {
  normalizeRange(input.offset, input.limit);
  const view = await openContentView(input, input.sessionId, {
    kind: mode === "preview" ? "attachment-preview" : "attachment-bytes",
    attachmentId: input.attachmentId,
  });
  const attachment = resolveAttachment(view.sessionId, view.messages, input.attachmentId);

  if (mode === "preview" && !isPreviewMedia(attachment.mime)) {
    throw new PluginSessionContentError(
      "content_preview_unsupported",
      `Attachment is not a previewable media type: ${attachment.mime}`,
    );
  }
  const maxBytes = mode === "preview" ? previewMaxBytes(attachment.mime) : genericMaxBytes();
  if (attachment.sizeBytes !== null && attachment.sizeBytes > maxBytes) {
    throw new PluginSessionContentError(
      "content_too_large",
      `Attachment is larger than the ${mode} limit: ${attachment.sizeBytes} > ${maxBytes}`,
    );
  }

  let payload: { bytes: Uint8Array; mediaType: string };
  try {
    payload = await input.attachments.read({
      sessionId: input.sessionId,
      ref: attachment.ref,
      mime: attachment.mime,
      maxBytes,
      messageId: attachment.messageId,
      attachmentIndex: attachment.attachmentIndex,
    });
  } catch (error) {
    throw new PluginSessionContentError(
      "content_asset_unreadable",
      `Content asset owner failed to read the attachment: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  // 异步读取完成后、交付前复核绑定：读取期间撤权/换代的字节不交付。
  assertAuthorized(input.authorize, view.request);

  if (payload.bytes.byteLength > maxBytes) {
    throw new PluginSessionContentError(
      "content_too_large",
      `Attachment bytes exceed the ${mode} limit: ${payload.bytes.byteLength} > ${maxBytes}`,
    );
  }
  if (mode === "preview" && !isPreviewMedia(payload.mediaType)) {
    throw new PluginSessionContentError(
      "content_preview_unsupported",
      `Content asset owner returned a non-previewable media type: ${payload.mediaType}`,
    );
  }
  const totalBytes = payload.bytes.byteLength;
  if (input.offset > totalBytes) {
    throw new PluginSessionContentError(
      "content_range_invalid",
      `offset ${input.offset} exceeds total bytes ${totalBytes}`,
    );
  }
  const end = Math.min(totalBytes, input.offset + input.limit);

  return {
    sessionId: input.sessionId,
    attachmentId: input.attachmentId,
    mediaType: normalizeMediaType(payload.mediaType),
    totalBytes,
    nextOffset: end < totalBytes ? end : null,
    bytes: payload.bytes.subarray(input.offset, end),
  };
}

function resolveAttachment(
  sessionId: string,
  messages: MessageWithParts[],
  attachmentId: string,
): ResolvedAttachment {
  const reference = decodeAttachmentReference(attachmentId);
  if (!reference) {
    throw new PluginSessionContentError(
      "content_reference_invalid",
      "attachmentId is not a readable attachment reference",
    );
  }
  if (reference.sessionId !== sessionId) {
    throw new PluginSessionContentError(
      "content_reference_not_bound",
      "attachmentId was not issued for this session",
    );
  }
  const message = messages.find((candidate) => String(candidate.info.id) === reference.messageId);
  if (!message) {
    throw new PluginSessionContentError(
      "content_reference_not_bound",
      "Message is not part of the visible active branch",
    );
  }
  const candidate = collectMessageAttachments(sessionId, message, undefined).find(
    (attachment) => attachment.attachmentId === attachmentId,
  );
  if (!candidate) {
    throw new PluginSessionContentError(
      "content_reference_not_bound",
      "attachmentId does not match any attachment in the visible projection",
    );
  }
  return candidate;
}

function normalizeRange(offset: number, limit: number): void {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new PluginSessionContentError(
      "content_range_invalid",
      `offset must be a non-negative integer, received: ${offset}`,
    );
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes) {
    throw new PluginSessionContentError(
      "content_range_invalid",
      `limit must be 1..${PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes}, received: ${limit}`,
    );
  }
}

function previewMaxBytes(mime: string): number {
  return normalizeMediaType(mime).startsWith("video/")
    ? PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes
    : PROTOCOL_V4_LIMITS.attachmentMaxBytes;
}

function genericMaxBytes(): number {
  return PROTOCOL_V4_LIMITS.attachmentPreviewMaxBytes;
}

function exceedsReadLimit(sizeBytes: number | null): boolean {
  return sizeBytes !== null && sizeBytes > genericMaxBytes();
}

function isPreviewMedia(mime: string): boolean {
  const mediaType = normalizeMediaType(mime);
  return (
    mediaType.startsWith("image/") ||
    mediaType.startsWith("video/") ||
    mediaType === "application/pdf"
  );
}

function attachmentKindOf(mime: string): PluginSessionAttachmentKind {
  const mediaType = normalizeMediaType(mime);
  if (mediaType.startsWith("image/")) return "image";
  if (mediaType.startsWith("video/")) return "video";
  if (mediaType === "application/pdf") return "pdf";
  return "file";
}

function normalizeMediaType(mime: string): string {
  return mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function knownSizeBytes(part: FilePart): number | null {
  const value = part.metadata?.sizeBytes;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function knownSha256(part: FilePart): string | null {
  const value = part.metadata?.sha256;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function displayFileName(part: FilePart): string {
  // 文件名只做展示：去掉路径片段，避免把宿主目录带进 DTO。
  const raw = part.filename ?? "attachment";
  const base = raw.split(/[\\/]/).pop() ?? raw;
  return base.slice(0, MAX_FILE_NAME_CHARS) || "attachment";
}
