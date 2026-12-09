import { randomBytes, randomUUID } from "node:crypto";
import {
  getPluginUiCapability,
  PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY,
  PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY,
} from "@picode/contracts";
import { workspaceKey, type NativePluginBinding } from "@picode/pi-host";
import { attachmentIdFor, isUnsupportedNativePluginScope } from "./native-plugin-attachment.js";
import type { ZCodeNativePluginPageQueryApiParams, ZCodeNativePluginApiAvailability } from "@picode/shared";
import {PageResourceRequests,resourceEvidence} from "./native-plugin-page-resources.js";
import {PageToolInteractions} from "./native-plugin-page-interactions.js";
import type {ToolInteractionMount} from "@picode/pi-host";
import {PageDecisionOffers, decisionUnavailable} from "./native-plugin-page-decisions.js";
import { inspectPageApi } from "./native-plugin-page-api.js";
import { NativePluginPageAssetResolver } from "./native-plugin-page-assets.js";
import {
  listPluginSettingsPages,
  runConfigureSettingsPage,
  runOpenSettingsPage,
  type SettingsPageOperation,
} from "./native-plugin-page-settings-ops.js";
import {
  boundLimit,
  collectPageCandidates,
  displayScope,
  displayTarget,
  failure,
  instanceErrorCode,
  isAttachedInstance,
  isSettingsCommand,
  pageHandle,
  parseClientInput,
  parseCloseInput,
  parseOpenInput,
  parseReadInput,
  parseReadPreviewInput,
  parseRegisterPreviewInput,
  sameToken,
  withTemporaryBinding,
} from "./native-plugin-page-helpers.js";
import {
  canUseUntrustedHtmlPreviewIntent,
  canUseWorkspaceFileIntent,
  closePageSettingsLease,
  copyTextIntents,
  declaresPageCapability,
  dispatchPageSettingsLease,
  subscribePageSettingsLease,
  verifyPageSettingsLease,
} from "./native-plugin-page-intents.js";
import {
  clearInstanceHtmlPreviews,
  readInstanceHtmlPreview,
  registerInstanceHtmlPreview,
} from "./native-plugin-page-previews.js";
import {
  NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS,
  type NativePluginPageAssetOutcome,
  type NativePluginPageClientInput,
  type NativePluginPageCloseOutcome,
  type NativePluginPageCopyTextRecheckOutcome,
  type NativePluginPageInstanceFailure,
  type NativePluginPageInstanceLimits,
  type NativePluginPageInstancesOptions,
  type NativePluginPageListing,
  type NativePluginPageListOutcome,
  type NativePluginPageOpenInput,
  type NativePluginPageOpenOutcome,
  type NativePluginPageReadPreviewOutcome,
  type NativePluginPageRegisterPreviewOutcome,
  type NativePluginPageSelectionInstance,
  type NativePluginPageSelectionInstanceInput,
  type NativePluginPageSettingsCommand,
  type NativePluginPageSettingsOutcome,
  type PageInstance,
  type PageOwner,
} from "./native-plugin-page-types.js";
import type { NativePluginRuntimeAuthority, NativePluginRuntimeCloseEvent } from "./native-plugin-runtime-authority.js";

export * from "./native-plugin-page-types.js";

const SETTINGS_SLOTS = new Set(["settings.tab", "settings.section"]);

/**
 * 隔离页面（`renderer: "page"`）实例注册表：服务全部 panel 与 section 挂载点的隔离 origin 页面交付。
 */
export class NativePluginPageInstances {
  private readonly interactions:PageToolInteractions;
  private readonly resources=new PageResourceRequests();
  private readonly resourcePorts:NativePluginPageInstancesOptions["resourcePorts"];
  private readonly decisions=new PageDecisionOffers();
  private readonly getDecisions:NativePluginPageInstancesOptions["getDecisionStore"];
  private disposed = false;
  private disposePromise?: Promise<void>;
  private readonly instances = new Map<string, PageInstance>();
  private readonly limits: NativePluginPageInstanceLimits;
  private readonly resolver: NativePluginPageAssetResolver;
  private readonly runtime: NativePluginRuntimeAuthority;
  private readonly capabilitySupported: (id: string) => boolean;
  private readonly settingsPageSupported: boolean;
  private readonly inspectRunnerAction: NativePluginPageInstancesOptions["inspectRunnerAction"];
  private readonly unsubscribe: () => void;

  constructor(options: NativePluginPageInstancesOptions) {
    this.runtime = options.runtime;
    this.interactions=new PageToolInteractions(options.interactions);
    this.resourcePorts=options.resourcePorts;
    this.getDecisions=options.getDecisionStore;
    this.inspectRunnerAction = options.inspectRunnerAction;
    this.capabilitySupported = options.capabilitySupported ?? ((id) => getPluginUiCapability(id)?.supported === true);
    this.settingsPageSupported = options.settingsPageSupported ?? true;
    this.limits = {
      maxInstances: boundLimit(options.limits?.maxInstances, NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS.maxInstances),
      maxListedPages: boundLimit(options.limits?.maxListedPages, NATIVE_PLUGIN_PAGE_INSTANCE_LIMITS.maxListedPages),
    };
    this.resolver = new NativePluginPageAssetResolver({
      ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
      runtime: options.runtime,
    });
    this.unsubscribe = options.runtime.onClose((event) => this.handleClose(event));
  }

  async list(raw: unknown): Promise<NativePluginPageListOutcome> {
    const input = parseClientInput(raw, ["connectionAttachmentId", "connectionGeneration", "workspace"]);
    if (!input) return failure("plugin_page_instance_invalid");
    const ready = await this.readyOwner(input, false);
    if (ready.status === "error") return ready;
    const { owner } = ready;
    const assembled = this.runtime.listAssembledContributions(owner.workspaceKey);
    const pages: NativePluginPageListing[] = [];
    for (const candidate of collectPageCandidates(assembled)) {
      if (pages.length >= this.limits.maxListedPages) break;
      try {
        withTemporaryBinding(this.runtime, owner, candidate, () => undefined);
      } catch {
        continue;
      }
      pages.push({ contributionId: candidate.contributionId, pluginId: candidate.pluginId, title: candidate.title });
    }
    return { status: "listed", pages };
  }

  async open(raw: unknown): Promise<NativePluginPageOpenOutcome> {
    const input = parseOpenInput(raw);
    if (!input) return failure("plugin_page_instance_invalid");
    const outcome = await this.openPageInstance(input);
    if (outcome.status === "error") return outcome;
    const { instance } = outcome;
    return pageHandle(instance, [
      ...copyTextIntents(this.runtime, this.capabilitySupported, instance),
      ...(canUseWorkspaceFileIntent(this.runtime, this.capabilitySupported, instance, PLUGIN_UI_PLATFORM_SELECT_FILE_CAPABILITY) ? ["select-file" as const] : []),
      ...(canUseWorkspaceFileIntent(this.runtime, this.capabilitySupported, instance, PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY) ? ["open-workspace-file" as const] : []),
      ...(canUseUntrustedHtmlPreviewIntent(this.runtime, this.capabilitySupported, instance) ? ["untrusted-html-preview" as const] : []),
    ]);
  }

  async listSettingsPages(input: SettingsPageOperation<"listSettingsPages">) {
    if (!this.settingsPageSupported) return failure("plugin_page_instance_unsupported");
    const ready = await this.readyOwner(input, true);
    if (ready.status === "error") return ready;
    const { owner } = ready;
    const generations = this.runtime.listAssembledContributions(owner.workspaceKey).filter(
      ({ pluginId }) => pluginId === input.installedPluginId,
    );
    return listPluginSettingsPages({
      runtime: this.runtime,
      owner,
      installedPluginId: input.installedPluginId,
      maxListedPages: this.limits.maxListedPages,
      collectCandidates: () => collectPageCandidates(generations, SETTINGS_SLOTS),
      checkBinding: (candidate) =>
        withTemporaryBinding(this.runtime, owner, candidate as never, () => undefined),
    });
  }

  async openSettingsPage(input: SettingsPageOperation<"openSettingsPage">) {
    if (!this.settingsPageSupported) return failure("plugin_page_instance_unsupported");
    return runOpenSettingsPage({
      open: (req, viewId) => this.openPageInstance(req, viewId, SETTINGS_SLOTS),
      req: input,
    });
  }

  async configureSettingsPage(input: SettingsPageOperation<"configureSettingsPage">) {
    return runConfigureSettingsPage({
      runtime: this.runtime,
      instances: this.instances,
      readOwner: (raw) => this.readOwner(raw),
      isLive: (instance) => this.isLive(instance),
      req: input,
    });
  }

  private async openPageInstance(
    input: NativePluginPageOpenInput,
    settingsViewId?: string,
    slotFilter?: ReadonlySet<string>,
  ) {
    const ready = await this.readyOwner(input, settingsViewId !== undefined || Boolean(input.slot));
    if (ready.status === "error") return ready;
    const { owner } = ready;
    const generation = this.runtime.listAssembledContributions(owner.workspaceKey).find(
      (entry) => entry.pluginId === input.pluginId,
    );
    if (!generation) return failure("plugin_page_instance_unavailable");
    if (settingsViewId !== undefined && settingsViewId !== generation.viewId) {
      return failure("plugin_page_instance_stale");
    }
    const scope={workspaceKey:owner.workspaceKey,sessionId:input.sessionId??"",pluginId:input.pluginId,surfaceId:input.contributionId,generation:this.runtime.assemblyId(input.pluginId,owner.workspaceKey)??""};
    if(input.interactionId && (!scope.sessionId || !this.interactions.ports?.calls(scope.workspaceKey,scope.sessionId)?.permits(input.interactionId,scope)))return failure("plugin_page_instance_denied");
    const candidate = collectPageCandidates([generation], slotFilter,!!input.interactionId).find(
      (entry) => entry.contributionId === input.contributionId,
    );
    if (!candidate) return failure("plugin_page_instance_unsupported");

    // 会话页面可以共用安装文件，但不同会话或不同代的 owner 不能共用实例。
    const sessionId = candidate.scopeKind === "session" ? input.sessionId : undefined;
    const lease = sessionId ? this.runtime.authority.readLease({ kind: "session", workspaceKey: owner.workspaceKey, sessionId }) : undefined;
    // 路由协商不占页面名额；协商后的复核和发布必须同步，否则并发打开会漏掉同一实例。
    if(input.interactionId&&!lease)return failure("plugin_page_instance_detached");
    const domainRoutes=candidate.inspectDomainRoutes?await this.resourcePorts?.()?.inspectDomainRoutes?.(owner.workspace).catch(()=>undefined):undefined;
    if(this.disposed||this.runtime.authority.readAttachment(owner.attachmentId)!==owner.attachment||
      this.runtime.clientAttachments.readConnectionGeneration(owner.attachmentId)!==owner.connectionGeneration ||
      (sessionId&&this.runtime.authority.readLease({kind:"session",workspaceKey:owner.workspaceKey,sessionId})?.leaseId!==lease?.leaseId))return failure("plugin_page_instance_stale");
    const existing = this.findExisting(owner, input);
    if (existing) {
      if (this.isLive(existing) && existing.binding.viewId === candidate.viewId && existing.session?.leaseId === lease?.leaseId) {
        return { status: "ok" as const, instance: existing };
      }
      this.teardown(existing);
    }
    if (this.instances.size >= this.limits.maxInstances) {
      return failure("plugin_page_instance_limit");
    }

    let binding: NativePluginBinding;
    try {
      binding = this.runtime.issueBinding({
        attachmentId: owner.attachmentId,
        contributionId: candidate.contributionId,
        pluginId: input.pluginId,
        scope: input.interactionId?{kind:"session",workspaceKey:owner.workspaceKey,sessionId}:displayScope(owner, candidate),
        target: input.interactionId?{family:"capability",id:"session.toolInteraction.respond",version:1}:displayTarget(candidate),
      });
    } catch (error) {
      return failure(instanceErrorCode(error));
    }
    if (binding.viewId !== candidate.viewId) {
      this.runtime.authority.releaseBinding(binding.bindingId);
      return failure("plugin_page_instance_stale");
    }

    const instance: PageInstance = {
      ...(input.interactionId?{interactionId:input.interactionId}:{}),
      attachment: owner.attachment,
      attachmentId: owner.attachmentId,
      binding,
      closed: false,
      ...(input.sessionId ? { dispatchSessionId: input.sessionId } : {}),
      ...(sessionId ? { session: { id: sessionId, ...(lease ? { leaseId: lease.leaseId } : {}) } } : {}),
      connectionGeneration: owner.connectionGeneration,
      contributionId: candidate.contributionId,
      entry: candidate.entry,
      ...(candidate.previewBridge
        ? {
            previewBridge: candidate.previewBridge,
            previewBridgeToken: randomBytes(32).toString("base64url"),
          }
        : {}),
      instanceId: randomUUID(),
      pluginId: input.pluginId,
      token: randomBytes(32).toString("base64url"),
      ...(settingsViewId !== undefined ? { settingsPage: { saving: false } } : {}),
      workspaceKey: owner.workspaceKey,
      workspace: owner.workspace,
    };
    instance.domainRoutes=domainRoutes;
    this.instances.set(instance.instanceId, instance);
    return { status: "ok" as const, instance };
  }

  async resource(input:Extract<import("@picode/shared").ZCodeNativePluginPageParams,{kind:"pageResource"}>,trusted:boolean){
    const owner=this.readOwner(input),p=this.instances.get(input.instanceId),ports=this.resourcePorts?.();
    const reply=!ports||isUnsupportedNativePluginScope(input.workspace)||owner.status!=="ok"||!isAttachedInstance(p,owner.owner,this.instances)||p.settingsPage?{kind:"unavailable" as const}:
      await this.resources.request(this.runtime,p,ports,input.intent,()=>this.isLive(p),this.capabilitySupported,trusted);
    return {status:"pageResource" as const,reply};
  }
  private mount(p:PageInstance):ToolInteractionMount|undefined{
    if(!p.interactionId||!p.session?.id || !p.binding.assemblyId)return;
    return {workspaceKey:p.workspaceKey,sessionId:p.session.id,pluginId:p.pluginId,surfaceId:p.contributionId,generation:p.binding.assemblyId,
      attachmentId:p.attachmentId,connectionGeneration:p.connectionGeneration,instanceId:p.instanceId,interactionId:p.interactionId,
      isCurrent:()=>this.instances.get(p.instanceId)===p&&this.isLive(p)};
  }
  async interactionPage(input:Extract<import("@picode/shared").ZCodeNativePluginPageParams,{kind:"interactionPage"}>){
    const owner=this.readOwner(input),p=this.instances.get(input.instanceId);
    const m=owner.status==="ok"&&!isUnsupportedNativePluginScope(input.workspace)&&isAttachedInstance(p,owner.owner,this.instances)?this.mount(p):undefined;
    return {status:"interactionPage" as const,reply:m?await this.interactions.request(m,input.intent):{kind:"unavailable" as const,code:"stale_binding"}};
  }
  async decisionReview(input:Extract<import("@picode/shared").ZCodeNativePluginPageParams,{kind:"decisionReview"}>){
    if(isUnsupportedNativePluginScope(input.workspace))return decisionUnavailable;
    const owner=this.readOwner(input),instance=this.instances.get(input.instanceId);
    if(owner.status!=="ok"||!isAttachedInstance(instance,owner.owner,this.instances)||instance.settingsPage)return decisionUnavailable;
    return this.decisions.request(this.getDecisions?.(),this.runtime,instance,input.intent,()=>this.isLive(instance),this.capabilitySupported).catch(()=>decisionUnavailable);
  }

  queryApi(input: ZCodeNativePluginPageQueryApiParams): { status: "apiAvailability"; availability: ZCodeNativePluginApiAvailability } {
    if (isUnsupportedNativePluginScope(input.workspace)) return { status: "apiAvailability", availability: { status: "unsupported_route" } };
    const owner = this.readOwner(input);
    const instance = this.instances.get(input.instanceId);
    if (owner.status !== "ok" || !isAttachedInstance(instance, owner.owner, this.instances) || !this.isLive(instance) || instance.settingsPage) {
      return { status: "apiAvailability", availability: { status: "stale_binding" } };
    }
    const id=input.query.id;
    if(input.query.kind==="capability" && (id==="session.toolInteraction.images"||id==="session.toolInteraction.respond")){
      const base=inspectPageApi(this.runtime,instance,input.query,this.capabilitySupported);
      if(base.status!=="gesture_required")return {status:"apiAvailability",availability:base};
      const m=this.mount(instance), calls=m&&this.interactions.ports?.calls(m.workspaceKey,m.sessionId);
      if(!m||!calls || !calls.permits(m.interactionId,m) || (id==="session.toolInteraction.images"&&!calls.images(m.interactionId,m)))return {status:"apiAvailability",availability:{status:"unsupported_route",version:1}};
      return {status:"apiAvailability",availability:base};
    }
    if(input.query.kind==="capability"&&["navigation.open","workspace.automations.runNow"].includes(id)){
      const c=this.runtime.readBoundUiContribution(instance.binding);
      if(!c?.capabilities.includes(id))return {status:"apiAvailability",availability:{status:"unknown"}};
      if(!input.query.versions.includes(1))return {status:"apiAvailability",availability:{status:"unsupported_version"}};
      const ports=this.resourcePorts?.(),e=resourceEvidence(this.runtime,instance,ports,this.capabilitySupported);
      const source=ports&&e&&(id==="navigation.open"?(["file","diff","session","message"] as const).some(s=>e.allowed(s)):e.allowed("automation"));
      if(!source)return {status:"apiAvailability",availability:{status:"unsupported_route",version:1}};
      if(!(id==="navigation.open"?(["file","diff","session","message"] as const).some(s=>e!.allowed(s)&&e!.granted(s)):e!.granted("automation")))return {status:"apiAvailability",availability:{status:"not_granted",version:1}};
    }
    return { status: "apiAvailability", availability: inspectPageApi(this.runtime, instance, input.query, this.capabilitySupported, this.inspectRunnerAction) };
  }

  close(raw: unknown): NativePluginPageCloseOutcome {
    const input = parseCloseInput(raw);
    if (!input) return failure("plugin_page_instance_invalid");
    const owner = this.readOwner(input);
    if (owner.status === "error") return owner;
    const instance = this.instances.get(input.instanceId);
    if (!isAttachedInstance(instance, owner.owner, this.instances)) {
      return failure("plugin_page_instance_detached");
    }
    this.teardown(instance);
    return { status: "closed" };
  }

  recheckCopyText(raw: unknown): NativePluginPageCopyTextRecheckOutcome {
    const denied: NativePluginPageCopyTextRecheckOutcome = { authorized: false, status: "copyTextRecheck" };
    const input = parseCloseInput(raw);
    if (!input || this.disposed) return denied;
    const owner = this.readOwner(input);
    if (owner.status === "error") return denied;
    const instance = this.instances.get(input.instanceId);
    if (!isAttachedInstance(instance, owner.owner, this.instances) || instance.settingsPage || !this.isLive(instance)) {
      return denied;
    }
    return copyTextIntents(this.runtime, this.capabilitySupported, instance).length === 0
      ? denied
      : { authorized: true, status: "copyTextRecheck" };
  }

  readSelectionInstance(input: NativePluginPageSelectionInstanceInput): NativePluginPageSelectionInstance | undefined {
    if (this.disposed || input.surface !== "page") return undefined;
    const owner = this.readOwner(input);
    if (owner.status === "error") return undefined;
    const instance = this.instances.get(input.instanceId);
    if (!isAttachedInstance(instance, owner.owner, this.instances) || instance.pluginId !== input.pluginId || instance.settingsPage || !this.isLive(instance)) {
      return undefined;
    }
    if (input.requireOpenDeclaration && !declaresPageCapability(this.runtime, instance, PLUGIN_UI_PLATFORM_OPEN_WORKSPACE_FILE_CAPABILITY)) {
      return undefined;
    }
    return {
      bindingGeneration: instance.binding.generation,
      bindingId: instance.binding.bindingId,
      instanceId: instance.instanceId,
      pluginId: instance.pluginId,
      surface: "page",
    };
  }

  async read(raw: unknown): Promise<NativePluginPageAssetOutcome> {
    const input = parseReadInput(raw);
    if (!input) return failure("plugin_page_instance_denied");
    const instance = this.instances.get(input.instanceId);
    const m=instance&&this.mount(instance);
    if (!instance || instance.closed || !sameToken(instance.token, input.token) || (m&&!this.interactions.ports?.calls(m.workspaceKey,m.sessionId)?.permits(m.interactionId,m))) {
      return failure("plugin_page_instance_denied");
    }
    try {
      const asset = await this.resolver.read({
        binding: instance.binding,
        contributionId: instance.contributionId,
        relativePath: input.relativePath,
        ...(input.maxBytes === undefined ? {} : { maxBytes: input.maxBytes }),
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
      if (instance.closed || this.instances.get(instance.instanceId) !== instance || (m&&!this.interactions.ports?.calls(m.workspaceKey,m.sessionId)?.permits(m.interactionId,m))) {
        return failure("plugin_page_instance_denied");
      }
      const allowUntrustedHtmlPreview =
        !instance.settingsPage &&
        canUseUntrustedHtmlPreviewIntent(this.runtime, this.capabilitySupported, instance);
      return {
        asset,
        ...(allowUntrustedHtmlPreview ? { allowUntrustedHtmlPreview: true } : {}),
        status: "ok",
      };
    } catch (error) {
      if ((error as { name?: unknown } | undefined)?.name === "AbortError") throw error;
      return failure("plugin_page_instance_denied");
    }
  }

  registerUntrustedHtmlPreview(raw: unknown): NativePluginPageRegisterPreviewOutcome {
    if (this.disposed) return failure("plugin_page_instance_unavailable");
    const input = parseRegisterPreviewInput(raw);
    if (!input) return failure("plugin_page_instance_invalid");
    const owner = this.readOwner(input);
    if (owner.status === "error") return owner;
    const instance = this.instances.get(input.instanceId);
    if (!isAttachedInstance(instance, owner.owner, this.instances) || !this.isLive(instance)) {
      return failure("plugin_page_instance_detached");
    }
    return registerInstanceHtmlPreview({
      runtime: this.runtime,
      capabilitySupported: this.capabilitySupported,
      instance,
      html: input.html,
    });
  }

  async readPreview(raw: unknown): Promise<NativePluginPageReadPreviewOutcome> {
    const input = parseReadPreviewInput(raw);
    if (!input) return failure("plugin_page_instance_denied");
    return readInstanceHtmlPreview({
      runtime: this.runtime,
      capabilitySupported: this.capabilitySupported,
      resolver: this.resolver,
      instances: this.instances,
      isLive: (instance) => this.isLive(instance),
      request: input,
    });
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    this.unsubscribe();
    for (const instance of this.instances.values()) this.teardown(instance);
    this.disposePromise = Promise.resolve();
    return this.disposePromise;
  }

  settings(command: NativePluginPageSettingsCommand): NativePluginPageSettingsOutcome {
    if (this.disposed || !isSettingsCommand(command)) return { status: "unavailable" };
    const resolved = this.readOwner(command);
    if (resolved.status === "error") return { status: "unavailable" };
    const instance = this.instances.get(command.instanceId);
    if (!isAttachedInstance(instance, resolved.owner, this.instances) || instance.settingsPage) {
      return { status: "unavailable" };
    }
    switch (command.action) {
      case "subscribe":
        return subscribePageSettingsLease(this.runtime, instance, this.isLive(instance));
      case "offer":
        return dispatchPageSettingsLease(this.runtime, instance, (q) => q.offer(command.event));
      case "ack":
        return dispatchPageSettingsLease(this.runtime, instance, (q) => q.ack(command.sequence));
      case "release":
        closePageSettingsLease(this.runtime, instance);
        return { status: "idle" };
    }
  }

  private handleClose(event: NativePluginRuntimeCloseEvent): void {
    if (event.kind === "dispose") {
      void this.dispose();
      return;
    }
    if (event.kind === "session") {
      const current = this.runtime.authority.readLease({ kind: "session", workspaceKey: event.workspaceKey, sessionId: event.sessionId });
      for (const instance of this.instances.values()) {
        if (instance.workspaceKey === event.workspaceKey && instance.session?.id === event.sessionId &&
            instance.session.leaseId && instance.session.leaseId !== current?.leaseId) this.teardown(instance);
      }
      return;
    }
    if(event.kind==="pluginDisabled"){
      for(const p of this.instances.values())if(p.interactionId && p.pluginId===event.pluginId && (!event.workspaceKey||p.workspaceKey===event.workspaceKey))this.teardown(p);
      return;
    }
    if (event.kind !== "attachment" && event.kind !== "grantsRevoked") return;
    for (const instance of this.instances.values()) {
      if (event.kind === "attachment" && instance.attachmentId === event.attachmentId) {
        this.teardown(instance);
      } else if (event.kind === "grantsRevoked" && instance.pluginId === event.pluginId) {
        if (!this.isLive(instance)) this.teardown(instance);
        else {
          if (instance.settings && !verifyPageSettingsLease(this.runtime, instance, instance.settings)) {
            closePageSettingsLease(this.runtime, instance);
          }
          if (instance.previews && !canUseUntrustedHtmlPreviewIntent(this.runtime, this.capabilitySupported, instance)) {
            clearInstanceHtmlPreviews(instance);
          }
        }
      }
    }
  }

  private readOwner(input: NativePluginPageClientInput): { status: "ok"; owner: PageOwner } | NativePluginPageInstanceFailure {
    if (isUnsupportedNativePluginScope(input.workspace)) return failure("plugin_page_instance_unsupported");
    const canonicalKey = workspaceKey(input.workspace.workspaceIdentity, input.workspace.workspacePath);
    const attId = attachmentIdFor(input.connectionAttachmentId, input.workspace);
    if (this.runtime.clientAttachments.readConnectionGeneration(attId) !== input.connectionGeneration) {
      return failure("plugin_page_instance_detached");
    }
    const attachment = this.runtime.authority.readAttachment(attId);
    if (!attachment || attachment.hostId !== this.runtime.hostId || attachment.attachmentId !== attId || attachment.workspaceKey !== canonicalKey) {
      return failure("plugin_page_instance_detached");
    }
    return {
      status: "ok",
      owner: { attachment, attachmentId: attId, connectionGeneration: input.connectionGeneration, workspaceKey: canonicalKey, workspace: input.workspace },
    };
  }

  private async readyOwner(input: NativePluginPageClientInput, refresh: boolean) {
    if (this.disposed) return failure("plugin_page_instance_unavailable");
    const resolved = this.readOwner(input);
    if (resolved.status === "error") return resolved;
    if (refresh) {
      await this.runtime.prepare({ workspaceKey: resolved.owner.workspaceKey, workspacePath: input.workspace.workspacePath });
    } else {
      await this.runtime.waitForAssembly();
    }
    if (this.disposed) return failure("plugin_page_instance_unavailable");
    if (
      this.runtime.authority.readAttachment(resolved.owner.attachmentId) !== resolved.owner.attachment ||
      this.runtime.clientAttachments.readConnectionGeneration(resolved.owner.attachmentId) !== resolved.owner.connectionGeneration
    ) {
      return failure("plugin_page_instance_detached");
    }
    return resolved;
  }

  private findExisting(owner: PageOwner, input: NativePluginPageOpenInput): PageInstance | undefined {
    for (const instance of this.instances.values()) {
      if (instance.attachmentId === owner.attachmentId && instance.workspaceKey === owner.workspaceKey &&
          instance.pluginId === input.pluginId && instance.contributionId === input.contributionId && instance.dispatchSessionId === input.sessionId && instance.interactionId===input.interactionId) {
        return instance;
      }
    }
    return undefined;
  }

  private isLive(instance: PageInstance): boolean {
    if (instance.closed) return false;
    // 页面显示权常绑在工作区，不能用它替已经换代的会话租约背书。
    if (instance.session?.leaseId && this.runtime.authority.readLease({
      kind: "session", sessionId: instance.session.id, workspaceKey: instance.workspaceKey,
    })?.leaseId !== instance.session.leaseId) return false;
    try {
      this.runtime.authority.verifyBinding(instance.binding);
      return true;
    } catch {
      return false;
    }
  }

  private teardown(instance: PageInstance): void {
    if (instance.closed) return;
    instance.closed = true;
    const m=this.mount(instance);if(m)this.interactions.drop(m);
    this.decisions.drop(instance);
    clearInstanceHtmlPreviews(instance);
    this.instances.delete(instance.instanceId);
    closePageSettingsLease(this.runtime, instance);
    this.runtime.authority.releaseBinding(instance.binding.bindingId);
  }
}
