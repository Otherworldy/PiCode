import {createHash, randomUUID } from "node:crypto";
import { createConfig, resolvePath } from "@picode/adapters/config";
import {
  getPluginInstallView,
  invalidatePluginInstallView,
  listInstalledPluginRecords,
  resolveCapabilitySourceKind,
  type InstalledPluginRecord,
} from "@picode/adapters/plugins";
import {
  isCapabilitySourceEligible,
  isPluginModeContribution,
  isPluginUiContribution,
  ZCODE_OFFICIAL_PLUGIN_MARKETPLACE,
  type Logger,
  type PluginContribution,
  type PluginToolLabelEntry,
} from "@picode/contracts";
import type { NativePluginBinding } from "@picode/pi-host";
import { DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS } from "../app/official-plugin-definitions.js";
import { getCliStorageRoot, getPluginStorageRoot } from "../app/paths.js";
import { resolveZCodePlugins } from "../plugins.js";
import {
  readNativePluginManifestContributions,
  readNativePluginManifestPiExtensions,
  readNativePluginManifestToolLabels,
} from "./native-plugin-runtime-descriptor.js";
import {
  type NativePluginRuntimeGeneration,
  type NativePluginRuntimeGenerationLease,
} from "./native-plugin-runtime-contract.js";

/**
 * 装配代次存储：按（工作区, 插件）登记不可变安装副本租约（从运行时授权 owner 拆出）。
 *
 * 只保存代次与副本租约，不保存授权：绑定复核仍每次重读安装记录与授权库存，所以撤销、
 * 重装与换代不需要重载会话。装配串行执行，一个工作区一次只协调自己的代次——别的工作区
 * 既不算已装配，也不会因本工作区停用而丢失权限。
 */
export interface PreparedNativePluginGeneration extends NativePluginRuntimeGenerationLease {
  assemblyId: string;
  commandNamespace:string;
  pluginId: string;
  workspaceKey: string;
  piExtensions: readonly string[];
  toolLabels?: Readonly<Record<string, PluginToolLabelEntry>>;
}

export interface NativePluginRuntimeGenerationStoreOptions {
  storageRoot: string;
  env?: NodeJS.ProcessEnv;
  logger?: Logger;
  /** owner 进程已关闭：装配不再登记新代次。 */
  isDisposed: () => boolean;
  /** 占工作区 owner 租约：租约归 owner，存储不另存一份。 */
  ensureWorkspaceLease: (workspaceKey: string) => void;
  /** 本工作区重新装配发现先前代次已禁用/卸载并退休时通知 owner 清理 runner/job/活跃模式。 */
  onGenerationRemoved?: (input: { pluginId: string; workspaceKey: string }) => void;
}

/** 装配代次按（工作区, 插件）登记：同一 Host 上各工作区互不覆盖。 */
export function namespaceForRecord(record:InstalledPluginRecord,installIdentity:string){
  const provenance=record.commandOrigin&&/^[0-9a-f]{64}$/u.test(record.commandOrigin)?["origin",record.commandOrigin]:["generation",installIdentity];
  return createHash("sha256").update(JSON.stringify([record.marketplace,record.name,provenance])).digest("hex");
}
function generationKey(workspaceKey: string, pluginId: string): string {
  return `${workspaceKey}\u0000${pluginId}`;
}

/**
 * 绑定所属的工作区。`app` 是 Host 级作用域，不携带工作区 key，装配归属仍取认证过的附件：
 * Host 级授权不能让人从没装配该插件的工作区借到安装代次。
 */
export function bindingWorkspaceKey(binding: NativePluginBinding): string {
  return binding.scope.kind === "app"
    ? binding.attachment.workspaceKey
    : (binding.scope.workspaceKey ?? binding.attachment.workspaceKey);
}

type PreparationResult = "ready" | "partial" | "unavailable";

export class NativePluginRuntimeGenerations {
  private readonly generations = new Map<string, PreparedNativePluginGeneration>();
  private readonly preparing = new Map<
    string,
    { workspacePath: string; result: Promise<PreparationResult> }
  >();
  private prepareQueue: Promise<void> = Promise.resolve();

  constructor(private readonly options: NativePluginRuntimeGenerationStoreOptions) {}

  /** 启动、目录和会话共用同一工作区的在途装配。 */
  prepare(input: { workspaceKey: string; workspacePath: string }): Promise<PreparationResult> {
    const current = this.preparing.get(input.workspaceKey);
    if (current?.workspacePath === input.workspacePath) return current.result;
    const result = this.prepareQueue
      .catch(() => undefined)
      .then(() => this.prepareNow(input))
      .catch((error: unknown) => {
        this.options.logger?.warn("native plugin runtime assembly failed", {
          workspaceKey: input.workspaceKey,
          error: error instanceof Error ? error.message : String(error),
        });
        return "unavailable" as const;
      })
      .finally(() => {
        if (this.preparing.get(input.workspaceKey)?.result === result) {
          this.preparing.delete(input.workspaceKey);
        }
      });
    this.preparing.set(input.workspaceKey, { workspacePath: input.workspacePath, result });
    this.prepareQueue = result.then(() => undefined);
    return result;
  }

  /** 只等待已经入队的装配，不启动新会话或重新读取工作区配置。 */
  waitForAssembly(): Promise<void> {
    return this.prepareQueue;
  }

  /** 已登记代次的只读快照；不核对安装是否仍是当前代次。 */
  get(workspaceKey: string, pluginId: string): PreparedNativePluginGeneration | undefined {
    return this.generations.get(generationKey(workspaceKey, pluginId));
  }

  /**
   * 安装记录被删、安装实例换代或安装根换掉时退休该代次并返回 `undefined`：
   * 读取立即失败，副本在最后一个租约归还后删除。
   */
  current(workspaceKey: string, pluginId: string): PreparedNativePluginGeneration | undefined {
    const key = generationKey(workspaceKey, pluginId);
    const generation = this.generations.get(key);
    if (!generation) return undefined;
    try {
      generation.view.assertCurrent();
      return generation;
    } catch {
      this.retire(key);
      return undefined;
    }
  }

  /** 某工作区全部当前代次；过期代次先退休，不返回半失效的副本。 */
  listCurrent(workspaceKey: string): PreparedNativePluginGeneration[] {
    const current: PreparedNativePluginGeneration[] = [];
    for (const [key, generation] of Array.from(this.generations)) {
      if (generation.workspaceKey !== workspaceKey) continue;
      try {
        generation.view.assertCurrent();
        current.push(generation);
      } catch {
        this.retire(key);
      }
    }
    return current;
  }

  /** 当前登记代次的只读快照；用于诊断与「是否还是同一代视图」的判断。 */
  snapshot(workspaceKey: string, pluginId: string): NativePluginRuntimeGeneration | undefined {
    const generation = this.generations.get(generationKey(workspaceKey, pluginId));
    if (!generation) return undefined;
    return {
      copyId: generation.copyId,
      installDigest: generation.installDigest,
      installIdentity: generation.installIdentity,
      viewId: generation.viewId,
    };
  }

  assemblyId(workspaceKey: string, pluginId: string): string | undefined {
    return this.generations.get(generationKey(workspaceKey, pluginId))?.assemblyId;
  }

  /** 某个已签发绑定所属的装配代次：装配工作区按绑定的作用域与附件推导。 */
  snapshotForBinding(binding: NativePluginBinding): NativePluginRuntimeGeneration | undefined {
    return this.snapshot(bindingWorkspaceKey(binding), binding.pluginId);
  }

  /** 后续读取排在当前装配之后，重新读取安装和工作区配置。 */
  forgetPreparation(workspaceKey?: string): void {
    if (workspaceKey === undefined) this.preparing.clear();
    else this.preparing.delete(workspaceKey);
  }

  /** 撤销、卸载、重导入或会话重载后的失效：与装配串行排队，避免与在途 prepare 交错覆盖。 */
  invalidate(pluginIds?: readonly string[], workspaceKey?: string): Promise<void> {
    this.forgetPreparation(workspaceKey);
    const run = this.prepareQueue
      .catch(() => undefined)
      .then(() => this.invalidateNow(pluginIds, workspaceKey));
    this.prepareQueue = run;
    return run;
  }

  private async invalidateNow(pluginIds?: readonly string[], workspaceKey?: string): Promise<void> {
    const targets = pluginIds ? new Set(pluginIds) : undefined;
    const releases: Array<Promise<void>> = [];
    const invalidated = new Set<string>();
    const stillActive = new Set<string>();
    for (const [key, generation] of Array.from(this.generations)) {
      if (targets && !targets.has(generation.pluginId)) {
        stillActive.add(generation.pluginId);
        continue;
      }
      if (workspaceKey !== undefined && generation.workspaceKey !== workspaceKey) {
        stillActive.add(generation.pluginId);
        continue;
      }
      this.generations.delete(key);
      releases.push(generation.view.release());
      if (workspaceKey === undefined && !invalidated.has(generation.pluginId)) {
        invalidated.add(generation.pluginId);
        releases.push(invalidatePluginInstallView(this.options.storageRoot, generation.pluginId));
      }
    }
    // 仅当整 Host 上已无任意工作区持有该插件代次时才淘汰共享安装视图缓存。
    if (workspaceKey === undefined) {
      for (const pluginId of targets ?? []) {
        if (invalidated.has(pluginId) || stillActive.has(pluginId)) continue;
        invalidated.add(pluginId);
        releases.push(invalidatePluginInstallView(this.options.storageRoot, pluginId));
      }
    }
    await Promise.allSettled(releases);
  }

  /** 进程退出：归还全部副本租约并退休本 Host 捕获的私有副本（幂等）。 */
  releaseAll(): Promise<void> {
    const releases: Array<Promise<void>> = [];
    const invalidated = new Set<string>();
    for (const [key, generation] of Array.from(this.generations)) {
      this.generations.delete(key);
      // 先退休缓存副本，再归还最后一个租约，删除才能真的发生。
      if (!invalidated.has(generation.pluginId)) {
        invalidated.add(generation.pluginId);
        releases.push(invalidatePluginInstallView(this.options.storageRoot, generation.pluginId));
      }
      releases.push(generation.view.release());
    }
    return Promise.allSettled(releases).then(() => undefined);
  }

  private async prepareNow(input: {
    workspaceKey: string;
    workspacePath: string;
  }): Promise<PreparationResult> {
    if (this.options.isDisposed()) return "unavailable";
    // 同一 Host 只认自己那份插件存储根：工作区解析出别的根时不装配，也不跨根读授权。
    const configResult = createConfig({
      env: this.options.env,
      workingDirectory: input.workspacePath,
    });
    const workspaceRoot = getPluginStorageRoot(getCliStorageRoot(resolvePath(configResult.config.storage.dir)));
    if (workspaceRoot !== this.options.storageRoot) {
      this.options.logger?.warn("native plugin runtime storage root mismatch", {
        hostRoot: this.options.storageRoot,
        workspaceRoot,
      });
      return "unavailable";
    }
    this.options.ensureWorkspaceLease(input.workspaceKey);
    const outcome = resolveZCodePlugins({
      configResult,
      env: this.options.env,
      logger: this.options.logger,
      pluginStorageRoot: this.options.storageRoot,
      workingDirectory: input.workspacePath,
    });
    // 受信、启用的 UI 插件可准备私有副本；对外签发仍由每次请求的当前授权决定。
    const records = new Map<string, InstalledPluginRecord>(
      listInstalledPluginRecords(this.options.storageRoot).map((record) => [record.id, record]),
    );
    // 发现结果只回答「这个工作区启用哪些插件、来源是否受信」；贡献快照后面从不可变副本读。
    // 自通信原生 GUI 与同包 piExtensions 不要求预先拥有宿主业务能力授权。
    const assembled = new Map<string, InstalledPluginRecord>();
    for (const plugin of outcome.plugins) {
      if (!plugin.enabled) continue;
      const contributions = (plugin.contributions ?? []).filter(
        (entry) => isPluginUiContribution(entry) || isPluginModeContribution(entry),
      );
      const hasPiExt = (plugin.piExtensions?.length ?? 0) > 0;
      if (contributions.length === 0 && !hasPiExt) continue;
      const record = records.get(plugin.id);
      if (!record) continue;
      if (
        !isCapabilitySourceEligible(
          resolveCapabilitySourceKind(record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE),
        )
      ) {
        continue;
      }
      assembled.set(plugin.id, record);
    }
    // 只退休本工作区不再装配的代次：别的工作区的代次不属于这次装配。
    for (const [key, generation] of Array.from(this.generations)) {
      if (generation.workspaceKey !== input.workspaceKey) continue;
      if (assembled.has(generation.pluginId)) continue;
      this.retire(key);
      this.options.onGenerationRemoved?.({
        pluginId: generation.pluginId,
        workspaceKey: input.workspaceKey,
      });
    }
    // 安装根或清单损坏时，发现阶段可能直接跳过整个包，不能把它当成已停用。
    const config = configResult.config.plugins;
    const discoveredIds = new Set(outcome.plugins.map((plugin) => plugin.id));
    let failed = false;
    for (const record of records.values()) {
      const enabled = config.enabledPlugins[record.id] ?? DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS.has(record.id);
      if (!config.enabled || !enabled || discoveredIds.has(record.id) ||
        config.suppressedBuiltins.includes(record.id) ||
        !isCapabilitySourceEligible(resolveCapabilitySourceKind(record, ZCODE_OFFICIAL_PLUGIN_MARKETPLACE))) continue;
      failed = true;
      this.options.logger?.warn("native plugin install not discovered", {
        workspaceKey: input.workspaceKey,
        pluginId: record.id,
      });
    }
    for (const [pluginId, record] of assembled) {
      if (this.options.isDisposed()) return "unavailable";
      try {
        await this.ensureGeneration({ pluginId, record, workspaceKey: input.workspaceKey });
      } catch (error) {
        // 链接、越界、超限或安装已换代：这一份安装不装配，等下一次装配重试。
        failed = true;
        this.options.logger?.warn("native plugin install view unavailable", {
          workspaceKey: input.workspaceKey,
          error: error instanceof Error ? error.message : String(error),
          pluginId,
        });
      }
    }
    if (this.options.isDisposed()) return "unavailable";
    // 重装会摘除旧副本并把新副本插到 Map 末尾；一次装配结算时按本轮发现顺序发布。
    for (const pluginId of assembled.keys()) {
      const key = generationKey(input.workspaceKey, pluginId);
      const generation = this.generations.get(key);
      if (!generation) continue;
      this.generations.delete(key);
      this.generations.set(key, generation);
    }
    return failed ? "partial" : "ready";
  }

  /**
   * 捕获或沿用一代安装视图。贡献声明只从该视图副本里的受管清单读取，不采用可变的发现
   * 结果；同一副本仍在当前安装代次上时沿用已捕获的声明，不按下次发现结果覆盖。
   */
  private async ensureGeneration(input: {
    pluginId: string;
    record: InstalledPluginRecord;
    workspaceKey: string;
  }): Promise<void> {
    const key = generationKey(input.workspaceKey, input.pluginId);
    const existing = this.generations.get(key);
    if (existing) {
      try {
        existing.view.assertCurrent();
        return;
      } catch {
        this.retire(key);
      }
    }
    const view = await getPluginInstallView({
      pluginId: input.pluginId,
      storageRoot: this.options.storageRoot,
    });
    let registered = false;
    try {
      if (this.options.isDisposed()) return;
      const contributions = await readNativePluginManifestContributions({
        name: input.record.name,
        pluginId: input.pluginId,
        view,
      });
      const piExtensions = await readNativePluginManifestPiExtensions({
        name: input.record.name,
        pluginId: input.pluginId,
        view,
      });
      const toolLabels = await readNativePluginManifestToolLabels({
        name: input.record.name,
        pluginId: input.pluginId,
        view,
      });
      if (
        this.options.isDisposed() ||
        (!contributions.some(isPluginUiContribution) &&
          !contributions.some(isPluginModeContribution) &&
          piExtensions.length === 0)
      ) {
        return;
      }
      this.generations.set(key, {
        assemblyId: randomUUID(),
        commandNamespace:namespaceForRecord(input.record,view.installIdentity),
        contributions,
        copyId: view.copyId,
        installDigest: view.installDigest,
        installIdentity: view.installIdentity,
        piExtensions,
        ...(Object.keys(toolLabels).length > 0 ? { toolLabels } : {}),
        pluginId: input.pluginId,
        view,
        viewId: view.viewId,
        workspaceKey: input.workspaceKey,
      });
      registered = true;
    } finally {
      // 没登记成代次就必须归还租约，否则副本会因残留租约无法删除。
      if (!registered) await view.release();
    }
  }

  /** 退休一代视图：同步摘除（读取立即失败），副本在最后一个租约归还后删除。 */
  private retire(key: string): void {
    const generation = this.generations.get(key);
    if (!generation) return;
    this.generations.delete(key);
    void generation.view.release().catch(() => undefined);
  }

  /** 某工作区的当前贡献声明快照，供只读投影使用；不暴露副本与租约。 */
  listContributions(workspaceKey: string): Array<{
    commandNamespace:string;
    pluginId: string;
    contributions: readonly PluginContribution[];
    piExtensions: readonly string[];
    toolLabels?: Readonly<Record<string, PluginToolLabelEntry>>;
    viewId: string;
  }> {
    return this.listCurrent(workspaceKey).map(
      ({ contributions, piExtensions, pluginId, toolLabels, viewId,commandNamespace }) => ({
        commandNamespace,
        contributions,
        piExtensions,
        pluginId,
        ...(toolLabels ? { toolLabels } : {}),
        viewId,
      }),
    );
  }
}
