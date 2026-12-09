import { SSH_CHAT_REF_PREFIX } from "@picode/shared/picode-protocol-v4";
import { createHash, randomUUID } from "node:crypto";
import { readFile, mkdir, writeFile,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join,dirname } from "node:path";
import type { ZCodeApp } from "../app/types.js";
import type { SessionOwner } from "./session-owner.js";
import {
  previewHostedWorkspaceFileRewind,
  applyHostedWorkspaceFileRewind,
} from "./hosted-file-rewind.js";

export async function previewSessionFileRewind(
  record: SessionOwner,
  options: Parameters<ZCodeApp["runtime"]["previewWorkspaceFileRewind"]>[0],
) {
  return record.hosted
    ? previewHostedWorkspaceFileRewind(record.hosted, options)
    : record.app.runtime.previewWorkspaceFileRewind(options);
}
export async function applySessionFileRewind(
  record: SessionOwner,
  options: Parameters<ZCodeApp["runtime"]["applyWorkspaceFileRewind"]>[0],
) {
  return record.hosted
    ? applyHostedWorkspaceFileRewind(record.hosted, options)
    : record.app.runtime.applyWorkspaceFileRewind(options);
}
export async function restoreSessionHistory(record: SessionOwner) {
  if (!record.hosted) return record.app.restoreRewoundConversation?.();
  record.hosted.reloadHistory(await readFile(record.hosted.sessionFile, "utf8").catch(() => ""));
}
export async function writeSessionAttachment(
  record: SessionOwner,
  input: Parameters<ZCodeApp["writePromptAttachment"]>[0],
) {
  if (!record.hosted) return record.app.writePromptAttachment(input);
  const dir = join(tmpdir(), "picode-prompt-images");
  await mkdir(dir, { recursive: true });
  const safe = input.fileName.replace(/[^\w.-]+/g, "_").slice(0, 40) || "image";
  // 附件目录跨会话共享，毫秒时间戳会碰撞；UUID 与独占创建保留每次上传的字节。
  const ref = join(dir, `${randomUUID()}-${safe}`);
  await writeFile(ref, input.bytes, { flag: "wx" });
  return { ref };
}
/** Only internally issued history IDs map to an asset; callers must first prove branch membership. */
function interactionAssetFile(sessionId:string,id:string){
  if(!/^ta_[a-f0-9-]{36}$/.test(id))throw new Error("invalid_asset");
  return join(tmpdir(),"picode-prompt-images",createHash("sha256").update(sessionId).digest("hex"),id.slice(3)+"-answer-image");
}
export async function saveInteractionAsset(record:SessionOwner,input:{bytes:Uint8Array;mime:string}){
  if(!record.hosted)throw Error("missing_target");
  const asset="ta_"+randomUUID(),ref=interactionAssetFile(record.hosted.sessionId,asset);
  await mkdir(dirname(ref),{recursive:true});await writeFile(ref,input.bytes,{flag:"wx"});
  return {asset,read:()=>readFile(ref),discard:()=>rm(ref,{force:true})};
}
/** Called only after V4 proves this exact asset on the selected tool row. */
export async function readAnswerHistoryImage(sessionId:string,input:{ref:string;mime:string;maxBytes:number}){
 const bytes=await readFile(interactionAssetFile(sessionId,input.ref));
 if(bytes.length>input.maxBytes)throw Error("fault.attachment.previewTooLarge");
 return {bytes,mediaType:input.mime};
}
export async function readSessionAttachment(
  record: SessionOwner,
  input: Parameters<ZCodeApp["readPromptAttachment"]>[0],
) {
  if(input.ref.startsWith(SSH_CHAT_REF_PREFIX)) {
    if(!record.hosted?.sshChatAttachments)throw Error("fault.attachment.sshChatScope");
    return {bytes:await record.hosted.sshChatAttachments.read(input.ref,input.maxBytes),mediaType:input.mime};
  }
  if (!record.hosted) return record.app.readPromptAttachment(input);
  const bytes = await readFile(input.ref);
  if (bytes.byteLength > input.maxBytes) throw new Error("fault.attachment.previewTooLarge");
  return { bytes, mediaType: input.mime };
}
