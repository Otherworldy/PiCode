import { lstat, open } from "node:fs/promises";
import { dirname } from "node:path";

/** 首行 session header 通常远小于这个值。读满仍没有换行就当成没看清，交给全文读取。 */
const SESSION_HEADER_PROBE_BYTES = 8192;
const MAX_SCOPED_HISTORY_BYTES = 16 * 1024 * 1024;

export async function readScopedHistoryFile(path: string): Promise<string | null> {
  try {
    const folder = await lstat(dirname(path));
    if (!folder.isDirectory()) throw new Error("Invalid Pi history directory");
    const file = await lstat(path);
    if (!file.isFile()) {
      throw Object.assign(new Error("Expected a regular Pi history file"), { code: "EISDIR" });
    }
    if (file.size > MAX_SCOPED_HISTORY_BYTES) throw new Error("Pi history exceeds read limit");
    const handle = await open(path, "r");
    try {
      const current = await handle.stat();
      if (!current.isFile() || current.ino !== file.ino || current.dev !== file.dev) {
        throw new Error("Pi history file changed during open");
      }
      if (current.size > MAX_SCOPED_HISTORY_BYTES) throw new Error("Pi history exceeds read limit");
      const buffer = Buffer.alloc(current.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset !== current.size) throw new Error("Pi history changed during read");
      return buffer.subarray(0, offset).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export type SessionHeaderProbe =
  | { status: "id"; id: string }
  | { status: "miss" }
  | { status: "unknown" };

/** 文件名就是会话 id，或 Pi 的 `时间戳_会话id.jsonl`。 */
export function sessionFileNameMatches(fileName: string, sessionId: string): boolean {
  if (!sessionId || !fileName.endsWith(".jsonl")) return false;
  const stem = fileName.slice(0, -".jsonl".length);
  return stem === sessionId || stem.endsWith(`_${sessionId}`);
}

/** 只解析开头这一段。首行不是 session header 则 miss；首行被截断则 unknown。 */
export function probeSessionHeaderPrefix(prefix: string, truncated: boolean): SessionHeaderProbe {
  const newline = prefix.indexOf("\n");
  if (newline === -1 && truncated) return { status: "unknown" };
  const line = (newline === -1 ? prefix : prefix.slice(0, newline)).trim();
  if (!line) return { status: "miss" };
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { status: "miss" };
    const record = parsed as Record<string, unknown>;
    if (record.type !== "session" || typeof record.id !== "string" || record.id.length === 0) {
      return { status: "miss" };
    }
    return { status: "id", id: record.id };
  } catch {
    return newline === -1 ? { status: "unknown" } : { status: "miss" };
  }
}

export type SessionHeaderRecord = {
  id?: string;
  /** Pi 写入的会话 cwd。worktree 会话与工作区路径不同，调用方要当独立字段用。 */
  cwd?: string;
  timestamp?: number;
};

/**
 * 全文里的首个非空行必须是 `type:"session"` 头；否则返回 null。
 * 没有摘要的会话（只有 header、只有工具行）靠它证明归属。
 */
export function readSessionHeader(content: string): SessionHeaderRecord | null {
  for (const line of content.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (record.type !== "session") return null;
    const timestamp =
      typeof record.timestamp === "number"
        ? record.timestamp
        : typeof record.timestamp === "string"
          ? Date.parse(record.timestamp)
          : Number.NaN;
    return {
      ...(typeof record.id === "string" && record.id ? { id: record.id } : {}),
      ...(typeof record.cwd === "string" && record.cwd.trim() ? { cwd: record.cwd } : {}),
      ...(Number.isFinite(timestamp) ? { timestamp } : {}),
    };
  }
  return null;
}

/** 打开定位只看首行 id。看不清时返回 unknown，调用方再读全文。 */
export async function readSessionHeaderId(sessionFile: string): Promise<SessionHeaderProbe> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(sessionFile, "r");
    const buffer = Buffer.alloc(SESSION_HEADER_PROBE_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const prefix = buffer.subarray(0, bytesRead).toString("utf8");
    return probeSessionHeaderPrefix(prefix, bytesRead === buffer.length);
  } catch {
    return { status: "miss" };
  } finally {
    await handle?.close();
  }
}
