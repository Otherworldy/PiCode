import { useEffect, useMemo, useRef, useState } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";
import type { NativePluginPageGuiBridgeConfig } from "../contract.js";
import { NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES } from "../domain/pageUrl.js";
import { NativePluginPageFrame } from "./NativePluginPageFrame.js";
import {
  openNativePluginPageInstance,
  type OpenedEmbeddedPluginPage,
} from "./openNativePluginPageInstance.js";

export interface NativePluginEmbeddedPageProps {
  pluginId: string;
  contributionId: string;
  title: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  guiBridge?: NativePluginPageGuiBridgeConfig | null;
  className?: string;
  onClose?: () => void;
}

/**
 * 嵌入式隔离页面载体：在 `PluginPaneHost` / `PluginSectionHost` 内按需打开并释放受管 iframe 实例。
 * 不降级同源、`srcdoc` 或内联脚本。
 */
export function NativePluginEmbeddedPage({
  className,
  contributionId,
  guiBridge,
  onClose,
  pluginId,
  remoteSessionId,
  title,
  workspaceIdentity,
  workspacePath,
}: NativePluginEmbeddedPageProps) {
  const services = useServices();
  const platform = useOptionalPlatform() ?? undefined;
  const { intl } = useZCodeIntl();
  const [opened, setOpened] = useState<OpenedEmbeddedPluginPage | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "unavailable" | "failed">("loading");
  const openedRef = useRef<OpenedEmbeddedPluginPage | null>(null);

  useEffect(() => {
    let active = true;
    setStatus("loading");
    void openNativePluginPageInstance({
      services,
      platform,
      pluginId,
      contributionId,
      title,
      workspacePath,
      workspaceIdentity,
      remoteSessionId,
      isCurrent: () => active,
    }).then(
      (res) => {
        if (!active) {
          if (res.status === "opened") res.page.release();
          return;
        }
        if (res.status === "opened") {
          openedRef.current = res.page;
          setOpened(res.page);
          setStatus("ready");
        } else if (res.status === "unavailable") {
          setStatus("unavailable");
        } else {
          setStatus("failed");
        }
      },
      () => {
        if (active) setStatus("failed");
      },
    );
    return () => {
      active = false;
      const cur = openedRef.current;
      openedRef.current = null;
      setOpened(null);
      cur?.release();
    };
  }, [contributionId, platform, pluginId, remoteSessionId, services, title, workspaceIdentity, workspacePath]);

  const createFrameSource = useMemo(() => {
    if (!opened) return null;
    const src = opened.source;
    return () => src;
  }, [opened]);

  const effectiveGuiBridge = useMemo(() => {
    if (!guiBridge) return null;
    if (!opened?.untrustedHtmlPreview) return guiBridge;
    return { ...guiBridge, untrustedHtmlPreview: opened.untrustedHtmlPreview };
  }, [guiBridge, opened]);

  if (status === "loading") {
    return (
      <div
        className={cn(
          "flex min-h-24 items-center justify-center rounded-lg border border-border bg-surface p-3 text-ui-sm text-foreground-subtle",
          className,
        )}
      >
        {intl.formatMessage({ id: "pluginUi.loading" })}
      </div>
    );
  }
  if (!opened || !createFrameSource) {
    return (
      <div
        className={cn(
          "flex min-h-20 items-center justify-center rounded-lg border border-border bg-surface p-3 text-ui-sm text-foreground-subtlest",
          className,
        )}
      >
        {intl.formatMessage({
          id: status === "unavailable" ? "pluginUi.page.unavailable" : "nativePluginPage.openFailed",
        })}
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden", className)}>
      <NativePluginPageFrame
        allowedPreviewOrigin={opened.allowedPreviewOrigin}
        allowedSchemes={NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES}
        appOrigin={opened.appAncestor}
        binding={opened.binding}
        channelToken={opened.channelToken}
        copyText={opened.copyText}
        createFrameSource={createFrameSource}
        guiBridge={effectiveGuiBridge}
        onClose={onClose}
        openWorkspaceFile={opened.openWorkspaceFile}
        selectFile={opened.selectFile}
        settingsService={opened.settingsService}
        title={title}
      />
    </div>
  );
}
