import { PuzzleIcon } from "lucide-react";
import { useMemo } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import type { NativePluginCapsuleRef } from "../contract.js";
import {
  buildNativePluginCapsuleEntryId,
  isNativePluginCapsuleSlotSupported,
  projectNativePluginCapsuleSections,
} from "../domain/capsule.js";
import {
  useNativePluginPanelList,
  useNativePluginPanelSnapshot,
} from "../hooks/useNativePluginPanel.js";
import { NativePluginPanelContent } from "./NativePluginPanelContent.js";

interface NativePluginCapsuleSectionsProps {
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  remoteSessionId?: string | undefined;
  /** 胶囊是会话级扩展点；草稿态（null）不列举也不渲染。 */
  sessionId: string | null;
  /** 胶囊真实展开才列举与读取；收起（含 `auto` 窄屏隐藏）、卸载或换会话都不挂载。 */
  enabled: boolean;
}

/**
 * 胶囊展开后自动显示的独立插件区块
 * （见 docs/specs/picode-native-plugin-session-capsule.md）。
 *
 * 与选中的入口到正文路线互不替代：胶囊一展开就按 `session.capsule.section` 列举一次，
 * 每条 Host 回报的贡献各自挂载一个与内置区块并列的区块，不需要用户先点选入口。
 * 列举与每个区块的快照都复用会话面板的既有生命周期（同一受信端口、同一代次丢弃规则），
 * 目录未宣告可用或胶囊此刻并未真实展开时整块不挂载，也不发请求。
 */
export function NativePluginCapsuleSections(props: NativePluginCapsuleSectionsProps) {
  const services = useOptionalServices();
  if (
    !services ||
    !props.enabled ||
    props.sessionId === null ||
    !isNativePluginCapsuleSlotSupported("session.capsule.section")
  ) {
    return null;
  }
  return <ConnectedCapsuleSections {...props} sessionId={props.sessionId} />;
}

function ConnectedCapsuleSections({
  remoteSessionId,
  sessionId,
  workspaceIdentity,
  workspacePath,
}: Omit<NativePluginCapsuleSectionsProps, "enabled" | "sessionId"> & { sessionId: string }) {
  const list = useNativePluginPanelList({
    enabled: true,
    remoteSessionId,
    sessionId,
    slot: "session.capsule.section",
    workspaceIdentity,
    workspacePath,
  });
  const sections = useMemo(() => projectNativePluginCapsuleSections(list.panels), [list.panels]);
  if (sections.length === 0) return null;
  return (
    <div data-testid="native-plugin-capsule-sections" className="flex min-w-0 flex-col gap-2">
      {sections.map((section) => (
        <NativePluginCapsuleSection
          key={buildNativePluginCapsuleEntryId(section)}
          remoteSessionId={remoteSessionId}
          section={section}
          sessionId={sessionId}
          workspaceIdentity={workspaceIdentity}
          workspacePath={workspacePath}
        />
      ))}
    </div>
  );
}

function NativePluginCapsuleSection({
  remoteSessionId,
  section,
  sessionId,
  workspaceIdentity,
  workspacePath,
}: {
  remoteSessionId?: string | undefined;
  section: NativePluginCapsuleRef;
  sessionId: string;
  workspaceIdentity?: string | undefined;
  workspacePath: string;
}) {
  const { intl } = useZCodeIntl();
  const state = useNativePluginPanelSnapshot({
    contributionId: section.contributionId,
    enabled: true,
    pluginId: section.pluginId,
    remoteSessionId,
    sessionId,
    slot: "session.capsule.section",
    workspaceIdentity,
    workspacePath,
  });
  const id = buildNativePluginCapsuleEntryId(section);
  return (
    <section
      aria-label={intl.formatMessage(
        { id: "nativePluginPanel.capsuleSection" },
        { pluginId: section.pluginId, title: section.title },
      )}
      data-capsule-section={id}
      data-testid="native-plugin-capsule-section"
      className="min-w-0 flex-none"
    >
      {/* 区块标题同时给出插件来源：与入口一样不靠颜色或图标单独表意。 */}
      <div className="mb-1 flex min-w-0 items-center gap-1 px-1">
        <PuzzleIcon
          aria-hidden
          className="size-3.5 shrink-0 text-[var(--color-foreground-subtle)]"
        />
        <span className="min-w-0 truncate text-ui-sm text-[var(--color-foreground)]">
          {section.title}
        </span>
        <span className="max-w-[45%] shrink truncate text-ui-xs text-[var(--color-foreground-subtlest)]">
          {section.pluginId}
        </span>
      </div>
      <NativePluginPanelContent
        onInvoke={state.invoke}
        snapshot={state.snapshot}
        status={state.status}
      />
    </section>
  );
}
