import { useEffect, useMemo, useRef, useState } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";
import type { NativePluginPageGuiBridgeConfig } from "../contract.js";
import { NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES } from "../domain/pageUrl.js";
import {usePageResourceAction} from "./usePageResourceAction.js";
import {ToolAnswerControl} from "./ToolAnswerControl.js";
import type {AnswerDraftCheckpoint} from "../domain/toolAnswerDraft.js";
import type {InteractionPageOffer} from "@picode/shared";
import {DecisionReviewControl} from "./DecisionReviewControl.js";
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
  sessionId?: string;
  remoteSessionId?: string;
  decisionReview?:boolean;
  interaction?:{id:string;confirm(proof:InteractionPageOffer):Promise<boolean>};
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
  decisionReview,interaction,
  contributionId,
  guiBridge,
  onClose,
  pluginId,
  remoteSessionId,
  sessionId,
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
  const scope = JSON.stringify([workspaceIdentity?.trim() || workspacePath, remoteSessionId, sessionId, pluginId, contributionId, interaction?.id]);
  // 只有原调用的本地页面可以重新绑定 File；不把草稿、图片或确认凭据写入会话存储。
  const localDraft = useMemo(() => ({scope, current: undefined as AnswerDraftCheckpoint | undefined}), [scope]);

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
      sessionId,interactionId:interaction?.id,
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
  }, [interaction?.id,contributionId, platform, pluginId, remoteSessionId, services, sessionId, title, workspaceIdentity, workspacePath]);

  const createFrameSource = useMemo(() => {
    if (!opened) return null;
    const src = opened.source;
    return () => src;
  }, [opened]);

  const {act,controlUi,canNavigate}=usePageResourceAction(opened?.binding.instanceId,workspacePath,workspaceIdentity);
  const effectiveGuiBridge = useMemo(() => {
    if (!guiBridge) return null;
    if (!opened) return null;
    return { ...guiBridge, resources:async(intent:Parameters<typeof act>[0])=>{const run=intent.op==="issue"?intent.selection.kind==="automation":!!intent.use.actionKey;const q=await opened.queryApi({kind:"capability",id:run?"workspace.automations.runNow":"navigation.open",versions:[1]});return q.status==="gesture_required"&&(run||canNavigate)?act(intent):{kind:"unavailable"};},queryApi:async(q:Parameters<typeof opened.queryApi>[0])=>{const answer=await opened.queryApi(q);return q.id==="navigation.open"&&!canNavigate&&answer.status==="gesture_required"?{status:"unsupported_route" as const,version:answer.version}:answer;}, untrustedHtmlPreview: opened.untrustedHtmlPreview };
  }, [guiBridge, opened,act,canNavigate]);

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

  if(interaction && sessionId)return <ToolAnswerControl key={opened.binding.instanceId} localDraft={localDraft} page={opened} sessionId={sessionId} workspacePath={workspacePath} workspaceIdentity={workspaceIdentity} confirm={interaction.confirm} frame={bridge=><NativePluginPageFrame appOrigin={opened.appAncestor} allowedSchemes={NATIVE_PLUGIN_PAGE_ALLOWED_FRAME_SCHEMES} binding={opened.binding} channelToken={opened.channelToken} createFrameSource={createFrameSource} guiBridge={bridge} title={title}/>}/>;
  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden", className)}>
      {controlUi}
      {decisionReview && !remoteSessionId && <DecisionReviewControl key={opened.binding.instanceId} instanceId={opened.binding.instanceId} workspacePath={workspacePath} workspaceIdentity={workspaceIdentity} />}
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
