import { useMemo } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";
import type { NativePluginCapsuleRef } from "../contract.js";
import {
  isNativePluginCapsuleSlotSupported,
  projectNativePluginCapsuleRefs,
} from "../domain/capsule.js";
import { useNativePluginPanelList } from "../hooks/useNativePluginPanel.js";
import { NativePluginCapsuleEntryList } from "./NativePluginCapsuleEntryList.js";

interface NativePluginCapsuleEntryItemsProps {
  workspacePath: string;
  workspaceIdentity?: string | undefined;
  remoteSessionId?: string | undefined;
  /** 胶囊是会话级扩展点；草稿态（null）不列举也不渲染。 */
  sessionId: string | null;
  selectedId?: string | undefined;
  onSelect: (contribution: NativePluginCapsuleRef) => void;
}

/**
 * 收起态胶囊里的插件入口。
 *
 * 列举复用会话面板的既有生命周期（同一受信端口、同一代次丢弃规则），只保留 Host 回报为
 * `session.capsule.entry` 的贡献（请求显式带上该扩展点）；目录未宣告可用时这里不挂载，
 * 既不发请求，也不会把侧栏 `session.panel` 错挂进胶囊。
 */
export function NativePluginCapsuleEntryItems(props: NativePluginCapsuleEntryItemsProps) {
  const services = useOptionalServices();
  if (
    !services ||
    props.sessionId === null ||
    !isNativePluginCapsuleSlotSupported("session.capsule.entry")
  ) {
    return null;
  }
  return <ConnectedCapsuleEntryItems {...props} sessionId={props.sessionId} />;
}

function ConnectedCapsuleEntryItems({
  onSelect,
  remoteSessionId,
  selectedId,
  sessionId,
  workspaceIdentity,
  workspacePath,
}: Omit<NativePluginCapsuleEntryItemsProps, "sessionId"> & { sessionId: string }) {
  const list = useNativePluginPanelList({
    enabled: true,
    remoteSessionId,
    sessionId,
    slot: "session.capsule.entry",
    workspaceIdentity,
    workspacePath,
  });
  const entries = useMemo(
    () => projectNativePluginCapsuleRefs({ panels: list.panels, slot: "session.capsule.entry" }),
    [list.panels],
  );
  return (
    <NativePluginCapsuleEntryList entries={entries} onSelect={onSelect} selectedId={selectedId} />
  );
}
