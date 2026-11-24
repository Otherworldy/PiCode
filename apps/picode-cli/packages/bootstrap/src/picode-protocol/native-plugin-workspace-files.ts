import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS, type ZCodeNativePluginWorkspaceFilesResult } from "@picode/shared";
import { z } from "zod";

const cursorLimit = NATIVE_PLUGIN_WORKSPACE_FILES_LIMITS.maxCursorChars;
const signatureLength = 43;
const sectionCursorLimit = cursorLimit + 1 + signatureLength;
const pageRequest = z.strictObject({
  view: z.literal("page"),
  cursor: z.string(),
});

export type NativePluginWorkspaceFilesRead = (
  input: unknown,
  signal: AbortSignal,
) => Promise<ZCodeNativePluginWorkspaceFilesResult>;

/** 同一 stdio 进程可服务多个附件，原始游标需加盖区块实例自己的签名。 */
export function createSectionWorkspaceFilesReader(read: NativePluginWorkspaceFilesRead): NativePluginWorkspaceFilesRead {
  const key = randomBytes(32);
  const sign = (cursor: string) => createHmac("sha256", key).update(cursor).digest("base64url");

  return async (input, signal) => {
    signal.throwIfAborted();
    if (input && typeof input === "object" && "view" in input && input.view === "page") {
      const page = pageRequest.safeParse(input);
      if (!page.success) return { status: "failed", code: "invalid_request" };
      const invalid = { status: "failed", code: "cursor_invalid" } as const;
      const signed = page.data.cursor;
      if (signed.length > sectionCursorLimit) return invalid;
      const separator = signed.lastIndexOf(".");
      if (separator <= 0 || separator > cursorLimit) return invalid;
      const cursor = signed.slice(0, separator);
      const signature = Buffer.from(signed.slice(separator + 1));
      const expected = Buffer.from(sign(cursor));
      // 恶意游标的签名长度不匹配时先拒绝，避免 timingSafeEqual 抛出异常。
      if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return invalid;
      input = { view: "page", cursor };
    }

    const result = await read(input, signal);
    signal.throwIfAborted();
    if (result.status === "available" && "nextCursor" in result.view && result.view.nextCursor) {
      const cursor = result.view.nextCursor;
      return { ...result, view: { ...result.view, nextCursor: cursor + "." + sign(cursor) } };
    }
    return result;
  };
}
