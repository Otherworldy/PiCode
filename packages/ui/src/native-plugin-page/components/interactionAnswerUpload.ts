import type {InteractionPageIntent,InteractionPageReply} from "@picode/shared";
import {PROTOCOL_V4_LIMITS} from "@picode/shared/picode-protocol-v4";
import { uploadAttachmentTransaction } from "@/v4/attachmentUploadTransaction.js";

type Control=(intent:InteractionPageIntent)=>Promise<InteractionPageReply>;
export async function uploadAnswerFile(file:File,fieldId:string,sessionId:string,control:Control,signal:AbortSignal){
 const mime=file.type;
 if(!(mime==="image/png"||mime==="image/webp"||mime==="image/jpeg")||file.size<1||file.size>PROTOCOL_V4_LIMITS.attachmentMaxBytes)throw Error("invalid_image");
 const data=await new Promise<string>((yes,no)=>{const r=new FileReader();r.onload=()=>yes(String(r.result).split(",")[1]??"");r.onerror=()=>no(Error("read_failed"));r.readAsDataURL(file);});
 const stage=async(i:InteractionPageIntent)=>{const r=await control(i);if(r.kind!=="stage")throw Error(r.kind==="unavailable"?r.code:"upload_failed");return r;};
 const {ref}=await uploadAttachmentTransaction({
   async attachmentBeginV4({uploadId,totalBytes,totalChunks,checksum}){
     const r=await stage({op:"begin",fieldId,uploadId,fileName:file.name||"image",mime,totalBytes,totalChunks,checksum});
     return r.ref?{uploadId,state:"committed",ref:r.ref,nextChunkIndex:r.nextChunkIndex}:{uploadId,state:"staging",nextChunkIndex:r.nextChunkIndex};
   },
   async attachmentChunkV4({uploadId,chunkIndex,dataBase64}){const r=await stage({op:"chunk",fieldId,uploadId,chunkIndex,dataBase64});return {uploadId,nextChunkIndex:r.nextChunkIndex};},
   async attachmentCommitV4({uploadId}){const r=await stage({op:"commit",fieldId,uploadId});if(!r.ref)throw Error("missing_image");return {ref:r.ref};},
   async attachmentAbortV4({uploadId}){await control({op:"abort",fieldId,uploadId});}
 },{workspacePath:""},{sessionId,fileName:file.name||"image",mime,dataBase64:data},{signal});
 if(!/^td_[a-f0-9]{32}$/.test(ref))throw Error("invalid_image_ref");
 return ref as `td_${string}`;
}