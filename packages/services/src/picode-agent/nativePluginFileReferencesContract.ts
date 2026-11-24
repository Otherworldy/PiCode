/**
 * 原生插件受管文件引用的公开契约（OpenSpec task 4.6 Host 半段）。
 *
 * 只有类型、上限与端口，没有状态。引用的唯一所有者是
 * `nativePluginFileReferences.ts` 里的 `createPluginFileReferenceOwner()`。
 *
 * 受控打开（`openWorkspaceFile`）只消费 `source: "workspace"` 的引用：锚定根、相对路径与
 * 文件身份作为**私有元数据**留在记录里，不落盘、不进插件帧；执行期重新复核后才给出可交给
 * 系统默认应用的绝对路径。打开授权（`authorizeOpen`）与签发/读取授权（`authorize`）是
 * 两个端口：持有 `platform.select-file` 不等于允许驱动系统默认应用。
 */
import type {
  PluginScopedPlatformClientKind,
  PluginScopedPlatformFileReference,
} from "@picode/shared";
import { PROTOCOL_V4_LIMITS } from "@picode/shared/picode-protocol-v4";

/** 单文件、寿命、记录数与总字节的有界默认值；测试与宿主可整体覆盖。 */
export const PLUGIN_FILE_REFERENCE_LIMITS = {
  maxBytes: PROTOCOL_V4_LIMITS.attachmentMaxBytes,
  ttlMs: PROTOCOL_V4_LIMITS.attachmentUnreferencedTtlMs,
  maxReferences: 64,
  maxTotalBytes: PROTOCOL_V4_LIMITS.attachmentUploadMaxStagedBytes,
} as const;

export type PluginFileReferenceLimits = {
  [Key in keyof typeof PLUGIN_FILE_REFERENCE_LIMITS]: number;
};

/** 已认证附件身份；只由 Host 从当前连接推导，插件帧不能提供这些字段。 */
export interface PluginFileReferenceScope {
  hostId: string;
  attachmentId: string;
  /** 实际连接代次：重连、配对轮换或端口换代必须前进。 */
  connectionGeneration: number;
  clientKind: PluginScopedPlatformClientKind;
  /** `workspaceIdentity?.trim() || workspacePath`；app 级或没有工作区时引用不可签发。 */
  workspaceKey: string;
}

/** 选择来自哪个渲染面；与既有页面/区块/面板实例登记同口径，不是身份凭据。 */
export const PLUGIN_FILE_REFERENCE_SURFACES = ["page", "section", "panel"] as const;
export type PluginFileReferenceSurface = (typeof PLUGIN_FILE_REFERENCE_SURFACES)[number];

/**
 * 签发引用时 CLI 解析出的实例身份。`bindingId` / `bindingGeneration` 只有 Host 见过，
 * 客户端既不能自报，也不能在打开请求里覆盖。
 */
export interface PluginFileReferenceInstance {
  pluginId: string;
  instanceId: string;
  surface: PluginFileReferenceSurface;
  bindingId: string;
  bindingGeneration: number;
}

/** 打开请求里能带的实例字段：只有句柄，没有绑定与代次。 */
export type PluginFileReferenceInstanceHandle = Pick<
  PluginFileReferenceInstance,
  "pluginId" | "instanceId" | "surface"
>;

/** 文件身份：用来判定「还是不是同一份文件」。文件系统不提供时由适配器给 `null`。 */
export interface PluginFileReferenceFileIdentity {
  dev: number;
  ino: number;
}

/**
 * 受控打开的私有元数据：锚定（`realpath`）后的工作区根、该根下的 POSIX 相对路径与文件身份。
 * 只存在当前 Host 进程内，不落盘、不广播、不进插件帧。
 */
export interface PluginFileReferenceOpenTarget {
  workspaceRoot: string;
  relativePath: string;
  /** `null` 表示文件系统未提供身份：无法证明「还是同一份文件」，打开按不可执行拒绝。 */
  identity: PluginFileReferenceFileIdentity | null;
}

/** 执行期解析结果：绝对路径只交给当前已认证客户端，用于系统默认应用打开。 */
export type PluginFileReferenceWorkspaceResolveOutcome =
  | {
      status: "resolved";
      workspaceRoot: string;
      path: string;
      identity: PluginFileReferenceFileIdentity | null;
    }
  | {
      status: "rejected";
      reason:
        | "target-outside-workspace"
        | "target-not-regular-file"
        | "target-unreadable";
    };

export type PluginFileReferenceRejectionReason =
  | "invalid-scope"
  | "source-mismatch"
  | "attachment-generation-stale"
  | "attachment-not-authorized"
  | "target-outside-workspace"
  | "target-not-regular-file"
  | "target-too-large"
  | "target-unreadable"
  | "file-too-large"
  | "reference-capacity";

export type PluginFileReferenceFailureReason =
  | "source-read-failed"
  | "storage-write-failed"
  | "storage-read-failed"
  | "reference-id-unavailable";

export type PluginFileReferenceMissingReason =
  | "unknown"
  | "expired"
  | "scope-mismatch"
  | "generation-stale";

/** 桌面工作区读取端口：唯一接触绝对路径的地方。Node 适配器负责真实路径边界与有界读取。 */
export interface PluginFileReferenceWorkspaceFilePort {
  read(input: { workspaceRoot: string; path: string; maxBytes: number }): Promise<
    | {
        status: "read";
        bytes: Uint8Array;
        displayName: string;
        /**
         * 受控打开所需的私有元数据：锚定后的工作区根、POSIX 相对路径与文件身份。
         * 缺省表示该适配器不能参与打开（fail closed），读取与选择仍然可用。
         */
        openTarget?: PluginFileReferenceOpenTarget | undefined;
      }
    | {
        status: "rejected";
        reason:
          | "target-outside-workspace"
          | "target-not-regular-file"
          | "target-too-large"
          | "target-unreadable";
      }
    | { status: "failed" }
  >;
  /**
   * 执行期解析：给定锚定根与相对路径，重新锚定、逐段拒绝符号链接、要求普通文件，并返回
   * 可交给系统默认应用的绝对路径与当前文件身份。缺省表示该适配器不能参与打开。
   */
  resolveForOpen?(input: {
    workspaceRoot: string;
    relativePath: string;
  }): Promise<PluginFileReferenceWorkspaceResolveOutcome>;
}

/**
 * Host 存储端口：只保存字节，不保存绝对路径。
 * `blobId` 是不透明存储键，不得包含分隔符；`read`/`remove` 对未知键按不存在处理。
 */
export interface PluginFileReferenceStoragePort {
  put(input: { referenceId: string; bytes: Uint8Array }): Promise<{ blobId: string }>;
  read(blobId: string): Promise<Uint8Array | null>;
  remove(blobId: string): Promise<void>;
}

export interface CreatePluginFileReferenceOwnerOptions {
  storage: PluginFileReferenceStoragePort;
  workspaceFiles: PluginFileReferenceWorkspaceFilePort;
  /** Host 注入的绑定复核；抛错、缺注入或非 true 都按未授权。 */
  authorize(scope: PluginFileReferenceScope): Promise<boolean>;
  /**
   * 受控打开的独立授权：只在 `openWorkspaceFile()` 里调用，回答「这条引用此刻能不能被打开」。
   * 缺注入、抛错或非 `true` 一律按未授权（`open-not-authorized`），不触盘。
   */
  authorizeOpen?:
    | ((input: {
        scope: PluginFileReferenceScope;
        instance: PluginFileReferenceInstance;
        referenceId: string;
      }) => boolean | Promise<boolean>)
    | undefined;
  limits?: Partial<PluginFileReferenceLimits> | undefined;
  now?: (() => number) | undefined;
  createReferenceId?: (() => string) | undefined;
}

export type PluginFileReferenceIssueOutcome =
  | {
      status: "issued";
      reference: PluginScopedPlatformFileReference;
      expiresAt: number;
    }
  | { status: "rejected"; reason: PluginFileReferenceRejectionReason }
  | { status: "failed"; reason: PluginFileReferenceFailureReason };

export type PluginFileReferenceReadOutcome =
  | {
      status: "read";
      reference: PluginScopedPlatformFileReference;
      bytes: Uint8Array;
      sizeBytes: number;
      expiresAt: number;
    }
  | { status: "missing"; reason: PluginFileReferenceMissingReason }
  | { status: "rejected"; reason: "attachment-not-authorized" }
  | { status: "failed"; reason: "storage-read-failed" };

/** 受控打开的拒绝原因：每一项都对应一道门，不合并成“打不开”。 */
export type PluginFileReferenceOpenRejectionReason =
  | "attachment-not-attested"
  | "attachment-not-authorized"
  | "reference-not-openable"
  | "open-not-authorized"
  | "target-outside-workspace"
  | "target-not-regular-file"
  | "target-unreadable"
  | "target-path-replaced";

/**
 * 受控打开结果。`opened` 带锚定根与绝对路径，只能交给当前已认证客户端；
 * `missing` 与 `read()` 同口径，`rejected` 是稳定码。
 */
export type PluginFileReferenceOpenOutcome =
  | {
      status: "opened";
      reference: PluginScopedPlatformFileReference;
      workspaceRoot: string;
      path: string;
      expiresAt: number;
    }
  | { status: "missing"; reason: PluginFileReferenceMissingReason }
  | { status: "rejected"; reason: PluginFileReferenceOpenRejectionReason };

export interface PluginFileReferenceOwner {
  issueWorkspaceFile(input: {
    scope: PluginFileReferenceScope;
    workspaceRoot: string;
    path: string;
    /** CLI 解析出的实例身份；打开请求必须来自同一个实例。 */
    instance: PluginFileReferenceInstance;
  }): Promise<PluginFileReferenceIssueOutcome>;
  issueClientFile(input: {
    scope: PluginFileReferenceScope;
    displayName: string;
    bytes: Uint8Array;
  }): Promise<PluginFileReferenceIssueOutcome>;
  read(input: {
    scope: PluginFileReferenceScope;
    referenceId: string;
  }): Promise<PluginFileReferenceReadOutcome>;
  /**
   * 打开此前签发的 `workspace` 引用：先复核作用域、代次、过期、来源、实例与独立打开授权，
   * 再在执行期按私有锚定根/相对路径重新解析，并比对根与文件身份。
   */
  openWorkspaceFile(input: {
    scope: PluginFileReferenceScope;
    referenceId: string;
    instance: PluginFileReferenceInstanceHandle;
  }): Promise<PluginFileReferenceOpenOutcome>;
  /** 端口关闭/配对轮换：缺代次时回收该附件全部引用，给出代次时只回收不高于该代次的记录。 */
  retireAttachment(input: { attachmentId: string; connectionGeneration?: number }): Promise<number>;
  sweepExpired(now?: number): Promise<number>;
  dispose(): Promise<void>;
}
