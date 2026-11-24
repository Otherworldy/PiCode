/**
 * 原生插件「受控平台意图」的客户端适配契约（design.md `Scoped platform intents`，task 4.6）。
 *
 * 目录、上限与设备表只有一份：意图 ID、客户端类别、剪贴板与外链上限、「意图 × 客户端 → 设备」
 * 表、外链放行规则和稳定结果码都来自 `@picode/shared` 的 `plugin-scoped-platform-intents`，
 * 本模块不再复制一份，避免客户端与宿主各写一套后漂移。
 *
 * 三条边界，缺任何一条都不能宣告可用：
 * - 目标只由 Host 解析：这里只声明 Host 解析后的目标形状。插件能给的是受管引用，不是路径也
 *   不是 URL，所以本模块没有「插件传参 → 目标」的入口；即便拿到 URL 或路径，也按共享上限与
 *   工作区边界重新校验，不因「来自 Host」就跳过。
 * - 可用性按真实实现探测：`resolvePluginScopedPlatformAvailability` 把本客户端的平台端口映射成
 *   共享能力表，产出的行就是能力目录里该客户端要宣告的行，客户端到不了的操作报具体原因，
 *   不用「调用成功」冒充已生效。
 * - 用户手势由 bridge 注入：`consumeUserGesture` 必须来自真实、已被接纳的用户手势，沿用沙箱
 *   `PluginSandboxPlatformPort.consumeUserGesture` 的一次性语义，没有手势就不执行。
 *
 * 执行端口仍由本模块持有，且不新增浏览器直接读文件的路径：工作区文件打开只接受 Host 解析出的
 * 绝对路径，并在交给平台前重新做词法边界校验。文件选择按客户端分开接线：桌面复用现有
 * `IPlatformService.selectFile()`，配对手机由 bridge 注入本机选择框；选中项只交给 Host 交接端口
 * 换成受管引用，本模块不读文件内容，也不让绝对路径进入插件帧。
 */
import {
  resolvePluginScopedPlatformIntentAvailability,
  type IPlatformService,
  type PluginScopedPlatformCancelledStage,
  type PluginScopedPlatformClientCapabilities,
  type PluginScopedPlatformClientKind,
  type PluginScopedPlatformFailureReason,
  type PluginScopedPlatformFileReference,
  type PluginScopedPlatformFileReferenceSource,
  type PluginScopedPlatformIntentAvailability,
  type PluginScopedPlatformIntentDevice,
  type PluginScopedPlatformIntentKind,
  type PluginScopedPlatformRejectedReason,
  type PluginScopedPlatformUnavailableReason,
} from "@picode/shared";

export type {
  PluginScopedPlatformCancelledStage,
  PluginScopedPlatformClientKind,
  PluginScopedPlatformFailureReason,
  PluginScopedPlatformFileReference,
  PluginScopedPlatformFileReferenceSource,
  PluginScopedPlatformIntentAvailability,
  PluginScopedPlatformIntentDevice,
  PluginScopedPlatformIntentKind,
  PluginScopedPlatformUnavailableReason,
};

/**
 * Host 解析后的目标。四种形状都不接受插件自报的字符串：
 * `text` 是已授权资源的投影文本，`url` 是 Host 已解析并放行的外链，
 * `workspace-file` 是 Host 已解析到具体工作区的绝对路径，
 * `selection` 是 Host 按设备表解析出的选择来源（选择本身不消费引用）。
 */
export type PluginHostResolvedTarget =
  | { kind: "text"; text: string }
  | { kind: "url"; url: string }
  | { kind: "workspace-file"; workspaceRoot: string; path: string }
  | { kind: "selection"; source: PluginScopedPlatformFileReferenceSource };

/** 剪贴板端口：与 `IPlatformService` 分开，因为浏览器端走 Clipboard API 而非宿主 IPC。 */
export interface PluginScopedPlatformClipboardPort {
  writeText(text: string): Promise<void>;
}

/** 桌面选中的工作区文件：绝对路径只在适配层与 Host 交接端口之间传递。 */
export interface PluginScopedPlatformWorkspaceFileSelection {
  source: "workspace";
  path: string;
}

/** 客户端设备上选中的本机文件：适配层不读内容，只把展示名与句柄交给 Host。 */
export interface PluginScopedPlatformClientFileSelection {
  source: "client-device";
  displayName: string;
  /** 浏览器 `File`/`Blob` 或等价句柄；原样转交，不在本模块读取。 */
  handle: unknown;
}

/** 选择结果：桌面是工作区路径，手机是本机句柄；两者的引用来源不同，不能共用一条判断。 */
export type PluginScopedPlatformFileSelection =
  | PluginScopedPlatformWorkspaceFileSelection
  | PluginScopedPlatformClientFileSelection;

/** 客户端设备选择框返回的单文件；用户取消时返回 `null`。 */
export interface PluginScopedPlatformClientFile {
  /** 展示名，来自浏览器 `File.name`；不含路径。 */
  displayName: string;
  handle: unknown;
}

/** Host 交接结果：换成了受管引用，或用户在转交这一步取消。 */
export type PluginScopedPlatformFileHandoverOutcome =
  | { status: "handed-over"; reference: PluginScopedPlatformFileReference }
  | { status: "cancelled" };

/**
 * 把选中项交给 Host 换取受管引用。它是唯一接触选中项本体的入口：引用由 Host 签发并绑定
 * 作用域，插件只看到 `{referenceId, source, displayName}`。
 */
export type PluginScopedPlatformFileHandover = (
  selection: PluginScopedPlatformFileSelection,
) => Promise<PluginScopedPlatformFileHandoverOutcome>;

/**
 * 文件选择端口。缺任何一项该来源即不可用，可用性按真实端口探测，不按「调用成功」冒充。
 */
export interface PluginScopedPlatformFileSelectionPorts {
  /** Host 侧交接：选中项 → 受管引用。 */
  handover?: PluginScopedPlatformFileHandover | undefined;
  /** 桌面：现有 `IPlatformService.selectFile()`，单文件，取消返回 `null`。 */
  selectWorkspaceFile?: IPlatformService["selectFile"] | undefined;
  /** 桌面选择的工作区边界；来自附件绑定，不是插件字段。 */
  workspaceRoot?: string | undefined;
  /** 客户端设备：注入的本机单文件选择框，取消返回 `null`。 */
  selectClientFile?: (() => Promise<PluginScopedPlatformClientFile | null>) | undefined;
}

/** 平台端口最小面：只取受控意图真正需要的两个操作。 */
export type PluginScopedPlatformPlatformPort = Pick<
  IPlatformService,
  "openExternal" | "openExternalFile"
>;

/**
 * 执行期没有真正执行的原因：共享的稳定拒绝码，加上本适配层复核 Host 解析目标的结果。
 *
 * 目标复核码（`target-*`）只在本适配层出现，映射回共享回执帧时按共享码重新归类，
 * 不会把本层诊断写进共享帧。
 */
export type PluginScopedPlatformRejectionReason =
  | PluginScopedPlatformRejectedReason
  | "target-empty-text"
  | "target-text-too-large"
  | "target-url-unsupported"
  | "target-file-outside-workspace"
  | "target-selection-source-mismatch";

/**
 * `completed` 是真实回执；`dispatched` 只证明已交给平台/系统（`openExternal` 没有完成信号），
 * 界面不得把 `dispatched` 显示成「已打开」。`selected` / `cancelled` 是文件选择的终态：前者只带
 * Host 签发的受管引用（没有路径），后者属于用户取消，不是失败也不产生引用。
 * `detail` 是本客户端的诊断信息，属于本地字段，不是共享回执帧的一部分。
 */
export type PluginScopedPlatformIntentResult =
  | { status: "completed"; intent: PluginScopedPlatformIntentKind }
  | { status: "dispatched"; intent: PluginScopedPlatformIntentKind }
  | { status: "selected"; intent: "select-file"; reference: PluginScopedPlatformFileReference }
  | { status: "cancelled"; intent: "select-file"; stage: PluginScopedPlatformCancelledStage }
  | {
      status: "unavailable";
      intent: PluginScopedPlatformIntentKind;
      reason: PluginScopedPlatformUnavailableReason;
    }
  | {
      status: "rejected";
      intent: PluginScopedPlatformIntentKind;
      reason: PluginScopedPlatformRejectionReason;
    }
  | {
      status: "failed";
      intent: PluginScopedPlatformIntentKind;
      reason: PluginScopedPlatformFailureReason;
      detail?: string;
    };

/** 只有 `completed` 算真实回执；`dispatched`、`selected` 与失败、拒绝、不可用都不算。
 * `selected` 是选择终态：它带回的是引用，不是「已执行」。 */
export function pluginScopedPlatformResultIsConfirmed(
  result: PluginScopedPlatformIntentResult,
): boolean {
  return result.status === "completed";
}

const INTENT_TARGET_KINDS: Record<
  PluginScopedPlatformIntentKind,
  PluginHostResolvedTarget["kind"]
> = {
  "copy-text": "text",
  "open-url": "url",
  "open-workspace-file": "workspace-file",
  // 选择不消费引用，但仍要求 Host 解析出的来源，插件不能凭空报一个设备或工作区。
  "select-file": "selection",
};

/** 意图要求的目标种类；伪造的意图 ID 不在表里，返回 undefined 由调用方拒绝。 */
export function pluginScopedPlatformTargetKindForIntent(
  intent: PluginScopedPlatformIntentKind,
): PluginHostResolvedTarget["kind"] | undefined {
  return INTENT_TARGET_KINDS[intent];
}

/**
 * 当前客户端的可用性投影：把本客户端的真实端口翻译成共享能力表，直接取共享发布的行
 * （意图顺序、设备归属和不可用原因都由共享契约决定，这里不再自行归类）。
 *
 * `clientKind` 来自已认证的 attachment，平台能力按实际存在的实现探测。文件选择需要对应的
 * 选择框与 Host 交接端口同时存在：桌面还需要附件绑定的工作区边界，否则无法复核路径；
 * 配对手机需要本机选择框；独立 Web 没有主机工作区，共享表固定宣告不支持。
 */
export function resolvePluginScopedPlatformAvailability(input: {
  clientKind: PluginScopedPlatformClientKind;
  platform: PluginScopedPlatformPlatformPort;
  clipboard?: PluginScopedPlatformClipboardPort | undefined;
  fileSelection?: PluginScopedPlatformFileSelectionPorts | undefined;
}): PluginScopedPlatformIntentAvailability[] {
  const { fileSelection } = input;
  const canHandover = typeof fileSelection?.handover === "function";
  const capabilities: PluginScopedPlatformClientCapabilities = {
    clientKind: input.clientKind,
    clipboardText: Boolean(input.clipboard),
    openApprovedUrl: typeof input.platform.openExternal === "function",
    openWorkspaceFile: typeof input.platform.openExternalFile === "function",
    selectWorkspaceFile:
      canHandover &&
      typeof fileSelection?.selectWorkspaceFile === "function" &&
      Boolean(fileSelection.workspaceRoot),
    selectClientFile: canHandover && typeof fileSelection?.selectClientFile === "function",
  };
  return resolvePluginScopedPlatformIntentAvailability(capabilities);
}

type HostAbsolutePathRoot = "posix" | "drive" | "unc";

interface HostAbsolutePathParts {
  root: HostAbsolutePathRoot;
  drive?: string;
  segments: string[];
}

/**
 * 词法归一化绝对路径：只做字符串判定，不触盘、不解析符号链接。
 * 相对路径、能逃出根的 `..`、带 NUL 的输入都返回 null。
 *
 * 共享契约只描述工作区**相对**路径，这里保留绝对路径判定是因为执行端口要把真实路径交给
 * 系统默认应用；两者不是同一层，不能互相替代。
 */
export function splitHostAbsolutePath(path: string): HostAbsolutePathParts | null {
  if (!path || path.includes("\u0000")) return null;
  const normalized = path.replaceAll("\\", "/");
  let root: HostAbsolutePathRoot = "posix";
  let drive: string | undefined;
  let rest: string;
  if (normalized.startsWith("//")) {
    root = "unc";
    rest = normalized.slice(2);
  } else if (/^[A-Za-z]:(\/|$)/u.test(normalized)) {
    root = "drive";
    drive = normalized.slice(0, 1).toUpperCase();
    rest = normalized.slice(2);
  } else if (normalized.startsWith("/")) {
    rest = normalized.slice(1);
  } else {
    // 相对路径不是 Host 解析结果，不能参与边界判断。
    return null;
  }
  const segments: string[] = [];
  for (const part of rest.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(part);
  }
  return drive === undefined ? { root, segments } : { drive, root, segments };
}

/**
 * 文件是否真在工作区根内（含子目录，不含根自身）。
 * Windows 盘符与 UNC 按大小写不敏感比较，POSIX 按精确比较。
 */
export function isWorkspaceFilePathInside(workspaceRoot: string, path: string): boolean {
  const rootParts = splitHostAbsolutePath(workspaceRoot);
  const fileParts = splitHostAbsolutePath(path);
  if (!rootParts || !fileParts) return false;
  if (rootParts.root !== fileParts.root) return false;
  if (rootParts.drive !== fileParts.drive) return false;
  if (fileParts.segments.length <= rootParts.segments.length) return false;
  const caseInsensitive = rootParts.root !== "posix";
  for (const [index, expected] of rootParts.segments.entries()) {
    const actual = fileParts.segments[index];
    if (actual === undefined) return false;
    if (caseInsensitive) {
      if (actual.toLowerCase() !== expected.toLowerCase()) return false;
    } else if (actual !== expected) {
      return false;
    }
  }
  return true;
}
