import type {
  IPromptAttachmentTransferService,
  PromptAttachmentStageParams,
} from "@picode/services";
import {
  PROTOCOL_V4_LIMITS,
  sshChatRefSchema,
  sshChatReservedSchema,
} from "@picode/shared/picode-protocol-v4";
import {
  encodeAttachmentBase64,
  type AttachmentUploadOptions,
} from "../attachmentUploadTransaction.js";
import type { AttachmentPutFn } from "./attachmentUpload.js";

export async function uploadSshChatFile(
  file: File | undefined,
  params: Omit<PromptAttachmentStageParams, "localPath">,
  service: Pick<IPromptAttachmentTransferService, "reserveSshUpload">,
  put: AttachmentPutFn,
  options: AttachmentUploadOptions,
) {
  if (!service.reserveSshUpload) throw Error("fault.attachment.sshChatUnsupported");
  if (!file) throw Error("fault.attachment.invalidSource");
  if (file.size > PROTOCOL_V4_LIMITS.attachmentMaxBytes) throw Error("proto.payloadTooLarge");
  const { uploadId } = sshChatReservedSchema.parse(await service.reserveSshUpload(params));
  options.signal?.throwIfAborted();
  const bytes = new Uint8Array(await file.arrayBuffer());
  options.signal?.throwIfAborted();
  const { ref } = await put(
    {
      sessionId: params.sessionId,
      fileName: params.fileName,
      mime: params.mime,
      dataBase64: encodeAttachmentBase64(bytes),
    },
    { ...options, uploadId },
  );
  return {
    ref: sshChatRefSchema.parse(ref),
    fileName: params.fileName,
    mime: params.mime,
    bytes: bytes.length,
  };
}
