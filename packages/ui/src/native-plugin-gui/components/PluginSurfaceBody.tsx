import { isPluginUiModelMenuSelection, type PluginUiNode, type PluginUiScalar } from "@picode/plugin-sdk";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/components/lib/utils.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { NativePluginEmbeddedPage } from "@/native-plugin-page/index.js";
import {
  NativePluginUiView,
  type NativePluginUiInvocation,
  type NativePluginUiNode,
} from "@/native-plugin-ui/index.js";
import type { PluginGuiContribution, PluginGuiFrozenContext, PluginGuiOpenSurfaceRequest } from "../contract.js";
import { PLUGIN_GUI_MAX_ACTIVE_PAGES } from "../domain/filterContributions.js";
import { resolvePluginContributionTitle } from "../domain/localizeContribution.js";
import {
  useOptionalPluginGuiDirectory,
  usePluginGuiPageBudget,
  usePluginGuiSurface,
} from "../store/PluginGuiDirectoryStore.js";

import { useFrameMountObservation, useSessionSurfaceObservations } from "./useSessionSurfaceObservations.js";

const dialogActionContext = (
  contribution: PluginGuiContribution,
  frozenContext?: PluginGuiFrozenContext,
): PluginGuiFrozenContext => ({
  ...frozenContext,
  surfaceId: contribution.surfaceId,
  slot: contribution.slot,
});

export interface PluginSurfaceBodyProps {
  contribution: PluginGuiContribution;
  sessionId?: string;
  frozenContext?: PluginGuiFrozenContext;
  confirmation?: PluginGuiOpenSurfaceRequest["confirmation"];
  /** section 容器启用离屏挂起以遵守每窗口 iframe 预算；panel 由显式打开/切换控制。 */
  suspendWhenOffscreen?: boolean;
  pageClassName?: string;
  onClose?: () => void;
}

/**
 * 通用表面正文承载：同一组件内统一承接 `native` 动态树与隔离 `page` `iframe`（含 MessagePort GUI Bridge）。
 */
export function PluginSurfaceBody({
  confirmation,
  contribution,
  frozenContext,
  onClose,
  pageClassName,
  sessionId,
  suspendWhenOffscreen = false,
}: PluginSurfaceBodyProps) {
  const { intl, locale } = useZCodeIntl();
  const dir = useOptionalPluginGuiDirectory();
  const activePageBudget = usePluginGuiPageBudget();
  const services = useServices();
  const isPage = contribution.renderer === "page";
  const localizedTitle = resolvePluginContributionTitle(contribution, locale);
  const pageKey = `${contribution.pluginId}\u0000${contribution.contributionId}\u0000${sessionId ?? ""}`;
  const containerRef = useRef<HTMLDivElement>(null);
  const [isInViewport, setIsInViewport] = useState(true);
  const workspace = dir?.workspace ?? null;
  const touchPageBudget = dir?.touchPageBudget;
  const openSurface = dir?.openSurface;
  const frozenContextKey = frozenContext ? JSON.stringify(frozenContext) : "";
  const stableFrozenContext = useMemo(
    () => (frozenContextKey ? (JSON.parse(frozenContextKey) as PluginGuiFrozenContext) : undefined),
    [frozenContextKey],
  );

  const call = dir?.call;
  const { contributionId, initialStateActionId, pluginId, slot, surfaceId, viewId } = contribution;
  const [initialState, setInitialState] = useState<{ state?: Record<string, unknown>; error?: string }>();
  const loadKey = useMemo(() => ({}), [call, contributionId, initialStateActionId, isPage, pluginId, sessionId, slot, stableFrozenContext, surfaceId, viewId]);
  const [loadedKey, setLoadedKey] = useState<object>();
  useEffect(() => {
    if (isPage || !call || !initialStateActionId) return;
    let current = true;
    const finish = (result: NonNullable<typeof initialState>) => {
      if (!current) return;
      setInitialState(result);
      setLoadedKey(loadKey);
    };
    void call({
      pluginId,
      method: initialStateActionId,
      sessionId,
      frozenContext: { ...stableFrozenContext, surfaceId, slot },
    }).then((result) => {
      const data = result.data;
      if (result.outcome === "ok" && data && typeof data === "object" && !Array.isArray(data)) {
        finish({ state: data });
      } else {
        finish({ error: result.message || intl.formatMessage({ id: "pluginUi.native.failed" }) });
      }
    }).catch(() => finish({ error: intl.formatMessage({ id: "pluginUi.native.failed" }) }));
    return () => { current = false; };
  }, [call, initialStateActionId, intl, isPage, loadKey, pluginId, sessionId, slot, stableFrozenContext, surfaceId]);

  const { snapshot } = usePluginGuiSurface({
    pluginId: contribution.pluginId,
    surfaceId: contribution.surfaceId,
    sessionId,
    enabled: !isPage,
  });

  useEffect(() => {
    if (!isPage || !touchPageBudget) return;
    touchPageBudget(pageKey);
  }, [isPage, pageKey, touchPageBudget]);

  useEffect(() => {
    if (!isPage || !suspendWhenOffscreen || typeof IntersectionObserver === "undefined") return;
    const node = containerRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((entry) => entry.isIntersecting);
        setIsInViewport(visible);
        if (visible && touchPageBudget) touchPageBudget(pageKey);
      },
      { rootMargin: "120px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isPage, pageKey, suspendWhenOffscreen, touchPageBudget]);

  const onFrameMounted = useFrameMountObservation(workspace, sessionId, contribution);
  const guiBridge = useMemo(() => {
    if (!isPage || !workspace || !services.nativePluginGuiService) return null;
    return {
      service: services.nativePluginGuiService,
      onFrameMounted,
      workspace,
      surfaceId: contribution.surfaceId,
      ...(sessionId ? { sessionId } : {}),
      frozenContext: { ...stableFrozenContext, surfaceId: contribution.contributionId },
      onOpenSurface: (targetSurfaceId: string, params?: Record<string, unknown>) => {
        openSurface?.({
          pluginId: contribution.pluginId,
          surfaceId: targetSurfaceId,
          title: contribution.title,
          ...(contribution.titleI18n ? { titleI18n: contribution.titleI18n } : {}),
          sessionId,
          params,
          frozenContext: stableFrozenContext,
        });
      },
    };
  }, [
    contribution.contributionId,
    contribution.pluginId,
    contribution.surfaceId,
    contribution.title,
    contribution.titleI18n,
    isPage,
    onFrameMounted,
    openSurface,
    services.nativePluginGuiService,
    sessionId,
    stableFrozenContext,
    workspace,
  ]);

  const withinBudget = activePageBudget.length === 0 ||
    activePageBudget.slice(-PLUGIN_GUI_MAX_ACTIVE_PAGES).includes(pageKey);
  const shouldMountFrame = (!suspendWhenOffscreen || isInViewport) && withinBudget;
  useSessionSurfaceObservations(workspace, sessionId, isPage ? [] : [contribution]);

  if (!dir || !workspace) return null;

  if (isPage) {
    return (
      <div
        className={cn("flex min-h-0 w-full flex-col", pageClassName)}
        data-plugin-id={contribution.pluginId}
        data-slot={contribution.slot}
        ref={containerRef}
      >
        {shouldMountFrame ? (
          <NativePluginEmbeddedPage
            key={`${pageKey}\u0000${viewId ?? ""}`}
            className="min-h-36 flex-1 w-full"
            contributionId={contribution.contributionId}
            decisionReview={contribution.decisionReview}
            guiBridge={guiBridge}
            onClose={onClose}
            pluginId={contribution.pluginId}
            sessionId={sessionId}
            remoteSessionId={workspace.remoteSessionId}
            title={localizedTitle}
            workspaceIdentity={workspace.workspaceIdentity}
            workspacePath={workspace.workspacePath}
          />
        ) : (
          <div className="flex min-h-24 items-center justify-center rounded-lg border border-border bg-surface text-ui-xs text-foreground-subtlest">
            {localizedTitle}
          </div>
        )}
      </div>
    );
  }

  if (initialStateActionId && loadedKey !== loadKey) {
    return <p role="status" className="text-ui-base text-foreground-subtler">{intl.formatMessage({ id: "common.loading" })}</p>;
  }
  if (initialStateActionId && initialState?.error) {
    return <p role="alert" className="text-ui-base text-destructive">{initialState.error}</p>;
  }

  const viewNode = (contribution.view ?? { type: "text", text: "" }) as unknown as PluginUiNode;
  const invoke = async (invocation: NativePluginUiInvocation) => {
    const res = await dir.call({
      pluginId: contribution.pluginId,
      method: invocation.actionId,
      sessionId,
      params: invocation.input as Record<string, unknown> | undefined,
      frozenContext: dialogActionContext(contribution, stableFrozenContext),
    });
    if (confirmation?.actionId === invocation.actionId && res.outcome === "ok") {
      if (!isPluginUiModelMenuSelection(res.data) || !confirmation.onResult(res)) {
        return { status: "rejected" as const, code: "model_selection_expired" };
      }
      onClose?.();
    }
    return {
      status: res.outcome,
      ...(res.code ? { code: res.code } : {}),
    };
  };

  const handleOpenSurface = (targetSurfaceId: string, params?: Record<string, PluginUiScalar>) => {
    dir.openSurface({
      pluginId: contribution.pluginId,
      surfaceId: targetSurfaceId,
      title: contribution.title,
      ...(contribution.titleI18n ? { titleI18n: contribution.titleI18n } : {}),
      slot: contribution.slot,
      sessionId,
      params,
      frozenContext,
    });
  };

  const pendingInteractions = snapshot.pendingInteractions;
  // 胶囊收起会卸载列表；只为显式声明的会话折叠区保存开合偏好。
  const collapsibleStorageKey =
    slot === "session.capsule.section" && contribution.scope === "session" && sessionId &&
    viewNode.type === "collapsible" && viewNode.persistKey
      ? `picode:plugin-collapsible:v1:${JSON.stringify([dir.workspaceKey, sessionId, pluginId, contributionId, viewNode.persistKey])}`
      : undefined;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <NativePluginUiView
        allowedActions={contribution.actionIds}
        collapsibleStorageKey={collapsibleStorageKey}
        onCancel={onClose}
        onInvoke={invoke}
        onOpenSurface={handleOpenSurface}
        pluginLabel={contribution.pluginId}
        state={initialStateActionId ? { ...snapshot.state, ...initialState?.state } : snapshot.state}
        streams={snapshot.streams}
        view={viewNode as NativePluginUiNode}
      />
      {pendingInteractions.map((pending) => {
        const promptView: NativePluginUiNode = {
          type: "column",
          gap: "xs",
          children: [
            ...(pending.description ? [{ type: "text" as const, text: pending.description }] : []),
            {
              type: "row",
              gap: "sm",
              children: [
                {
                  type: "button",
                  title: pending.submitTitle ?? pending.title,
                  action: "__confirm__",
                  tone: "primary",
                },
                {
                  type: "button",
                  title: pending.cancelTitle ?? intl.formatMessage({ id: "common.cancel" }),
                  action: "__cancel__",
                  tone: "ghost",
                },
              ],
            },
          ],
        };
        return (
          <div
            className="rounded-lg border border-border bg-surface p-2.5"
            data-testid={`plugin-pending-interaction:${pending.interactionId}`}
            key={pending.interactionId}
          >
            <NativePluginUiView
              allowedActions={["__confirm__", "__cancel__"]}
              onInvoke={async (inv) => {
                const ok = await dir.resolveInteraction({
                  pluginId: contribution.pluginId,
                  interactionId: pending.interactionId,
                  sessionId,
                  outcome: inv.actionId === "__confirm__" ? "submitted" : "cancelled",
                });
                return { status: ok ? "ok" : "error" };
              }}
              view={promptView}
            />
          </div>
        );
      })}
    </div>
  );
}
