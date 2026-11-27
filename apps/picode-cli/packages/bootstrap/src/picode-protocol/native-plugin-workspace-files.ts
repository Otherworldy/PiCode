import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  assertMatchesAllowedPrefixes,
  executeScopedWorkspaceRead,
  executeScopedWorkspaceWrite,
  normalizeScopedRelativePath,
  ScopedWorkspaceFileError,
  type NativePluginAuthority,
  type NativePluginBinding,
  type ScopedWorkspaceTarget,
} from "@picode/pi-host";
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface NativePluginScopedFilePorts {
  read?(payload: unknown, signal: AbortSignal): Promise<unknown>;
  write?(payload: unknown, signal: AbortSignal): Promise<unknown>;
}

/**
 * 汇总 `workspace.files.read`（含可选 `pathPrefixes` 与 `list`/`readBatch`）和
 * `workspace.files.write`（强制 `pathPrefixes` 与乐观并发 `applyBatch`）的宿主读写口。
 */
export function createNativePluginScopedFilePorts(input: {
  authority: Pick<NativePluginAuthority, "verifyBinding">;
  legacyRead?: NativePluginWorkspaceFilesRead;
  onWorkspaceFilesWritten?: () => void;
  readBinding?: NativePluginBinding;
  readPrefixes?: readonly string[];
  storageRoot: string;
  target?: ScopedWorkspaceTarget;
  writeBinding?: NativePluginBinding;
  writePrefixes?: readonly string[];
}): NativePluginScopedFilePorts {
  const {
    authority,
    legacyRead,
    onWorkspaceFilesWritten,
    readBinding,
    readPrefixes,
    storageRoot,
    target,
    writeBinding,
    writePrefixes,
  } = input;
  const read =
    readBinding && (legacyRead || target)
      ? async (payload: unknown, signal: AbortSignal): Promise<unknown> => {
          authority.verifyBinding(readBinding);
          if (isRecord(payload) && (payload.op === "list" || payload.op === "readBatch")) {
            if (!target) throw new ScopedWorkspaceFileError("remote_unsupported", "Workspace target unavailable");
            const result = await executeScopedWorkspaceRead({
              ...(readPrefixes ? { allowedPrefixes: readPrefixes } : {}),
              request: payload,
              signal,
              target,
            });
            authority.verifyBinding(readBinding);
            return result;
          }
          if (!legacyRead) {
            throw new ScopedWorkspaceFileError("invalid_request", "Unsupported file read request");
          }
          if (readPrefixes?.length) {
            if (!isRecord(payload) || (payload.view !== "list" && payload.view !== "range")) {
              throw new ScopedWorkspaceFileError(
                "prefix_denied",
                "Constrained workspace.files.read only allows path-scoped views",
              );
            }
            const relPath = normalizeScopedRelativePath(payload.path);
            assertMatchesAllowedPrefixes(relPath, readPrefixes);
          }
          const result = await legacyRead(payload, signal);
          authority.verifyBinding(readBinding);
          return result;
        }
      : undefined;

  const write =
    writeBinding && target && writePrefixes?.length
      ? async (payload: unknown, signal: AbortSignal): Promise<unknown> => {
          authority.verifyBinding(writeBinding);
          const result = await executeScopedWorkspaceWrite({
            allowedPrefixes: writePrefixes,
            onBeforeCommit: () => {
              authority.verifyBinding(writeBinding);
            },
            request: payload,
            signal,
            storageRoot,
            target,
          });
          if (result.status === "ok" && result.applied.length > 0) {
            onWorkspaceFilesWritten?.();
          }
          return result;
        }
      : undefined;

  return {
    ...(read ? { read } : {}),
    ...(write ? { write } : {}),
  };
}
