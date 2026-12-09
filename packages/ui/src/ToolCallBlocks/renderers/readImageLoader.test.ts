import { afterEach, describe, expect, it, vi } from "vitest";
import { createReadImageQueue, readImageDataUrl } from "./readImageLoader.js";

function pendingReads() {
  const flights: Array<{ path: string; resolve(url: string): void; reject(error: Error): void }> =
    [];
  const read = vi.fn(
    (path: string) =>
      new Promise<string>((resolve, reject) => {
        flights.push({ path, resolve, reject });
      }),
  );
  return { queue: createReadImageQueue(read), flights, read };
}

describe("scoped visible Read requests", () => {
  it("does not deliver host A's late result to a row rebound to B (same path)", async () => {
    const a = pendingReads(),
      b = pendingReads(),
      show = vi.fn();
    const detachA = a.queue.subscribe("/same.png", show);
    detachA();
    b.queue.subscribe("/same.png", show);
    b.flights[0]!.resolve("B");
    a.flights[0]!.resolve("A");
    await Promise.resolve();
    expect(show.mock.calls).toEqual([["B"]]);
    expect(a.read).toHaveBeenCalledTimes(1);
    expect(b.read).toHaveBeenCalledTimes(1);
  });

  it("reads on subscription only, merges active requests and discards cancelled waiting jobs", async () => {
    const { queue, flights, read } = pendingReads();
    const first = vi.fn(),
      second = vi.fn();
    expect(read).not.toHaveBeenCalled();
    queue.subscribe("one", first);
    const unsubscribeSecond = queue.subscribe("one", second);
    queue.subscribe("two", vi.fn());
    queue.subscribe("cancelled", vi.fn())();
    queue.subscribe("three", vi.fn());
    expect(flights.map((f) => f.path)).toEqual(["one", "two"]);
    unsubscribeSecond();
    flights[0]!.resolve("ready");
    await Promise.resolve();
    expect(first).toHaveBeenCalledWith("ready");
    expect(second).not.toHaveBeenCalled();
    expect(flights.map((f) => f.path)).toEqual(["one", "two", "three"]);
    flights[1]!.reject(new Error("disconnected"));
    await Promise.resolve();
    queue.subscribe("one", vi.fn());
    expect(flights.map((f) => f.path)).toEqual(["one", "two", "three", "one"]);
  });

  it.each(["ENOENT", "too large", "EACCES", "unsupported"])(
    "settles %s without retry or fallback",
    async (reason) => {
      const { queue, flights, read } = pendingReads();
      const show = vi.fn();
      queue.subscribe("unavailable.png", show);
      flights[0]!.reject(new Error(reason));
      await Promise.resolve();
      expect(show.mock.calls).toEqual([[null]]);
      expect(read).toHaveBeenCalledTimes(1);
    },
  );
});

describe("file preview decoding", () => {
  afterEach(() => vi.unstubAllGlobals());
  const preview = { path: "/cover.png", mediaType: "image/png", dataBase64: "AA==", totalBytes: 1 };
  it("uses the existing service limit, builds the data URL and waits for decode", async () => {
    const decode = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal(
      "Image",
      class {
        decode = decode;
      },
    );
    const readMediaPreview = vi.fn().mockResolvedValue(preview);
    await expect(readImageDataUrl({ readMediaPreview }, preview.path)).resolves.toBe(
      "data:image/png;base64,AA==",
    );
    expect(readMediaPreview.mock.calls).toEqual([[{ path: preview.path }]]);
    expect(decode).toHaveBeenCalledOnce();
  });
  it("rejects non-raster MIME and corrupt data", async () => {
    const decode = vi.fn().mockRejectedValue(new Error("decode failed"));
    vi.stubGlobal(
      "Image",
      class {
        decode = decode;
      },
    );
    const readMediaPreview = vi
      .fn()
      .mockResolvedValueOnce({ ...preview, mediaType: "image/svg+xml" })
      .mockResolvedValue(preview);
    await expect(readImageDataUrl({ readMediaPreview }, preview.path)).rejects.toThrow();
    expect(decode).not.toHaveBeenCalled();
    await expect(readImageDataUrl({ readMediaPreview }, preview.path)).rejects.toThrow(
      "decode failed",
    );
  });
});
