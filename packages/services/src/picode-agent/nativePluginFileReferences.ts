/**
 * 原生插件 `select-file` 的受管文件引用签发（OpenSpec task 4.6 Host 半段）。
 *
 * 客户端半段只负责取得选中项并调用交接端口；本模块是引用的唯一所有者：
 *
 * - 输入 scope 只能由 Host 从已认证附件推导（hostId / attachmentId / 连接代次 / 客户端类别 /
 *   工作区 key），插件载荷里没有可以覆盖它的字段。
 * - 桌面工作区文件与手机本机文件走两条来源，却都落成同一种受管引用：
 *   `{referenceId, source, displayName}`。绝对路径、客户端句柄、存储键与字节都不进入引用。
 * - 每条引用绑定附件、连接代次、工作区与来源；新代次自动淘汰旧代次，断开时显式回收。
 *   寿命、单文件字节、记录数与总字节都有上限，没有常驻定时器。
 * - 授权由 Host 注入：读选中项之前与交付引用之前各复核一次；第二次失败会回收刚写入的字节。
 * - 受控打开另用一份授权（`authorizeOpen`）：工作区引用额外记住签发时的实例身份与私有
 *   锚定根/相对路径/文件身份，执行期重新解析并比对；任一项不同都不打开。这些元数据只在
 *   本进程内，存储仍只有字节。
 *
 * 本文件不读文件系统、不弹选择框，也不决定 UI 可用性；Node 适配器见
 * `packages/services/src/file/nativePluginFileReferenceStorage.ts`。
 */
import {
  isPluginScopedPlatformReferenceId,
  type PluginScopedPlatformFileReference,
} from "@picode/shared";
import {
  type CreatePluginFileReferenceOwnerOptions,
  type PluginFileReferenceFailureReason,
  type PluginFileReferenceInstance,
  type PluginFileReferenceIssueOutcome,
  type PluginFileReferenceMissingReason,
  type PluginFileReferenceOpenTarget,
  type PluginFileReferenceOwner,
  type PluginFileReferenceReadOutcome,
  type PluginFileReferenceRejectionReason,
  type PluginFileReferenceScope,
} from "./nativePluginFileReferencesContract.js";
import {
  createOpenWorkspaceFile,
  type PluginFileReferenceRecord as ReferenceRecord,
} from "./nativePluginFileReferencesOpen.js";
import {
  isNonEmptyString,
  isValidInstance,
  isValidScope,
  normalizeDisplayName,
  resolveLimits,
  sameScope,
} from "./nativePluginFileReferencesValidation.js";

export * from "./nativePluginFileReferencesContract.js";

/** 已关闭代次水位只保留最近记录：长活 Host 不为历史连接数付内存。 */
const RETIRED_ATTACHMENT_LIMIT = 4_096;

export function createPluginFileReferenceOwner(
  options: CreatePluginFileReferenceOwnerOptions,
): PluginFileReferenceOwner {
  const limits = resolveLimits(options.limits);
  const now = options.now ?? Date.now;
  const createReferenceId =
    options.createReferenceId ?? (() => globalThis.crypto.randomUUID().replaceAll("-", ""));

  const records = new Map<string, ReferenceRecord>();
  /** 每个附件见过的最新连接代次；旧代次不能再签发或解析。 */
  const currentGenerations = new Map<string, number>();
  /** 已关闭代次水位：未来代次的关闭不能撤销当前连接，但之后同代或更旧代次不能再签发。 */
  const retiredGenerations = new Map<string, number>();
  let totalBytes = 0;
  let disposed = false;

  function isRetiredGeneration(attachmentId: string, connectionGeneration: number): boolean {
    const retired = retiredGenerations.get(attachmentId);
    return retired !== undefined && connectionGeneration <= retired;
  }

  /**
   * 代次是否还能签发：当前活动代次即使被未来代次的关闭抬高了水位也仍可继续；
   * 当前代次之外的同代/更旧代次不能再签发。
   */
  function generationIsStale(attachmentId: string, connectionGeneration: number): boolean {
    const current = currentGenerations.get(attachmentId);
    if (current !== undefined && connectionGeneration < current) return true;
    return (
      current !== connectionGeneration && isRetiredGeneration(attachmentId, connectionGeneration)
    );
  }

  /** 记录关闭水位并按插入顺序做有界淘汰；重复关闭只抬高水位，不新增条目。 */
  function recordRetiredGeneration(attachmentId: string, connectionGeneration: number): void {
    const previous = retiredGenerations.get(attachmentId);
    retiredGenerations.delete(attachmentId);
    retiredGenerations.set(
      attachmentId,
      previous === undefined ? connectionGeneration : Math.max(previous, connectionGeneration),
    );
    if (retiredGenerations.size > RETIRED_ATTACHMENT_LIMIT) {
      const oldest = retiredGenerations.keys().next();
      if (!oldest.done) retiredGenerations.delete(oldest.value);
    }
  }

  async function removeBlob(blobId: string): Promise<void> {
    await options.storage.remove(blobId).catch(() => undefined);
  }

  function deleteRecord(record: ReferenceRecord): void {
    if (!records.delete(record.reference.referenceId)) return;
    totalBytes -= record.sizeBytes;
    if (totalBytes < 0) totalBytes = 0;
  }

  async function pruneExpired(at: number): Promise<number> {
    const expired: ReferenceRecord[] = [];
    for (const record of records.values()) {
      if (record.expiresAt > at) continue;
      deleteRecord(record);
      expired.push(record);
    }
    await Promise.all(expired.map((record) => removeBlob(record.blobId)));
    return expired.length;
  }

  async function authorized(scope: PluginFileReferenceScope): Promise<boolean> {
    try {
      return (await options.authorize(scope)) === true;
    } catch {
      return false;
    }
  }

  function nextReferenceId(): string | null {
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const candidate = createReferenceId();
        if (isPluginScopedPlatformReferenceId(candidate) && !records.has(candidate)) {
          return candidate;
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  async function retireOlderGenerations(
    attachmentId: string,
    connectionGeneration: number,
  ): Promise<void> {
    const stale: ReferenceRecord[] = [];
    for (const record of records.values()) {
      if (record.scope.attachmentId !== attachmentId) continue;
      if (record.scope.connectionGeneration >= connectionGeneration) continue;
      deleteRecord(record);
      stale.push(record);
    }
    currentGenerations.set(attachmentId, connectionGeneration);
    await Promise.all(stale.map((record) => removeBlob(record.blobId)));
  }

  async function issue(input: {
    scope: PluginFileReferenceScope;
    source: "workspace" | "client-device";
    /** 只有工作区来源有：签发时 CLI 解析出的实例身份与可打开的私有元数据。 */
    instance?: PluginFileReferenceInstance | undefined;
    load: () => Promise<
      | {
          status: "read";
          bytes: Uint8Array;
          displayName: unknown;
          openTarget?: PluginFileReferenceOpenTarget | undefined;
        }
      | { status: "rejected"; reason: PluginFileReferenceRejectionReason }
      | { status: "failed"; reason: PluginFileReferenceFailureReason }
    >;
  }): Promise<PluginFileReferenceIssueOutcome> {
    const { scope, source } = input;
    if (disposed) return { status: "rejected", reason: "invalid-scope" };
    if (!isValidScope(scope)) return { status: "rejected", reason: "invalid-scope" };
    if (scope.clientKind === "web") return { status: "rejected", reason: "source-mismatch" };
    if (source === "workspace" && scope.clientKind !== "desktop") {
      return { status: "rejected", reason: "source-mismatch" };
    }
    if (source === "client-device" && scope.clientKind !== "mobile") {
      return { status: "rejected", reason: "source-mismatch" };
    }
    if (source === "workspace" && (!input.instance || !isValidInstance(input.instance))) {
      return { status: "rejected", reason: "invalid-scope" };
    }

    const at = now();
    await pruneExpired(at);
    if (generationIsStale(scope.attachmentId, scope.connectionGeneration)) {
      return { status: "rejected", reason: "attachment-generation-stale" };
    }
    const current = currentGenerations.get(scope.attachmentId);
    if (!(await authorized(scope))) {
      return { status: "rejected", reason: "attachment-not-authorized" };
    }
    // 新连接代次一出现，旧代次引用就应失效；先淘汰，避免旧记录占满容量后把新请求挡在门外。
    if (current !== undefined && scope.connectionGeneration > current) {
      await retireOlderGenerations(scope.attachmentId, scope.connectionGeneration);
    }
    if (records.size >= limits.maxReferences) {
      return { status: "rejected", reason: "reference-capacity" };
    }

    const loaded = await input.load();
    if (loaded.status !== "read") return loaded;
    if (loaded.bytes.byteLength > limits.maxBytes) {
      return {
        status: "rejected",
        reason: source === "workspace" ? "target-too-large" : "file-too-large",
      };
    }
    if (totalBytes + loaded.bytes.byteLength > limits.maxTotalBytes) {
      return { status: "rejected", reason: "reference-capacity" };
    }

    const referenceId = nextReferenceId();
    if (!referenceId) return { status: "failed", reason: "reference-id-unavailable" };

    let blobId: string;
    try {
      const stored = await options.storage.put({ referenceId, bytes: loaded.bytes });
      if (!isNonEmptyString(stored.blobId)) {
        return { status: "failed", reason: "storage-write-failed" };
      }
      blobId = stored.blobId;
    } catch {
      return { status: "failed", reason: "storage-write-failed" };
    }

    // 写入后可能已经撤权/换代/关闭：不允许把迟到引用交出去，也不留下孤儿字节。
    const staleAfterWrite = generationIsStale(scope.attachmentId, scope.connectionGeneration);
    if (disposed || staleAfterWrite || !(await authorized({ ...scope }))) {
      await removeBlob(blobId);
      return {
        status: "rejected",
        reason: staleAfterWrite ? "attachment-generation-stale" : "attachment-not-authorized",
      };
    }
    currentGenerations.set(scope.attachmentId, scope.connectionGeneration);

    const reference: PluginScopedPlatformFileReference = {
      referenceId,
      source,
      displayName: normalizeDisplayName(loaded.displayName),
    };
    const record: ReferenceRecord = {
      reference,
      scope: { ...scope },
      blobId,
      sizeBytes: loaded.bytes.byteLength,
      expiresAt: now() + limits.ttlMs,
      ...(input.instance === undefined ? {} : { instance: { ...input.instance } }),
      ...(loaded.openTarget === undefined ? {} : { openTarget: { ...loaded.openTarget } }),
    };
    records.set(referenceId, record);
    totalBytes += record.sizeBytes;
    return { status: "issued", reference, expiresAt: record.expiresAt };
  }

  async function issueWorkspaceFile(
    input: Parameters<PluginFileReferenceOwner["issueWorkspaceFile"]>[0],
  ): Promise<PluginFileReferenceIssueOutcome> {
    return issue({
      scope: input.scope,
      source: "workspace",
      instance: input.instance,
      load: async () => {
        if (!isNonEmptyString(input.path) || !isNonEmptyString(input.workspaceRoot)) {
          return { status: "rejected", reason: "target-outside-workspace" };
        }
        try {
          const result = await options.workspaceFiles.read({
            workspaceRoot: input.workspaceRoot,
            path: input.path,
            maxBytes: limits.maxBytes,
          });
          if (result.status === "read") {
            return {
              status: "read",
              bytes: result.bytes,
              displayName: result.displayName,
              ...(result.openTarget === undefined ? {} : { openTarget: result.openTarget }),
            };
          }
          if (result.status === "rejected") {
            return { status: "rejected", reason: result.reason };
          }
          return { status: "failed", reason: "source-read-failed" };
        } catch {
          return { status: "failed", reason: "source-read-failed" };
        }
      },
    });
  }

  async function issueClientFile(
    input: Parameters<PluginFileReferenceOwner["issueClientFile"]>[0],
  ): Promise<PluginFileReferenceIssueOutcome> {
    return issue({
      scope: input.scope,
      source: "client-device",
      load: async () => {
        if (!(input.bytes instanceof Uint8Array)) {
          return { status: "failed", reason: "source-read-failed" };
        }
        return { status: "read", bytes: input.bytes, displayName: input.displayName };
      },
    });
  }

  /**
   * 读出与打开共用的记录查找：作用域、代次与过期只在这里判一次。
   * 过期项顺手删记录与字节，过期回执与 `read()` 同口径。
   */
  async function lookupRecord(input: {
    scope: PluginFileReferenceScope;
    referenceId: string;
  }): Promise<
    | { status: "found"; record: ReferenceRecord }
    | { status: "missing"; reason: PluginFileReferenceMissingReason }
  > {
    if (disposed) return { status: "missing", reason: "unknown" };
    if (!isValidScope(input.scope)) return { status: "missing", reason: "scope-mismatch" };
    const record = records.get(input.referenceId);
    if (!record) return { status: "missing", reason: "unknown" };
    if (!sameScope(record.scope, input.scope)) {
      const sameBinding =
        record.scope.hostId === input.scope.hostId &&
        record.scope.attachmentId === input.scope.attachmentId &&
        record.scope.clientKind === input.scope.clientKind &&
        record.scope.workspaceKey === input.scope.workspaceKey;
      return {
        status: "missing",
        reason: sameBinding ? "generation-stale" : "scope-mismatch",
      };
    }
    if (isRetiredGeneration(record.scope.attachmentId, record.scope.connectionGeneration)) {
      const current = currentGenerations.get(record.scope.attachmentId);
      if (current !== record.scope.connectionGeneration) {
        return { status: "missing", reason: "generation-stale" };
      }
    }
    const current = currentGenerations.get(input.scope.attachmentId);
    if (current !== record.scope.connectionGeneration) {
      return { status: "missing", reason: "generation-stale" };
    }
    if (record.expiresAt <= now()) {
      deleteRecord(record);
      await removeBlob(record.blobId);
      return { status: "missing", reason: "expired" };
    }
    return { status: "found", record };
  }

  async function read(
    input: Parameters<PluginFileReferenceOwner["read"]>[0],
  ): Promise<PluginFileReferenceReadOutcome> {
    const looked = await lookupRecord(input);
    if (looked.status === "missing") return looked;
    const { record } = looked;
    if (!(await authorized(input.scope))) {
      return { status: "rejected", reason: "attachment-not-authorized" };
    }

    let bytes: Uint8Array | null;
    try {
      bytes = await options.storage.read(record.blobId);
    } catch {
      return { status: "failed", reason: "storage-read-failed" };
    }
    if (!bytes || bytes.byteLength !== record.sizeBytes) {
      return { status: "failed", reason: "storage-read-failed" };
    }
    return {
      status: "read",
      reference: record.reference,
      bytes,
      sizeBytes: record.sizeBytes,
      expiresAt: record.expiresAt,
    };
  }

  /**
   * 受控打开：门全部通过才给出可交给系统默认应用的绝对路径。
   *
   * 顺序固定：先看记录还能不能用（作用域/代次/过期），再看这条引用有没有打开资格
   * （来源、实例、私有元数据、独立打开授权），最后才触盘解析并在执行期复核根与文件身份。
   * 记录查找留在所有者里（`read()` 共用），其余门在
   * `nativePluginFileReferencesOpen.ts`。
   */
  const openWorkspaceFile = createOpenWorkspaceFile({
    lookup: lookupRecord,
    workspaceFiles: options.workspaceFiles,
    authorizeOpen: options.authorizeOpen,
  });

  async function retireAttachment(
    input: Parameters<PluginFileReferenceOwner["retireAttachment"]>[0],
  ): Promise<number> {
    const { attachmentId, connectionGeneration } = input;
    if (!isNonEmptyString(attachmentId)) return 0;
    const current = currentGenerations.get(attachmentId);
    const shouldRetireRecords =
      connectionGeneration === undefined ||
      current === undefined ||
      connectionGeneration <= current;
    const retired: ReferenceRecord[] = [];
    if (shouldRetireRecords) {
      for (const record of records.values()) {
        if (record.scope.attachmentId !== attachmentId) continue;
        if (
          connectionGeneration !== undefined &&
          record.scope.connectionGeneration > connectionGeneration
        ) {
          continue;
        }
        deleteRecord(record);
        retired.push(record);
      }
    }
    if (connectionGeneration === undefined) {
      if (current !== undefined) recordRetiredGeneration(attachmentId, current);
      currentGenerations.delete(attachmentId);
    } else if (current === undefined || connectionGeneration >= current) {
      // 与 CLI 运行时一致：未来代次的关闭只记水位，不撤销当前连接的记录。
      recordRetiredGeneration(attachmentId, connectionGeneration);
      if (current !== undefined && connectionGeneration === current) {
        currentGenerations.delete(attachmentId);
      }
    }
    await Promise.all(retired.map((record) => removeBlob(record.blobId)));
    return retired.length;
  }

  async function sweepExpired(at = now()): Promise<number> {
    return pruneExpired(at);
  }

  async function dispose(): Promise<void> {
    if (disposed) return;
    disposed = true;
    const pending = Array.from(records.values());
    records.clear();
    currentGenerations.clear();
    retiredGenerations.clear();
    totalBytes = 0;
    await Promise.all(pending.map((record) => removeBlob(record.blobId)));
  }

  return {
    issueWorkspaceFile,
    issueClientFile,
    read,
    openWorkspaceFile,
    retireAttachment,
    sweepExpired,
    dispose,
  };
}
