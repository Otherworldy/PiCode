import { randomUUID } from "node:crypto";
import type { ZCodeNativePluginGuiEvent, ZCodeNativePluginGuiStreamSnapshot } from "@picode/shared";

export const PLUGIN_GUI_MAX_STREAM_BYTES = 65_536;
const MAX_STREAM_CHUNKS = 256;
const STREAM_COALESCE_MS = 50;

export interface StreamChunkRecord {
  seq: number;
  watermark: string;
  chunk: string;
}

export interface StreamBufferRecord {
  pluginId: string;
  streamId: string;
  workspaceKey: string;
  sessionId?: string;
  epoch: string;
  seq: number;
  watermark: string;
  text: string;
  chunks: StreamChunkRecord[];
}

export class PluginGuiStreamStore {
  private readonly streams = new Map<string, StreamBufferRecord>();
  private readonly pendingTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; buffered: string; record: StreamBufferRecord }
  >();

  constructor(
    private readonly onEmit: (workspaceKey: string, event: ZCodeNativePluginGuiEvent) => void,
  ) {}

  push(input: {
    pluginId: string;
    streamId: string;
    workspaceKey: string;
    sessionId?: string;
    chunk: string;
  }): void {
    if (typeof input.chunk !== "string" || input.chunk.length === 0) return;
    if (Buffer.byteLength(input.chunk, "utf8") > PLUGIN_GUI_MAX_STREAM_BYTES) {
      throw Object.assign(new Error(`Plugin GUI stream chunk exceeds ${PLUGIN_GUI_MAX_STREAM_BYTES} bytes`), {
        code: "stream_chunk_too_large",
      });
    }
    const key = streamKey(input.pluginId, input.streamId, input.workspaceKey, input.sessionId);
    let record = this.streams.get(key);
    if (!record) {
      record = {
        pluginId: input.pluginId,
        streamId: input.streamId,
        workspaceKey: input.workspaceKey,
        sessionId: input.sessionId,
        epoch: randomUUID().slice(0, 8),
        seq: 0,
        watermark: "wm_0",
        text: "",
        chunks: [],
      };
      this.streams.set(key, record);
    }
    record.seq += 1;
    const watermark = `wm_${record.epoch}_${record.seq}`;
    record.watermark = watermark;
    const combined = `${record.text}${input.chunk}`;
    const trimmed = trimUtf8Tail(combined, PLUGIN_GUI_MAX_STREAM_BYTES);
    const reset = trimmed !== combined;
    record.text = trimmed;
    record.chunks.push({ seq: record.seq, watermark, chunk: input.chunk });
    while (record.chunks.length > MAX_STREAM_CHUNKS) record.chunks.shift();

    const pending = this.pendingTimers.get(key);
    if (pending) {
      pending.buffered = reset ? record.text : `${pending.buffered}${input.chunk}`;
      return;
    }
    const bucket = {
      buffered: reset ? record.text : input.chunk,
      record,
      timer: setTimeout(() => {
        this.pendingTimers.delete(key);
        const cur = bucket.record;
        this.onEmit(cur.workspaceKey, {
          type: "stream",
          pluginId: cur.pluginId,
          streamId: cur.streamId,
          ...(cur.sessionId ? { sessionId: cur.sessionId } : {}),
          watermark: cur.watermark,
          reset: Buffer.byteLength(bucket.buffered, "utf8") >= PLUGIN_GUI_MAX_STREAM_BYTES,
          chunk: trimUtf8Tail(bucket.buffered, PLUGIN_GUI_MAX_STREAM_BYTES),
        });
      }, STREAM_COALESCE_MS),
    };
    bucket.timer.unref();
    this.pendingTimers.set(key, bucket);
  }

  clear(input: { pluginId: string; streamId: string; workspaceKey: string; sessionId?: string }): void {
    const key = streamKey(input.pluginId, input.streamId, input.workspaceKey, input.sessionId);
    const pending = this.pendingTimers.get(key);
    if (pending) {
      clearTimeout(pending.timer);
      this.pendingTimers.delete(key);
    }
    const epoch = randomUUID().slice(0, 8);
    const record: StreamBufferRecord = {
      pluginId: input.pluginId,
      streamId: input.streamId,
      workspaceKey: input.workspaceKey,
      sessionId: input.sessionId,
      epoch,
      seq: 0,
      watermark: `wm_${epoch}_0`,
      text: "",
      chunks: [],
    };
    this.streams.set(key, record);
    this.onEmit(input.workspaceKey, {
      type: "stream",
      pluginId: input.pluginId,
      streamId: input.streamId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      watermark: record.watermark,
      reset: true,
      chunk: "",
    });
  }

  clearSession(workspaceKey: string, sessionId: string): void {
    for (const [key, stream] of this.streams) {
      if (stream.workspaceKey !== workspaceKey || stream.sessionId !== sessionId) continue;
      clearTimeout(this.pendingTimers.get(key)?.timer);
      this.pendingTimers.delete(key);
      this.streams.delete(key);
    }
  }

  snapshotsFor(input: {
    pluginId: string;
    workspaceKey: string;
    sessionId?: string;
    sinceWatermark?: string;
  }): ZCodeNativePluginGuiStreamSnapshot[] {
    const out: ZCodeNativePluginGuiStreamSnapshot[] = [];
    for (const s of this.streams.values()) {
      if (s.pluginId !== input.pluginId || s.workspaceKey !== input.workspaceKey) continue;
      if (s.sessionId && s.sessionId !== input.sessionId) continue;
      out.push(projectStreamSnapshot(s, input.sinceWatermark));
    }
    return out;
  }

  dispose(): void {
    for (const entry of this.pendingTimers.values()) clearTimeout(entry.timer);
    this.pendingTimers.clear();
  }
}

function streamKey(pluginId: string, streamId: string, workspaceKey: string, sessionId?: string): string {
  return `${pluginId}\u0001${streamId}\u0001${sessionId ? `${workspaceKey}\u0000${sessionId}` : workspaceKey}`;
}

function projectStreamSnapshot(
  s: StreamBufferRecord,
  sinceWatermark?: string,
): ZCodeNativePluginGuiStreamSnapshot {
  if (!sinceWatermark) {
    return { streamId: s.streamId, watermark: s.watermark, reset: true, text: s.text };
  }
  if (sinceWatermark === s.watermark) {
    return { streamId: s.streamId, watermark: s.watermark, reset: false, text: "" };
  }
  const idx = s.chunks.findIndex((c) => c.watermark === sinceWatermark);
  if (idx >= 0) {
    const delta = s.chunks.slice(idx + 1).map((c) => c.chunk).join("");
    return {
      streamId: s.streamId,
      watermark: s.watermark,
      reset: false,
      text: trimUtf8Tail(delta, PLUGIN_GUI_MAX_STREAM_BYTES),
    };
  }
  return { streamId: s.streamId, watermark: s.watermark, reset: true, text: s.text };
}

function trimUtf8Tail(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;
  let start = buf.byteLength - maxBytes;
  while (start < buf.byteLength && (buf[start]! & 0b1100_0000) === 0b1000_0000) start += 1;
  return buf.subarray(start).toString("utf8");
}
