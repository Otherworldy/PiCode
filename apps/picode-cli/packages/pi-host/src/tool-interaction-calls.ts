import { createHash, randomUUID } from "node:crypto";
import { ToolAnswerMedia, renderInteractionResult } from "./tool-interaction-media.js";
import {
  isToolInteractionRequest,
  matchesInteractionFields,
  type ToolInteractionAnswer,
  type ToolInteractionHandle,
  type ToolInteractionRequest, type ToolInteractionResult, type InteractionImageMime,
} from "@picode/contracts";
import type { PendingInteraction } from "@picode/shared/picode-protocol-v4";

type SessionScope = { workspaceKey: string; sessionId: string };
type BindingScope = SessionScope & { pluginId: string; surfaceId: string; generation: string };
export type ToolInteractionAccess =
  | "available"
  | "not_granted"
  | "unsupported_route"
  | "stale_binding";
/** Install/assembly identity is captured by the owning Host, never by a tool's arguments. */
export interface RegisteredToolInteraction {
  toolName: string;
  surfaceId: string;
  generation: string;
  captureImageAccess?(): () => ToolInteractionAccess;
  captureAccess(): () => ToolInteractionAccess;
}
export interface ToolInteractionBinding extends BindingScope {
  toolCallId: string;
  toolName: string;
  authorize(): ToolInteractionAccess;
  canPresent?():boolean;
  allowsImages?():boolean;
  record(receipt: ToolInteractionReceipt): Promise<void>;
  signal?: AbortSignal;
}
export interface ToolInteractionReceipt {
  version: 1;
  interactionId: string;
  toolCallId: string;
  pluginId: string;
  surfaceId: string;
  title: string;
  fields: ToolInteractionRequest["fields"];
  answer: ToolInteractionAnswer;
  toolName:string; submissionKey:string; digest:string; proofHash:string;
  assets?:readonly {ref:string;asset:string}[];
}
/** Supplied by the authenticated Host page mount, never accepted as a page wire payload. */
export interface ToolInteractionMount extends BindingScope {
  interactionId: string;
  instanceId: string;
  attachmentId: string;
  connectionGeneration: number;
  isCurrent(): boolean;
}
export interface BoundToolInteraction {
  handle: ToolInteractionHandle;
  finish?(result:ToolInteractionResult):ReturnType<typeof renderInteractionResult>;
  readonly answered?:boolean;
  signal?:AbortSignal;
  close(): void;
}
export type InteractionOffer = { token:string; submissionKey:string; digest:string };
type Ticket = InteractionOffer & { mount: ToolInteractionMount; answer: ToolInteractionAnswer };
type Waiting = {
  media:ToolAnswerMedia;
  binding: ToolInteractionBinding;
  request: ToolInteractionRequest;
  projection: PendingInteraction;
  notify(): void;
  resolve(answer: ToolInteractionAnswer): void;
  reject(error: Error): void;
  tickets: Map<string, Ticket>;
  committing?: { token: string; result: Promise<void> };
};

function failure(code: string) {
  return Object.assign(new Error("Tool interaction: " + code), { code });
}
function access(binding: ToolInteractionBinding): ToolInteractionAccess {
  if (binding.signal?.aborted) return "stale_binding";
  try {
    return binding.authorize();
  } catch {
    return "stale_binding";
  }
}
function sameMount(left: ToolInteractionMount, right: ToolInteractionMount) {
  return (
    left.instanceId === right.instanceId &&
    left.attachmentId === right.attachmentId &&
    left.connectionGeneration === right.connectionGeneration &&
    left.interactionId === right.interactionId
  );
}

/** A session owns the wait. Legacy Pi dialogs and generic plugin GUI callbacks cannot resolve it. */
export class ToolInteractionCalls {
  private readonly receipts=new Map<string,Omit<InteractionOffer,"token">&{proofHash:string}>();
  restoreReceipts(items:readonly {interactionId:string;submissionKey:string;digest:string;proofHash:string}[]){
    // 冷读只对账，不复活工具。切分支必须丢弃上一分支的回执。
    this.receipts.clear();
    for(const i of items.slice(-256))this.receipts.set(i.interactionId,i);
  }
  private readonly liveCalls = new Set<() => void>();
  private readonly waiting = new Map<string, Waiting>();
  constructor(private readonly scope?: SessionScope) {}

  has(id: string): boolean {
    return this.waiting.has(id);
  }
  pending(): PendingInteraction[] {
    return [...this.waiting.values()].map((item) => structuredClone(item.projection));
  }
  bind(binding: ToolInteractionBinding, notify: () => void): BoundToolInteraction {
    let used = false,
      closed = false;
    // 模型给的 toolCallId 可以复用；面板、草稿、回执只使用 Host 为这次执行生成的 ID。
    const id = "tiq_" + randomUUID();
    const media=new ToolAnswerMedia();
    let declaration:ToolInteractionRequest|undefined,accepted:ToolInteractionAnswer|undefined;
    const close = () => {
      if (closed) return;
      closed = true;
      this.liveCalls.delete(close);
      binding.signal?.removeEventListener("abort", close);
      this.fail(id, "stale_binding");
      media.close();
    };
    this.liveCalls.add(close);
    binding.signal?.addEventListener("abort", close, { once: true });
    const request = async (value: ToolInteractionRequest): Promise<ToolInteractionAnswer> => {
      if (closed || binding.signal?.aborted) throw failure("stale_binding");
      if (used) throw failure("already_requested");
      if (
        !this.scope ||
        binding.workspaceKey !== this.scope.workspaceKey ||
        binding.sessionId !== this.scope.sessionId
      )
        throw failure("missing_target");
      const status = access(binding);
      if (status !== "available") throw failure(status);
      if(binding.canPresent && !binding.canPresent())throw failure("unsupported_route");
      if (!isToolInteractionRequest(value)) throw failure("invalid_request");
      if (this.waiting.size >= 64) throw failure("capacity");
      // 插件可以继续修改自己的对象，但不能在展示后改题型或选项。
      declaration = structuredClone(value);
      const { promise, resolve, reject } = Promise.withResolvers<ToolInteractionAnswer>();
      const projection: PendingInteraction = {
        interactionId: id,
        kind: "userInput",
        anchorRowId: null,
        createdAt: Date.now(),
        payload: {
          kind: "userInput",
          prompt: declaration.title,
          freeText: false,
          toolName: binding.toolName,
          toolCallId: binding.toolCallId,
          toolInteraction: { version: 1, pluginId: binding.pluginId, surfaceId: binding.surfaceId },
        },
      };
      used = true;
      this.waiting.set(id, {
        binding,media,
        request: declaration,
        projection,
        notify,
        resolve,
        reject,
        tickets: new Map(),
      });
      try {
        notify();
      } catch {
        this.fail(id, "unavailable", false);
      }
      accepted=await promise;
      return structuredClone(accepted);
    };
    return {handle:Object.freeze({request}),close,signal:binding.signal,get answered(){return !!accepted;},finish:async result=>{
      if(closed||binding.signal?.aborted)throw failure("stale_binding");
      if(!accepted||!declaration){
        if(result.content?.some(b=>b.type!=="text"))throw failure("invalid_interaction_result");
        return result.content?.map(b=>({type:"text" as const,text:b.type==="text"?b.text:""}))??[{type:"text",text:result.text??""}];
      }
      if(access(binding)!=="available")throw failure("not_granted");
      return renderInteractionResult(declaration,accepted,result,media,()=>!closed&&access(binding)==="available"&&binding.allowsImages?.()===true);
    }};
  }

  private checked(id: string, mount: ToolInteractionMount): Waiting {
    const item = this.waiting.get(id);
    if (!item) throw failure("missing_target");
    const b = item.binding;
    if (
      id !== mount.interactionId ||
      b.workspaceKey !== mount.workspaceKey ||
      b.sessionId !== mount.sessionId ||
      b.pluginId !== mount.pluginId ||
      b.surfaceId !== mount.surfaceId ||
      b.generation !== mount.generation ||
      !mount.isCurrent()
    )
      throw failure("stale_binding");
    const status = access(b);
    if (status !== "available") {
      this.fail(id, status);
      throw failure(status);
    }
    return item;
  }

  declaration(id: string, mount: ToolInteractionMount): ToolInteractionRequest {
    return structuredClone(this.checked(id, mount).request);
  }
  review(id: string, mount: ToolInteractionMount, answer: ToolInteractionAnswer): string {
    return this.offer(id,mount,answer,randomUUID()).token;
  }
  offer(id:string,mount:ToolInteractionMount,answer:ToolInteractionAnswer,submissionKey:string):InteractionOffer{
    if(!/^[a-zA-Z0-9_-]{1,128}$/.test(submissionKey))throw failure("invalid_submission");
    const item = this.checked(id, mount);
    if (item.committing) throw failure("already_processing");
    if (!matchesInteractionFields(item.request, answer)) throw failure("invalid_answer");
    if (answer.status==="submitted" && answer.answers.some(a=>a.images?.length) && !item.binding.allowsImages?.())throw failure("unsupported_route");
    item.media.check(mount,answer);
    const digest=createHash("sha256").update(JSON.stringify(answer)).digest("hex");
    const prior=[...item.tickets.values()].find(t=>t.submissionKey===submissionKey);
    if(prior){
      if(prior.digest!==digest||!sameMount(prior.mount,mount))throw failure("submission_conflict");
      return {token:prior.token,submissionKey,digest};
    }
    if (!item.tickets.has(mount.instanceId) && item.tickets.size >= 16) throw failure("capacity");
    const token = randomUUID();
    item.tickets.set(mount.instanceId, {
      token,submissionKey,digest,
      mount: { ...mount },
      answer: structuredClone(answer),
    });
    return {token,submissionKey,digest};
  }
  verifyProof(id:string,proof:InteractionOffer):"accepted"|Ticket{
    const done=this.receipts.get(id);
    if(done){
      if(done.submissionKey!==proof.submissionKey)throw failure("already_processed");
      if(done.digest!==proof.digest||done.proofHash!==createHash("sha256").update(proof.token).digest("hex"))throw failure("submission_conflict");
      return "accepted";
    }
    const ticket=[...(this.waiting.get(id)?.tickets.values()??[])].find(t=>t.token===proof.token);
    if(!ticket||ticket.digest!==proof.digest||ticket.submissionKey!==proof.submissionKey)throw failure("stale_review");
    this.checked(id,ticket.mount);return ticket;
  }
  settle(id:string,proof:InteractionOffer):Promise<void>{
    const t=this.verifyProof(id,proof);return t==="accepted"?Promise.resolve():this.confirm(id,t.mount,t.token);
  }
  permits(id:string,scope:BindingScope){const b=this.waiting.get(id)?.binding;return !!b&&b.sessionId===scope.sessionId&&b.workspaceKey===scope.workspaceKey&&b.pluginId===scope.pluginId&&b.surfaceId===scope.surfaceId&&b.generation===scope.generation&&access(b)==="available";}
  images(id:string,mount:ToolInteractionMount){return this.checked(id,mount).binding.allowsImages?.()===true;}
  private imageField(id:string,mount:ToolInteractionMount,field:string){
    const item=this.checked(id,mount);
    if(item.committing||!item.binding.allowsImages?.()||!item.request.fields.some(f=>f.id===field&&f.accepts.includes("image")))throw failure("unsupported_route");
    return item;
  }
  reserveUpload(id:string,mount:ToolInteractionMount,field:string,size:number){
    return this.imageField(id,mount,field).media.reserveUpload(size);
  }
  stage(id:string,mount:ToolInteractionMount,field:string,name:string,mime:InteractionImageMime,bytes:Uint8Array,save:Parameters<ToolAnswerMedia["stage"]>[6],slot?:ReturnType<ToolAnswerMedia["reserveUpload"]>){
    const item=this.imageField(id,mount,field);
    return item.media.stage(mount,field,name,mime,bytes,()=>{try{return this.imageField(id,mount,field)===item;}catch{return false;}},save,slot);
  }
  promote(id:string,mount:ToolInteractionMount,field:string,ref:string){return this.imageField(id,mount,field).media.promote(mount,field,ref);}
  remove(id:string,mount:ToolInteractionMount,field:string,ref:string){this.checked(id,mount).media.remove(mount,field,ref);}
  detach(id:string,mount:ToolInteractionMount){const i=this.waiting.get(id);if(!i||i.committing)return;i.tickets.delete(mount.instanceId);i.media.releaseMount(mount);}
  confirm(id: string, mount: ToolInteractionMount, token: string): Promise<void> {
    const item = this.checked(id, mount);
    const ticket = item.tickets.get(mount.instanceId);
    if (
      !ticket ||
      ticket.token !== token ||
      !sameMount(ticket.mount, mount) ||
      !ticket.mount.isCurrent()
    ) {
      throw failure("stale_review");
    }
    if (item.committing) {
      if (item.committing.token === token) return item.committing.result;
      throw failure("already_processing");
    }
    const result = Promise.resolve()
      .then(async () => {
        this.checked(id, mount);
        const b = item.binding;
        const selected=item.media.check(mount,ticket.answer);
        if(selected.length && !b.allowsImages?.())throw failure("unsupported_route");
        const {token,submissionKey,digest}=ticket;
        const held=item.media.reserve(selected);
        try { await b.record({
          version: 1,submissionKey,digest,toolName:b.toolName,proofHash:createHash("sha256").update(token).digest("hex"),
          ...(selected.length?{assets:selected.map(s=>({ref:s.image.ref,asset:s.asset.asset}))}:{}),
          interactionId: id,
          toolCallId: b.toolCallId,
          pluginId: b.pluginId,
          surfaceId: b.surfaceId,
          title: item.request.title,
          fields: structuredClone(item.request.fields),
          answer: structuredClone(ticket.answer),
        });
        } catch(error){held.rollback();throw error;}
        held.commit();
        this.receipts.set(id,{proofHash:createHash("sha256").update(token).digest("hex"),submissionKey,digest});
        if(this.receipts.size>256)this.receipts.delete(this.receipts.keys().next().value!);
        // 存储完成后若端断开，已受理的答案仍属于原工具；调用被停止/撤权则不能再交付。
        if (this.waiting.get(id) !== item) throw failure("stale_binding");
        const status = access(b);
        if (status !== "available") {
          this.fail(id, status);
          throw failure(status);
        }
        this.waiting.delete(id);
        item.resolve(ticket.answer);
        item.notify();
      })
      .finally(() => {
        item.committing = undefined;
      });
    item.committing = { token, result };
    return result;
  }

  /** Installation/permission notifications and session teardown act on this authoritative wait. */
  recheck(pluginId: string): void {
    for (const [id, item] of this.waiting) {
      if (item.binding.pluginId !== pluginId) continue;
      const status = access(item.binding);
      if (status !== "available") this.fail(id, status);
    }
  }
  stop(): void {
    // 停止也要关闭已经接纳、但还没生成工具结果的执行，不能让旧句柄迟到交付。
    for (const close of this.liveCalls) close();
  }
  private fail(id: string, code: string, notify = true): void {
    const item = this.waiting.get(id);
    if (!item) return;
    this.waiting.delete(id);
    item.media.close();
    item.reject(failure(code));
    if (notify) item.notify();
  }
}
