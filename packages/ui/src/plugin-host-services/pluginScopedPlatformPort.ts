/**
 * 原生插件受控平台意图的客户端适配端口（design.md `Scoped platform intents`）。
 *
 * 端口只做三件事：确认当前客户端宣告了该意图、校验 Host 解析后的目标形状与范围、
 * 在真实手势被接纳后执行客户端设备操作。它自己不发授权、不解析资源、不读写本地路径。
 *
 * 目录、设备归属和上限（含剪贴板字符上限、外链放行规则）都来自 `@picode/shared` 的共享
 * 契约，端口按共享码回执。文件选择按客户端分两路：桌面复用现有 `IPlatformService.selectFile()`，
 * 配对手机由 bridge 注入本机单文件选择框；两路的选中项都只交给 Host 交接端口换成受管引用，
 * 绝对路径不进入回执，也不进入插件帧。
 *
 * 未来的 bridge（桌面 continuous / 手机 replayable）负责注入：
 * - `clientKind`：来自已认证 attachment 的客户端类别；未配对的请求在这里之前就被拒绝；
 * - `platform` / `clipboard`：当前客户端的真实平台实现；
 * - `fileSelection`：文件选择端口（选择框 + 工作区边界 + Host 交接）；
 * - 每次请求的 `consumeUserGesture`：一次性消费真实、已被接纳的用户手势。
 */
import {
  PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS,
  pluginScopedPlatformFileReferenceSchema,
  pluginScopedPlatformIntentDevice,
  resolvePluginScopedPlatformOpenUrl,
  type IPlatformService,
  type PluginScopedPlatformFileReferenceSource,
} from "@picode/shared";
import {
  isWorkspaceFilePathInside,
  pluginScopedPlatformTargetKindForIntent,
  resolvePluginScopedPlatformAvailability,
  type PluginHostResolvedTarget,
  type PluginScopedPlatformClipboardPort,
  type PluginScopedPlatformClientFile,
  type PluginScopedPlatformClientKind,
  type PluginScopedPlatformFileSelection,
  type PluginScopedPlatformFileSelectionPorts,
  type PluginScopedPlatformIntentAvailability,
  type PluginScopedPlatformIntentKind,
  type PluginScopedPlatformIntentResult,
  type PluginScopedPlatformPlatformPort,
  type PluginScopedPlatformRejectionReason,
} from "./scopedPlatformIntent.js";

export type {
  PluginScopedPlatformClientFile,
  PluginScopedPlatformClientKind,
  PluginScopedPlatformClientFileSelection,
  PluginScopedPlatformClipboardPort,
  PluginScopedPlatformFileHandover,
  PluginScopedPlatformFileHandoverOutcome,
  PluginScopedPlatformFileReference,
  PluginScopedPlatformFileSelection,
  PluginScopedPlatformFileSelectionPorts,
  PluginScopedPlatformIntentKind,
  PluginScopedPlatformIntentResult,
  PluginScopedPlatformPlatformPort,
  PluginScopedPlatformRejectionReason,
  PluginScopedPlatformWorkspaceFileSelection,
} from "./scopedPlatformIntent.js";

export interface PluginScopedPlatformIntentRequest {
  /** 意图 ID；插件只能用目录里的 ID，伪造的值在执行前被拒绝。 */
  intent: PluginScopedPlatformIntentKind;
  /** Host 解析后的目标；插件载荷不能直接喂进这里。 */
  target: PluginHostResolvedTarget;
  /** 一次性手势接纳，由 bridge 注入；没有真实手势时必须返回 false。 */
  consumeUserGesture(): boolean | Promise<boolean>;
}

export interface PluginScopedPlatformPort {
  /** 当前客户端要发布到能力目录的可用性行，顺序与公开意图目录一致。 */
  availability(): PluginScopedPlatformIntentAvailability[];
  run(
    request: PluginScopedPlatformIntentRequest,
  ): Promise<PluginScopedPlatformIntentResult>;
}

export interface CreatePluginScopedPlatformPortOptions {
  clientKind: PluginScopedPlatformClientKind;
  platform: PluginScopedPlatformPlatformPort;
  clipboard?: PluginScopedPlatformClipboardPort | undefined;
  /** 文件选择端口；缺任一项该来源即不可用，回执也不产生引用。 */
  fileSelection?: PluginScopedPlatformFileSelectionPorts | undefined;
}

/**
 * 探测浏览器 Clipboard API。`writeText` 必须经 clipboard 接收者调用，
 * 否则部分实现会抛 Illegal invocation。
 */
export function resolveNavigatorClipboard(
  source:
    | { clipboard?: { writeText?: unknown } | undefined }
    | undefined = readNavigatorSource(),
): PluginScopedPlatformClipboardPort | undefined {
  const clipboard = source?.clipboard;
  const writeText = clipboard?.writeText;
  if (typeof writeText !== "function") return undefined;
  const bound = writeText as (text: string) => Promise<void>;
  return { writeText: (text) => bound.call(clipboard, text) };
}

/**
 * 延迟表示的剪贴板写入端口（隔离页 copy-text）。
 *
 * `write` 必须在用户激活的任务里**同步**调用；每个表示是稍后才结算的 `Promise<Blob>`，
 * 因此「开始写入」可以留在点击里，而「交什么字节」可以再等一次授权复核。
 */
export interface PluginScopedPlatformDeferredClipboardPort {
  write(representations: Record<string, Promise<Blob>>): Promise<void>;
}

/** 浏览器 `ClipboardItem` 构造器（`SecureContext`，只在安全上下文存在）。 */
type ClipboardItemConstructor = new (
  data: Record<string, Promise<Blob>>,
) => unknown;

/**
 * 探测延迟表示写入能力：`clipboard.write` 与 `ClipboardItem` 缺一不可，否则失败关闭（不注入执行器）。
 *
 * `ClipboardItem` 由本端口构造，调用方不能传入自己的构造器；`write` 保留 clipboard 接收者。
 */
export function resolveNavigatorDeferredClipboard(
  source:
    | { clipboard?: { write?: unknown; writeText?: unknown } | undefined }
    | undefined = readNavigatorSource(),
  itemSource:
    { ClipboardItem?: unknown } | undefined = readClipboardItemSource(),
): PluginScopedPlatformDeferredClipboardPort | undefined {
  const clipboard = source?.clipboard;
  const write = clipboard?.write;
  if (typeof write !== "function") return undefined;
  const ClipboardItemCtor = itemSource?.ClipboardItem;
  if (typeof ClipboardItemCtor !== "function") return undefined;
  const boundWrite = write as (items: unknown[]) => Promise<void>;
  const Item = ClipboardItemCtor as ClipboardItemConstructor;
  return {
    // 同步构造并写入：调用仍在点击任务里，字节由表示 promise 稍后提供。
    write: (representations) =>
      boundWrite.call(clipboard, [new Item(representations)]),
  };
}

function readNavigatorSource():
  { clipboard?: { write?: unknown; writeText?: unknown } } | undefined {
  if (typeof navigator === "undefined") return undefined;
  return navigator as { clipboard?: { write?: unknown; writeText?: unknown } };
}

function readClipboardItemSource(): { ClipboardItem?: unknown } | undefined {
  if (typeof globalThis === "undefined") return undefined;
  return globalThis as { ClipboardItem?: unknown };
}

function errorDetail(error: unknown): string | undefined {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return undefined;
}

/** 选择框的结果：选中、用户取消、平台失败（失败不是取消）。 */
type PickResult<T> =
  | { status: "picked"; value: T }
  | { status: "cancelled" }
  | { status: "failed"; detail?: string };

async function pick<T>(open: () => Promise<T | null>): Promise<PickResult<T>> {
  try {
    const value = await open();
    if (value === null || value === undefined) return { status: "cancelled" };
    return { status: "picked", value };
  } catch (error) {
    const detail = errorDetail(error);
    return detail === undefined
      ? { status: "failed" }
      : { status: "failed", detail };
  }
}

/** 桌面选择：路径必须仍落在附件绑定的工作区内，越界按拒绝结算而不是选中。 */
async function selectWorkspaceFileSelection(
  selectWorkspaceFile: () => Promise<string | null>,
  workspaceRoot: string,
): Promise<
  | PickResult<PluginScopedPlatformFileSelection>
  | { status: "rejected"; reason: PluginScopedPlatformRejectionReason }
> {
  const picked = await pick(selectWorkspaceFile);
  if (picked.status !== "picked") return picked;
  if (!isWorkspaceFilePathInside(workspaceRoot, picked.value)) {
    return { reason: "target-file-outside-workspace", status: "rejected" };
  }
  return {
    status: "picked",
    value: { path: picked.value, source: "workspace" },
  };
}

/** 客户端设备选择：只保留展示名与句柄，本机路径不进入交接载荷。 */
async function selectClientFileSelection(
  selectClientFile: () => Promise<PluginScopedPlatformClientFile | null>,
): Promise<PickResult<PluginScopedPlatformFileSelection>> {
  const picked = await pick(selectClientFile);
  if (picked.status !== "picked") return picked;
  return {
    status: "picked",
    value: {
      displayName: picked.value.displayName,
      handle: picked.value.handle,
      source: "client-device",
    },
  };
}

/**
 * 该客户端的选择来源：由共享设备表决定，不在适配层另立映射。
 * 目标设备是工作区宿主时来源是 `workspace`，否则是客户端设备。
 */
function selectionSourceFor(
  clientKind: PluginScopedPlatformClientKind,
): PluginScopedPlatformFileReferenceSource {
  return pluginScopedPlatformIntentDevice("select-file", clientKind) ===
    "workspace-host"
    ? "workspace"
    : "client-device";
}

export function createPluginScopedPlatformPort(
  options: CreatePluginScopedPlatformPortOptions,
): PluginScopedPlatformPort {
  const availability = resolvePluginScopedPlatformAvailability(options);

  return {
    availability: () => availability.map((row) => ({ ...row })),
    async run(request) {
      const { intent } = request;
      const row = availability.find((entry) => entry.intent === intent);
      if (!row) {
        // 目录里没有的 ID（伪造/旧客户端遗留）不进入执行。
        return { intent, reason: "intent-unsupported", status: "rejected" };
      }
      if (!row.available) {
        return { intent, reason: row.reason, status: "unavailable" };
      }
      const expectedKind = pluginScopedPlatformTargetKindForIntent(intent);
      if (expectedKind === undefined || request.target.kind !== expectedKind) {
        return { intent, reason: "target-kind-mismatch", status: "rejected" };
      }

      const reject = (reason: PluginScopedPlatformRejectionReason) =>
        ({ intent, reason, status: "rejected" }) as const;

      const admit = async (): Promise<boolean> => {
        try {
          return (await request.consumeUserGesture()) === true;
        } catch {
          return false;
        }
      };

      switch (request.target.kind) {
        case "text": {
          const { text } = request.target;
          // 文本只来自 Host 解析后的目标，长度按共享剪贴板上限复核。
          if (text.length === 0) return reject("target-empty-text");
          if (text.length > PLUGIN_SCOPED_PLATFORM_CLIPBOARD_MAX_CHARS) {
            return reject("target-text-too-large");
          }
          const { clipboard } = options;
          if (!clipboard)
            return {
              intent,
              reason: "clipboard-unavailable",
              status: "unavailable",
            };
          if (!(await admit())) return reject("gesture-missing");
          try {
            await clipboard.writeText(text);
            return { intent, status: "completed" };
          } catch (error) {
            const detail = errorDetail(error);
            return {
              intent,
              reason: "clipboard-write-failed",
              status: "failed",
              ...(detail === undefined ? {} : { detail }),
            };
          }
        }
        case "url": {
          // 外链放行规则由共享契约提供：只认 http/https，长度有上限。
          const url = resolvePluginScopedPlatformOpenUrl(request.target.url);
          if (!url) return reject("target-url-unsupported");
          if (!(await admit())) return reject("gesture-missing");
          try {
            options.platform.openExternal(url);
            // openExternal 没有完成信号：只证明已交给平台，不宣称已打开。
            return { intent, status: "dispatched" };
          } catch (error) {
            const detail = errorDetail(error);
            return {
              intent,
              reason: "open-failed",
              status: "failed",
              ...(detail === undefined ? {} : { detail }),
            };
          }
        }
        case "workspace-file": {
          const { path, workspaceRoot } = request.target;
          // 绝对路径只来自 Host 解析；交给平台前再复核一次，避免越界路径被执行。
          if (!isWorkspaceFilePathInside(workspaceRoot, path)) {
            return reject("target-file-outside-workspace");
          }
          const openExternalFile: IPlatformService["openExternalFile"] =
            options.platform.openExternalFile;
          if (typeof openExternalFile !== "function") {
            return {
              intent,
              reason: "open-workspace-file-unavailable",
              status: "unavailable",
            };
          }
          if (!(await admit())) return reject("gesture-missing");
          try {
            const opened = await openExternalFile.call(options.platform, path);
            if (!opened.success) {
              return {
                intent,
                reason: "open-failed",
                status: "failed",
                ...(opened.error === undefined ? {} : { detail: opened.error }),
              };
            }
            return { intent, status: "completed" };
          } catch (error) {
            const detail = errorDetail(error);
            return {
              intent,
              reason: "open-failed",
              status: "failed",
              ...(detail === undefined ? {} : { detail }),
            };
          }
        }
        case "selection": {
          const { source } = request.target;
          // 来源必须与设备表一致：手机不能把桌面工作区来源说成自己的本机选择，反之亦然。
          if (source !== selectionSourceFor(options.clientKind)) {
            return reject("target-selection-source-mismatch");
          }
          const fileSelection = options.fileSelection;
          if (!fileSelection) {
            return {
              intent,
              reason: "file-selection-unavailable",
              status: "unavailable",
            };
          }
          const handover = fileSelection.handover;
          const { selectClientFile, selectWorkspaceFile } = fileSelection;
          const boundRoot = fileSelection.workspaceRoot;
          // 端口齐备才开选择框：缺任一项在消耗手势之前就按共享原因返回不可用。
          const workspacePicker =
            source === "workspace" &&
            typeof selectWorkspaceFile === "function" &&
            boundRoot
              ? () =>
                  selectWorkspaceFileSelection(selectWorkspaceFile, boundRoot)
              : undefined;
          const clientPicker =
            source === "client-device" && typeof selectClientFile === "function"
              ? () => selectClientFileSelection(selectClientFile)
              : undefined;
          const picker = workspacePicker ?? clientPicker;
          if (typeof handover !== "function" || picker === undefined) {
            return {
              intent,
              reason: "file-selection-unavailable",
              status: "unavailable",
            };
          }
          if (!(await admit())) return reject("gesture-missing");

          const picked = await picker();
          if (picked.status === "rejected") return reject(picked.reason);
          if (picked.status === "cancelled") {
            return {
              intent: "select-file",
              stage: "selection",
              status: "cancelled",
            };
          }
          if (picked.status === "failed") {
            return {
              intent,
              reason: "file-selection-failed",
              status: "failed",
              ...(picked.detail === undefined ? {} : { detail: picked.detail }),
            };
          }

          // 引用只由 Host 交接端口产生；适配层复核形状与来源后原样投影，不自己编 id 或路径。
          try {
            const handed = await handover(picked.value);
            if (handed.status === "cancelled") {
              return {
                intent: "select-file",
                stage: "handover",
                status: "cancelled",
              };
            }
            const reference = pluginScopedPlatformFileReferenceSchema.safeParse(
              handed.reference,
            );
            if (!reference.success) {
              return {
                intent,
                reason: "file-handover-failed",
                status: "failed",
                detail: "reference-invalid",
              };
            }
            if (reference.data.source !== source) {
              return {
                intent,
                reason: "file-handover-failed",
                status: "failed",
                detail: "reference-source-mismatch",
              };
            }
            return {
              intent: "select-file",
              reference: reference.data,
              status: "selected",
            };
          } catch (error) {
            const detail = errorDetail(error);
            return {
              intent,
              reason: "file-handover-failed",
              status: "failed",
              ...(detail === undefined ? {} : { detail }),
            };
          }
        }
      }
    },
  };
}
