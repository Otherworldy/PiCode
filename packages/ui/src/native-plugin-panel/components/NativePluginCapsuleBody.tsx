import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { isNativePluginCapsuleSlotSupported } from "../domain/capsule.js";
import { useNativePluginPanelSnapshot } from "../hooks/useNativePluginPanel.js";
import { NativePluginPanelContent } from "./NativePluginPanelContent.js";

interface NativePluginCapsuleBodyProps {
  /**
   * 展开时要打开的正文贡献：来自选中入口的 `bodyContributionId`（见 `domain/capsule.ts`）。
   * 入口自己的贡献 ID 不能当正文目标——同一插件的贡献 ID 唯一。
   */
  contributionId: string;
  pluginId: string;
  /** 胶囊真实展开才读取快照；收起（含 `auto` 窄屏隐藏）、换会话或卸载都关闭本次实例。 */
  enabled: boolean;
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  remoteSessionId?: string | undefined;
  sessionId: string | null;
}

/**
 * 展开态胶囊里的插件正文。
 *
 * 直接复用会话面板的快照生命周期与原生渲染器：挂载即按显式选择的 `session.capsule.body`
 * 与入口声明并经受 Host 裁决的正文贡献读一次有界快照，可触发动作只来自本次快照的 runner
 * 授权子集，静态贡献保留文案但全部禁用。
 * 卸载、收起、换会话或端口换代都交还实例句柄，不缓存快照也不重放动作。
 */
export function NativePluginCapsuleBody(props: NativePluginCapsuleBodyProps) {
  const services = useOptionalServices();
  if (
    !services ||
    !props.enabled ||
    props.sessionId === null ||
    !isNativePluginCapsuleSlotSupported("session.capsule.body")
  ) {
    return null;
  }
  return <ConnectedCapsuleBody {...props} sessionId={props.sessionId} />;
}

function ConnectedCapsuleBody({
  contributionId,
  pluginId,
  remoteSessionId,
  sessionId,
  workspaceIdentity,
  workspacePath,
}: Omit<NativePluginCapsuleBodyProps, "enabled" | "sessionId"> & { sessionId: string }) {
  const { intl } = useZCodeIntl();
  const state = useNativePluginPanelSnapshot({
    contributionId,
    enabled: true,
    pluginId,
    remoteSessionId,
    sessionId,
    slot: "session.capsule.body",
    workspaceIdentity,
    workspacePath,
  });
  return (
    <section
      aria-label={intl.formatMessage({ id: "nativePluginPanel.capsuleBody" })}
      data-capsule-contribution={`native-plugin-capsule:${pluginId}/${contributionId}`}
      data-testid="native-plugin-capsule-body"
      className="min-w-0"
    >
      <NativePluginPanelContent
        onInvoke={state.invoke}
        snapshot={state.snapshot}
        status={state.status}
      />
    </section>
  );
}