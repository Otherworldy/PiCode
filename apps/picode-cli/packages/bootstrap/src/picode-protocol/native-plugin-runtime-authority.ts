import { randomUUID } from "node:crypto";
import {
  isPluginUiContribution,
  PLUGIN_UI_APP_MODELS_READ_CAPABILITY,
  type Logger,
  type PluginContribution,
  type PluginToolLabelEntry,
  type PluginUiContribution,
} from "@picode/contracts";
import {
  NativePluginAuthority,
  pluginScopeKey,
  type NativePluginAuthorityDescriptor,
  type NativePluginAuthorityQuery,
  type NativePluginAuthoritySource,
  type NativePluginBinding,
  type NativePluginGrantTarget,
  type NativePluginOwnerLease,
  type NativePluginScope,
} from "@picode/pi-host";
import { resolvePath } from "@picode/adapters/config";
import {
  declaresSessionWriteAction,
  SESSION_ROW_WRITE_SLOT,
} from "./native-plugin-settings-actions.js";
import { NativePluginRuntimeAttachments } from "./native-plugin-runtime-attachments.js";
import { readNativePluginDescriptor } from "./native-plugin-runtime-descriptor.js";
import {
  bindingWorkspaceKey,
  NativePluginRuntimeGenerations,
} from "./native-plugin-runtime-generations.js";
import {
  resolveSurfaceAssetPath,
  runtimeError,
  type NativePluginRuntimeAssetRequest,
  type NativePluginRuntimeAuthorityOptions,
  type NativePluginRuntimeGeneration,
  type NativePluginRuntimeSessionInput,
} from "./native-plugin-runtime-contract.js";

export type {
  NativePluginRuntimeAssetRequest,
  NativePluginRuntimeAuthorityOptions,
  NativePluginRuntimeError,
  NativePluginRuntimeErrorCode,
  NativePluginRuntimeGeneration,
  NativePluginRuntimeSessionInput,
} from "./native-plugin-runtime-contract.js";
export { resolveHostPluginStorageRoot } from "./native-plugin-runtime-contract.js";

interface ScopeLease {
  lease: NativePluginOwnerLease;
  scope: NativePluginScope;
  workspacePath?: string;
}

/**
 * 绑定的作用域是否由这条贡献的**声明**成立。
 *
 * 默认规则是「声明作用域 = 绑定作用域」。唯一例外是会话行的单会话写：贡献本身是工作区作用域、
 * 挂在一条具体会话上，而它授权的领域单写只能落在实例冻结的那一行，因此绑定是会话作用域。
 * 这条例外只在槽位、能力与动作声明都精确对上时成立，不从附件或工作区租约「顺带」推导。
 */
function declaresBindingScope(
  contribution: PluginUiContribution,
  binding: NativePluginBinding,
): boolean {
  if (contribution.scope === binding.scope.kind) return true;
  if (
    contribution.scope === "workspace" &&
    binding.scope.kind === "app" &&
    binding.target.family === "capability" &&
    binding.target.id === PLUGIN_UI_APP_MODELS_READ_CAPABILITY
  ) {
    return true;
  }
  if (contribution.scope !== "workspace" || binding.scope.kind !== "session") return false;
  if (contribution.slot !== SESSION_ROW_WRITE_SLOT && contribution.slot !== "session.row.badge") {
    return false;
  }
  return (
    binding.target.family === "capability" &&
    declaresSessionWriteAction(contribution.actions, binding.target.id)
  );
}

/**
 * 生命周期关闭事件：只描述「哪个范围已经结束」，不携带会话内容、安装目录或绑定。
 * 面板实例注册表按它做范围安全的清理，不订阅任何领域数据。
 */
export type NativePluginRuntimeCloseEvent =
  | { kind: "attachment"; attachmentId: string }
  | { kind: "session"; sessionId: string; workspaceKey: string }
  | { kind: "grantsRevoked"; pluginId: string }
  | { kind: "pluginDisabled"; pluginId: string; workspaceKey?: string }
  | { kind: "dispose" };

export type NativePluginRuntimeCloseListener = (
  event: NativePluginRuntimeCloseEvent,
) => void | Promise<void>;

/**
 * 附件登记代次与关闭水位的包装：`NativePluginRuntimeAttachments` 是共享端口，行为不改，
 * 这里只在「当前代次真的被回收」之后通知关闭挂钩（乱序或迟到 detach 不算关闭）。
 */
class ObservedRuntimeAttachments extends NativePluginRuntimeAttachments {
  constructor(
    private readonly owner: NativePluginAuthority,
    private readonly onClosed: (attachmentId: string) => void,
  ) {
    super(owner);
  }

  override attachClient(input: Parameters<NativePluginRuntimeAttachments["attachClient"]>[0]) {
    const previous = this.owner.readAttachment(input.attachmentId);
    const current = super.attachClient(input);
    // 换代不一定先收到 detach；只在权威确实替换了对象后释放旧观察，同代重试不触发。
    if (previous && previous !== current) this.onClosed(previous.attachmentId);
    return current;
  }

  override detachClient(attachmentId: string, connectionGeneration: number): boolean {
    const accepted = super.detachClient(attachmentId, connectionGeneration);
    if (accepted) this.onClosed(attachmentId);
    return accepted;
  }
}

/**
 * CLI Host 进程内的原生插件运行时授权 owner（task 1.3）。
 *
 * 职责边界：
 * - 一个 Host 服务实例只持有一个 owner，因此同一 Host 上的所有已认证附件共享同一份
 *   `NativePluginAuthority`（附件、绑定、作用域租约的代次都在这里）。
 * - 授权权威仍是 `plugin_capability_grants.json` 与 `installed_plugins.json`：owner 不保存
 *   可写的能力状态，每次复核都同步重读这两份文件，所以撤销不需要重载会话就生效。
 * - 安装代次只经既有 `getPluginInstallView` 取得，装配与代次租约在
 *   `native-plugin-runtime-generations.ts`：页面资源只从该副本交付，重导入不会就地
 *   覆盖已取得的入口。贡献声明只从该副本里的受管清单读取，发现结果仅用于启用与来源选择。
 * - 作用域 owner 租约来自真实生命周期：Host 装配时占工作区作用域，会话打开/重载时占该
 *   会话作用域，会话关闭与进程退出时归还。
 * - 客户端附件经私有帧 `nativePlugin/attachment`（`native-plugin-attachment.ts`）登记：
 *   Desktop Host 按实际连接给出 attachmentId、clientKind 与 connectionGeneration，本 owner
 *   只接受 Host 派生的入参，并按代次拒绝旧连接的 attach / detach。
 *
 * 入参一律由 Host 派生：`attachClient` 只接受 Host 从既有连接推出的附件描述，资源读取只
 * 接受 Host 装配阶段签发的绑定。这里不提供任何「由 Renderer 自报 attachmentId、hostId、
 * 客户端类型或 workspaceKey」的入口，该帧也不注册成 MessagePort channel。
 */
export class NativePluginRuntimeAuthority implements NativePluginAuthoritySource {
  readonly hostId: string;
  readonly storageRoot: string;
  readonly env: NodeJS.ProcessEnv | undefined;
  /** 同一 Host 的附件、绑定与租约共用这一份权威。 */
  readonly authority: NativePluginAuthority;
  readonly clientAttachments: NativePluginRuntimeAttachments;
  private readonly generations: NativePluginRuntimeGenerations;
  private readonly logger?: Logger;
  private readonly scopeLeases = new Map<string, ScopeLease>();
  private readonly surfaceBindings = new WeakMap<NativePluginBinding, string>();
  private readonly closeListeners = new Set<NativePluginRuntimeCloseListener>();
  private disposePromise?: Promise<void>;
  private disposed = false;

  private readonly prepared:NativePluginRuntimeAuthorityOptions["workspacePrepared"];
  constructor(input: NativePluginRuntimeAuthorityOptions) {
    this.prepared=input.workspacePrepared;
    this.storageRoot = resolvePath(input.storageRoot);
    this.env = input.env;
    // 同一个插件存储可能由多个实际 Host 使用；路径不是 Host 实例身份。
    this.hostId = randomUUID();
    this.logger = input.logger;
    this.authority = new NativePluginAuthority(this);
    this.clientAttachments = new ObservedRuntimeAttachments(this.authority, (attachmentId) => {
      // 关闭挂钩不阻塞 detach 回执：清理是异步的，失败也不能反噬连接路径。
      void this.notifyClose({ attachmentId, kind: "attachment" });
    });
    this.generations = new NativePluginRuntimeGenerations({
      env: input.env,
      isDisposed: () => this.disposed,
      logger: input.logger,
      storageRoot: this.storageRoot,
      ensureWorkspaceLease: (workspaceKey) => {
        this.ensureScopeLease({ kind: "workspace", workspaceKey }, "host:workspace");
      },
      onGenerationRemoved: ({ pluginId, workspaceKey }) => {
        // 跨进程禁用/卸载后，工作区进程在重装配发现代次消失时同步清理本工作区的 runner/job 与模式。
        void this.notifyClose({ kind: "pluginDisabled", pluginId, workspaceKey });
      },
    });
    this.ensureScopeLease({ kind: "app" }, "host:app");
  }

  /** 绑定签发：插件 id、目标与作用域都必须由 Host 装配阶段给出。 */
  issueBinding(input: {
    pluginId: string;
    target: NativePluginGrantTarget;
    scope: NativePluginScope;
    attachmentId: string;
    contributionId?: string;
  }): NativePluginBinding {
    const binding = this.authority.issueBinding(input);
    if (input.contributionId === undefined) return binding;
    const generation = this.generations.get(bindingWorkspaceKey(binding), binding.pluginId);
    const contribution = generation?.contributions.find(
      (item) => isPluginUiContribution(item) && item.id === input.contributionId,
    );
    const isUi = contribution !== undefined && isPluginUiContribution(contribution);
    const selfPageAllowed =
      isUi &&
      binding.target.family === "self" &&
      (contribution.primary?.renderer === "page" || contribution.fallback?.renderer === "page") &&
      (contribution.scope === binding.scope.kind || binding.scope.kind === "workspace");
    const capAllowed =
      isUi &&
      binding.target.family === "capability" &&
      contribution.capabilities.includes(binding.target.id) &&
      declaresBindingScope(contribution, binding);
    if (!isUi || (!selfPageAllowed && !capAllowed)) {
      this.authority.releaseBinding(binding.bindingId);
      throw runtimeError(
        "plugin_runtime_surface_unknown",
        "No authorized contribution for this binding",
      );
    }
    this.surfaceBindings.set(binding, contribution.id);
    return binding;
  }

  /**
   * 某工作区已装配代次的贡献声明快照（只读、已核对安装仍是当前代次）。
   * 不返回副本、租约或绑定。
   */
  listAssembledContributions(workspaceKey: string): Array<{
    commandNamespace:string;
    pluginId: string;
    contributions: readonly PluginContribution[];
    piExtensions: readonly string[];
    toolLabels?: Readonly<Record<string, PluginToolLabelEntry>>;
    viewId: string;
  }> {
    return this.generations.listContributions(workspaceKey);
  }

  /**
   * 读当前授权描述符。装配阶段以外也可以调用：读不到的插件按「不可用」处理，
   * 从不把未知插件当成已授权。
   */
  read(query: NativePluginAuthorityQuery): NativePluginAuthorityDescriptor | undefined {
    try {
      return this.readDescriptor(query);
    } catch (error) {
      this.logger?.warn("native plugin authority read failed", {
        error: error instanceof Error ? error.message : String(error),
        pluginId: query.pluginId,
      });
      return undefined;
    }
  }

  /** 只读取这个已签发绑定对应的安装清单，不枚举工作区里的其他插件。调用方在读取前复核绑定。 */
  readBoundUiContribution(binding: NativePluginBinding): PluginUiContribution | undefined {
    const id = this.surfaceBindings.get(binding);
    return id ? this.registeredUiContribution(binding.pluginId, bindingWorkspaceKey(binding), binding.viewId, id) : undefined;
  }

  registeredUiContribution(pluginId: string, workspaceKey: string, viewId: string, id: string): PluginUiContribution | undefined {
    const generation = this.generations.get(workspaceKey, pluginId);
    if (!generation || generation.view.viewId !== viewId) return undefined;
    const entry = generation.contributions.find(item => item.id === id);
    return entry && isPluginUiContribution(entry) ? entry : undefined;
  }

  /** 当前登记代次的只读快照；用于诊断与「是否还是同一代视图」的判断。 */
  generationSnapshot(
    pluginId: string,
    workspaceKey: string,
  ): NativePluginRuntimeGeneration | undefined {
    return this.generations.snapshot(workspaceKey, pluginId);
  }

  /** 启停会更新工作区装配代次，即使同一安装副本仍被其他工作区持有。 */
  assemblyId(pluginId: string, workspaceKey: string): string | undefined {
    return this.generations.assemblyId(workspaceKey, pluginId);
  }

  /**
   * 某个已签发绑定所属的装配代次：装配工作区按绑定的作用域与附件推导，不能只看插件 id。
   * runner 用它把执行资源租约钉在与绑定同一代的副本上。
   */
  generationSnapshotForBinding(
    binding: NativePluginBinding,
  ): NativePluginRuntimeGeneration | undefined {
    return this.generations.snapshotForBinding(binding);
  }

  /**
   * 资源读取：读取前复核绑定，交付前再复核一次，字节只来自捕获的那一份私有副本。
   * 路径先归一成包内相对路径，再按声明的面板入口收敛；越界、未声明的面板与未知资源
   * 都返回受控错误码，安装视图自身的错误码原样上报。
   */
  async readAsset(input: NativePluginRuntimeAssetRequest): Promise<Uint8Array> {
    return this.authority.deliver(input.binding, {
      ...(input.scope ? { scope: input.scope } : {}),
      produce: async () => {
        // 一次签发只证明一个贡献，不能拿路径或另一个贡献 ID 扩大页面实例的资源范围。
        if (this.surfaceBindings.get(input.binding) !== input.contributionId) {
          throw runtimeError(
            "plugin_runtime_surface_unknown",
            "No authorized surface for this resource",
          );
        }
        const generation = this.generations.get(
          bindingWorkspaceKey(input.binding),
          input.binding.pluginId,
        );
        if (!generation) {
          throw runtimeError(
            "plugin_runtime_unavailable",
            `No assembled install generation: ${input.binding.pluginId}`,
          );
        }
        const normalized = resolveSurfaceAssetPath({
          contributionId: input.contributionId,
          contributions: generation.contributions,
          relativePath: input.relativePath,
        });
        // 视图内部还会在读取前、读取后各核对一次代次与 sha256。
        return generation.view.readAsset(normalized, {
          ...(input.signal ? { signal: input.signal } : {}),
          ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
        });
      },
    });
  }

  /**
   * 会话打开或重载：登记该会话作用域的 owner 租约，并重新装配代次。
   * 重载沿用同一会话 id，但租约换代——旧租约持有的绑定不再能提交或交付。
   */
  openSessionScope(input: NativePluginRuntimeSessionInput): (() => void) | undefined {
    if (this.disposed) return;
    const scope: NativePluginScope = {
      kind: "session",
      sessionId: input.sessionId,
      workspaceKey: input.workspaceKey,
    };
    // 重载：同一作用域重新取得租约即换代，旧 leaseId 自动失效。
    const key = pluginScopeKey(scope);
    const replaced = this.scopeLeases.has(key);
    const lease = this.acquireScopeLease(scope, `session:${input.sessionId}`, input.workspacePath);
    // 同 ID 重载不会先调用旧清理器；换代后立即归还旧观察租约，不能等下一条消息才释放。
    if (replaced) void this.notifyClose({kind: "session", sessionId: input.sessionId, workspaceKey: input.workspaceKey});
    void this.prepare({ workspaceKey: input.workspaceKey, workspacePath: input.workspacePath });
    // 释放函数只认签发时的租约；旧会话的迟到关闭不能使重载后的新绑定失效。
    return () => {
      if (this.scopeLeases.get(key)?.lease !== lease) return;
      this.scopeLeases.delete(key);
      this.authority.releaseLease(lease.leaseId);
      // 会话 owner 结束：只清理该会话范围内的运行期资源（面板实例、runner 子进程）。
      void this.notifyClose({
        kind: "session",
        sessionId: input.sessionId,
        workspaceKey: input.workspaceKey,
      });
    };
  }

  readLiveSessionWorkspacePath(scope: NativePluginScope): string | undefined {
    if (scope.kind !== "session") return undefined;
    const entry = this.scopeLeases.get(pluginScopeKey(scope));
    return entry?.lease === this.authority.readLease(scope) ? entry?.workspacePath : undefined;
  }

  waitForAssembly(): Promise<void> {
    return this.generations.waitForAssembly();
  }

  /**
   * 只读存储会话作用域：为「本 Host 没有活会话」的已存会话签发一次请求内的 owner 租约。
   *
   * 作用域上已有 owner 时直接返回 `undefined`：活会话优先，本方法不能顶替它（
   * `acquireLease` 会前进代次，使对方已签发的绑定失效）。因此调用方只在
   * `readLease` 为空后使用它。
   *
   * 取得的租约只服务这一次请求：`produce` 必须在同步区间内完成（不交回事件循环），
   * 期间真实会话登记会前进代次、使本次绑定失效；归还按 `leaseId` 精确匹配，
   * 不会清掉新持有者。这里不创建会话记录、不装配、不启动 Agent 或任何进程。
   */
  withStoredSessionReadScope<T>(
    input: { sessionId: string; workspaceKey: string },
    produce: () => T,
  ): T | undefined {
    if (this.disposed) return undefined;
    const sessionId = input.sessionId.trim();
    const workspaceKey = input.workspaceKey.trim();
    if (!sessionId || !workspaceKey) return undefined;
    const scope: NativePluginScope = { kind: "session", sessionId, workspaceKey };
    const key = pluginScopeKey(scope);
    // 活会话优先：已有 owner 时让调用方走活会话路径，不在这里换代。
    if (this.authority.readLease(scope)) return undefined;
    const lease = this.acquireScopeLease(scope, `stored:${sessionId}`);
    try {
      return produce();
    } finally {
      // 真实会话在此期间登记时，映射里已经是它的新租约：只清理自己的那一份。
      if (this.scopeLeases.get(key)?.lease === lease) this.scopeLeases.delete(key);
      this.authority.releaseLease(lease.leaseId);
    }
  }

  /**
   * 登记一个关闭挂钩：附件 detach、会话 owner 租约归还与 Host dispose 各通知一次。
   * 监听者只做范围清理（例如停止该面板实例的 runner），不在此获得任何授权或数据。
   * 返回退订函数；重复登记同一监听者不会去重，监听者自己保证只注册一次。
   */
  onClose(listener: NativePluginRuntimeCloseListener): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  /** 按已启用、来源受信且有 UI 贡献声明的插件重新装配安装代次（串行）。 */
  prepare(input: { workspaceKey: string; workspacePath: string }) {
    const settled=this.generations.prepare(input);
    if(this.prepared)void settled.then(r=>{if(!this.disposed&&r!=="unavailable")this.prepared?.(input);}).catch(()=>{});
    return settled;
  }

  forgetPreparation(workspaceKey: string): void {
    this.generations.forgetPreparation(workspaceKey);
  }

  /** 撤销、卸载、重导入或会话重载后的失效：退休代次，下一次装配按当前安装重建。 */
  invalidate(pluginIds?: readonly string[], workspaceKey?: string): Promise<void> {
    return this.generations.invalidate(pluginIds, workspaceKey);
  }

  /** 插件被禁用时取消该工作区（或全 Host）在途 GUI runner 与长时作业。 */
  notifyPluginDisabled(pluginId: string, workspaceKey?: string): Promise<void> {
    return this.notifyClose({ kind: "pluginDisabled", pluginId, ...(workspaceKey !== undefined ? { workspaceKey } : {}) });
  }

  revalidateRevokedGrants(pluginId: string, storageRoot: string): Promise<void> {
    if (resolvePath(storageRoot) !== this.storageRoot) return Promise.resolve();
    return this.notifyClose({ kind: "grantsRevoked", pluginId });
  }

  /**
   * 进程退出：归还全部代次与租约，并退休本 Host 捕获的私有副本（幂等）。
   * 副本是运行期产物：不退休就会在下次启动后成为无法复用的孤儿目录。
   */
  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    for (const entry of this.scopeLeases.values()) {
      this.authority.releaseLease(entry.lease.leaseId);
    }
    this.scopeLeases.clear();
    this.clientAttachments.dispose();
    // 先等关闭挂钩归还运行期资源（例如面板 runner 子进程），再退休私有安装副本。
    this.disposePromise = this.notifyClose({ kind: "dispose" }).then(() =>
      this.generations.releaseAll(),
    );
    return this.disposePromise;
  }

  /** 顺序通知关闭挂钩；单个监听者的失败不影响其它范围，也不把错误抛回生命周期调用方。 */
  private async notifyClose(event: NativePluginRuntimeCloseEvent): Promise<void> {
    const results: Array<Promise<void> | void> = [];
    for (const listener of [...this.closeListeners]) {
      try {
        results.push(listener(event));
      } catch (error) {
        this.logCloseFailure(event, error);
      }
    }
    await Promise.all(
      results.map((result) =>
        Promise.resolve(result).catch((error: unknown) => this.logCloseFailure(event, error)),
      ),
    );
  }

  private logCloseFailure(event: NativePluginRuntimeCloseEvent, error: unknown): void {
    this.logger?.warn("native plugin close hook failed", {
      error: error instanceof Error ? error.message : String(error),
      scope: event.kind,
    });
  }

  private readDescriptor(
    query: NativePluginAuthorityQuery,
  ): NativePluginAuthorityDescriptor | undefined {
    // 装配代次按附件工作区选择：`app` 目标的授权 key 是空串，不能拿来当装配归属。
    const generation = this.generations.current(query.attachmentWorkspaceKey, query.pluginId);
    if (!generation) return undefined;
    return readNativePluginDescriptor({
      contributions: generation.contributions,
      generation,
      pluginId: query.pluginId,
      query,
      storageRoot: this.storageRoot,
    });
  }

  private acquireScopeLease(
    scope: NativePluginScope,
    ownerId: string,
    workspacePath?: string,
  ): NativePluginOwnerLease {
    const lease = this.authority.acquireLease({ ownerId, scope });
    this.scopeLeases.set(pluginScopeKey(scope), { lease, scope, ...(workspacePath !== undefined ? { workspacePath } : {}) });
    return lease;
  }

  /**
   * 工作区租约属于 Host：已存在就沿用，不因再次装配而换代。
   * 否则任一会话的装配都会把别的会话刚签发的绑定置为旧租约。
   */
  private ensureScopeLease(scope: NativePluginScope, ownerId: string): NativePluginOwnerLease {
    const existing = this.scopeLeases.get(pluginScopeKey(scope));
    if (existing) return existing.lease;
    return this.acquireScopeLease(scope, ownerId);
  }
}
