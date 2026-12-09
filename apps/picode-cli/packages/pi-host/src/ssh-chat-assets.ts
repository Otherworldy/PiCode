import { createHash, randomUUID } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  PROTOCOL_V4_LIMITS,
  SSH_CHAT_REF_PREFIX,
  sshChatRefSchema,
} from "@picode/shared/picode-protocol-v4";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
export const nonceOf = (ref: string) =>
  sshChatRefSchema.parse(ref).slice(SSH_CHAT_REF_PREFIX.length);
export const mintNonce = () => randomUUID().replaceAll("-", "");
export type Use = "image" | "text" | "long-text" | "tool";
export interface Manifest {
  name: string;
  mime: string;
  bytes: number;
  use: Use;
  state: "preparing" | "ready" | "accepted";
  toolPath?: string;
  claim?: string;
}
export interface SshChatRemoteFiles {
  put(key: string, name: string, path: string, size: number, signal: AbortSignal): Promise<string>;
  remove(key: string, name: string): Promise<void>;
}
const MAX = PROTOCOL_V4_LIMITS.attachmentStatMaxBytes;
function missing(e: unknown) {
  return (e as NodeJS.ErrnoException)?.code === "ENOENT";
}
export class SshChatAssets {
  readonly root: string;
  private readonly namespace: string;
  constructor(
    storage: string,
    identity: string,
    sessionId: string,
    private readonly remote: SshChatRemoteFiles,
  ) {
    this.namespace = hash(JSON.stringify([identity, sessionId])).slice(0, 32);
    this.root = join(storage, "ssh-chat-attachments", hash(identity), hash(sessionId));
  }

  private dir(id: string) {
    if (!/^[a-f0-9]{32}$/u.test(id)) throw Error("fault.attachment.invalidRef");
    return join(this.root, id);
  }
  payload(id: string) {
    return join(this.dir(id), "payload");
  }
  async init(id: string) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.root)).isDirectory()) throw Error("fault.attachment.invalidRoot");
    await mkdir(this.dir(id), { mode: 0o700 });
  }
  async snapshot(id: string, source: string | Uint8Array, signal: AbortSignal): Promise<number> {
    signal.throwIfAborted();
    if (typeof source !== "string") {
      if (source.byteLength > PROTOCOL_V4_LIMITS.attachmentMaxBytes)
        throw Error("proto.payloadTooLarge");
      await writeFile(this.payload(id), source, { flag: "wx", mode: 0o600, signal });
      return source.byteLength;
    }
    if (!isAbsolute(source)) throw Error("fault.attachment.invalidSource");
    // 选择器只报告路径，不能把初始 sizeBytes=0 当作真实长度。流式固定同一源句柄的内容。
    const handle = await open(source, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(
      () => {
        // 选择的磁盘路径不应进入远端错误回执或日志。
        throw Error("fault.attachment.invalidSource");
      },
    );
    try {
      const before = await handle.stat();
      if (!before.isFile()) throw Error("fault.attachment.invalidSource");
      if (before.size > MAX) throw Error("proto.payloadTooLarge");
      if (!before.size) await writeFile(this.payload(id), "", { flag: "wx", mode: 0o600, signal });
      else
        await pipeline(
          handle.createReadStream({ end: before.size - 1, autoClose: false }),
          createWriteStream(this.payload(id), { flags: "wx", mode: 0o600 }),
          { signal },
        );
      const after = await handle.stat();
      if (
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        (await stat(this.payload(id))).size !== before.size
      )
        throw Error("fault.attachment.sourceChanged");
      return before.size;
    } finally {
      await handle.close();
    }
  }
  async manifest(id: string) {
    if (!(await lstat(this.dir(id))).isDirectory()) throw Error("fault.attachment.invalidRef");
    const value = JSON.parse(await readFile(join(this.dir(id), "asset.json"), "utf8")) as Manifest;
    if (
      !Number.isSafeInteger(value.bytes) ||
      value.bytes < 0 ||
      value.bytes > MAX ||
      !["preparing", "ready", "accepted"].includes(value.state)
    )
      throw Error("fault.attachment.invalidRef");
    return value;
  }
  async write(id: string, value: Manifest) {
    const tmp = join(this.dir(id), mintNonce() + ".tmp");
    await writeFile(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    await rename(tmp, join(this.dir(id), "asset.json"));
  }
  async copyToTools(id: string, m: Manifest, signal: AbortSignal) {
    return this.remote.put(this.namespace + id, m.name, this.payload(id), m.bytes, signal);
  }
  async drop(id: string, force = false) {
    let m: Manifest | undefined;
    try {
      m = await this.manifest(id);
    } catch (e) {
      if (!missing(e)) throw e;
    }
    if (!force && (m?.state === "accepted" || m?.claim)) return;
    // 先清同一目标的受管文件，再删本机记录；断连时保留可重试清理的凭据。
    if (m?.use === "tool" || m?.use === "long-text")
      await this.remote.remove(this.namespace + id, m.name);
    await rm(this.dir(id), { recursive: true, force: true });
  }
  async sweep(
    all: boolean,
    active: ReadonlySet<string>,
    verifyClaim?: (key: string) => Promise<boolean>,
  ) {
    let entries;
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch (e) {
      if (missing(e)) return;
      throw e;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-f0-9]{32}$/u.test(entry.name) || active.has(entry.name))
        continue;
      const id = entry.name;
      if (
        !all &&
        Date.now() - (await stat(this.dir(id))).mtimeMs <
          PROTOCOL_V4_LIMITS.attachmentUnreferencedTtlMs
      )
        continue;
      if (all) {
        await this.drop(id, true);
        continue;
      }
      const m = await this.manifest(id).catch((e: unknown) => {
        if (!missing(e)) throw e;
        return undefined;
      });
      if (m?.state === "accepted") continue;
      if (m?.claim && (!verifyClaim || (await verifyClaim(m.claim)))) continue;
      await this.drop(id, true);
    }
  }
}
