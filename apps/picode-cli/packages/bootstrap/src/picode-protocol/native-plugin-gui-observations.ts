import { PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT, getPluginUiEvent } from "@picode/contracts";
import type { ZCodeNativePluginGuiTarget } from "@picode/shared";
import type { CurrentObservation } from "./native-plugin-runtime-runner.js";
import { STATUS_EVENT, STATUS_READ } from "./native-plugin-session-status.js";
import {
  ensureGuiWorkspaceRunner,
  type NativePluginGuiRunnerPorts,
  type GuiRunnerHandles,
} from "./native-plugin-gui-runners.js";
import type {
  NativePluginRuntimeAuthority,
  NativePluginRuntimeCloseEvent,
} from "./native-plugin-runtime-authority.js";

type Mount = Extract<ZCodeNativePluginGuiTarget, { kind: "observeSessionSurface" }>;
type Owner = {
  attachmentId: string;
  generation: number;
  workspaceKey: string;
  pluginId: string;
  sessionId: string;
  contributionId: string;
  viewId: string;
};
type Group = {
  key: string;
  owner: Owner;
  members: Set<string>;
  ready: Promise<boolean>;
  lease?: CurrentObservation;
};

/** 只持有可信 UI 对现有 runner 观察的兴趣；不持有会话、读取授权、序号或补发队列。 */
export class NativePluginGuiObservations {
  private readonly groups = new Map<string, Group>();
  private readonly mounts = new Map<string, Group>();

  async request(
    runtime: NativePluginRuntimeAuthority,
    runners: GuiRunnerHandles,
    ports: NativePluginGuiRunnerPorts | undefined,
    attachmentId: string,
    workspaceKey: string,
    op: Mount,
    onWorkspaceFilesWritten: () => void,
  ): Promise<boolean> {
    const attachment = runtime.authority.readAttachment(attachmentId);
    if (!attachment || attachment.workspaceKey !== workspaceKey) return false;
    const mountKey = JSON.stringify([attachmentId, attachment.generation, op.mountId]);
    const existing = this.mounts.get(mountKey);
    if (
      existing &&
      (existing.owner.pluginId !== op.pluginId ||
        existing.owner.sessionId !== op.sessionId ||
        existing.owner.contributionId !== op.contributionId ||
        existing.owner.viewId !== op.viewId)
    )
      return false;
    if (op.action === "release") {
      if (existing) {
        existing.members.delete(mountKey);
        this.mounts.delete(mountKey);
        if (!existing.members.size) this.drop(existing);
      }
      return false;
    }
    if (existing)
      return (
        (await existing.ready) &&
        this.mounts.get(mountKey) === existing &&
        existing.lease?.closed === false
      );
    if (!ports) return false;
    const scope = { kind: "session" as const, workspaceKey, sessionId: op.sessionId };
    const lease = runtime.authority.readLease(scope);
    if (!lease) return false;
    const c = runtime.registeredUiContribution(
      op.pluginId,
      workspaceKey,
      op.viewId,
      op.contributionId,
    );
    if (!c || c.scope !== "session" || !c.runner) return false;
    const install = runtime.generationSnapshot(op.pluginId, workspaceKey);
    if (!install || install.viewId !== op.viewId) return false;
    const grantFor = (event: string, capability: string) => {
      if (!c.subscriptions.includes(event) || !c.capabilities.includes(capability) || !getPluginUiEvent(event)?.supported) return;
      const g = runtime.read({pluginId:op.pluginId,attachmentWorkspaceKey:workspaceKey,workspaceKey,
        target:{family:"capability",id:capability,version:1}});
      return g?.granted && g.viewId === op.viewId ? g : undefined;
    };
    const history = ports.historyUpdates && ports.readSessionHistory && grantFor(PLUGIN_UI_SESSION_HISTORY_CHANGED_EVENT,"session.read");
    const status = grantFor(STATUS_EVENT,STATUS_READ);
    const observeStatus = status && ports.sessionStatus?.(workspaceKey,op.sessionId)?.onChange;
    const grant = history || (observeStatus && status);
    if (!grant) return false;
    const owner: Owner = {
      attachmentId,
      generation: attachment.generation,
      workspaceKey,
      pluginId: op.pluginId,
      sessionId: op.sessionId,
      contributionId: c.id,
      viewId: op.viewId,
    };
    const key = JSON.stringify([
      attachmentId,
      attachment.generation,
      workspaceKey,
      op.pluginId,
      c.id,
      op.sessionId,
      lease.leaseId,
      op.viewId,
      grant.assemblyId,
    ]);
    let group = this.groups.get(key);
    if (this.mounts.size >= 4096 || (!group && this.groups.size >= 128)) return false;
    if (!group) {
      const entry: Group = { key, owner, members: new Set(), ready: Promise.resolve(false) };
      this.groups.set(key, entry);
      group = entry;
      const current = () =>
        this.groups.get(key) === entry &&
        runtime.authority.readAttachment(attachmentId) === attachment &&
        runtime.authority.readLease(scope) === lease &&
        runtime.assemblyId(op.pluginId, workspaceKey) === grant.assemblyId;
      entry.ready = (async () => {
        const handle = await ensureGuiWorkspaceRunner({
          runtime,
          runners,
          runnerPorts: ports,
          attachmentId,
          workspaceKey,
          workspace: op.workspace,
          sessionId: op.sessionId,
          pluginId: op.pluginId,
          contribution: c,
          viewId: op.viewId,
          copyId: install.copyId,
          onWorkspaceFilesWritten,
        });
        if (!current() || !handle) return false;
        const leases = (await Promise.all([
          history ? handle.observeHistory?.(current).catch(()=>undefined) : undefined,
          observeStatus ? handle.observeStatus?.(current).catch(()=>undefined) : undefined,
        ])).filter((l): l is CurrentObservation => !!l && !l.closed);
        if (!current() || !leases.length) { for (const l of leases) l.release(); return false; }
        entry.lease = { get closed() {return leases.every(l=>l.closed);}, release() {for (const l of leases) l.release();} };
        return true;
      })()
        .catch(() => false)
        .then((active) => {
          if (!active) this.drop(entry);
          return active;
        });
    }
    group.members.add(mountKey);
    this.mounts.set(mountKey, group);
    return (
      (await group.ready) && this.mounts.get(mountKey) === group && group.lease?.closed === false
    );
  }

  invalidate(event: NativePluginRuntimeCloseEvent) {
    for (const group of this.groups.values()) {
      const o = group.owner;
      if (
        event.kind === "dispose" ||
        (event.kind === "attachment" && o.attachmentId === event.attachmentId) ||
        (event.kind === "session" &&
          o.sessionId === event.sessionId &&
          o.workspaceKey === event.workspaceKey) ||
        (event.kind === "grantsRevoked" && o.pluginId === event.pluginId) ||
        (event.kind === "pluginDisabled" &&
          o.pluginId === event.pluginId &&
          (!event.workspaceKey || o.workspaceKey === event.workspaceKey))
      )
        this.drop(group);
    }
  }

  private drop(group: Group) {
    if (this.groups.get(group.key) === group) this.groups.delete(group.key);
    for (const id of group.members) if (this.mounts.get(id) === group) this.mounts.delete(id);
    group.members.clear();
    group.lease?.release();
  }
}
