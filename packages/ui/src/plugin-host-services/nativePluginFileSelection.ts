import type { IServiceAccessor } from "@picode/services";
import {
  encodePluginPlatformHandoverBytes,
  parsePluginPlatformSelectionTicket,
  parsePluginScopedPlatformIntentResult,
  PLUGIN_PLATFORM_SELECTION_DISPLAY_NAME_MAX_CHARS,
  PLUGIN_PLATFORM_SELECTION_MAX_BYTES,
  pluginPlatformHandoverSelectionSchema,
  pluginScopedPlatformIntentDevice,
  type PluginPlatformHandoverSelection,
  type PluginPlatformSelectionTicketRequest,
  type PluginScopedPlatformIntentResult,
} from "@picode/shared";

type ClientFile = Pick<File, "name" | "size" | "arrayBuffer">;

interface NativePluginFileSelectionRequest extends PluginPlatformSelectionTicketRequest {
  service: IServiceAccessor["nativePluginPlatformSelectionService"];
  clientKind: "desktop" | "mobile";
  trusted: boolean;
  isCurrent: () => boolean;
  selectWorkspaceFile?: (() => Promise<string | null>) | undefined;
  selectClientFile?: (() => Promise<ClientFile | null>) | undefined;
}

const inactive = {
  intent: "select-file",
  status: "rejected",
  reason: "client-not-paired",
} as const;
const failed = { intent: "select-file", status: "failed", reason: "file-handover-failed" } as const;

export async function executeNativePluginFileSelection({
  clientKind,
  instance,
  isCurrent,
  selectClientFile,
  selectWorkspaceFile,
  service,
  trusted,
  workspace,
}: NativePluginFileSelectionRequest): Promise<PluginScopedPlatformIntentResult> {
  if (!trusted) return { intent: "select-file", status: "rejected", reason: "gesture-missing" };
  if (!service || !isCurrent()) return inactive;

  const source =
    pluginScopedPlatformIntentDevice("select-file", clientKind) === "workspace-host"
      ? "workspace"
      : "client-device";
  const openPicker = source === "workspace" ? selectWorkspaceFile : selectClientFile;
  if (!openPicker) {
    return { intent: "select-file", status: "unavailable", reason: "file-selection-unavailable" };
  }

  let selected: string | ClientFile | null;
  try {
    // 浏览器只允许在可信点击栈里打开文件选择框，先调用选择器再等 Host 往返。
    selected = await openPicker();
  } catch {
    return { intent: "select-file", status: "failed", reason: "file-selection-failed" };
  }

  if (!isCurrent()) return inactive;
  if (selected === null) return { intent: "select-file", status: "cancelled", stage: "selection" };
  if (
    typeof selected !== "string" &&
    (!Number.isSafeInteger(selected.size) ||
      selected.size < 0 ||
      selected.size > PLUGIN_PLATFORM_SELECTION_MAX_BYTES ||
      selected.name.length === 0 ||
      selected.name.length > PLUGIN_PLATFORM_SELECTION_DISPLAY_NAME_MAX_CHARS)
  )
    return failed;

  try {
    const issued = await service.ticket({ workspace, instance });
    if (!isCurrent()) return inactive;
    if (issued.status !== "issued") return inactive;
    const ticket = parsePluginPlatformSelectionTicket(issued.ticket);
    if (!ticket || ticket.source !== source) return failed;

    let selection: PluginPlatformHandoverSelection;
    if (typeof selected === "string") {
      selection = { source: "workspace", path: selected };
    } else {
      const bytes = new Uint8Array(await selected.arrayBuffer());
      if (!isCurrent()) return inactive;
      if (bytes.byteLength !== selected.size) return failed;
      selection = {
        source: "client-device",
        displayName: selected.name,
        contentLength: bytes.byteLength,
        base64: encodePluginPlatformHandoverBytes(bytes),
      };
    }
    if (
      source !== selection.source ||
      !pluginPlatformHandoverSelectionSchema.safeParse(selection).success
    ) {
      return failed;
    }
    const receipt = parsePluginScopedPlatformIntentResult(
      await service.handover({
        workspace,
        request: { ticketId: ticket.ticketId, selection },
      }),
    );
    if (!isCurrent()) return inactive;
    if (
      receipt?.intent !== "select-file" ||
      (receipt.status === "selected" && receipt.reference.source !== source)
    ) {
      return failed;
    }
    return receipt;
  } catch {
    return failed;
  }
}
