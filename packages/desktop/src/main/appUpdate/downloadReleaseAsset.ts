import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export class AppUpdateAborted extends Error {
  constructor() {
    super("aborted");
    this.name = "AppUpdateAborted";
  }
}

export async function downloadReleaseAsset(options: {
  url: string;
  filePath: string;
  fallbackTotal?: number;
  fetchImpl?: typeof fetch;
  signal: AbortSignal;
  onProgress: (received: number, total: number) => void;
}): Promise<void> {
  if (!options.url.startsWith("https://")) {
    throw new Error("unsupported update url");
  }
  await mkdir(dirname(options.filePath), { recursive: true });
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(options.url, {
      signal: options.signal,
      redirect: "follow",
      headers: { "User-Agent": "PiCode", Accept: "application/octet-stream" },
    });
  } catch (error) {
    if (isAbort(error)) throw new AppUpdateAborted();
    throw error;
  }
  if (
    !response.ok ||
    response.status === 206 ||
    response.headers.has("content-range") ||
    !response.body
  ) {
    throw new Error(`download failed: ${response.status}`);
  }
  const headerTotal = Number(response.headers.get("content-length") ?? "0");
  const total =
    options.fallbackTotal ||
    (Number.isSafeInteger(headerTotal) && headerTotal > 0 ? headerTotal : 0);
  let received = 0;
  const source = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream);
  source.on("data", (chunk: Buffer | string) => {
    received += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
    options.onProgress(received, total);
  });
  // 每次传输独占一个暂存文件，防止被取消的旧下载删除同一资源的新包。
  const stagingPath = `${options.filePath}.${randomUUID()}.part`;
  try {
    await pipeline(source, createWriteStream(stagingPath, { flags: "wx", mode: 0o600 }), {
      signal: options.signal,
    });
    if (received === 0 || (total > 0 && received !== total)) {
      throw new Error("unexpected update package size");
    }
    options.signal.throwIfAborted();
    await rename(stagingPath, options.filePath);
  } catch (error) {
    await unlink(stagingPath).catch(() => undefined);
    if (isAbort(error)) throw new AppUpdateAborted();
    throw error;
  }
}

function isAbort(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "AbortError" || error.name === "AppUpdateAborted")
  );
}
