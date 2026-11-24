import { getPluginInstallView, listInstalledPluginRecords } from "@picode/adapters/plugins";
import {
  isPluginUiContribution,
  PLUGIN_GIT_READ_CAPABILITY,
  PLUGIN_UI_APP_MODELS_READ_CAPABILITY,
  PLUGIN_UI_SESSION_CONTENT_CAPABILITY_IDS,
  PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY,
} from "@picode/contracts";
import {
  NativePluginUiRunner,
  pluginRunnerError,
  pluginScopeKey,
  type NativePluginBinding,
  type NativePluginUiRunnerAuthorityPort,
  type NativePluginUiRunnerBinding,
  type NativePluginUiRunnerError,
  type NativePluginUiRunnerOptions,
  type NativePluginUiRunnerResourceLease,
  type NativePluginUiRunnerResourcePort,
} from "@picode/pi-host";
import { pluginHostPreferencesRequestSchema } from "@picode/shared";
import type { NativePluginRuntimeGeneration } from "./native-plugin-runtime-contract.js";
import type { NativePluginHostPreferencesReader } from "./native-plugin-host-preferences.js";
import { readNativePluginModelCatalog } from "./native-plugin-model-catalog.js";
import { readNativePluginManifestContributions } from "./native-plugin-runtime-descriptor.js";
import type { NativePluginWorkspaceFilesRead } from "./native-plugin-workspace-files.js";
import type { WorkspaceSectionReadCapability } from "./native-plugin-settings-actions.js";

/**
 * 隔离装配（task 1.4）：把 1.3 的运行时授权 owner 接到按需 UI runner 上。
 *
 * 不改动 `native-plugin-runtime-authority.ts`。本文件只依赖它已经导出的成员：
 *
 * ```text
 * NativePluginRuntimeAuthority
 *   .hostId                              Host 身份（诊断用）
 *   .storageRoot                         Host 插件存储根：私有安装视图按它隔离
 *   .authority                           NativePluginAuthority：verifyBinding 复核绑定/安装/附件/租约
 *   .generationSnapshotForBinding(binding)  该绑定所属工作区的当前装配代次
 * ```
 *
 * 贡献声明与入口不取调用方参数：runner 用快照里的 `copyId` 定位 owner 装配时捕获的同一份
 * 私有副本，再从该副本的受管清单读出 `kind: "ui"` 贡献与 `runner` 入口。调用方只能指定
 * 贡献 ID，不能自带一份声明或入口路径。执行资源复用既有 `getPluginInstallView`：它与 owner
 * 装配时取得的是同一份（存储根，插件 ID）缓存副本，因此 runner 另持一个租约即可，不会出现
 * 第二份内容；`acquire` 会核对 `viewId` 与 `copyId`，同版本重导入后不会用新副本冒充旧代次。
 *
 * 装配边界（Host 侧，尚未接通）：
 * - 只接收 Host 装配阶段已签发的绑定，不接受页面或插件自报的插件 ID、作用域或能力；
 * - 每个 `kind: "ui"` 贡献的每个 `requires` 能力都必须有同插件、同作用域、同安装代次的
 *   `family: "capability"` 绑定；未签发的能力不进入 `grantedCapabilities`；
 * - 同一插件的所有绑定必须指向同一 `viewId` 与 `copyId`，并与 owner 当前装配代次一致。
 */

/** owner 暴露给 runner 装配的最小面（`NativePluginRuntimeAuthority` 已满足）。 */
export interface NativePluginRuntimeRunnerOwner {
  readonly hostId: string;
  readonly storageRoot: string;
  readonly authority: {
    verifyBinding(binding: NativePluginBinding): unknown;
  };
  generationSnapshotForBinding(
    binding: NativePluginBinding,
  ): NativePluginRuntimeGeneration | undefined;
}

export interface NativePluginRuntimeRunnerInput {
  owner: NativePluginRuntimeRunnerOwner;
  /** Host 为同一插件、同一作用域、同一安装代次签发的绑定（每个能力一份）。 */
  bindings: readonly NativePluginBinding[];
  /** 只选贡献 ID；声明与入口来自 owner 捕获的安装副本。 */
  contributionId: string;
  options?: NativePluginUiRunnerOptions;
  readSessionHistory?: NativePluginSessionHistoryReader;
  /** 已授权的用户选区读口（`session.selection.read`）；缺省时该能力保持不可用。 */
  readSessionSelection?: NativePluginSessionSelectionReader;
  /** 已授权的内容读口（六个读授权各自一份绑定）；缺省时这些操作保持不可用。 */
  readSessionContent?: NativePluginSessionContentReader;
  /** 已提交的 Host 共享偏好快照读取（`app.settings.read`）；缺省时该能力保持不可用。 */
  readHostPreferences?: NativePluginHostPreferencesReader;
  readWorkspaceGit?: NativePluginSessionHistoryReader;
  readWorkspaceFiles?: NativePluginWorkspaceFilesRead;
  /**
   * 区块读取面：每个已签发绑定一项。同一槽位可以有多条读授权（项目行：整份快照 + 显式分页），
   * 每一帧按自己的能力选定读口，互不代指。
   */
  workspaceSectionReads?: readonly {
    capability: WorkspaceSectionReadCapability;
    read(input: unknown, signal: AbortSignal): Promise<unknown>;
  }[];
}

export const SESSION_HISTORY_CAPABILITY = "session.read";
/** 用户显式交付的可见选段（3.3）：与会话历史是两条独立授权，互不隐含。 */
export const SESSION_SELECTION_CAPABILITY = "session.selection.read";
export const HOST_SETTINGS_READ_CAPABILITY = "app.settings.read";
export type NativePluginSessionHistoryReader = (
  binding: NativePluginBinding,
  input: unknown,
  signal: AbortSignal,
) => unknown;

/** 用户选区读取只接受本实例为 `session.selection.read` 签发的绑定。 */
export type NativePluginSessionSelectionReader = (
  binding: NativePluginBinding,
  input: unknown,
  signal: AbortSignal,
) => unknown;

/** 内容读只接受本实例为「该操作能力」签发的绑定；读口自己不再解析身份。 */
export type NativePluginSessionContentReader = (
  binding: NativePluginBinding,
  input: unknown,
  signal: AbortSignal,
) => unknown;

/** 一个调用方（页面实例、附件或连接）的授权句柄；共享订阅按它分别复核。 */
export interface NativePluginRuntimeUiRunnerCaller {
  authorize(): void;
}

export interface NativePluginRuntimeUiRunner {
  readonly runner: NativePluginUiRunner;
  readonly binding: NativePluginUiRunnerBinding;
  /**
   * 取某个已签发绑定的调用方授权句柄。只接受该 runner 装配时登记过的绑定：
   * 别的插件、作用域或代次的绑定不能借用这条共享订阅。
   */
  caller(binding: NativePluginBinding): NativePluginRuntimeUiRunnerCaller;
  dispose(): Promise<void>;
}

function runnerRejected(message: string): NativePluginUiRunnerError {
  return pluginRunnerError("plugin_runner_authority_rejected", message);
}

/** 私有安装视图租约：`release()` 只在子进程真正退出后由 runner 调用。 */
class RuntimeRunnerResources implements NativePluginUiRunnerResourcePort {
  constructor(
    private readonly input: {
      owner: NativePluginRuntimeRunnerOwner;
      pluginId: string;
      installViewId: string;
      copyId: string;
      entry: string;
    },
  ) {}

  async acquire(request: {
    pluginId: string;
    installViewId: string;
    entry: string;
  }): Promise<NativePluginUiRunnerResourceLease> {
    // 绑定漂移或清单改口：不读盘、不发租约。
    if (
      request.pluginId !== this.input.pluginId ||
      request.installViewId !== this.input.installViewId ||
      request.entry !== this.input.entry
    ) {
      throw runnerRejected("Native plugin UI runner requested another execution resource");
    }
    const view = await getPluginInstallView({
      pluginId: request.pluginId,
      storageRoot: this.input.owner.storageRoot,
    });
    try {
      // 视图必须仍是装配时捕获的那一份副本：重导入后的新副本不能冒充旧绑定。
      if (view.viewId !== request.installViewId || view.copyId !== this.input.copyId) {
        throw runnerRejected("Plugin install view changed before the runner acquired it");
      }
      view.assertCurrent();
      const entryPath = await view.resolveEntry(request.entry);
      return {
        entryPath,
        installViewId: view.viewId,
        release: () => {
          // 视图释放是异步清理：不阻塞停进程路径，最后一个租约归还后才删除副本。
          void view.release().catch(() => undefined);
        },
        rootPath: view.rootPath,
      };
    } catch (error) {
      await view.release().catch(() => undefined);
      throw error;
    }
  }
}

function sameGeneration(
  generation: NativePluginRuntimeGeneration,
  binding: NativePluginBinding,
): boolean {
  return (
    generation.viewId === binding.viewId &&
    generation.installIdentity === binding.installIdentity &&
    generation.installDigest === binding.installDigest
  );
}

/**
 * 从 owner 捕获的那一份私有副本读取声明的 UI 贡献。
 *
 * `copyId` 是副本的唯一标识：即使安装记录在装配后又换了代次，`getPluginInstallView`
 * 返回的新副本也会因 `viewId`/`copyId` 不一致被拒绝，而不是把新包的入口当旧声明。
 */
async function captureDeclaredContribution(input: {
  owner: NativePluginRuntimeRunnerOwner;
  pluginId: string;
  generation: NativePluginRuntimeGeneration;
  contributionId: string;
}) {
  const record = listInstalledPluginRecords(input.owner.storageRoot).find(
    (item) => item.id === input.pluginId,
  );
  if (!record) {
    throw runnerRejected("Plugin install record is unavailable for the UI runner");
  }
  const view = await getPluginInstallView({
    pluginId: input.pluginId,
    storageRoot: input.owner.storageRoot,
  });
  try {
    if (view.viewId !== input.generation.viewId || view.copyId !== input.generation.copyId) {
      throw runnerRejected("Plugin install copy changed while opening the UI runner");
    }
    const contributions = await readNativePluginManifestContributions({
      name: record.name,
      pluginId: input.pluginId,
      view,
    });
    const contribution = contributions.find(
      (item) => item.id === input.contributionId && isPluginUiContribution(item),
    );
    if (!contribution || !isPluginUiContribution(contribution)) {
      throw runnerRejected(
        `Plugin contribution is not a declared UI entry: ${input.contributionId}`,
      );
    }
    return contribution;
  } finally {
    await view.release().catch(() => undefined);
  }
}

/**
 * 为一个已签发的 UI 贡献创建 runner。
 *
 * 校验顺序：owner 当前装配代次（按绑定工作区）→ 绑定作用域/安装代次/copyId →
 * 捕获副本里的声明贡献 → 能力绑定集合。任一不一致都在创建时拒绝，不会带着半套绑定启动子进程。
 */
export async function createNativePluginRuntimeUiRunner(
  input: NativePluginRuntimeRunnerInput,
): Promise<NativePluginRuntimeUiRunner> {
  const primary = input.bindings[0];
  if (!primary) {
    throw runnerRejected("Native plugin UI runner needs at least one issued binding");
  }

  // 装配代次必须按绑定所属工作区取：同 Host 的另一个工作区可能装着同一插件的另一代。
  const generation = input.owner.generationSnapshotForBinding(primary);
  if (!generation || !sameGeneration(generation, primary)) {
    throw runnerRejected("Plugin install generation is not assembled for this binding");
  }

  const pluginId = primary.pluginId;
  const scopeKey = pluginScopeKey(primary.scope);
  const byCapability = new Map<string, NativePluginBinding>();
  for (const binding of input.bindings) {
    // 同一插件、同一作用域、同一安装代次：绑定不能靠参数混代或换目标。
    if (
      binding.pluginId !== pluginId ||
      pluginScopeKey(binding.scope) !== scopeKey ||
      !sameGeneration(generation, binding)
    ) {
      throw runnerRejected("Native plugin UI runner bindings target another install or scope");
    }
    // 动作要求只能由同一个附件、同一次 owner 租约、同一次装配签发的绑定补上：
    // 另一条连接、另一份租约或另一代装配的绑定不能借用这条 runner 的授权与子进程。
    if (
      binding.attachment.attachmentId !== primary.attachment.attachmentId ||
      binding.attachment.generation !== primary.attachment.generation ||
      binding.lease.leaseId !== primary.lease.leaseId ||
      binding.lease.generation !== primary.lease.generation ||
      binding.assemblyId !== primary.assemblyId
    ) {
      throw runnerRejected(
        "Native plugin UI runner bindings target another attachment, lease or assembly",
      );
    }
    // legacy 绑定不参与 UI 能力授权。
    if (binding.target.family !== "capability") continue;
    const existing = byCapability.get(binding.target.id);
    if (existing && existing.bindingId !== binding.bindingId) {
      throw runnerRejected(
        `Plugin capability has more than one binding: ${binding.target.id}`,
      );
    }
    byCapability.set(binding.target.id, binding);
  }

  // 声明与入口只认装配时捕获的副本，调用方不能自带一份清单。
  const contribution = await captureDeclaredContribution({
    contributionId: input.contributionId,
    generation,
    owner: input.owner,
    pluginId,
  });
  if (!contribution.runner) {
    throw pluginRunnerError(
      "plugin_runner_entry_missing",
      "Native plugin UI contribution declares no runner entry",
    );
  }
  // 声明外的能力不进入已授予集合：清单改口也不能把别的能力带进来。
  const grantedCapabilities = contribution.capabilities.filter((capabilityId) =>
    byCapability.has(capabilityId),
  );

  const binding: NativePluginUiRunnerBinding = {
    contribution,
    generation: primary.generation,
    grantedCapabilities,
    installViewId: primary.viewId,
    pluginId,
    scope: primary.scope,
    scopeKey,
  };

  const authority: NativePluginUiRunnerAuthorityPort = {
    verify(runnerBinding, requirement) {
      if (
        runnerBinding.pluginId !== pluginId ||
        runnerBinding.scopeKey !== scopeKey ||
        runnerBinding.installViewId !== primary.viewId
      ) {
        throw runnerRejected("Native plugin UI runner binding drifted from its issued bindings");
      }
      // 主绑定始终复核，动作只增补要求：不能因为动作要求另一个能力就不再核对 runner 自己
      // 的主绑定。启动前、写帧前与 result/error 交付前走的都是这一条路径。
      input.owner.authority.verifyBinding(primary);
      const required = requirement?.capabilities ?? [];
      // 选中的动作逐项复核：每个 requires 都必须有同一附件、租约与装配上的已签发绑定。
      for (const capabilityId of required) {
        const capabilityBinding = byCapability.get(capabilityId);
        if (!capabilityBinding) {
          throw runnerRejected(
            `Plugin capability has no issued binding: ${capabilityId}`,
          );
        }
        // 主绑定已经复核过：同一绑定不重复调用授权端口。
        if (capabilityBinding.bindingId === primary.bindingId) continue;
        input.owner.authority.verifyBinding(capabilityBinding);
      }
    },
  };

  const resources = new RuntimeRunnerResources({
    copyId: generation.copyId,
    entry: contribution.runner,
    installViewId: primary.viewId,
    owner: input.owner,
    pluginId,
  });

  const historyBinding = byCapability.get(SESSION_HISTORY_CAPABILITY);
  const readHistory = input.readSessionHistory;
  // 选区与会话历史各自一份绑定：没有该绑定或没有读口时，这条能力保持不可用。
  const selectionBinding = byCapability.get(SESSION_SELECTION_CAPABILITY);
  const readSelection = input.readSessionSelection;
  // 六个内容读授权各自独立：只把本次装配真正签发且已声明的能力接进 hostRead。
  const contentBindings = new Map<string, NativePluginBinding>();
  for (const capabilityId of PLUGIN_UI_SESSION_CONTENT_CAPABILITY_IDS) {
    const contentBinding = byCapability.get(capabilityId);
    if (contentBinding && grantedCapabilities.includes(capabilityId)) {
      contentBindings.set(capabilityId, contentBinding);
    }
  }
  const readContent = input.readSessionContent;
  const gitBinding = primary.scope.kind === "workspace" && grantedCapabilities.includes(PLUGIN_GIT_READ_CAPABILITY)
    ? byCapability.get(PLUGIN_GIT_READ_CAPABILITY)
    : undefined;
  const readGit = input.readWorkspaceGit;
  const filesBinding = primary.scope.kind === "workspace" && grantedCapabilities.includes(PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY)
    ? byCapability.get(PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY)
    : undefined;
  const readFiles = input.readWorkspaceFiles;
  const sectionReads = new Map<string, { binding: NativePluginBinding; read(input: unknown, signal: AbortSignal): Promise<unknown> }>();
  if (primary.scope.kind === "workspace") {
    for (const entry of input.workspaceSectionReads ?? []) {
      if (!grantedCapabilities.includes(entry.capability)) continue;
      const binding = byCapability.get(entry.capability);
      if (binding) sectionReads.set(entry.capability, { binding, read: entry.read });
    }
  }
  const settingsBinding = byCapability.get(HOST_SETTINGS_READ_CAPABILITY);
  const modelBinding = primary.scope.kind === "app" && grantedCapabilities.includes(PLUGIN_UI_APP_MODELS_READ_CAPABILITY)
    ? byCapability.get(PLUGIN_UI_APP_MODELS_READ_CAPABILITY)
    : undefined;
  const readPreferences = input.readHostPreferences;
  /**
   * 共享偏好是 Host 事实：只有 app 作用域、同一已签发绑定与授权都在时才读。
   * 工作区/会话作用域的 runner 即使被注入了读端口也不能借用这条路径。
   */
  const readSettings =
    readPreferences &&
    settingsBinding &&
    primary.scope.kind === "app" &&
    grantedCapabilities.includes(HOST_SETTINGS_READ_CAPABILITY)
      ? async (payload: unknown, signal: AbortSignal): Promise<unknown> => {
          // 严格空入参：省略按空对象处理，带身份、附件或初始化标记的请求不进入读取。
          pluginHostPreferencesRequestSchema.parse(payload === undefined ? {} : payload);
          input.owner.authority.verifyBinding(settingsBinding);
          const snapshot = await readPreferences(signal);
          // 读取跨越异步边界：期间撤权、重装或换代的快照不交给子进程。
          input.owner.authority.verifyBinding(settingsBinding);
          return snapshot;
        }
      : undefined;
  const hostRead =
    (historyBinding && readHistory) ||
    (selectionBinding && readSelection) ||
    readSettings ||
    modelBinding ||
    (gitBinding && readGit) ||
    (filesBinding && readFiles) ||
    sectionReads.size > 0 ||
    (readContent && contentBindings.size > 0)
      ? async (capability: string, payload: unknown, signal: AbortSignal): Promise<unknown> => {
          if (capability === SESSION_HISTORY_CAPABILITY && historyBinding && readHistory) {
            return readHistory(historyBinding, payload, signal);
          }
          if (capability === SESSION_SELECTION_CAPABILITY && selectionBinding && readSelection) {
            // 读取前后各复核一次：撤权、重装或附件换代期间读到的选段不交给子进程。
            input.owner.authority.verifyBinding(selectionBinding);
            const selection = await readSelection(selectionBinding, payload, signal);
            input.owner.authority.verifyBinding(selectionBinding);
            return selection;
          }
          if (capability === HOST_SETTINGS_READ_CAPABILITY && readSettings) {
            return readSettings(payload, signal);
          }
          if (capability === PLUGIN_UI_APP_MODELS_READ_CAPABILITY && modelBinding) {
            input.owner.authority.verifyBinding(modelBinding);
            const catalog = await readNativePluginModelCatalog(payload, signal);
            input.owner.authority.verifyBinding(modelBinding);
            return catalog;
          }
          if (capability === PLUGIN_GIT_READ_CAPABILITY && gitBinding && readGit) {
            input.owner.authority.verifyBinding(gitBinding);
            const result = await readGit(gitBinding, payload, signal);
            input.owner.authority.verifyBinding(gitBinding);
            return result;
          }
          if (capability === PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY && filesBinding && readFiles) {
            input.owner.authority.verifyBinding(filesBinding);
            const result = await readFiles(payload, signal);
            input.owner.authority.verifyBinding(filesBinding);
            return result;
          }
          const sectionRead = sectionReads.get(capability);
          if (sectionRead) {
            input.owner.authority.verifyBinding(sectionRead.binding);
            const result = await sectionRead.read(payload, signal);
            input.owner.authority.verifyBinding(sectionRead.binding);
            return result;
          }
          if (readContent) {
            const contentBinding = contentBindings.get(capability);
            if (contentBinding) {
              // 读取前后各复核一次：撤权、重装或附件换代期间读到的内容不交给子进程。
              input.owner.authority.verifyBinding(contentBinding);
              const output = await readContent(contentBinding, payload, signal);
              input.owner.authority.verifyBinding(contentBinding);
              return output;
            }
          }
          throw runnerRejected("Unsupported Host read");
        }
      : undefined;
  const runner = new NativePluginUiRunner({
    authority,
    binding,
    resources,
    ...(hostRead ? { hostRead } : {}),
    ...(input.options ? { options: input.options } : {}),
  });

  return {
    binding,
    caller(callerBinding) {
      if (
        callerBinding.pluginId !== pluginId ||
        pluginScopeKey(callerBinding.scope) !== scopeKey
      ) {
        throw runnerRejected("Plugin caller binding targets another plugin or scope");
      }
      const registered = input.bindings.some(
        (item) =>
          item.bindingId === callerBinding.bindingId &&
          item.generation === callerBinding.generation &&
          item.viewId === primary.viewId,
      );
      if (!registered) {
        throw runnerRejected("Plugin caller binding was not issued for this runner");
      }
      return {
        authorize: () => {
          input.owner.authority.verifyBinding(callerBinding);
        },
      };
    },
    dispose: () => runner.dispose(),
    runner,
  };
}
