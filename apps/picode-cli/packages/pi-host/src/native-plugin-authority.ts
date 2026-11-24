import {
  NATIVE_PLUGIN_AUTHORITY_VERSION,
  NATIVE_PLUGIN_HOST_WIDE_WORKSPACE_KEY,
  authorityError,
  deliveryProfileForKind,
  grantTargetScope,
  normalizeGrantTarget,
  pluginScopeCovers,
  pluginScopeKey,
  sameAttachment,
  sameTarget,
  type NativePluginAuthorityDescriptor,
  type NativePluginAuthorityQuery,
  type NativePluginBinding,
  type NativePluginClientAttachment,
  type NativePluginClientKind,
  type NativePluginDeliveryProfile,
  type NativePluginEventFrame,
  type NativePluginGrantTarget,
  type NativePluginOwnerLease,
  type NativePluginScope,
} from "./native-plugin-authority-contract.js";

/**
 * Host 内部的调用主体、绑定与校验。
 *
 * 授权权威仍只有 `plugin_capability_grants.json` 与 `installed_plugins.json` 两份：
 * 这里不保存能力状态，也不自己发 epoch。`NativePluginAuthoritySource.read` 每次按
 * 请求目标（一个 legacy kind 或一个成形状能力 ID）读当前授权描述符，绑定只保存签发时的
 * 视图，复核时重新读——所以撤销、重装与换代不需要重载会话就能生效。
 *
 * 绑定只能由 Host 装配阶段签发，插件请求里的 `pluginId`、工作区、会话、附件与手势都不是
 * 身份凭据：`NativePluginBinding` 不出现在插件可写的载荷里。帧与请求里的作用域只是
 * 选择器——逐字段与绑定一致才通过，缺省字段不按绑定回填。
 */

/** 权威来源：由 Host 实现，读的是既有授权与安装记录，不新建第二份状态。 */
export interface NativePluginAuthoritySource {
  /** Host 身份（存储根）：同一安装路径的另一个 Host 不能复用绑定。 */
  hostId: string;
  read(query: NativePluginAuthorityQuery): NativePluginAuthorityDescriptor | undefined;
}

/** Host 从既有连接推导出来的附件登记入参；插件与页面拿不到这个入口。 */
export interface AttachmentIssueInput {
  attachmentId: string;
  kind: NativePluginClientKind;
  profile: NativePluginDeliveryProfile;
  workspaceKey: string;
}

export class NativePluginAuthority {
  private readonly attachments = new Map<string, NativePluginClientAttachment>();
  private readonly leases = new Map<string, NativePluginOwnerLease>();
  private readonly bindings = new Map<string, NativePluginBinding>();
  private attachmentSequence = 0;
  private bindingSequence = 0;
  private leaseSequence = 0;

  constructor(private readonly source: NativePluginAuthoritySource) {}

  get hostId(): string {
    return this.source.hostId;
  }

  /**
   * 认证一个客户端附件。同一个 attachmentId 再次登记（重连/换代）会前进代次，
   * 于是旧代次的绑定与帧自动失效。附件只描述连接，不是插件可写的数据。
   */
  attachClient(input: AttachmentIssueInput): NativePluginClientAttachment {
    if (!input.attachmentId) {
      throw authorityError("plugin_authority_attachment", "Plugin client attachment needs an id");
    }
    if (input.profile !== deliveryProfileForKind(input.kind)) {
      throw authorityError(
        "plugin_authority_attachment",
        `Plugin client kind ${input.kind} cannot use ${input.profile}`,
      );
    }
    // 每次签发使用本 Host 全局序列，无需为已关闭的附件另留一份墓碑。
    const attachment: NativePluginClientAttachment = {
      attachmentId: input.attachmentId,
      generation: ++this.attachmentSequence,
      hostId: this.source.hostId,
      kind: input.kind,
      profile: input.profile,
      workspaceKey: input.workspaceKey,
    };
    this.attachments.set(input.attachmentId, attachment);
    return attachment;
  }

  /**
   * 断开配对或关闭一端：该附件的请求与迟到帧不再通过。
   * 该端持有的绑定随之回收，重新认证使用全局序列，不会复用旧代次。
   */
  detachClient(attachmentId: string): boolean {
    if (!this.attachments.delete(attachmentId)) return false;
    for (const [bindingId, binding] of this.bindings) {
      if (binding.attachment.attachmentId === attachmentId) this.bindings.delete(bindingId);
    }
    return true;
  }

  readAttachment(attachmentId: string): NativePluginClientAttachment | undefined {
    return this.attachments.get(attachmentId);
  }

  /** Host 侧按 ID 取回已签发的绑定（页面实例关闭时用于回收）。 */
  readBinding(bindingId: string): NativePluginBinding | undefined {
    return this.bindings.get(bindingId);
  }

  /** 页面实例关闭：其绑定不再被复用，之后的请求按未知绑定拒绝。 */
  releaseBinding(bindingId: string): boolean {
    return this.bindings.delete(bindingId);
  }

  /**
   * 取得作用域的 owner 租约。同一作用域换代时前进代次并换新的 leaseId：
   * 旧持有者和旧绑定不再能提交或交付。
   */
  acquireLease(input: { ownerId: string; scope: NativePluginScope }): NativePluginOwnerLease {
    const key = pluginScopeKey(input.scope);
    const previous = this.leases.get(key);
    this.leaseSequence = Math.max(this.leaseSequence + 1, (previous?.generation ?? 0) + 1);
    const lease: NativePluginOwnerLease = {
      generation: this.leaseSequence,
      leaseId: `lease:${key}:${this.leaseSequence}`,
      ownerId: input.ownerId,
    };
    this.leases.set(key, lease);
    return lease;
  }

  /** 释放租约。只认当前租约的 ID：旧代次的释放不能清掉换代后的新持有者。 */
  releaseLease(leaseId: string): boolean {
    for (const [key, lease] of this.leases) {
      if (lease.leaseId !== leaseId) continue;
      this.leases.delete(key);
      return true;
    }
    return false;
  }

  readLease(scope: NativePluginScope): NativePluginOwnerLease | undefined {
    return this.leases.get(pluginScopeKey(scope));
  }

  /**
   * 签发绑定：只有 Host 装配阶段调用。签发时读一次当前目标的授权描述符，
   * 作用域必须已有 owner 租约（会话/选中项由 Host 从真实状态取得）。
   */
  issueBinding(input: {
    pluginId: string;
    target: NativePluginGrantTarget;
    scope: NativePluginScope;
    attachmentId: string;
  }): NativePluginBinding {
    const attachment = this.requireAttachment(input.attachmentId);
    const target = normalizeGrantTarget(input.target);
    const scope = this.normalizeScope(input.scope, target, attachment);
    const lease = this.requireLease(scope);
    const descriptor = this.requireDescriptor({
      attachmentWorkspaceKey: attachment.workspaceKey,
      pluginId: input.pluginId,
      target,
      workspaceKey: scope.workspaceKey ?? NATIVE_PLUGIN_HOST_WIDE_WORKSPACE_KEY,
    });
    if (!descriptor.granted) {
      throw authorityError(
        "plugin_authority_revoked",
        `Plugin target is not granted: ${input.pluginId}`,
        descriptor.denial,
      );
    }
    this.bindingSequence += 1;
    const binding: NativePluginBinding = {
      ...(descriptor.assemblyId === undefined ? {} : { assemblyId: descriptor.assemblyId }),
      attachment,
      bindingId: `binding:${input.pluginId}:${this.bindingSequence}`,
      epoch: descriptor.epoch,
      generation: this.bindingSequence,
      hostId: this.source.hostId,
      installDigest: descriptor.installDigest,
      installIdentity: descriptor.installIdentity,
      lease,
      pluginId: input.pluginId,
      scope,
      target,
      version: NATIVE_PLUGIN_AUTHORITY_VERSION,
      viewId: descriptor.viewId,
    };
    this.bindings.set(binding.bindingId, binding);
    return binding;
  }

  /**
   * 复核绑定并返回该目标的当前授权描述符：安装视图、同族授权代次、授予状态、
   * 附件与租约都必须仍是签发时的那个。读取前、提交前与异步交付前各调用一次。
   */
  verifyBinding(binding: NativePluginBinding): NativePluginAuthorityDescriptor {
    if (binding.hostId !== this.source.hostId) {
      // 同一安装路径的另一个 Host：身份、授权与视图都不通。
      throw authorityError(
        "plugin_authority_unavailable",
        `Plugin binding belongs to another host: ${binding.pluginId}`,
      );
    }
    const issued = this.requireIssuedBinding(binding);
    const descriptor = this.requireDescriptor({
      // 装配归属只认签发时的附件工作区：重连换工作区不得改用别的装配代次。
      attachmentWorkspaceKey: issued.attachment.workspaceKey,
      pluginId: issued.pluginId,
      target: issued.target,
      workspaceKey: issued.scope.workspaceKey ?? NATIVE_PLUGIN_HOST_WIDE_WORKSPACE_KEY,
    });
    if (
      descriptor.installIdentity !== issued.installIdentity ||
      descriptor.installDigest !== issued.installDigest ||
      descriptor.viewId !== issued.viewId ||
      descriptor.assemblyId !== issued.assemblyId
    ) {
      throw authorityError(
        "plugin_authority_stale_install",
        `Plugin install generation changed: ${issued.pluginId}`,
      );
    }
    if (!descriptor.granted || descriptor.epoch !== issued.epoch) {
      throw authorityError(
        "plugin_authority_revoked",
        `Plugin authorization changed: ${issued.pluginId}`,
        descriptor.denial ?? "revoked",
      );
    }
    const attachment = this.attachments.get(issued.attachment.attachmentId);
    if (!attachment || !sameAttachment(attachment, issued.attachment)) {
      throw authorityError(
        "plugin_authority_attachment",
        `Plugin client attachment generation changed: ${issued.attachment.attachmentId}`,
      );
    }
    // 工作区 key 只认认证过的附件：绑定作用域不能指向别的目标。
    const expectedWorkspaceKey = issued.scope.kind === "app" ? undefined : attachment.workspaceKey;
    if (issued.scope.workspaceKey !== expectedWorkspaceKey) {
      throw authorityError(
        "plugin_authority_scope",
        `Plugin binding scope does not match its attachment: ${issued.pluginId}`,
      );
    }
    const lease = this.leases.get(pluginScopeKey(issued.scope));
    if (
      !lease ||
      lease.leaseId !== issued.lease.leaseId ||
      lease.generation !== issued.lease.generation
    ) {
      throw authorityError(
        "plugin_authority_lease",
        `Plugin owner lease is no longer current: ${issued.pluginId}`,
      );
    }
    return descriptor;
  }

  /** 读/写前的授权判定：目标仍被授予，请求作用域必须逐字段等于绑定作用域。 */
  authorize(
    binding: NativePluginBinding,
    requestedScope?: NativePluginScope,
  ): NativePluginAuthorityDescriptor {
    const descriptor = this.verifyBinding(binding);
    if (requestedScope && !pluginScopeCovers(binding.scope, requestedScope)) {
      throw authorityError(
        "plugin_authority_scope",
        `Plugin request targets another scope: ${binding.pluginId}`,
      );
    }
    return descriptor;
  }

  /**
   * 领域写入：写入前复核，执行可能含 I/O 的读取与计算后再复核一次，
   * 然后才调用 owner 的提交。越过提交点的结果保留真实结果——
   * 提交之后才发生的撤销不回滚已经写下的数据。
   */
  async commit<Prepared, Result>(
    binding: NativePluginBinding,
    input: {
      scope?: NativePluginScope;
      prepare: () => Promise<Prepared>;
      write: (prepared: Prepared) => Promise<Result> | Result;
    },
  ): Promise<Result> {
    this.authorize(binding, input.scope);
    const prepared = await input.prepare();
    // 读取期间的撤权、重装、附件换代或租约轮换不得进入 owner 提交点。
    this.authorize(binding, input.scope);
    return input.write(prepared);
  }

  /** 异步读取后交付前复核：期间撤权、重装或附件换代的结果不交付。 */
  async deliver<T>(
    binding: NativePluginBinding,
    input: { scope?: NativePluginScope; produce: () => Promise<T> },
  ): Promise<T> {
    this.authorize(binding, input.scope);
    const result = await input.produce();
    this.authorize(binding, input.scope);
    return result;
  }

  /** 事件帧交付：旧代次、别的绑定或扩大的作用域一律丢弃，不写入投影。 */
  deliverFrame(binding: NativePluginBinding, frame: NativePluginEventFrame): void {
    this.verifyBinding(binding);
    // 帧来自插件子进程的 JSON：缺字段就按格式错误丢弃，不读成缺省身份。
    if (!frame.eventId || !frame.scope || typeof frame.scope.kind !== "string") {
      throw authorityError("plugin_authority_frame", "Plugin event frame is incomplete");
    }
    if (
      frame.pluginId !== binding.pluginId ||
      frame.bindingId !== binding.bindingId ||
      frame.generation !== binding.generation
    ) {
      throw authorityError(
        "plugin_authority_frame",
        `Plugin event frame belongs to another binding: ${frame.bindingId}`,
      );
    }
    if (!pluginScopeCovers(binding.scope, frame.scope)) {
      throw authorityError(
        "plugin_authority_frame",
        `Plugin event frame targets another scope: ${binding.pluginId}`,
      );
    }
  }

  /** 只认本 Host 签发过的绑定：伪造、旧句柄与已释放的绑定都进不来。 */
  private requireIssuedBinding(binding: NativePluginBinding): NativePluginBinding {
    const issued = this.bindings.get(binding.bindingId);
    if (
      !issued ||
      issued.generation !== binding.generation ||
      issued.pluginId !== binding.pluginId ||
      !sameTarget(issued.target, binding.target) ||
      pluginScopeKey(issued.scope) !== pluginScopeKey(binding.scope)
    ) {
      throw authorityError(
        "plugin_authority_binding",
        `Plugin binding is not issued by this host: ${binding.bindingId}`,
      );
    }
    return issued;
  }

  private requireDescriptor(query: NativePluginAuthorityQuery): NativePluginAuthorityDescriptor {
    const descriptor = this.source.read(query);
    if (!descriptor) {
      throw authorityError(
        "plugin_authority_unavailable",
        `Plugin is not installed: ${query.pluginId}`,
      );
    }
    return descriptor;
  }

  private requireAttachment(attachmentId: string): NativePluginClientAttachment {
    const attachment = this.attachments.get(attachmentId);
    if (!attachment) {
      throw authorityError(
        "plugin_authority_attachment",
        `Unknown plugin client attachment: ${attachmentId}`,
      );
    }
    return attachment;
  }

  private requireLease(scope: NativePluginScope): NativePluginOwnerLease {
    const lease = this.leases.get(pluginScopeKey(scope));
    if (!lease) {
      throw authorityError(
        "plugin_authority_lease",
        `Plugin scope has no current owner lease: ${scope.kind}`,
      );
    }
    return lease;
  }

  /**
   * 工作区 key 只认附件：插件或调用方传进来的工作区不能改绑到别的作用域。
   * `app` 是 Host 级，不携带工作区 key。会话与资源作用域必须已经在 Host 手里
   * （owner 租约由真实会话/选中项取得），并且资源作用域必须带用户选中的引用。
   */
  private normalizeScope(
    scope: NativePluginScope,
    target: NativePluginGrantTarget,
    attachment: NativePluginClientAttachment,
  ): NativePluginScope {
    const targetScope = grantTargetScope(target);
    if (targetScope !== undefined && targetScope !== scope.kind) {
      throw authorityError(
        "plugin_authority_scope",
        `Plugin capability scope ${targetScope} cannot bind to ${scope.kind}`,
      );
    }
    if (scope.kind === "app") {
      if (scope.workspaceKey !== undefined || scope.sessionId || scope.resourceRef) {
        throw authorityError("plugin_authority_scope", "App scope carries no workspace or session");
      }
      return { kind: "app" };
    }
    if (!attachment.workspaceKey) {
      throw authorityError(
        "plugin_authority_scope",
        `Plugin client attachment carries no workspace: ${attachment.attachmentId}`,
      );
    }
    if (scope.workspaceKey !== undefined && scope.workspaceKey !== attachment.workspaceKey) {
      throw authorityError(
        "plugin_authority_scope",
        `Plugin scope names a workspace this attachment does not own: ${scope.workspaceKey}`,
      );
    }
    if ((scope.kind === "session" || scope.kind === "resource") && !scope.sessionId) {
      throw authorityError(
        "plugin_authority_scope",
        `Plugin scope requires a session: ${scope.kind}`,
      );
    }
    if (scope.kind === "resource" && !scope.resourceRef) {
      throw authorityError("plugin_authority_scope", "Resource scope requires a selected resource");
    }
    if (scope.kind !== "resource" && scope.resourceRef) {
      throw authorityError(
        "plugin_authority_scope",
        `Plugin scope kind ${scope.kind} cannot carry a resource reference`,
      );
    }
    return {
      kind: scope.kind,
      workspaceKey: attachment.workspaceKey,
      ...(scope.sessionId ? { sessionId: scope.sessionId } : {}),
      ...(scope.resourceRef ? { resourceRef: scope.resourceRef } : {}),
    };
  }
}
