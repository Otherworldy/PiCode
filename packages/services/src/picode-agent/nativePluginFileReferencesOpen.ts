/**
 * 受管引用的受控打开管道（OpenSpec task 4.6）。
 *
 * 从 `nativePluginFileReferences.ts` 抽出，门的顺序与语义不变：先看记录还能不能用
 * （作用域/代次/过期，由所有者提供的 `lookup` 判定），再看这条引用有没有打开资格
 * （来源、实例、私有元数据、独立打开授权），最后才触盘解析并在执行期复核根与文件身份。
 *
 * 这里没有自己的状态：记录表、代次水位与存储都由所有者持有。
 */
import type { PluginScopedPlatformFileReference } from "@picode/shared";
import type {
  CreatePluginFileReferenceOwnerOptions,
  PluginFileReferenceInstance,
  PluginFileReferenceInstanceHandle,
  PluginFileReferenceMissingReason,
  PluginFileReferenceOpenTarget,
  PluginFileReferenceOwner,
  PluginFileReferenceScope,
  PluginFileReferenceWorkspaceFilePort,
} from "./nativePluginFileReferencesContract.js";

/** 一条受管引用的进程内记录；`openTarget` / `instance` 缺省即不可打开。 */
export interface PluginFileReferenceRecord {
  reference: PluginScopedPlatformFileReference;
  scope: PluginFileReferenceScope;
  blobId: string;
  sizeBytes: number;
  expiresAt: number;
  /** 签发时 CLI 解析出的实例身份；只有工作区引用有。 */
  instance?: PluginFileReferenceInstance | undefined;
  /** 受控打开的私有元数据；没有即不可打开。 */
  openTarget?: PluginFileReferenceOpenTarget | undefined;
}

function sameInstanceHandle(
  instance: PluginFileReferenceInstance,
  handle: PluginFileReferenceInstanceHandle,
): boolean {
  return (
    instance.pluginId === handle.pluginId &&
    instance.instanceId === handle.instanceId &&
    instance.surface === handle.surface
  );
}

export interface CreateOpenWorkspaceFileOptions {
  /** 作用域、代次与过期统一由引用所有者判断。 */
  lookup: (
    input: Parameters<PluginFileReferenceOwner["openWorkspaceFile"]>[0],
  ) => Promise<
    | { status: "found"; record: PluginFileReferenceRecord }
    | { status: "missing"; reason: PluginFileReferenceMissingReason }
  >;
  workspaceFiles: PluginFileReferenceWorkspaceFilePort;
  /** 受控打开的独立授权；缺注入、抛错或非 `true` 一律按未授权。 */
  authorizeOpen: CreatePluginFileReferenceOwnerOptions["authorizeOpen"];
}

/** 打开授权是另一个端口：缺注入、抛错与非 `true` 一律拒绝，不退化到选择授权。 */
async function openAuthorized(
  authorizeOpen: CreatePluginFileReferenceOwnerOptions["authorizeOpen"],
  input: {
    scope: PluginFileReferenceScope;
    instance: PluginFileReferenceInstance;
    referenceId: string;
  },
): Promise<boolean> {
  if (typeof authorizeOpen !== "function") return false;
  try {
    return (await authorizeOpen(input)) === true;
  } catch {
    return false;
  }
}

export function createOpenWorkspaceFile(
  options: CreateOpenWorkspaceFileOptions,
): PluginFileReferenceOwner["openWorkspaceFile"] {
  return async function openWorkspaceFile(input) {
    const looked = await options.lookup(input);
    if (looked.status === "missing") return looked;
    const { record } = looked;
    const openTarget = record.openTarget;
    // 只有工作区来源、且签发时带上了私有根/相对路径与实例身份的引用才能被打开。
    if (record.reference.source !== "workspace" || !record.instance || !openTarget) {
      return { status: "rejected", reason: "reference-not-openable" };
    }
    if (!sameInstanceHandle(record.instance, input.instance)) {
      return { status: "rejected", reason: "open-not-authorized" };
    }
    // 没有文件身份就无法证明“还是同一份文件”，不打开。
    if (openTarget.identity === null) {
      return { status: "rejected", reason: "reference-not-openable" };
    }
    const permitted = await openAuthorized(options.authorizeOpen, {
      scope: record.scope,
      instance: record.instance,
      referenceId: record.reference.referenceId,
    });
    if (!permitted) return { status: "rejected", reason: "open-not-authorized" };

    const resolveForOpen = options.workspaceFiles.resolveForOpen;
    if (typeof resolveForOpen !== "function") {
      return { status: "rejected", reason: "reference-not-openable" };
    }

    let resolved: Awaited<ReturnType<typeof resolveForOpen>>;
    try {
      resolved = await resolveForOpen.call(options.workspaceFiles, {
        workspaceRoot: openTarget.workspaceRoot,
        relativePath: openTarget.relativePath,
      });
    } catch {
      return { status: "rejected", reason: "target-unreadable" };
    }
    if (resolved.status !== "resolved") return { status: "rejected", reason: resolved.reason };

    // 执行期的锚定根或文件身份与签发时不同：路径被替换，按关闭结算。
    if (resolved.workspaceRoot !== openTarget.workspaceRoot) {
      return { status: "rejected", reason: "target-path-replaced" };
    }
    const identity = resolved.identity;
    if (
      !identity ||
      identity.dev !== openTarget.identity.dev ||
      identity.ino !== openTarget.identity.ino
    ) {
      return { status: "rejected", reason: "target-path-replaced" };
    }

    // 文件解析让出了执行权；期间引用可能过期或被回收，不能交付旧记录里的目标。
    const current = await options.lookup(input);
    if (current.status === "missing") return current;
    if (current.record !== record) return { status: "missing", reason: "unknown" };

    return {
      status: "opened",
      reference: record.reference,
      workspaceRoot: resolved.workspaceRoot,
      path: resolved.path,
      expiresAt: record.expiresAt,
    };
  };
}
