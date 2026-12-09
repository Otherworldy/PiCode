import { open, readFile } from "node:fs/promises";
import {
  PROTOCOL_V4_LIMITS,
  SSH_CHAT_REF_PREFIX,
  SSH_CHAT_UPLOAD_PREFIX,
  type SshChatPrepared,
  type SshChatRequest,
  type SshChatResult,
} from "@picode/shared/picode-protocol-v4";
import {
  isPromptImage,
  isTextAttachment,
  TEXT_ATTACHMENT_MAX_BYTES,
  type PiPromptAttachment,
} from "./prompt-images.js";
import {
  SshChatAssets,
  mintNonce,
  nonceOf,
  type Manifest,
  type SshChatRemoteFiles,
} from "./ssh-chat-assets.js";
export type { SshChatRemoteFiles } from "./ssh-chat-assets.js";

type Source = Exclude<SshChatRequest, { action: "release" }>;
type Op = {
  req: Source;
  id: string;
  controller: AbortController;
  since: number;
  job?: Promise<SshChatPrepared>;
};
type Ref = { ref: string };
const keyOf = (req: Pick<SshChatRequest, "connectionId" | "operationId">) =>
  JSON.stringify([req.connectionId, req.operationId]);
const scopeFault = () => Error("fault.attachment.sshChatScope");
const missing = () => Error("fault.attachment.sshChatNotPrepared");

export class SshChatAttachments {
  private readonly assets: SshChatAssets;
  private readonly ops = new Map<string, Op>();
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private sweptAt = -Infinity;
  constructor(
    root: string,
    private readonly identity: string,
    private readonly sessionId: string,
    remote: SshChatRemoteFiles,
  ) {
    this.assets = new SshChatAssets(root, identity, sessionId, remote);
  }
  get hasDrafts() {
    return this.ops.size > 0;
  }
  private serial<T>(f: () => Promise<T>): Promise<T> {
    const next = this.tail.then(f, f);
    this.tail = next.catch(() => {});
    return next;
  }
  async request(
    req: SshChatRequest,
    verifyClaim?: (key: string) => Promise<boolean>,
  ): Promise<SshChatResult> {
    if (this.closed || req.workspaceIdentity !== this.identity || req.sessionId !== this.sessionId)
      throw scopeFault();
    const key = keyOf(req);
    const prior = this.ops.get(key);
    if (prior && prior.req.remoteSessionId !== req.remoteSessionId) throw scopeFault();
    if (req.action === "release") {
      if (prior) await this.release(prior);
      return { kind: "released" };
    }
    if (
      prior &&
      (prior.req.fileName !== req.fileName ||
        prior.req.mime !== req.mime ||
        prior.req.action !== req.action ||
        (req.action === "path" &&
          prior.req.action === "path" &&
          prior.req.localPath !== req.localPath))
    )
      throw scopeFault();
    if (!prior && this.ops.size >= PROTOCOL_V4_LIMITS.attachmentUploadMaxConcurrent) {
      for (const op of this.ops.values())
        if (Date.now() - op.since >= PROTOCOL_V4_LIMITS.attachmentUnreferencedTtlMs)
          await this.release(op);
      if (this.ops.size >= PROTOCOL_V4_LIMITS.attachmentUploadMaxConcurrent)
        throw Error("fault.attachment.tooManyUploads");
    }
    const op = prior ?? {
      req,
      id: mintNonce(),
      controller: new AbortController(),
      since: Date.now(),
    };
    this.ops.set(key, op);
    if (Date.now() - this.sweptAt >= PROTOCOL_V4_LIMITS.attachmentUploadTtlMs) {
      this.sweptAt = Date.now();
      // 清理不是本轮发送的前置条件；离线时留下记录给下次同目标重试。
      void this.serial(() =>
        this.assets.sweep(false, new Set([...this.ops.values()].map((x) => x.id)), verifyClaim),
      ).catch(() => {
        this.sweptAt = -Infinity;
      });
    }
    if (req.action === "reserve")
      return { kind: "reserved", uploadId: SSH_CHAT_UPLOAD_PREFIX + op.id };
    return this.prepare(op, req.localPath);
  }
  async commitBytes(
    connectionId: string,
    uploadId: string,
    input: { fileName: string; mime: string; bytes: Uint8Array },
  ) {
    const op = [...this.ops.values()].find((x) => SSH_CHAT_UPLOAD_PREFIX + x.id === uploadId);
    if (
      !op ||
      op.req.connectionId !== connectionId ||
      op.req.action !== "reserve" ||
      op.req.fileName !== input.fileName ||
      op.req.mime !== input.mime
    )
      throw missing();
    return this.prepare(op, input.bytes);
  }
  private prepare(op: Op, source: string | Uint8Array) {
    if (op.job) return op.job;
    const {
      id,
      req,
      controller: { signal },
    } = op;
    op.job = (async () => {
      let created = false;
      try {
        await this.assets.init(id);
        created = true;
        const bytes = await this.assets.snapshot(id, source, signal);
        const metadata = { filename: req.fileName, mime: req.mime };
        const use = isPromptImage(metadata)
          ? "image"
          : isTextAttachment(metadata, undefined)
            ? bytes > TEXT_ATTACHMENT_MAX_BYTES
              ? "long-text"
              : "text"
            : "tool";
        const m: Manifest = { name: req.fileName, mime: req.mime, bytes, use, state: "preparing" };
        await this.assets.write(id, m);
        signal.throwIfAborted();
        if (use === "tool" || use === "long-text")
          m.toolPath = await this.assets.copyToTools(id, m, signal);
        signal.throwIfAborted();
        await this.assets.write(id, { ...m, state: "ready" });
        signal.throwIfAborted();
        return {
          kind: "ssh-chat-v1",
          staged: false,
          operationId: req.operationId,
          workspaceIdentity: this.identity,
          remoteSessionId: req.remoteSessionId,
          sessionId: this.sessionId,
          ref: SSH_CHAT_REF_PREFIX + id,
          bytes,
        } satisfies SshChatPrepared;
      } catch (error) {
        if (created) await this.assets.drop(id).catch(() => {});
        if (this.ops.get(keyOf(req)) === op) this.ops.delete(keyOf(req));
        throw error;
      }
    })();
    return op.job;
  }
  private async release(op: Op) {
    op.controller.abort();
    await op.job?.catch(() => {});
    try {
      await this.serial(() => this.assets.drop(op.id));
    } finally {
      // 离线清理靠磁盘记录重试，不应因此永久占用已移除的草稿名额。
      if (this.ops.get(keyOf(op.req)) === op) this.ops.delete(keyOf(op.req));
    }
  }
  async dispose() {
    this.closed = true;
    await Promise.allSettled([...this.ops.values()].map((op) => this.release(op)));
    await this.tail;
  }
  async removeSession() {
    await this.dispose();
    await this.assets.sweep(true, new Set());
  }

  // 只有命令接纳能固定引用，输入框的 adopt/cleanup 和迟到的取消都不能撤销接纳。
  async withAdmission<T>(
    refs: readonly Ref[],
    inputId: string,
    commit: () => Promise<T>,
  ): Promise<T> {
    const ids = [
      ...new Set(
        refs.filter((r) => r.ref.startsWith(SSH_CHAT_REF_PREFIX)).map((r) => nonceOf(r.ref)),
      ),
    ];
    if (!ids.length) return commit();
    return this.serial(async () => {
      const rollback = new Map<string, Manifest>();
      try {
        for (const id of ids) {
          const m = await this.preparedManifest(id);
          if (m.state === "accepted") continue;
          if (m.state !== "ready" || (m.claim && m.claim !== inputId)) throw missing();
          rollback.set(id, m);
          await this.assets.write(id, { ...m, claim: inputId });
        }
        const result = await commit();
        for (const [id, m] of rollback)
          await this.assets.write(id, { ...m, state: "accepted" }).catch(() => {});
        return result;
      } catch (e) {
        for (const [id, m] of rollback) await this.assets.write(id, m);
        throw e;
      }
    });
  }

  private async preparedManifest(id: string) {
    const m = await this.assets.manifest(id).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw missing();
      throw error;
    });
    // ready 只是当前端口准备好了，不是已经接纳。换代后不能趁孤儿尚未回收，把旧草稿发到新连接。
    if (
      m.state === "preparing" ||
      (m.state === "ready" &&
        !m.claim &&
        ![...this.ops.values()].some((op) => op.id === id && !op.controller.signal.aborted))
    )
      throw missing();
    return m;
  }

  private async lookup(ref: string) {
    const id = nonceOf(ref);
    return { m: await this.preparedManifest(id), id };
  }
  async resolve(item: Ref): Promise<PiPromptAttachment> {
    const { m, id } = await this.lookup(item.ref);
    const base = { ref: item.ref, filename: m.name, mimeType: m.mime, sizeBytes: m.bytes };
    if (m.use === "image") return { ...base, type: "image", path: this.assets.payload(id) };
    let text: string | undefined;
    if (m.use === "text" || m.use === "long-text") {
      const length = Math.min(m.bytes, TEXT_ATTACHMENT_MAX_BYTES);
      const file = await open(this.assets.payload(id), "r");
      try {
        const bytes = Buffer.alloc(length);
        for (let pos = 0; pos < length; ) {
          const read = await file.read(bytes, pos, length - pos, pos);
          if (!read.bytesRead) throw missing();
          pos += read.bytesRead;
        }
        text = bytes.toString("utf8");
      } finally {
        await file.close();
      }
    }
    return { ...base, type: "file", sshChat: { text, toolPath: m.toolPath } };
  }
  async read(ref: string, maxBytes: number) {
    const { m, id } = await this.lookup(ref);
    if (m.bytes > maxBytes) throw Error("fault.attachment.previewTooLarge");
    return readFile(this.assets.payload(id));
  }
  async metadata(ref: string) {
    return (await this.lookup(ref)).m;
  }
}
