import {afterEach,expect,it,vi} from "vitest";
import {uploadAttachmentTransaction} from "./attachmentUploadTransaction.js";
afterEach(()=>vi.unstubAllGlobals());
it("keeps the same SHA-256 and chunk admission on a paired LAN without WebCrypto subtle",async()=>{
 const crypto=globalThis.crypto;
 vi.stubGlobal("crypto",{getRandomValues:crypto.getRandomValues.bind(crypto)});
 const begin=vi.fn(async({uploadId}:{uploadId:string})=>({uploadId,state:"staging" as const,nextChunkIndex:0}));
 await uploadAttachmentTransaction({attachmentBeginV4:begin,async attachmentChunkV4({uploadId,chunkIndex,dataBase64}){
   expect(dataBase64).toBe("YWJj");return {uploadId,nextChunkIndex:chunkIndex+1};
 },async attachmentCommitV4(){return {ref:"stored"};},attachmentAbortV4:vi.fn()}, {workspacePath:"local"},{sessionId:"s",fileName:"test",mime:"application/octet-stream",dataBase64:"YWJj"});
 expect(begin).toHaveBeenCalledWith(expect.objectContaining({totalChunks:1,totalBytes:3,checksum:"sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"}));
});
