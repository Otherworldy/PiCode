import {
  getPluginUiCapability,
  getPluginUiSlot,
  PLUGIN_UI_SESSION_MENU_OPEN_DETAILS,
} from "@picode/plugin-sdk";
import type { IServiceAccessor } from "@picode/services";
import { useEffect, useRef, useState } from "react";
import { ContextMenuItem } from "@/components/ui/context-menu.js";
import { toast } from "@/components/ui/toast.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { requestPluginStoreOpen } from "@/lib/pluginStoreNavigation.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

type Service = NonNullable<IServiceAccessor["nativePluginSessionMenuService"]>;
type Target = Parameters<Service["list"]>[0];
type Actions = Awaited<ReturnType<Service["list"]>>;

export function NativePluginSessionMenuItems({ target }: { target: Target }) {
  const service = useOptionalServices()?.nativePluginSessionMenuService;
  // 未发布的会话菜单不挂载列表子组件，避免打开基础菜单时发出请求。
  if (
    getPluginUiSlot("session.menu")?.supported !== true ||
    getPluginUiCapability(PLUGIN_UI_SESSION_MENU_OPEN_DETAILS)?.supported !== true
  ) {
    return null;
  }

  const { sessionId, workspacePath, remoteSessionId } = target;
  const workspaceIdentity = target.workspaceIdentity?.trim();
  if (!service || !sessionId.trim() || !workspacePath.trim()) return null;

  const rowTarget = {
    sessionId,
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(remoteSessionId ? { remoteSessionId } : {}),
  };
  return <SessionMenuItems key={JSON.stringify(rowTarget)} service={service} target={rowTarget} />;
}

function SessionMenuItems({ service, target }: { service: Service; target: Target }) {
  const { intl } = useZCodeIntl();
  const [frozenTarget] = useState(() => target);
  const [projection, setProjection] = useState<{ service: Service; actions: Actions }>({
    service,
    actions: [],
  });
  const submitted = useRef(false);
  if (projection.service !== service) setProjection({ service, actions: [] });

  useEffect(() => {
    let current = true;
    void service.list(frozenTarget).then(
      (actions) => {
        if (current) setProjection({ service, actions });
      },
      () => {
        if (current) setProjection({ service, actions: [] });
      },
    );
    return () => {
      current = false;
    };
  }, [frozenTarget, service]);

  if (projection.service !== service) return null;
  return projection.actions.map(({ actionHandle, pluginId, title }) => {
    const invoke = (event: Event) => {
      if (!event.isTrusted || submitted.current) return;
      submitted.current = true;
      void service
        .openDetails({ target: frozenTarget, actionHandle })
        .then((result) => {
          if (result.pluginId !== pluginId) throw new Error("Unexpected plugin details receipt");
          requestPluginStoreOpen({
            ...result,
            workspacePath: frozenTarget.workspacePath,
            ...(frozenTarget.workspaceIdentity
              ? { workspaceIdentity: frozenTarget.workspaceIdentity }
              : {}),
          });
        })
        .catch(() => {
          toast(intl.formatMessage({ id: "pluginUi.native.failed" }));
        });
    };
    return (
      <ContextMenuItem
        key={actionHandle}
        onClick={(event) => invoke(event.nativeEvent)}
        onKeyDown={(event) => {
          // Radix 用合成 click 关闭键盘选择后的菜单，授权使用原始键盘事件。
          if (!event.repeat && (event.key === "Enter" || event.key === " ")) {
            invoke(event.nativeEvent);
          }
        }}
        title={`${title} — ${pluginId}`}
      >
        <span className="min-w-0 truncate">{title}</span>
        <span className="min-w-0 max-w-1/2 shrink-0 truncate text-ui-sm text-foreground-subtle">
          {pluginId}
        </span>
      </ContextMenuItem>
    );
  });
}
