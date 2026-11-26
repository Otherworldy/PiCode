import type { PluginUiNode, PluginUiScalar } from "@picode/plugin-sdk";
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
import type { PluginGuiContribution, PluginGuiFrozenContext } from "../contract.js";
import { PLUGIN_GUI_MAX_ACTIVE_PAGES } from "../domain/filterContributions.js";
import { resolvePluginContributionTitle } from "../domain/localizeContribution.js";
import {
  useOptionalPluginGuiDirectory,
  usePluginGuiPageBudget,
  usePluginGuiSurface,
} from "../store/PluginGuiDirectoryStore.js";

export interface PluginSurfaceBodyProps {
  contribution: PluginGuiContribution;
  sessionId?: string;
  frozenContext?: PluginGuiFrozenContext;
  /** section 容器启用离屏挂起以遵守每窗口 iframe 预算；panel 由显式打开/切换控制。 */
  suspendWhenOffscreen?: boolean;
  pageClassName?: string;
  onClose?: () => void;
}

/**
 * 通用表面正文承载：同一组件内统一承接 `native` 动态树与隔离 `page` `iframe`（含 MessagePort GUI Bridge）。
 */
export function PluginSurfaceBody({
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

  const guiBridge = useMemo(() => {
    if (!isPage || !workspace || !services.nativePluginGuiService) return null;
    return {
      service: services.nativePluginGuiService,
      workspace,
      surfaceId: contribution.surfaceId,
      ...(sessionId ? { sessionId } : {}),
      ...(stableFrozenContext ? { frozenContext: stableFrozenContext } : {}),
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
    contribution.pluginId,
    contribution.surfaceId,
    contribution.title,
    contribution.titleI18n,
    isPage,
    openSurface,
    services.nativePluginGuiService,
    sessionId,
    stableFrozenContext,
    workspace,
  ]);

  if (!dir || !workspace) return null;

  if (isPage) {
    const withinBudget =
      activePageBudget.length === 0 ||
      activePageBudget.slice(-PLUGIN_GUI_MAX_ACTIVE_PAGES).includes(pageKey);
    const shouldMountFrame = (!suspendWhenOffscreen || isInViewport) && withinBudget;

    return (
      <div
        className={cn("flex min-h-0 w-full flex-col", pageClassName)}
        data-plugin-id={contribution.pluginId}
        data-slot={contribution.slot}
        ref={containerRef}
      >
        {shouldMountFrame ? (
          <NativePluginEmbeddedPage
            className="min-h-36 flex-1 w-full"
            contributionId={contribution.contributionId}
            guiBridge={guiBridge}
            onClose={onClose}
            pluginId={contribution.pluginId}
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

  const viewNode = (contribution.view ?? { type: "text", text: "" }) as unknown as PluginUiNode;
  const invoke = async (invocation: NativePluginUiInvocation) => {
    const res = await dir.call({
      pluginId: contribution.pluginId,
      method: invocation.actionId,
      sessionId,
      params: invocation.input as Record<string, unknown> | undefined,
      frozenContext: {
        ...frozenContext,
        surfaceId: contribution.surfaceId,
        slot: contribution.slot,
      },
    });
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

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <NativePluginUiView
        allowedActions={contribution.actionIds}
        onInvoke={invoke}
        onOpenSurface={handleOpenSurface}
        pluginLabel={contribution.pluginId}
        state={snapshot.state}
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
