import type { Event } from "@picode/rpc";
import {
  isRemoteWorkspaceIdentity,
  zcodeNativePluginGuiEventSchema,
  type ZCodeNativePluginAttachmentResult,
  type ZCodeNativePluginPageResult,
  type ZCodeWorkspaceRef,
} from "@picode/shared";
import { z } from "zod";
import type { NativePluginGuiEventPacket } from "../native-plugin-gui.js";
import type { IZCodeAgentService } from "./picodeAgent.js";

export type NativePluginAttachmentRuntimePolicy = "start-if-needed" | "existing-only";

export type NativePluginAttachmentClientKind = "desktop" | "mobile" | "web";

type NativePluginAttachmentErrorCode = Extract<
  ZCodeNativePluginAttachmentResult,
  { status: "error" }
>["code"];

export type NativePluginAttachmentOutcome =
  | { status: "attached"; hostId?: string }
  | { status: "error"; code: NativePluginAttachmentErrorCode };

export type NativePluginPageControlResult = Exclude<
  ZCodeNativePluginPageResult,
  { status: "resource" | "previewGone" }
>;
export type NativePluginPageDeliveryResult = Extract<
  ZCodeNativePluginPageResult,
  { status: "resource" | "previewGone" }
>;

export const guiNotificationParamsSchema = z.strictObject({
  sequence: z.number().int().nonnegative(),
  workspaceKey: z.string().min(1).max(4096),
  event: zcodeNativePluginGuiEventSchema,
});

export interface NativePluginCatalogChangeEvent {
  /** 缺省表示用户/全局级插件变更，影响全部本地工作区；传值则仅影响该工作区。 */
  workspaceKey?: string;
}

/** 由 `createZCodeAgentService` 注册：插件管理进程写盘后跨进程广播给各工作区 GUI 目录。 */
export const nativePluginCatalogChangeEvents = new WeakMap<
  IZCodeAgentService,
  Event<NativePluginCatalogChangeEvent>
>();

export interface NativePluginAttachmentOutcomeLike {
  status: "attached" | "error";
  hostId?: string;
  code?: string;
}

export function withNativePluginAttachment<
  T extends object,
  Outcome extends NativePluginAttachmentOutcomeLike = NativePluginAttachmentOutcomeLike,
>(
  service: T,
  facade: { attachWorkspace(workspace: ZCodeWorkspaceRef): Promise<Outcome> },
  onOutcome?: (workspace: ZCodeWorkspaceRef, outcome: Outcome) => void,
): T {
  return new Proxy(service, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        const shouldAttach =
          property === "listPlugins" ||
          property === "getPluginsOverview" ||
          property === "getPluginsOverviewWithSources" ||
          property === "getPluginCapabilities";
        const workspace = shouldAttach ? readWorkspaceRef(args[0]) : undefined;
        if (workspace) {
          void facade
            .attachWorkspace(workspace)
            .then((outcome) => onOutcome?.(workspace, outcome))
            .catch(() => undefined);
        }
        return (value as (...callArgs: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

export function workspaceKeyOf(
  workspace: Pick<ZCodeWorkspaceRef, "workspacePath" | "workspaceIdentity">,
): string {
  return workspace.workspaceIdentity?.trim() || workspace.workspacePath;
}

export function readWorkspaceRef(value: unknown): ZCodeWorkspaceRef | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { workspacePath, workspaceIdentity, remoteSessionId } = value as Record<string, unknown>;
  if (typeof workspacePath !== "string" || workspacePath.length === 0) return undefined;
  const ref: ZCodeWorkspaceRef = {
    workspacePath,
    workspaceKey: workspacePath,
    ...(typeof workspaceIdentity === "string" && workspaceIdentity.trim().length > 0
      ? { workspaceIdentity }
      : {}),
    ...(typeof remoteSessionId === "string" && remoteSessionId.length > 0
      ? { remoteSessionId }
      : {}),
  };
  return { ...ref, workspaceKey: workspaceKeyOf(ref) };
}

/**
 * 桥接跨进程插件目录变更与工作区运行时上线信号：
 * - 插件安装/卸载/启停/授权跑在独立 `pluginProcessManager` 进程，与工作区进程隔离；
 * - 新建会话页首次订阅时工作区进程可能尚未就绪或刚重启完成；
 * 统一向订阅方发出 `sequence: 0` 的合成 `contributionsChanged`（不污染 CLI 真实事件水位）。
 */
export function subscribeNativePluginGuiRefreshSignals(input: {
  base: IZCodeAgentService;
  isDisposed: () => boolean;
  listTargetWorkspaceKeys: () => Iterable<string>;
  hasSubscribedWorkspace: (workspaceKey: string) => boolean;
  emit: (packet: NativePluginGuiEventPacket) => void;
}): () => void {
  const disposables: Array<{ dispose(): void }> = [];
  const fire = (workspaceKey: string) => {
    if (input.isDisposed() || !workspaceKey || isRemoteWorkspaceIdentity(workspaceKey)) return;
    input.emit({
      sequence: 0,
      workspaceKey,
      event: { type: "contributionsChanged", workspaceKey },
    });
  };
  const onCatalogChanged = nativePluginCatalogChangeEvents.get(input.base);
  if (onCatalogChanged) {
    disposables.push(
      onCatalogChanged((event) => {
        if (input.isDisposed()) return;
        if (event.workspaceKey) {
          if (input.hasSubscribedWorkspace(event.workspaceKey)) fire(event.workspaceKey);
          return;
        }
        for (const wKey of input.listTargetWorkspaceKeys()) fire(wKey);
      }),
    );
  }
  if (typeof input.base.onAgentRuntimeLifecycle === "function") {
    disposables.push(
      input.base.onAgentRuntimeLifecycle((event) => {
        if (input.isDisposed() || event.state !== "available") return;
        if (input.hasSubscribedWorkspace(event.workspaceKey)) fire(event.workspaceKey);
      }),
    );
  }
  return () => {
    for (const d of disposables) d.dispose();
  };
}
