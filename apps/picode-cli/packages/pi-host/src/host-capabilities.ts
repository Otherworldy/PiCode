import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { CreateAgentSessionOptions, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createImageIngestionExtension, type SessionImageDiagnostic } from "./image-ingestion.js";
import {
  createRequestDiagnosticsExtension,
  type RequestDiagnostic,
} from "./request-diagnostics.js";
import {
  noteLiveSubagentUsage,
  trackLiveSubagent,
  type LiveSubagentOwner,
} from "./live-subagents.js";
import { mapThought } from "./model-delegate.js";
import { PackageBranchState } from "./package-branch-state.js";
import { PackageToolVisibility } from "./package-tool-visibility.js";
import { childPackagePiToolFactory, scanPackagePiTools } from "./package-pi-tools.js";
import { listPiAgentExtensions } from "./pi-agent-tools.js";
import { planZcodePluginSession } from "./pi-plugins.js";
import { ensurePiSdk, piCoding } from "./pi-sdk.js";
import type { NativePluginCapabilityBinding } from "./native-plugin-capabilities.js";
import { isChildToolName, PI_BUILTIN_NAME_SET, piLocalToolNames } from "./pi-tool-names.js";
import {
  createPermissionExtension,
  gateTool,
  type ToolPermissionCheck,
} from "./permission-gate.js";

export interface ZcodeSubagentModel {
  providerId: string;
  modelId: string;
  thought?: string;
}

export interface ZcodeSubagentProfile {
  name: string;
  description: string;
  systemPrompt: string;
  tools?: readonly string[];
  /** `tools` 为 `["*"]` 时要减掉的工具名。 */
  toolsExclude?: readonly string[];
  /** 内置角色对缺失工具报错；用户/项目/插件角色维持原有的静默裁剪。 */
  source?: "built-in" | "user" | "project";
  /** 工具来自设置页覆盖时缺工具直接失败；角色默认缺失只静默裁剪。 */
  toolsSource?: "role" | "override";
  /** 设置里的角色覆盖。缺席才继续看 defaultModel 和父会话。 */
  model?: ZcodeSubagentModel;
  /** 角色自己的思考档位。覆盖没带档位时仍用它。 */
  thought?: string;
}

const THOUGHT_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** thinkingLevelMap 值为 null 表示没这个档；没有任何声明时按 PiCode 的默认四档算。 */
export function thoughtLevelsOf(model: { thinkingLevelMap?: Record<string, unknown> }): string[] {
  const map = model.thinkingLevelMap;
  if (map && typeof map === "object") {
    return Object.entries(map)
      .filter(([, value]) => value !== null)
      .map(([key]) => key);
  }
  return ["off", "low", "medium", "high"];
}

/** 子代理被取消时的返回值。后台 runner 靠它归类，两处必须同源。 */
export const SUBAGENT_CANCELLED_TEXT = "subagent cancelled";
/** 子代理失败的返回值前缀。后台 runner 靠它归类，两处必须同源。 */
export const SUBAGENT_FAILED_PREFIX = "subagent failed:";

export function toZcodeSubagentProfile(profile: {
  name: string;
  description: string;
  systemPrompt: string;
  tools?: readonly string[];
  toolsExclude?: readonly string[];
  source?: "built-in" | "user" | "project";
  toolsSource?: "role" | "override";
  thinking?: string;
  modelSelection?: {
    providerId: string;
    modelId: string;
    options?: { reasoningLevel?: string };
  };
}): ZcodeSubagentProfile {
  const selection = profile.modelSelection;
  const thought = selection?.options?.reasoningLevel?.trim();
  const roleThought = profile.thinking?.trim();
  return {
    name: profile.name,
    description: profile.description,
    systemPrompt: profile.systemPrompt,
    ...(profile.tools ? { tools: profile.tools } : {}),
    ...(profile.toolsExclude ? { toolsExclude: profile.toolsExclude } : {}),
    ...(profile.source ? { source: profile.source } : {}),
    ...(profile.toolsSource ? { toolsSource: profile.toolsSource } : {}),
    ...(roleThought ? { thought: roleThought } : {}),
    ...(selection?.providerId && selection.modelId
      ? {
          model: {
            providerId: selection.providerId,
            modelId: selection.modelId,
            ...(thought ? { thought } : {}),
          },
        }
      : {}),
  };
}

export function subagentDefaultModelFromSettings(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const subagents = (value as { subagents?: { defaultModel?: unknown } }).subagents;
  const model = subagents?.defaultModel;
  return typeof model === "string" && model.trim() ? model.trim() : undefined;
}

async function readSubagentDefaultModel(agentDir: string): Promise<string | undefined> {
  try {
    return subagentDefaultModelFromSettings(
      JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")) as unknown,
    );
  } catch {
    return undefined;
  }
}

function splitModelThought(spec: string): { body: string; thought?: string } {
  const index = spec.lastIndexOf(":");
  if (index <= 0) return { body: spec };
  const thought = spec
    .slice(index + 1)
    .trim()
    .toLowerCase();
  if (!THOUGHT_LEVELS.has(thought)) return { body: spec };
  return { body: spec.slice(0, index).trim(), thought };
}

function thinkingOf(
  explicit: string | undefined,
  fallback: CreateAgentSessionOptions["thinkingLevel"] | undefined,
): CreateAgentSessionOptions["thinkingLevel"] | undefined {
  return explicit?.trim() ? mapThought(explicit) : fallback;
}

export interface SubagentLaunchOverride {
  /** 这次调用指定的模型；优先级高于角色覆盖。 */
  model?: ZcodeSubagentModel;
  /** 这次调用指定的思考档位；优先级最高。 */
  thought?: string;
}

/** `thought` 只认这些档位；未知值报错，不静默折成 off。 */
export function normalizeSubagentThought(value: string | undefined): {
  thought?: string;
  error?: string;
} {
  const thought = value?.trim().toLowerCase();
  if (!thought) return {};
  if (!THOUGHT_LEVELS.has(thought)) {
    return {
      error: `thought "${value?.trim()}" is not supported; expected ${[...THOUGHT_LEVELS].join(", ")}`,
    };
  }
  return { thought };
}

/** 工具入参只写 provider/model；只有冒号后缀恰好是档位时才当成内联档位拒绝。 */
export function parseRequestedSubagentModel(raw: string): {
  model?: ZcodeSubagentModel;
  error?: string;
} {
  const value = raw.trim();
  if (!value) return { error: "model is empty" };
  // 模型名自己也可能带冒号（ollama 的 `llama3:70b`），不能拿冒号一律当档位。
  const colon = value.lastIndexOf(":");
  if (
    colon > 0 &&
    THOUGHT_LEVELS.has(
      value
        .slice(colon + 1)
        .trim()
        .toLowerCase(),
    )
  ) {
    return {
      error: `model "${value}" must be provider/model; pass the reasoning level in thought`,
    };
  }
  const slash = value.indexOf("/");
  if (slash <= 0 || slash === value.length - 1) {
    return { error: `model "${value}" must be provider/model` };
  }
  return {
    model: { providerId: value.slice(0, slash), modelId: value.slice(slash + 1) },
  };
}

/** 这次调用 > 角色覆盖 > subagents.defaultModel > 父会话。写了但目录没有就失败。 */
export function resolveZcodeSubagentLaunchModel<TModel>(input: {
  requestedModel?: ZcodeSubagentModel;
  requestedThought?: string;
  profileModel?: ZcodeSubagentModel;
  profileThought?: string;
  defaultModel?: string;
  parentModel?: TModel;
  parentProviderId?: string;
  parentThinkingLevel?: CreateAgentSessionOptions["thinkingLevel"];
  getModel: (providerId: string, modelId: string) => TModel | null | undefined;
  listModels?: () => readonly { providerId: string; modelId: string }[];
  /** 目标模型实际支持的档位。缺席时不校验（不是所有调用方都能拿到模型能力）。 */
  thoughtLevelsOf?: (model: TModel) => readonly string[];
  /** 失败信息里的模型名字。 */
  describeModel?: (model: TModel) => string;
}): {
  model?: TModel;
  thinkingLevel?: CreateAgentSessionOptions["thinkingLevel"];
  error?: string;
} {
  // 档位校验放在共用入口：工具层与这里都走同一套，非法值不会悄悄变成 off。
  const requested = normalizeSubagentThought(input.requestedThought);
  if (requested.error) return { error: requested.error };
  const requestedThought = requested.thought;
  const pinned = input.requestedModel ?? input.profileModel;
  let model: TModel | undefined;
  let roleThought: string | undefined;
  if (pinned) {
    const found = input.getModel(pinned.providerId, pinned.modelId);
    if (!found) {
      return { error: `model ${pinned.providerId}/${pinned.modelId} is not available` };
    }
    model = found;
    // 调用方只换模型时不能连角色档位一起丢掉：角色档位可以挂在被替掉的那个选择上。
    roleThought = pinned.thought || input.profileModel?.thought || input.profileThought;
  } else {
    const fallback = resolveDefaultModel(input);
    if (fallback.error) return { error: fallback.error };
    model = fallback.model ?? input.parentModel;
    roleThought = fallback.model
      ? (fallback.thought ?? input.profileThought)
      : input.profileThought;
  }
  // 模型不支持这个档位时 Pi 会自己夹到相邻档，用户看不到原因；这里直接拒绝并列出可选项。
  if (requestedThought && model) {
    const supported = input.thoughtLevelsOf?.(model);
    if (supported && !supported.includes(requestedThought)) {
      const label = input.describeModel?.(model) ?? "the selected model";
      const options = supported.length > 0 ? supported.join(", ") : "none";
      return {
        error: `thought "${requestedThought}" is not supported by ${label}; supported: ${options}`,
      };
    }
  }
  return {
    model,
    thinkingLevel: thinkingOf(requestedThought || roleThought, input.parentThinkingLevel),
  };
}

function resolveDefaultModel<TModel>(input: {
  defaultModel?: string;
  parentProviderId?: string;
  getModel: (providerId: string, modelId: string) => TModel | null | undefined;
  listModels?: () => readonly { providerId: string; modelId: string }[];
}): { model?: TModel; thought?: string; error?: string } {
  const spec = input.defaultModel?.trim();
  if (!spec) return {};
  const { body, thought } = splitModelThought(spec);
  const slash = body.indexOf("/");
  if (slash > 0) {
    const model = input.getModel(body.slice(0, slash), body.slice(slash + 1));
    return model ? { model, thought } : { error: `model ${spec} is not available` };
  }
  const matches = (input.listModels?.() ?? []).filter((model) => model.modelId === body);
  const chosen =
    matches.find((model) => model.providerId === input.parentProviderId) ??
    (matches.length === 1 ? matches[0] : undefined);
  const model = chosen ? input.getModel(chosen.providerId, chosen.modelId) : undefined;
  return model ? { model, thought } : { error: `model ${spec} is not available` };
}

export interface NativePluginModeEntry {
  pluginId: string;
  modeId: string;
  exclusive: boolean;
  exclusiveGroup?: string;
  promptSection?: string;
  /** 该模式是否声明了绑定 `whenMode` 的 `toolPolicy`；为 true 时宿主激活前必须确认策略已装入。 */
  hasToolPolicy?: boolean;
}

export interface PiCapabilityPorts {
  listSubagents(cwd: string): Promise<ZcodeSubagentProfile[]>;
  /** 声明式工具策略的已授权/模式绑定；不依赖 MCP，也不装配原生执行端口。 */
  capabilityBindings?(cwd: string): Promise<NativePluginCapabilityBinding[]>;
  /** 当前工作区已启用且来源受信的插件模式声明。 */
  listPluginModes?(cwd: string): Promise<NativePluginModeEntry[]>;
  /** 原生执行仅接通 ask/status；其余动态能力没有生产端口。 */
  nativePluginTools?(
    cwd: string,
    options?: { workspaceIdentity?: string },
  ): Promise<import("@picode/contracts").NativePluginToolBinding[]>;
  verifyNativeInteractionImages?(binding:import("@picode/contracts").NativePluginToolBinding):boolean;
  verifyNativePluginTool?(binding: import("@picode/contracts").NativePluginToolBinding): boolean;
  verifyNativePluginToolInstall?(
    binding: import("@picode/contracts").NativePluginToolBinding,
  ): Promise<boolean>;
  /** 工具门禁求值前复核声明式策略授权。撤销后返回 false。 */
  verifyCapabilityBinding?(binding: NativePluginCapabilityBinding): boolean;
  /** 原生插件页面的 Host 级运行时授权 owner；未接通的宿主不提供。 */
  nativePluginRuntimeOwner?: NativePluginRuntimeOwnerPort;
  /** Only a Host with a live authenticated answer-page route may publish a wait. */
  canPresentToolInteraction?(scope:{workspaceKey:string;sessionId:string;pluginId:string;surfaceId:string}):boolean;
  /** 解析同包已启用 Pi Extension 并为其注入隔离 GUI 句柄。 */
  nativePluginPiExtensions?(input: {
    cwd: string;
    workspaceIdentity?: string;
    sessionId: string;
    /** 子会话结束后不保留 GUI 快照。 */
    transient?: boolean;
  }): Promise<NativePluginPiExtensionPlan>;
}

export interface NativePluginPiExtensionEntry {
  pluginId: string;
  toolInteractions?: readonly import("./tool-interaction-calls.js").RegisteredToolInteraction[];
  /** 子工具执行前复核所属工作区和安装代次。 */
  isCurrent?(): boolean;
  isModelRegistrationCurrent?(): boolean;
  entryPath: string;
  gui: import("@picode/contracts").PluginGuiSessionHandle;
}

export interface NativePluginPiExtensionPlan {
  entries: readonly NativePluginPiExtensionEntry[];
  dispose: () => void;
}

/**
 * Host 侧原生插件运行时 owner 的会话生命周期端口。
 *
 * pi-host 只负责在真实会话打开/重载/关闭时通知；租约与安装代次都由实现方（bootstrap
 * Host 装配）持有。作用域 key 必须由 Host 从会话身份派生，不能取自 Renderer 载荷。
 */
export interface NativePluginRuntimeOwnerPort {
  openSessionScope(input: {
    sessionId: string;
    workspaceKey: string;
    workspacePath: string;
    reason: "open" | "reload";
  }): (() => void) | undefined;
}

/** Claude 风格名字的兼容映射；Pi 原名在 `piToolNamesForAgent` 里按精确名处理。 */
const PI_TOOL_ALIASES: Record<string, readonly string[]> = {
  read: ["read"],
  grep: ["grep"],
  glob: ["find", "ls"],
  find: ["find"],
  ls: ["ls"],
  bash: ["bash", "powershell"],
  powershell: ["powershell"],
  edit: ["edit"],
  write: ["write"],
};

export function piToolNamesForAgent(
  tools: readonly string[] | undefined,
  available: readonly string[],
  excludeTools?: readonly string[],
): string[] {
  const excluded = new Set(excludeTools ?? []);
  const withoutExcluded = (names: string[]) => names.filter((name) => !excluded.has(name));
  // 缺省与通配都是“全部可用工具”；空数组是显式“无工具”（对齐 pi-subagents）。
  if (!tools) return withoutExcluded([...available]);
  if (tools.some((name) => name.trim() === "*" || name.trim() === "inherit")) {
    return withoutExcluded([...available]);
  }
  const allowed = new Set<string>();
  for (const raw of tools) {
    const rawName = raw.trim();
    if (!rawName) continue;
    // Pi 原名按精确名收口：设置页取消勾选的工具不能因为别名展开又回来。
    if (PI_BUILTIN_NAME_SET.has(rawName)) {
      if (available.includes(rawName)) allowed.add(rawName);
      continue;
    }
    const name = rawName.toLowerCase();
    const builtin = PI_TOOL_ALIASES[name];
    if (builtin) {
      // 内置工具只认 available 里真有的实现，SSH 工作区才不会落回本机工具。
      for (const mapped of builtin) if (available.includes(mapped)) allowed.add(mapped);
      continue;
    }
    // 其余名字均为扩展工具，按精确名称处理；不依赖特定插件的工具名。
    // 保留原大小写：Pi 按精确名匹配。
    allowed.add(rawName);
  }
  return withoutExcluded([
    ...available.filter((name) => allowed.has(name)),
    ...[...allowed].filter((name) => !available.includes(name)),
  ]);
}

type CodingTool = {
  name: string;
  execute: (
    toolCallId: string,
    params: never,
    signal?: AbortSignal,
    onUpdate?: never,
  ) => Promise<unknown>;
};

function textResult(text: string, details: Record<string, unknown> = {}) {
  return { content: [{ type: "text" as const, text }], details };
}

function tool<T extends Record<string, unknown>>(definition: {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  parameters: Record<string, unknown>;
  execute: (
    toolCallId: string,
    params: T,
    signal: AbortSignal | undefined,
  ) => Promise<{
    content: Array<{ type: "text"; text: string }>;
    details: Record<string, unknown>;
  }>;
}) {
  return definition;
}

function assistantText(messages: readonly { role?: string; content?: unknown }[]): string {
  const chunks: string[] = [];
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (!block || typeof block !== "object") continue;
      const record = block as { type?: string; text?: string };
      if (record.type === "text" && typeof record.text === "string" && record.text.trim()) {
        chunks.push(record.text.trim());
      }
    }
  }
  return chunks.join("\n");
}

/** 角色声明的工具解析成 Pi 实际工具名：Pi 原名精确，别名展开，通配无目标。 */
function piRequestedToolTargets(tools: readonly string[] | undefined): string[] {
  const targets = new Set<string>();
  for (const raw of tools ?? []) {
    const name = raw.trim();
    if (!name || name === "*" || name === "inherit") continue;
    if (PI_BUILTIN_NAME_SET.has(name)) {
      targets.add(name);
      continue;
    }
    const lower = name.toLowerCase();
    const mapped = PI_TOOL_ALIASES[lower];
    if (mapped) {
      for (const target of mapped) targets.add(target);
      continue;
    }
    targets.add(name);
  }
  return [...targets];
}

export async function runZcodeSubagent(input: {
  cwd: string;
  parentSessionFile: string;
  owner?: LiveSubagentOwner;
  profile: ZcodeSubagentProfile;
  task: string;
  signal?: AbortSignal;
  modelRuntime: CreateAgentSessionOptions["modelRuntime"];
  model?: CreateAgentSessionOptions["model"];
  thinkingLevel?: CreateAgentSessionOptions["thinkingLevel"];
  agentDir: string;
  parentSessionId?: string;
  onImageDiagnostic?: (diagnostic: SessionImageDiagnostic) => void;
  onRequestDiagnostic?: (diagnostic: RequestDiagnostic) => void;
  check?: ToolPermissionCheck;
  /** 只有需要非内置工具的子会话才向 Host 请求原生装配。 */
  nativePiExtensions?: (sessionId: string) => Promise<NativePluginPiExtensionPlan>;
  listNativeStatusTools?: () => Promise<
    readonly import("@picode/contracts").NativePluginToolBinding[]
  >;
  /** Parent invocation-scoped callback; owns projection, cancellation and cleanup. */
  runNativePluginTool?: (
    binding: import("@picode/contracts").NativePluginToolBinding,
    args: unknown,
    toolCallId: string,
    signal?: AbortSignal,
  ) => Promise<string>;
  /** SSH 工作区才传入。本地子会话用 Pi 内置工具，好让扩展替换 grep/find。 */
  sshTools?: readonly CodingTool[];
  /** 子会话建好后的真实 id。后台派发靠它接管取消与通知。 */
  onStarted?: (childSessionId: string) => void;
  /** 这次调用指定的模型，优先级高于角色覆盖。`model` 已经是父模型，不能复用。 */
  requestedModel?: ZcodeSubagentModel;
  /** 这次调用指定的思考档位。 */
  requestedThought?: string;
}): Promise<string> {
  await ensurePiSdk();
  if (input.signal?.aborted) return SUBAGENT_CANCELLED_TEXT;
  const launchModel = resolveZcodeSubagentLaunchModel({
    requestedModel: input.requestedModel,
    requestedThought: input.requestedThought,
    profileModel: input.profile.model,
    profileThought: input.profile.thought,
    defaultModel: await readSubagentDefaultModel(input.agentDir),
    parentModel: input.model,
    parentProviderId: input.model?.provider,
    parentThinkingLevel: input.thinkingLevel,
    getModel: (providerId, modelId) => input.modelRuntime?.getModel(providerId, modelId),
    listModels: () =>
      input.modelRuntime?.getAvailableSnapshot().map((model) => ({
        providerId: model.provider,
        modelId: model.id,
      })) ?? [],
    thoughtLevelsOf: (model) => thoughtLevelsOf(model),
    describeModel: (model) => `${model.provider}/${model.id}`,
  });
  if (launchModel.error) return `${SUBAGENT_FAILED_PREFIX} ${launchModel.error}`;
  const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } = piCoding();
  const requestedTargets = piRequestedToolTargets(input.profile.tools);
  const wanted = new Set(
    requestedTargets.filter(
      (name) =>
        isChildToolName(name) &&
        !PI_BUILTIN_NAME_SET.has(name) &&
        !input.profile.toolsExclude?.includes(name),
    ),
  );
  const childDir = join(
    dirname(input.parentSessionFile),
    basename(input.parentSessionFile, ".jsonl"),
    "picode-subagent",
  );
  const sessionManager = SessionManager.create(input.cwd, childDir);
  const pluginPlan =
    wanted.size > 0 ? await planZcodePluginSession(input.cwd, input.agentDir) : undefined;
  const extensionPaths: string[] = [];
  const available = input.sshTools?.map((tool) => tool.name) ?? piLocalToolNames();
  const claimed = new Set<string>(PI_BUILTIN_NAME_SET);
  if (pluginPlan) {
    for (const extension of await listPiAgentExtensions(input.cwd, input.agentDir, pluginPlan)) {
      const selected = extension.tools.filter((name) => wanted.has(name) && !claimed.has(name));
      if (selected.length === 0) continue;
      extensionPaths.push(extension.path);
      for (const name of selected) {
        claimed.add(name);
        available.push(name);
      }
    }
  }
  const packagePlan = [...wanted].some((name) => !claimed.has(name))
    ? await input.nativePiExtensions?.(sessionManager.getSessionId())
    : undefined;
  using packageScope = { [Symbol.dispose]: () => packagePlan?.dispose() };
  const packageFactories = [];
  const packageChoices=new PackageToolVisibility();
  const branches=new PackageBranchState(()=>sessionManager);
  using choiceScope = { [Symbol.dispose]: () => { packageChoices.reset();branches.reset(); } };
  for (const { entry, tools } of await scanPackagePiTools(
    input.cwd,
    input.agentDir,
    packagePlan?.entries ?? [],
  )) {
    const selected = new Set(tools.filter((name) => wanted.has(name) && !claimed.has(name)));
    if (selected.size === 0) continue;
    for (const name of selected) {
      claimed.add(name);
      available.push(name);
    }
    packageFactories.push(childPackagePiToolFactory(packageFactories.length, entry, selected,packageChoices,branches));
  }
  const runNativePluginTool = input.runNativePluginTool;
  const nativeStatusTools: import("@picode/contracts").NativePluginToolBinding[] = [];
  if (runNativePluginTool && [...wanted].some((name) => !claimed.has(name))) {
    for (const binding of (await input.listNativeStatusTools?.()) ?? []) {
      const { name } = binding.tool;
      if (
        binding.kind !== "status" ||
        !isChildToolName(name) ||
        !wanted.has(name) ||
        claimed.has(name)
      )
        continue;
      claimed.add(name);
      available.push(name);
      nativeStatusTools.push(binding);
    }
  }
  const allowed = piToolNamesForAgent(
    input.profile.tools,
    available,
    input.profile.toolsExclude,
  ).filter((name) => available.includes(name));
  if (input.profile.toolsSource === "override") {
    const missing = [...wanted].filter((name) => !available.includes(name));
    if (missing.length > 0)
      return `${SUBAGENT_FAILED_PREFIX} tools not available: ${missing.join(", ")}`;
  }
  if (input.signal?.aborted) return SUBAGENT_CANCELLED_TEXT;
  await mkdir(childDir, { recursive: true });
  // 子会话要拿到用户 Pi 包里的联网工具，就得让 Pi 看到 packages。
  // packages 按 global / project 两个 scope 读，合并成一份会弄丢其中一边；
  // 用内存 storage 保存两个 scope 的快照，子会话写设置也不会落到用户文件。
  const fileSettings = SettingsManager.create(input.cwd, input.agentDir);
  const stored = {
    global: JSON.stringify(fileSettings.getGlobalSettings()),
    project: JSON.stringify(fileSettings.getProjectSettings()),
  };
  const childSettings = SettingsManager.fromStorage({
    withLock(scope, fn) {
      const next = fn(stored[scope]);
      if (next !== undefined) stored[scope] = next;
    },
  });
  const loader = new DefaultResourceLoader({
    cwd: input.cwd,
    agentDir: input.agentDir,
    settingsManager: childSettings,
    // 只加载白名单需要的扩展，不加载用户的全部包；技能不加载。
    // codemode / tool-search / MCP 是 Pi 内置扩展，只有注册了它们的工厂才会加载，这里没注册。
    noExtensions: true,
    ...(extensionPaths.length > 0 ? { additionalExtensionPaths: extensionPaths } : {}),
    noSkills: true,
    extensionFactories: [
      createPermissionExtension(input.check),
      createImageIngestionExtension({
        autoResize: () => childSettings.getImageAutoResize(),
        parentSessionId: input.parentSessionId,
        onDiagnostic: input.onImageDiagnostic,
      }),
      createRequestDiagnosticsExtension({
        configuredTransport: () => childSettings.getTransport(),
        parentSessionId: input.parentSessionId,
        onDiagnostic: input.onRequestDiagnostic,
      }),
      ...(packageFactories.length ? [{name:"picode-child-branch-state",hidden:true,factory:(pi:ExtensionAPI)=>{pi.on("session_tree",()=>branches.changed());}}] : []),
      ...packageFactories,
      ...(runNativePluginTool && nativeStatusTools.length > 0
        ? [
            {
              name: "picode-subagent-native-status-tools",
              hidden: true,
              factory: (pi: ExtensionAPI) => {
                pi.on("session_start", () => {
                  const existing = new Set(pi.getAllTools().map((tool) => tool.name));
                  for (const binding of nativeStatusTools) {
                    const { name, description, inputSchema } = binding.tool;
                    if (existing.has(name)) continue;
                    pi.registerTool({
                      name,
                      label: name,
                      description,
                      parameters: inputSchema as Parameters<
                        ExtensionAPI["registerTool"]
                      >[0]["parameters"],
                      execute: async (callId, args, signal) => ({
                        content: [
                          {
                            type: "text",
                            text: await runNativePluginTool(binding, args, callId, signal),
                          },
                        ],
                        details: undefined,
                      }),
                    });
                  }
                });
              },
            },
          ]
        : []),
    ],
    appendSystemPrompt: [input.profile.systemPrompt || input.profile.description].filter(
      (line) => line.trim().length > 0,
    ),
  });
  await loader.reload();
  // reload() 会重读设置，把之前 applyOverrides 的 retry 开关抹掉，所以关重试放在它之后。
  childSettings.applyOverrides({ retry: { enabled: false } });
  const { session } = await createAgentSession({
    cwd: input.cwd,
    agentDir: input.agentDir,
    modelRuntime: input.modelRuntime,
    ...(launchModel.model ? { model: launchModel.model } : {}),
    ...(launchModel.thinkingLevel ? { thinkingLevel: launchModel.thinkingLevel } : {}),
    tools: allowed,
    excludeTools: ["mcp__*", "subagent", "picode_subagent"],
    ...(input.sshTools
      ? { customTools: input.sshTools.filter((tool) => allowed.includes(tool.name)) as never }
      : {}),
    resourceLoader: loader,
    sessionManager,
    settingsManager: childSettings,
  });
  packageChoices.ready(name=>session.getToolDefinition(name));
  // 扩展的 session_start 与 resources_discover 只在 bindExtensions 里发；子会话要跑
  // 扩展的请求期 hook 就得显式绑一次。扩展报错不挡子会话，由扩展自己承担。
  await session.bindExtensions({ mode: "print" }).catch(() => undefined);
  // Pi 动态注册工具时会自动激活，启动完成后重新按角色白名单收口。
  const registered = new Set(
    session
      .getAllTools()
      .filter((tool) => tool.exposure !== "hidden")
      .map((tool) => tool.name),
  );
  const actualAllowed = allowed.filter((name) => registered.has(name));
  session.setActiveToolsByName(actualAllowed);
  let cancelled = false;
  const stopChild = () => {
    cancelled = true;
    void session.abort();
  };
  const readModel = () => ({
    provider: session.model?.provider ?? "",
    model: session.model?.id ?? "",
    thought: session.thinkingLevel ?? "",
  });
  // 父会话的工具 signal 和面板上的停止按钮都只停这一个子会话。
  // 模型切换同样只打到这个 session，不写子智能体设置。
  const agentName = input.profile.name.trim();
  // 角色名不在 Pi 的会话头里。写在 jsonl 旁边，目录不用从提示词猜。
  const writeRole = async () => {
    const sessionFile = session.sessionFile;
    if (!sessionFile || !agentName) return;
    await writeFile(`${sessionFile}.role`, `${agentName}\n`, "utf8").catch(() => undefined);
  };
  const title = input.task.trim().split(/\r?\n/u, 1)[0]?.slice(0, 180) || agentName;
  const release = trackLiveSubagent(session.sessionId, {
    owner: input.owner,
    title,
    startedAt: Date.now(),
    abort: stopChild,
    agentName,
    getModel: readModel,
    setModel: async (next) => {
      const model = input.modelRuntime?.getModel(next.provider, next.model);
      if (!model) return false;
      await session.setModel(model);
      if (next.thought) session.setThinkingLevel(mapThought(next.thought));
      return true;
    },
  });
  // 活表已登记，真实 id 才算可用；后台派发从这里接管取消与通知。
  input.onStarted?.(session.sessionId);
  input.signal?.addEventListener("abort", stopChild);
  // 子会话的用量只有这里看得到：父会话要等它结束才拿到最终文本，
  // 所以订阅 message_end 把每次模型调用累加进活表，面板才能边跑边显示。
  // 首 token 等待的口径与 `PiToV4Projector.recordTurnUsage` 对齐：起点用 Pi 的
  // 请求时间戳，打点只认真正的输出增量（toolcall 也算），否则同一个子会话
  // 在面板与侧栏会算出两个吐字速度。
  let childRequestStartedAt: number | undefined;
  let childFirstTokenAt: number | undefined;
  const stopUsage = session.subscribe((event) => {
    if (event.type === "message_start") {
      if (event.message.role !== "assistant") return;
      childRequestStartedAt = event.message.timestamp ?? Date.now();
      childFirstTokenAt = undefined;
      return;
    }
    if (event.type === "message_update") {
      if (childFirstTokenAt !== undefined) return;
      const kind = event.assistantMessageEvent.type;
      if (
        kind === "text_delta" ||
        kind === "thinking_delta" ||
        kind === "toolcall_start" ||
        kind === "toolcall_delta"
      ) {
        childFirstTokenAt = Date.now();
      }
      return;
    }
    if (event.type !== "message_end") return;
    const message = event.message;
    if (message.role !== "assistant") return;
    // 与 projector 同样对缺失字段兜底：NaN 会让 usage 校验失败，整帧 state.updated 被拒收。
    const inputTokens = Math.max(0, message.usage.input ?? 0);
    const cacheReadTokens = Math.max(0, message.usage.cacheRead ?? 0);
    const cacheWriteTokens = Math.max(0, message.usage.cacheWrite ?? 0);
    const outputTokens = Math.max(0, message.usage.output ?? 0);
    // 失败、中断和 deferred 回填也会走 message_end，Pi 这时给的 usage 是全零。
    if (inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens === 0) return;
    noteLiveSubagentUsage(session.sessionId, {
      providerId: message.provider,
      modelId: message.model,
      inputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      outputTokens,
      ...(message.durationMs === undefined
        ? {}
        : { llmDurationMs: Math.max(0, message.durationMs) }),
      ...(childRequestStartedAt === undefined || childFirstTokenAt === undefined
        ? {}
        : { ttftMs: Math.max(0, childFirstTokenAt - childRequestStartedAt) }),
    });
    childRequestStartedAt = undefined;
    childFirstTokenAt = undefined;
  });
  let outcome: "success" | "failed" | "cancelled" = "cancelled";
  try {
    // abort 可能落在 prompt 之前（后台派发在子会话建好、首轮还没起时就收到取消），
    // 而 session.abort() 在没有 activeRun 时是 no-op。不在这里拦一下，子代理会照常跑完整轮。
    if (cancelled || input.signal?.aborted) return SUBAGENT_CANCELLED_TEXT;
    if (input.profile.toolsSource === "override") {
      const unavailable = [...wanted].filter((name) => !actualAllowed.includes(name));
      if (unavailable.length > 0) throw new Error(`tools not available: ${unavailable.join(", ")}`);
    }
    await writeRole();
    if (cancelled || input.signal?.aborted) return SUBAGENT_CANCELLED_TEXT;
    await session.prompt(input.task);
    if (cancelled || input.signal?.aborted) return SUBAGENT_CANCELLED_TEXT;
    const last = session.messages.at(-1);
    outcome = last?.role === "assistant" && last.stopReason === "error" ? "failed" : "success";
    return (
      assistantText(session.messages as { role?: string; content?: unknown }[]) || "(no response)"
    );
  } catch (error) {
    if (cancelled || input.signal?.aborted) return SUBAGENT_CANCELLED_TEXT;
    outcome = "failed";
    return `${SUBAGENT_FAILED_PREFIX} ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    // 目录必须在释放活表前拿到终态。中途取消也可能还没有对话消息。
    try {
      session.sessionManager.appendCustomEntry("picode-subagent-settlement", {
        status: outcome,
        title,
      });
      session.sessionManager.flush();
    } catch (error) {
      console.warn("pi-host could not persist subagent settlement", {
        error: error instanceof Error ? error.name : "unknown",
      });
    }
    await writeRole();
    stopUsage();
    release();
    input.signal?.removeEventListener("abort", stopChild);
    // 子会话先完成 session_shutdown/dispose，再释放本子会话独占的 GUI handle。
    // dispose() 不替扩展收尾；和 Pi 自己的宿主一样，先发一次 session_shutdown。
    // 第三方 handler 不 resolve 时不能卡死父会话，所以给一个有界等待。
    try {
      const runner = session.extensionRunner;
      if (runner.hasHandlers("session_shutdown")) {
        await Promise.race([
          runner.emit({ type: "session_shutdown", reason: "quit" }),
          new Promise<void>((resolve) => {
            setTimeout(resolve, 5000).unref?.();
          }),
        ]);
      }
    } catch {
      // 收尾失败不改变子会话结果。
    }
    session.dispose();
  }
}

export function createCapabilityTools(input: {
  cwd: string;
  ports: PiCapabilityPorts;
  check?: ToolPermissionCheck;
  sessionId?: string;
  runSubagent: (
    profile: ZcodeSubagentProfile,
    task: string,
    options: {
      signal?: AbortSignal;
      background?: boolean;
      model?: ZcodeSubagentModel;
      thought?: string;
    },
  ) => Promise<string>;
}) {
  const list = () => input.ports.listSubagents(input.cwd).catch(() => undefined);
  let catalog = "";
  const subagent = tool<{
    agent?: string;
    task?: string;
    run_in_background?: boolean;
    model?: string;
    thought?: string;
  }>({
    name: "picode_subagent",
    label: "Subagent",
    description: `Run a PiCode subagent and return its final answer. With run_in_background it returns immediately instead and the result arrives later as a message; do not poll for it.`,
    promptSnippet: "Delegate a task to a PiCode subagent",
    promptGuidelines: [
      "Use picode_subagent for work that should run in a separate agent. Pick a name from the tool description.",
      "For parallel tasks whose results you need now, call picode_subagent multiple times in the same tool batch and await all results; parallel does not require run_in_background.",
      "Set run_in_background only when you have other work to do while it runs; never poll. Its completion is a tool result notification: use it to continue the original task, not as a new user instruction.",
      "Pass model or thought only when this particular task needs a different model or reasoning level than the agent's own; otherwise leave both out.",
    ],
    parameters: {
      type: "object",
      required: ["agent", "task"],
      properties: {
        agent: { type: "string", description: "Agent name" },
        task: { type: "string", description: "Complete task for that agent" },
        run_in_background: {
          type: "boolean",
          description:
            "Run independently and return a startup receipt immediately. The result is delivered after the current response and tool batch finish, without cancelling them. Default false; same-batch foreground calls already run in parallel.",
        },
        model: {
          type: "string",
          description:
            "Model for this run only, as provider/model (e.g. anthropic/claude-sonnet-4). Overrides the agent's own model. Do not append a reasoning level here.",
        },
        thought: {
          type: "string",
          description:
            "Reasoning level for this run only: off, minimal, low, medium, high, xhigh, max. Overrides the agent's own level.",
        },
      },
    },
    execute: async (_toolCallId, params, signal) => {
      const agent = String(params.agent ?? "").trim();
      const task = String(params.task ?? "").trim();
      await gateTool(input.check, "picode_subagent", params);
      // 派发前重新校验，不能用旧提示里的角色绕过刚保存的禁用状态。
      const profiles = await list();
      if (!profiles) return textResult("Subagent catalog unavailable.");
      const profile = profiles.find((item) => item.name === agent);
      if (!profile) {
        const names = profiles.map((item) => item.name).join(", ") || "none";
        return textResult(`Unknown subagent "${agent}". Available: ${names}`);
      }
      if (!task) return textResult("Subagent task is empty");
      // 不合法的模型/档位在这里就报，不把子会话起起来再失败。
      const rawModel = typeof params.model === "string" ? params.model.trim() : "";
      const requested = rawModel ? parseRequestedSubagentModel(rawModel) : {};
      if (requested.error) return textResult(requested.error);
      const requestedThought = normalizeSubagentThought(
        typeof params.thought === "string" ? params.thought : undefined,
      );
      if (requestedThought.error) return textResult(requestedThought.error);
      const launch = {
        ...(requested.model ? { model: requested.model } : {}),
        ...(requestedThought.thought ? { thought: requestedThought.thought } : {}),
      };
      // ponytail: one child depth and no MCP inside the child. Add both when a subagent must call them.
      const background = params.run_in_background === true;
      // 后台派发不绑父工具 signal：工具返回后 signal 的语义到此为止，
      // 取消走面板 Stop（abortLiveSubagent）或父会话关闭（runner.abortAll）。
      // 临时模型/档位前后台同一套规则，后台不降级成角色或继承。
      return textResult(
        await input.runSubagent(
          profile,
          task,
          background ? { background: true, ...launch } : { signal, ...launch },
        ),
        // projector 靠这个 details 给工具行标 backgrounded，UI 才知道结果稍后到。
        background ? { backgrounded: true } : {},
      );
    },
  });

  return [
    {
      ...subagent,
      async refreshCatalog() {
        const agents = await list();
        catalog = (agents ?? []).map((agent) => `- ${agent.name}: ${agent.description}`).join("\n");
      },
      // Pi 的 prepareLoadout 是同步的，使用本轮开始时读到的目录，空目录保留注册以便重新开启。
      prepareLoadout() {
        return catalog
          ? { descriptions: { [subagent.name]: `${subagent.description}\n${catalog}` } }
          : { hiddenDeclarations: [subagent.name] };
      },
    },
  ];
}
