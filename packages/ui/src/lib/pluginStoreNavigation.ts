import { isRemoteWorkspaceIdentity } from "@picode/shared";

const OPEN_PLUGIN_STORE_EVENT = "zcode:open-plugin-store";

export interface PluginStoreOpenTarget {
  pluginId?: string;
  intent?: "add-marketplace" | "installed";
  returnScopeKey?: string;
  /** One-shot details for an attested installed generation. */
  installIdentity?: string;
  /** 入口所属工作区路径；设置页据此定位要查询的 Host。 */
  workspacePath?: string;
  /** 入口所属工作区身份键；与 workspacePath 一起标识唯一 Host，不能只按路径匹配。 */
  workspaceIdentity?: string;
}

/**
 * 去掉空字符串字段，保留对象本身（`{}` 表示“浏览可安装”，与 undefined 的默认已安装区分）。
 * 设置导航意图和事件详情共用这一套归一化，避免两条链路语义漂移。
 */
export function normalizePluginStoreTarget(
  value: PluginStoreOpenTarget | undefined,
): PluginStoreOpenTarget | undefined {
  if (!value) {
    return undefined;
  }
  const pluginId = value.pluginId?.trim();
  const workspacePath = value.workspacePath?.trim();
  const workspaceIdentity = value.workspaceIdentity?.trim();
  return {
    ...(pluginId ? { pluginId } : {}),
    ...(pluginId && workspacePath && value.installIdentity
      ? { installIdentity: value.installIdentity }
      : {}),
    ...(value.intent === "add-marketplace" || value.intent === "installed"
      ? { intent: value.intent }
      : {}),
    ...(value.returnScopeKey ? { returnScopeKey: value.returnScopeKey } : {}),
    ...(workspacePath ? { workspacePath } : {}),
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  };
}

let pendingTarget: PluginStoreOpenTarget | null = null;

/** 统一承载 Store 入口的目标插件与 Settings 返回位置。Marketplace 只允许返回 User 视图。 */
export function requestPluginStoreOpen(value?: string | PluginStoreOpenTarget): void {
  const normalized = typeof value === "string" ? value.trim() : undefined;
  pendingTarget =
    typeof value === "object"
      ? (normalizePluginStoreTarget({
          ...value,
          ...(value.returnScopeKey ? { returnScopeKey: "user" } : {}),
        }) ?? {})
      : normalized
        ? normalized.includes("@")
          ? { pluginId: normalized }
          : { returnScopeKey: "user" }
        : {};
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<PluginStoreOpenTarget>(OPEN_PLUGIN_STORE_EVENT, {
      detail: pendingTarget,
    }),
  );
}

export function consumePluginStoreOpenTarget(): PluginStoreOpenTarget | null {
  const target = pendingTarget;
  pendingTarget = null;
  return target;
}

export function addPluginStoreOpenListener(
  listener: (target: PluginStoreOpenTarget) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handleOpen = (event: Event) => {
    listener((event as CustomEvent<PluginStoreOpenTarget>).detail ?? {});
  };
  window.addEventListener(OPEN_PLUGIN_STORE_EVENT, handleOpen);
  return () => window.removeEventListener(OPEN_PLUGIN_STORE_EVENT, handleOpen);
}

export function resolveInstalledPluginStoreTarget(
  target: PluginStoreOpenTarget,
  workspace: {
    workspacePath: string;
    workspaceIdentity?: string | undefined;
    remoteSessionId?: string | null | undefined;
  },
  installed: readonly { id: string; installIdentity?: string | undefined }[],
): string | undefined {
  if (
    !target.installIdentity ||
    !target.workspacePath ||
    !target.pluginId ||
    workspace.remoteSessionId ||
    isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "") ||
    target.workspacePath !== workspace.workspacePath ||
    (target.workspaceIdentity?.trim() || target.workspacePath) !==
      (workspace.workspaceIdentity?.trim() || workspace.workspacePath)
  )
    return undefined;
  return installed.find(
    (item) => item.id === target.pluginId && item.installIdentity === target.installIdentity,
  )?.id;
}
