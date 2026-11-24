/**
 * 契约用法示例（类型检查用，不参与运行时装配）。
 *
 * 宿主装配阶段（能力授权、安装视图、用户手势）由宿主动作桥完成；这里示例适配器
 * 期望拿到的已解析调用，以及每类动作拿到的回执形态。
 */
import type {
  PluginTaskMetadataBridge,
  PluginTaskMetadataCall,
  PluginTaskMetadataPage,
  PluginTaskMetadataResult,
} from "./contract.js";

const WORKSPACE_TARGET = { workspaceIdentity: "ssh://dev", workspacePath: "/work/app" };
const TARGET = { sessionId: "session-1", ...WORKSPACE_TARGET };

export async function exampleSessionMetadataUsage(
  bridge: PluginTaskMetadataBridge<{ bindingId: string }>,
  binding: { bindingId: string },
): Promise<PluginTaskMetadataResult[]> {
  // 真实用户手势由宿主 bridge 注入；没有手势时适配器直接拒绝写动作。
  const consumeUserGesture = () => true;
  const calls: PluginTaskMetadataCall[] = [
    // 列表：只看绑定工作区；offset + limit 在有界扫描内分页。
    {
      action: "session.list",
      commandId: "c1",
      input: { kind: "timeline", limit: 20, offset: 20 },
      target: WORKSPACE_TARGET,
    },
    // 建会话：标题来自首条用户输入，元数据动作只传模式。
    {
      action: "session.create",
      commandId: "c2",
      consumeUserGesture,
      input: { mode: "plan" },
      target: { workspaceIdentity: "ssh://dev", workspacePath: "/work/app" },
    },
    {
      action: "session.rename",
      commandId: "c3",
      consumeUserGesture,
      input: { title: "整理会话标题" },
      target: TARGET,
    },
    {
      action: "session.pin",
      commandId: "c4",
      consumeUserGesture,
      input: { pinned: true },
      target: TARGET,
    },
    // 已读带 compare-and-clear 版本：另一端的更新未读不会被旧点击清掉。
    {
      action: "session.unread",
      commandId: "c5",
      consumeUserGesture,
      input: { expectedUnreadAt: 1_700_000_000_000, unread: false },
      target: TARGET,
    },
    {
      action: "session.archive",
      commandId: "c7",
      consumeUserGesture,
      input: { archived: true },
      target: TARGET,
    },
    // 归档删除只走批量归档 guard；目标已恢复时回执是 conflict，历史保留。
    { action: "session.deleteArchived", commandId: "c8", consumeUserGesture, target: TARGET },
  ];

  const results: PluginTaskMetadataResult[] = [];
  for (const call of calls) results.push(await bridge.run(binding, call));
  return results;
}

/** 列表订阅：同一授权与过滤条件；每次 owner 事件后重读整页，撤权时订阅终止。 */
export async function exampleSessionListSubscription(
  bridge: PluginTaskMetadataBridge<{ bindingId: string }>,
  binding: { bindingId: string },
): Promise<PluginTaskMetadataPage> {
  const subscription = await bridge.subscribe(
    binding,
    {
      action: "session.list",
      commandId: "c-list-sub",
      input: { kind: "active", limit: 20 },
      target: WORKSPACE_TARGET,
    },
    (event) => {
      if (event.type === "closed") return;
      if (event.type === "failed") return;
    },
  );
  subscription.dispose();
  return subscription.initialPage;
}
