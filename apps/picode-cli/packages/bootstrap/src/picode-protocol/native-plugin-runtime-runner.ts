import {createBoundFileChanges} from "./native-plugin-prefix-changes.js";
import {DECISION_READ,DECISION_WRITE,pluginDecisionRequestSchema} from "@picode/shared";
import {installedOwnerKey} from "./native-plugin-installed-owner.js";
import { getPluginInstallView, listInstalledPluginRecords } from "@picode/adapters/plugins";
import {
  createPluginSettingsOwner,
  type PluginSettingsTarget,
  type PluginSettingsValueMap,
} from "@picode/adapters/plugins";
import {
  getPluginUiCapability,
  getPluginUiEvent,
  isPluginUiContribution,
  PLUGIN_GIT_READ_CAPABILITY,
  PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY,
  PLUGIN_UI_APP_MODELS_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY,
  PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY,
  PLUGIN_UI_SESSION_CONTENT_CAPABILITY_IDS,
  PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY,
  PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY,
} from "@picode/contracts";
import {
  NativePluginModelCompleteError,
  NativePluginModelCompletionGate,
  NativePluginUiRunner,
  pluginRunnerError,
  pluginScopeKey,
  workspaceKey,
  type NativePluginAuthority,
  type NativePluginBinding,
  type NativePluginUiRunnerAuthorityPort,
  type NativePluginUiRunnerBinding,
  type NativePluginUiRunnerError,
  type NativePluginUiRunnerOptions,
  type NativePluginUiRunnerResourceLease,
  type NativePluginUiRunnerResourcePort,
  type ScopedWorkspaceTarget,
} from "@picode/pi-host";
import { pluginHostPreferencesRequestSchema } from "@picode/shared";
import { boundStatusAccess, STATUS_READ, type SessionStatusPort } from "./native-plugin-session-status.js";
import { dispatchRunnerPorts, type RunnerHostPort, type RunnerActionStatus } from "./native-plugin-runner-dispatch.js";
import type {
  NativePluginHistoryUpdateLease,
  NativePluginHistoryUpdateRunner,
  NativePluginHistoryUpdates,
} from "./native-plugin-history-updates.js";
import type { NativePluginRuntimeGeneration } from "./native-plugin-runtime-contract.js";
import type { NativePluginHostPreferencesReader } from "./native-plugin-host-preferences.js";
import {
  createNativePluginLayeredConfig,
  type NativePluginLayeredConfigWorkspace,
} from "./native-plugin-layered-config.js";
import { readNativePluginModelCatalog } from "./native-plugin-model-catalog.js";
import {
  readNativePluginManifestContributions,
  readNativePluginManifestUserConfig,
} from "./native-plugin-runtime-descriptor.js";
import {
  createNativePluginScopedFilePorts,
  type NativePluginWorkspaceFilesRead,
} from "./native-plugin-workspace-files.js";
import type { WorkspaceSectionReadCapability } from "./native-plugin-settings-actions.js";
import { getNativePluginSettingsChangesPublisher } from "./native-plugin-settings-changes-publisher.js";

const PLUGIN_SETTINGS_CHANGED_EVENT = "plugin.settings.changed";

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
import {pluginExecutionCapabilities} from "@picode/shared";

export interface NativePluginRuntimeRunnerOwner {
  readonly hostId: string;
  readonly storageRoot: string;
  readonly env?: NodeJS.ProcessEnv | undefined;
  /**
   * 权威端口。除逐次复核绑定外，私有存储还要用它作为 `PluginSettingsOwner` 的 owner 端口：
   * `deliver` 在读取前后复核、`commit` 在准备与提交前复核，锁内再由私有存储复核一次。
   */
  readonly authority: Pick<
    NativePluginAuthority,
    "authorize" | "commit" | "deliver" | "verifyBinding"
  >;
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
  /**
   * 历史更新通知（3.3 增量切面）：由 server 装配的历史更新 owner 提供。
   *
   * 只有会话作用域、贡献声明了 `session.history.changed`、`session.read` 已授予且目录宣告可用时，
   * 才在 runner 建好后打开一份订阅；缺省时这条通道不接（面板照常工作，只是没有失效通知）。
   */
  historyUpdates?: NativePluginHistoryUpdatesPort;
  sessionStatus?: SessionStatusPort;
  /** 已授权的用户选区读口（`session.selection.read`）；缺省时该能力保持不可用。 */
  readSessionSelection?: NativePluginSessionSelectionReader;
  /** 已授权的内容读口（六个读授权各自一份绑定）；缺省时这些操作保持不可用。 */
  readSessionContent?: NativePluginSessionContentReader;
  /** 已提交的 Host 共享偏好快照读取（`app.settings.read`）；缺省时该能力保持不可用。 */
  readHostPreferences?: NativePluginHostPreferencesReader;
  readWorkspaceGit?: NativePluginSessionHistoryReader;
  readWorkspaceFiles?: NativePluginWorkspaceFilesRead;
  prefixChanges?:import("./native-plugin-gui-runners.js").NativePluginGuiRunnerPorts["prefixChanges"];
  /**
   * 插件私有存储（4.1）：只有工作区作用域 runner 可读写。
   *
   * 工作区来自 Host 装配（附件与实例），插件与帧都不能自报；插件 ID 取自已签发绑定。
   * 装配方给出工作区后，runner 用 owner 的 `storageRoot` 与权威端口装配设置 owner，
   * 读写都经它完成，runner 自己不持有第二份数据或授权状态。
   */
  pluginPrivateStorage?: NativePluginRuntimePrivateStorageWorkspace;
  pluginConfigWorkspace?: NativePluginLayeredConfigWorkspace;
  scopedWorkspaceTarget?: ScopedWorkspaceTarget;
  onWorkspaceFilesWritten?: () => void;
  decisions?: import("@picode/contracts").PluginDecisionStorePort;
  executions?:import("./native-plugin-session-executions.js").PluginSessionExecutions;
  modelGate?: NativePluginModelCompletionGate;
  /**
   * 能力是否已在公开目录宣告可用。缺省读公开目录；只有测试会注入以覆盖 `supported` 翻转前后的
   * 行为，生产路径不能借这个参数放宽任何能力。
   */
  capabilitySupported?(id: string): boolean;
  /** 测试可独立覆盖 staged 事件开关，生产读取公开目录。 */
  eventSupported?(id: string): boolean;
  /**
   * 区块读取面：每个已签发绑定一项。同一槽位可以有多条读授权（项目行：整份快照 + 显式分页），
   * 每一帧按自己的能力选定读口，互不代指。
   */
  workspaceSectionReads?: readonly {
    capability: WorkspaceSectionReadCapability;
    read(input: unknown, signal: AbortSignal): Promise<unknown>;
  }[];
}

/**
 * 私有存储的工作区：由实例装配给出（附件的真实工作区），不是插件参数。
 * 私有存储的命名空间键必须与绑定作用域一致，否则拒绝装配。
 */
export interface NativePluginRuntimePrivateStorageWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
}

/**
 * 历史更新通知的最小端口：只暴露「打开一份订阅」。
 * 序号空间、授权复核与背压都留在 owner 侧（见 `native-plugin-history-updates.ts`）。
 */
export interface CurrentObservation { readonly closed: boolean; release(): void; }
export type NativePluginHistoryUpdatesPort = Pick<NativePluginHistoryUpdates, "retain">;

export type {
  NativePluginHistoryUpdateLease,
  NativePluginHistoryUpdateRunner,
} from "./native-plugin-history-updates.js";

export const SESSION_HISTORY_CAPABILITY = "session.read";
/** 历史更新事件：只能由会话作用域、已授予 `session.read` 的 runner 订阅。 */
export const SESSION_HISTORY_CHANGED_EVENT = "session.history.changed";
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
  hasFileChanges():boolean;
  readonly runner: NativePluginUiRunner;
  readonly binding: NativePluginUiRunnerBinding;
  hasHistorySubscription(): boolean;
  hasStatusSubscription(): boolean;
  observeStatus(isCurrent:()=>boolean): Promise<CurrentObservation|undefined>;
  observeHistory(isCurrent: () => boolean): Promise<NativePluginHistoryUpdateLease | undefined>;
  inspectAction(capabilityId: string, routed: (action: NativePluginUiRunnerBinding["contribution"]["actions"][number]) => boolean): RunnerActionStatus;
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
    const [contributions, userConfig] = await Promise.all([
      readNativePluginManifestContributions({
        name: record.name,
        pluginId: input.pluginId,
        view,
      }),
      readNativePluginManifestUserConfig({
        name: record.name,
        pluginId: input.pluginId,
        view,
      }),
    ]);
    const contribution = contributions.find(
      (item) => item.id === input.contributionId && isPluginUiContribution(item),
    );
    if (!contribution || !isPluginUiContribution(contribution)) {
      throw runnerRejected(
        `Plugin contribution is not a declared UI entry: ${input.contributionId}`,
      );
    }
    return { contribution, userConfig };
  } finally {
    await view.release().catch(() => undefined);
  }
}

/**
 * 私有存储的入参形状：读只接受空对象，写只接受 `{ set?, clear? }`。
 *
 * 具体限额（键数、键长、值长、文档字节）由设置 owner 校验；这里只把帧的形状收窄到
 * 「不能夹带插件、工作区、作用域或路径」，多一个键就拒绝。
 */
function parsePrivateStorageReadInput(raw: unknown): boolean {
  if (raw === undefined) return true;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  return Object.keys(raw).length === 0 || (Object.keys(raw).length===1&&"version" in raw&&raw.version===2);
}

function parsePrivateStorageWriteInput(
  raw: unknown,
): { version?:2;expectedRevision?:string; clear: readonly string[]; set: PluginSettingsValueMap } | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some((key) => key !== "set" && key !== "clear" && !(input.version===2&&(key==="expectedRevision"||key==="version")))) return undefined;
  if(input.expectedRevision!==undefined&&(typeof input.expectedRevision!=="string"||!/^[a-f0-9]{64}$/u.test(input.expectedRevision)))return undefined;
  const set = input.set ?? {};
  if (typeof set !== "object" || set === null || Array.isArray(set)) return undefined;
  const clear = input.clear ?? [];
  if (!Array.isArray(clear) || clear.some((key) => typeof key !== "string" || key.length === 0)) {
    return undefined;
  }
  if (Object.keys(set).length === 0 && clear.length === 0) return undefined;
  return { ...(input.version===2?{version:2 as const}:{}),...(typeof input.expectedRevision==="string"?{expectedRevision:input.expectedRevision}:{}),clear: clear as readonly string[], set: set as PluginSettingsValueMap };
}

interface NativePluginPrivateStoragePorts {
  read?(input: unknown, signal: AbortSignal): Promise<unknown>;
  write?(input: unknown, signal: AbortSignal): Promise<unknown>;
}

/**
 * 插件私有存储的 runner 侧端口（task 4.1）。
 *
 * ```text
 * 子进程 hostRead/hostWrite 帧（无插件/工作区字段）
 *   → 本实例为 plugin.settings.read / write 签发的那份绑定
 *   → PluginSettingsOwner（唯一写入口）
 *       read  : authority.deliver（读前读后复核）
 *       write : authority.commit（准备前、提交前复核）+ 文件锁内再复核一次
 *   → <storageRoot>/data/<pluginId>/settings-private/<user|workspace 命名空间>
 * ```
 *
 * 目标（插件 ID + 工作区）全部来自装配：插件 ID 取自已签发绑定，工作区取自实例装配的附件工作区。
 * 私有存储只对工作区作用域开放：`plugin.settings.*` 的授权作用域就是工作区，别的作用域拿不到绑定。
 */
function createNativePluginPrivateStorage(input: {
  owner: NativePluginRuntimeRunnerOwner;
  scope: NativePluginUiRunnerBinding["scope"];
  workspace?: NativePluginRuntimePrivateStorageWorkspace;
  readBinding?: NativePluginBinding;
  writeBinding?: NativePluginBinding;
  changes?: ReturnType<typeof getNativePluginSettingsChangesPublisher>;
}): NativePluginPrivateStoragePorts | undefined {
  const { readBinding, workspace, writeBinding } = input;
  if (!workspace || (!readBinding && !writeBinding)) return undefined;
  if (input.scope.kind !== "workspace") return undefined;
  // 与附件、绑定共用同一套工作区 key 口径（身份优先，其次路径）。
  const assembledWorkspaceKey = workspaceKey(
    workspace.workspaceIdentity,
    workspace.workspacePath,
  );
  // 装配不一致时宁可不提供能力：写错命名空间比写不进去更糟。
  if (assembledWorkspaceKey !== input.scope.workspaceKey) {
    throw runnerRejected("Private storage workspace is not the binding workspace");
  }
  const pluginId = (readBinding ?? writeBinding)?.pluginId;
  if (!pluginId || (readBinding && readBinding.pluginId !== pluginId)) {
    throw runnerRejected("Private storage binding targets another plugin");
  }
  const target: PluginSettingsTarget = {
    pluginId,
    workspacePath: workspace.workspacePath,
    ...(workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
  };
  // runner 侧只装私有存储：配置值层与凭据层不在这条路径上，也不复制一份可写状态。
  const changes = input.changes;
  const owner = createPluginSettingsOwner<NativePluginBinding>({
    owner: input.owner.authority,
    storageRoot: input.owner.storageRoot,
    ...(changes && writeBinding ? { onPrivateStorageCommit: (commit) => changes.publish(commit) } : {}),
  });
  return {
    ...(readBinding
      ? {
          read: async (raw: unknown) => {
            if (!parsePrivateStorageReadInput(raw)) {
              throw new Error("Plugin private storage read takes no input");
            }
            const versioned=!!raw && typeof raw==="object" && "version" in raw && raw.version===2;
            const view = await owner.readPrivateStorage(readBinding, { scope: "workspace", target,...(versioned?{version:2}:{}) });
            // 只交插件自己的数据：身份与作用域不回给子进程。
            return { values: view.values,...(versioned?{revision:view.revision}:{}) };
          },
        }
      : {}),
    ...(writeBinding
      ? {
          write: async (raw: unknown) => {
            const parsed = parsePrivateStorageWriteInput(raw);
            if (!parsed) throw new Error("Plugin private storage write input is invalid");
            const receipt = await owner.writePrivateStorage(writeBinding, {
              version:parsed.version,expectedRevision:parsed.expectedRevision,clear: parsed.clear,
              scope: "workspace",
              target,
              values: parsed.set,
            });
            return { appliedKeys: receipt.appliedKeys, status: receipt.status,...(receipt.revision?{revision:receipt.revision}:{}) };
          },
        }
      : {}),
  };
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
  const primary = input.bindings.find((b) => b.scope.kind !== "app") ?? input.bindings[0];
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
    const isWorkspaceAppModelsRead =
      primary.scope.kind === "workspace" &&
      binding.scope.kind === "app" &&
      binding.target.family === "capability" &&
      binding.target.id === PLUGIN_UI_APP_MODELS_READ_CAPABILITY;
    // 同一插件、同一作用域、同一安装代次（仅 workspace 贡献允许附带只读 `app.models.read`）。
    if (
      binding.pluginId !== pluginId ||
      (!isWorkspaceAppModelsRead && pluginScopeKey(binding.scope) !== scopeKey) ||
      !sameGeneration(generation, binding)
    ) {
      throw runnerRejected("Native plugin UI runner bindings target another install or scope");
    }
    // 动作要求只能由同一个附件、同一次 owner 租约、同一次装配签发的绑定补上。
    if (
      binding.attachment.attachmentId !== primary.attachment.attachmentId ||
      binding.attachment.generation !== primary.attachment.generation ||
      (!isWorkspaceAppModelsRead &&
        (binding.lease.leaseId !== primary.lease.leaseId ||
          binding.lease.generation !== primary.lease.generation)) ||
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
  const { contribution, userConfig } = await captureDeclaredContribution({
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
  if (
    contribution.scope !== "workspace" &&
    input.bindings.some(
      (b) => b.scope.kind === "app" && pluginScopeKey(b.scope) !== scopeKey,
    )
  ) {
    throw runnerRejected("Cross-scope app.models.read is only permitted on workspace contributions");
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
  const filesWriteBinding = primary.scope.kind === "workspace" && grantedCapabilities.includes(PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY)
    ? byCapability.get(PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY)
    : undefined;
  const readFiles = input.readWorkspaceFiles;
  const scopedFileTarget =
    input.scopedWorkspaceTarget ?? input.pluginConfigWorkspace ?? input.pluginPrivateStorage;
  const scopedFilePorts = createNativePluginScopedFilePorts({
    authority: input.owner.authority,
    ...(readFiles ? { legacyRead: readFiles } : {}),
    ...(input.onWorkspaceFilesWritten ? { onWorkspaceFilesWritten: input.onWorkspaceFilesWritten } : {}),
    ...(filesBinding ? { readBinding: filesBinding } : {}),
    ...(contribution.capabilityConstraints?.[PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY]?.pathPrefixes
      ? {
          readPrefixes:
            contribution.capabilityConstraints[PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY]
              .pathPrefixes,
        }
      : {}),
    storageRoot: input.owner.storageRoot,
    ...(scopedFileTarget ? { target: scopedFileTarget } : {}),
    ...(filesWriteBinding ? { writeBinding: filesWriteBinding } : {}),
    ...(contribution.capabilityConstraints?.[PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY]?.pathPrefixes
      ? {
          writePrefixes:
            contribution.capabilityConstraints[PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY]
              .pathPrefixes,
        }
      : {}),
  });
  const observed=filesBinding&&scopedFileTarget&&contribution.subscriptions.includes("workspace.files.changed")&&
    (input.eventSupported?.("workspace.files.changed")??getPluginUiEvent("workspace.files.changed")?.supported)&&input.prefixChanges?
    createBoundFileChanges({binding:filesBinding,workspace:scopedFileTarget,prefixes:contribution.capabilityConstraints?.["workspace.files.read"]?.pathPrefixes,
      verify:()=>input.owner.authority.verifyBinding(filesBinding),request:input.prefixChanges}):undefined;
  const readScopedFiles=scopedFilePorts.read&&((raw:unknown,signal:AbortSignal)=>typeof raw==="object"&&raw!==null&&"op" in raw&&raw.op==="changes"?
    observed?.read(raw,signal)??Promise.resolve({kind:"unavailable"}):scopedFilePorts.read!(raw,signal));
  const writeScopedFiles = scopedFilePorts.write;
  const sectionReads = new Map<string, { binding: NativePluginBinding; read(input: unknown, signal: AbortSignal): Promise<unknown> }>();
  if (primary.scope.kind === "workspace") {
    for (const entry of input.workspaceSectionReads ?? []) {
      if (!grantedCapabilities.includes(entry.capability)) continue;
      const binding = byCapability.get(entry.capability);
      if (binding) sectionReads.set(entry.capability, { binding, read: entry.read });
    }
  }
  const settingsBinding = byCapability.get(HOST_SETTINGS_READ_CAPABILITY);
  const capabilitySupported =
    input.capabilitySupported ?? ((id: string) => getPluginUiCapability(id)?.supported === true);
  // 私有存储两条方向各自按公开目录判定：已签发绑定、已批准授权都不能绕过 `supported: false`。
  // 未宣告可用就不装对应读写端口，帧只能拿到 `denied`，不会落到任何命名空间。
  const privateStorageReadBinding =
    capabilitySupported(PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY) &&
    grantedCapabilities.includes(PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY)
      ? byCapability.get(PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY)
      : undefined;
  const privateStorageWriteBinding =
    capabilitySupported(PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY) &&
    grantedCapabilities.includes(PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY)
      ? byCapability.get(PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY)
      : undefined;
  const eventSupported =
    input.eventSupported ?? ((id: string) => getPluginUiEvent(id)?.supported === true);
  const privateStorageChanges =
    input.pluginPrivateStorage &&
    primary.scope.kind === "workspace" &&
    (privateStorageReadBinding || privateStorageWriteBinding) &&
    eventSupported(PLUGIN_SETTINGS_CHANGED_EVENT)
      ? getNativePluginSettingsChangesPublisher(input.owner)
      : undefined;
  const privateStorage = createNativePluginPrivateStorage({
    changes: privateStorageChanges,
    owner: input.owner,
    ...(input.pluginPrivateStorage ? { workspace: input.pluginPrivateStorage } : {}),
    readBinding: privateStorageReadBinding,
    scope: primary.scope,
    writeBinding: privateStorageWriteBinding,
  });
  const readPrivateStorage = privateStorage?.read;
  const writePrivateStorage = privateStorage?.write;
  const configReadBinding =
    capabilitySupported(PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY) &&
    grantedCapabilities.includes(PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY)
      ? byCapability.get(PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY)
      : undefined;
  const configWriteBinding =
    capabilitySupported(PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY) &&
    grantedCapabilities.includes(PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY)
      ? byCapability.get(PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY)
      : undefined;
  const layeredConfigWorkspace = input.pluginConfigWorkspace ?? input.pluginPrivateStorage;
  const layeredConfig = createNativePluginLayeredConfig({
    authority: input.owner.authority,
    ...(input.owner.env ? { env: input.owner.env } : {}),
    readBinding: configReadBinding,
    scope: primary.scope,
    storageRoot: input.owner.storageRoot,
    ...(userConfig ? { userConfig } : {}),
    ...(layeredConfigWorkspace ? { workspace: layeredConfigWorkspace } : {}),
    writeBinding: configWriteBinding,
  });
  const readLayeredConfig = layeredConfig?.read;
  const writeLayeredConfig = layeredConfig?.write;
  const modelBinding =
    (primary.scope.kind === "app" || primary.scope.kind === "workspace") &&
    grantedCapabilities.includes(PLUGIN_UI_APP_MODELS_READ_CAPABILITY)
      ? byCapability.get(PLUGIN_UI_APP_MODELS_READ_CAPABILITY)
      : undefined;
  const modelCompleteBinding =
    primary.scope.kind === "workspace" &&
    capabilitySupported(PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY) &&
    grantedCapabilities.includes(PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY)
      ? byCapability.get(PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY)
      : undefined;
  const modelGate = input.modelGate ?? new NativePluginModelCompletionGate();
  const writeModelComplete = modelCompleteBinding
    ? async (payload: unknown, signal: AbortSignal): Promise<unknown> => {
        const scopeWorkspaceKey = modelCompleteBinding.scope.workspaceKey ?? "";
        try {
          const res = await modelGate.execute({
            attachmentId: modelCompleteBinding.attachment.attachmentId,
            authorize: () => {
              input.owner.authority.verifyBinding(modelCompleteBinding);
            },
            pluginId,
            request: payload,
            signal,
            workspaceKey: scopeWorkspaceKey,
          });
          return { status: "ok", ...res };
        } catch (error) {
          if (
            error instanceof NativePluginModelCompleteError &&
            (error.code === "concurrency_limit" ||
              error.code === "rate_limited" || ["invalid_output","invalid_schema","unsupported_model"].includes(error.code) ||
              error.code === "model_error")
          ) {
            input.owner.authority.verifyBinding(modelCompleteBinding);
            return { status: "rejected", code: error.code, message: error.message };
          }
          throw error;
        }
      }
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
  // 派发与查询共用同一份已装配处理器；目录、已授权绑定都不能替代端口本身。
  const reads = new Map<string, RunnerHostPort>();
  const writes = new Map<string, RunnerHostPort>();
  const guarded = (b: NativePluginBinding, read: RunnerHostPort): RunnerHostPort => async (payload, signal) => {
    input.owner.authority.verifyBinding(b);
    const result = await read(payload, signal);
    input.owner.authority.verifyBinding(b);
    return result;
  };
  if (historyBinding && readHistory) reads.set(SESSION_HISTORY_CAPABILITY, (raw, sig) => readHistory(historyBinding, raw, sig));
  const statusBinding = byCapability.get(STATUS_READ);
  const status = boundStatusAccess(input.sessionStatus,statusBinding,()=>input.owner.authority.verifyBinding(statusBinding!));
  if (status) reads.set(STATUS_READ,status.read);
  let statusLease:CurrentObservation|undefined;
  let statusTransition = Promise.resolve();
  if (selectionBinding && readSelection) reads.set(SESSION_SELECTION_CAPABILITY, guarded(selectionBinding, (raw, sig) => readSelection(selectionBinding, raw, sig)));
  if (readSettings) reads.set(HOST_SETTINGS_READ_CAPABILITY, readSettings);
  if (readPrivateStorage) reads.set(PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY, readPrivateStorage);
  if (readLayeredConfig) reads.set(PLUGIN_UI_PLUGIN_CONFIG_READ_CAPABILITY, readLayeredConfig);
  if (modelBinding) reads.set(PLUGIN_UI_APP_MODELS_READ_CAPABILITY, guarded(modelBinding, readNativePluginModelCatalog));
  if (gitBinding && readGit) reads.set(PLUGIN_GIT_READ_CAPABILITY, guarded(gitBinding, (raw, sig) => readGit(gitBinding, raw, sig)));
  if (readScopedFiles) reads.set(PLUGIN_UI_WORKSPACE_FILES_READ_CAPABILITY, readScopedFiles);
  for (const [id, entry] of sectionReads) reads.set(id, guarded(entry.binding, entry.read));
  if (readContent) {
    for (const [id, b] of contentBindings) reads.set(id, guarded(b, (raw, sig) => readContent(b, raw, sig)));
  }
  if (writePrivateStorage) writes.set(PLUGIN_UI_PLUGIN_SETTINGS_WRITE_CAPABILITY, writePrivateStorage);
  if (writeLayeredConfig) writes.set(PLUGIN_UI_PLUGIN_CONFIG_WRITE_CAPABILITY, writeLayeredConfig);
  if (writeScopedFiles) writes.set(PLUGIN_UI_WORKSPACE_FILES_WRITE_CAPABILITY, writeScopedFiles);
  if (writeModelComplete) writes.set(PLUGIN_UI_APP_MODELS_COMPLETE_CAPABILITY, writeModelComplete);
  if(input.decisions && primary.scope.kind==="workspace" && scopedFileTarget && !("remoteSessionId" in scopedFileTarget && scopedFileTarget.remoteSessionId)){
    for(const id of [DECISION_READ,DECISION_WRITE]){
      const b=byCapability.get(id);
      if(!b||!capabilitySupported(id)||!grantedCapabilities.includes(id)||b.scope.kind!=="workspace"||!b.scope.workspaceKey || (scopedFileTarget.workspaceIdentity?.trim()||scopedFileTarget.workspacePath)!==b.scope.workspaceKey)continue;
      const dest=id===DECISION_READ?reads:writes;
      const owner=installedOwnerKey({...b,workspaceKey:b.scope.workspaceKey});
      dest.set(id,async(raw,signal)=>{
        const q=pluginDecisionRequestSchema.safeParse(raw);
        if(!q.success||((q.data.op==="get"||q.data.op==="list")!==(id===DECISION_READ)))return {kind:"invalid_request"};
        const verify=()=>{signal.throwIfAborted();input.owner.authority.verifyBinding(b);};
        const reply=await input.decisions!.request(owner,q.data,verify);verify();return reply;
      });
    }
  }
  if(input.executions && primary.scope.kind==="workspace" && scopedFileTarget && !('remoteSessionId' in scopedFileTarget && scopedFileTarget.remoteSessionId) && (scopedFileTarget.workspaceIdentity?.trim()||scopedFileTarget.workspacePath)===primary.scope.workspaceKey){
    const {workspacePath}=scopedFileTarget;
    for(const id of new Set(Object.values(pluginExecutionCapabilities))){
      const b=byCapability.get(id);
      if(!b||!capabilitySupported(id)||!grantedCapabilities.includes(id)||b.scope.kind!=="workspace"||!b.scope.workspaceKey)continue;
      const port=id==="session.execution.read"?reads:writes;
      const workspaceKey=b.scope.workspaceKey;
      port.set(id,(raw,signal,selection)=>input.executions!.request(id,raw,{pluginId,workspacePath,installIdentity:b.installIdentity,installDigest:b.installDigest,workspaceKey,contributionId:contribution.id,selection,verify:()=>{signal.throwIfAborted();input.owner.authority.verifyBinding(b);}},signal));
    }
  }
  const hostRead = dispatchRunnerPorts(reads);
  const hostWrite = dispatchRunnerPorts(writes);
  const runner = new NativePluginUiRunner({
    authority,
    binding,
    resources,
    ...(hostRead ? { hostRead } : {}),
    ...(hostWrite ? { hostWrite } : {}),
    ...(input.options ? { options: input.options } : {}),
  });

  const releasePrivateStorageChanges =
    privateStorageChanges &&
    readPrivateStorage &&
    primary.scope.kind === "workspace" &&
    primary.scope.workspaceKey &&
    contribution.subscriptions.includes(PLUGIN_SETTINGS_CHANGED_EVENT)
      ? privateStorageChanges.attach(
          { pluginId, workspaceKey: primary.scope.workspaceKey },
          () => authority.verify(binding, { capabilities: [PLUGIN_UI_PLUGIN_SETTINGS_READ_CAPABILITY] }),
          (onClose) => runner.watchHostPluginSettingsChanges({ eventSupported, onClose }),
        )
      : undefined;

  /**
   * 历史更新通知：只有会话作用域、贡献声明了该事件、`session.read` 已授予，并且装配方接入了
   * owner 时才打开订阅。冷会话与未宣告可用都由 owner 回答 `undefined`，这里不另立判定。
   * 打开失败（撤权、换代、事件未宣告）只关闭这条通道：动作与其它读取不受影响。
   */
  let historyLease: NativePluginHistoryUpdateLease | undefined;
  let historyTransition = Promise.resolve();
  let disposed = false;
  function observeHistory(isCurrent: () => boolean) {
    const current = () => !disposed && isCurrent();
    // 撤挂和重挂可交错；先归还旧握手，再开同一 runner 的唯一历史通道。
    const next = historyTransition.then(async () => {
      if (!current() || !input.historyUpdates || !readHistory || !historyBinding || primary.scope.kind !== "session" ||
          contribution.scope !== "session" || !contribution.subscriptions.includes(SESSION_HISTORY_CHANGED_EVENT) ||
          !grantedCapabilities.includes(SESSION_HISTORY_CAPABILITY)) return undefined;
      if (historyLease && !historyLease.closed) return historyLease;
      const opened = await input.historyUpdates.retain({ binding: historyBinding, runner, isCurrent: current }).catch(() => undefined);
      if (!current()) { opened?.release(); return undefined; }
      return (historyLease = opened);
    });
    historyTransition = next.then(() => {}, () => {});
    return next;
  }

  return {
    binding,
    hasFileChanges:()=>!!observed?.available(),
    observeHistory,
    observeStatus(isCurrent) {
      const current = () => !disposed && isCurrent();
      const next = statusTransition.then(async () => {
        if (!current()) return;
        if (statusLease && !statusLease.closed) return statusLease;
        const opened = await status?.observe(runner,current);
        if (!current()) {opened?.release(); return;}
        return (statusLease=opened);
      });
      statusTransition = next.then(()=>{},()=>{});
      return next;
    },
    hasStatusSubscription() {
      if (!statusBinding || !statusLease || statusLease.closed) return false;
      try { input.owner.authority.verifyBinding(statusBinding); return true; } catch { return false; }
    },
    hasHistorySubscription() {
      if (!historyLease || historyLease.closed || !historyBinding) return false;
      try { input.owner.authority.verifyBinding(historyBinding); return true; } catch { return false; }
    },
    inspectAction(capabilityId, routed) {
      if (!reads.has(capabilityId) && !writes.has(capabilityId)) return "unsupported_route";
      let status: RunnerActionStatus = "unsupported_route";
      for (const action of contribution.actions) {
        if (!action.requires.includes(capabilityId) || !routed(action)) continue;
        try {
          authority.verify(binding, { capabilities: action.requires });
        } catch {
          if (status !== "gesture_required") status = "not_granted";
          continue;
        }
        if (!action.gesture) return "available";
        status = "gesture_required";
      }
      return status;
    },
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
    dispose: async () => {
      // 先释放更新订阅再停子进程：之后的 `publish` 不再向已关闭的 runner 交付。
      releasePrivateStorageChanges?.();await observed?.close();
      disposed = true;
      historyLease?.release(); statusLease?.release();
      await runner.dispose();
      await Promise.all([historyTransition,statusTransition]);
    },
    runner,
  };
}
