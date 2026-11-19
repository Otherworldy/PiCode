import type { PluginContribution, PluginContributionKind } from "@picode/contracts";
import { type McpConnectionTap, McpTapRegistry } from "./mcp-connection-tap.js";
import type { ToolPermissionCheck } from "./permission-gate.js";

/**
 * 会话侧能力宿主：授权、模式、工具门禁与预算的仲裁点。
 *
 * 三条硬约束：
 * - 只看绑定（Host 从安装记录与授权推导），不看插件自称的 id/名字。
 * - 端口缺席时回答 `plugin_capability_unsupported`，不假装成功。
 * - 撤销/关闭后先断绑再结算，迟到结果不投影。
 */

export interface NativePluginCapabilityBinding {
  pluginId: string;
  /** 运行时 namespaced server 名（`plugin:<name>:<server>`）。 */
  serverName: string;
  epoch: number;
  installDigest: string;
  /** 已授予且本次装配的能力。 */
  capabilities: PluginContributionKind[];
  contributions: PluginContribution[];
}

export interface NativePluginCapabilityPorts {
  /** 原生问卷/确认。缺席时不提供 ask。 */
  ask?: (input: { pluginId: string; questions: unknown }) => Promise<unknown>;
  status?: (input: { pluginId: string; key: string; text: string }) => void;
  progress?: (input: {
    pluginId: string;
    id: string;
    label?: string;
    current?: number;
    total?: number;
  }) => void;
  backgroundWork?: (input: {
    pluginId: string;
    workId: string;
    state: string;
    label?: string;
    outputTail?: string;
  }) => void;
  review?: (input: { pluginId: string; title: string; resourceUri?: string }) => Promise<unknown>;
  modelCatalog?: (input: {
    pluginId: string;
    providerName: string;
    entries: readonly unknown[];
  }) => Promise<void>;
  continuation?: (input: { pluginId: string; reason: string }) => Promise<boolean>;
}

export interface NativePluginCapabilityHostInput {
  sessionId: string;
  workspaceIdentity: string;
  workspacePath: string;
  bindings: readonly NativePluginCapabilityBinding[];
  taps: McpTapRegistry;
  ports?: NativePluginCapabilityPorts;
}

const MAX_STATUS_ENTRIES = 64;
const MAX_PROGRESS_ENTRIES = 32;
const MAX_EVENTS_PER_SECOND = 20;
const TAP_PROTOCOL_VERSION = 1;
const SHELL_TOOLS = new Set(["bash", "powershell", "shell", "terminal"]);
/** 无法证明约束适用的嵌套入口：策略生效期间直接拒绝。 */
const NESTED_TOOL_ENTRIES = new Set(["codemode", "tool_search", "task", "delegate"]);
const PATH_ARG_KEYS = ["file_path", "filePath", "filepath", "path", "target", "target_path"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unsupported(reason: string): Error {
  return Object.assign(new Error(reason), { code: "plugin_capability_unsupported" });
}

/** `designs/**\/*.html` 这类清单声明转成正则；相对路径按 `/` 归一。 */
export function compilePathPattern(pattern: string): RegExp {
  const normalized = pattern.replaceAll("\\", "/").replace(/^\.\//, "");
  let source = "";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char === "*") {
      if (normalized[index + 1] === "*") {
        source += ".*";
        index += 1;
        // `**/` 也要匹配零层目录。
        if (normalized[index + 1] === "/") index += 1;
        continue;
      }
      source += "[^/]*";
      continue;
    }
    source += char === "?" ? "[^/]" : char!.replace(/[.+^${}()|[\]]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

function normalizeCandidatePath(value: string): string | undefined {
  const normalized = value.replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized)) {
    // 绝对路径按工作区相对化；工作区外的绝对路径由调用方比较失败处理。
    return normalized;
  }
  const segments = normalized.split("/");
  if (segments.includes("..")) return undefined;
  return normalized.replace(/^\.\//, "");
}

function readPathArgs(args: unknown): string[] {
  if (!isRecord(args)) return [];
  const paths: string[] = [];
  for (const key of PATH_ARG_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value.trim().length > 0) paths.push(value.trim());
  }
  return paths;
}

export class NativePluginCapabilityHost {
  private disposed = false;
  private readonly detachers: Array<() => void> = [];
  private readonly eventWindow: number[] = [];
  private readonly statusKeys = new Set<string>();
  private readonly progressKeys = new Set<string>();
  /** 每个回合的续跑预算（按插件），由宿主在用户发起新一轮时重置。 */
  private readonly continuationBudget = new Map<string, number>();

  constructor(private readonly input: NativePluginCapabilityHostInput) {}

  get bindings(): readonly NativePluginCapabilityBinding[] {
    return this.input.bindings;
  }

  /** 握手：把 Host 推导出的绑定下发给插件，并登记该连接的反向请求/通知。 */
  async attach(): Promise<void> {
    for (const binding of this.input.bindings) {
      const tap = this.input.taps.get(binding.serverName);
      if (!tap) continue;
      this.register(binding, tap);
      try {
        await tap.request("picode/handshake", {
          capabilities: binding.capabilities,
          epoch: binding.epoch,
          pluginId: binding.pluginId,
          sessionId: this.input.sessionId,
          version: TAP_PROTOCOL_VERSION,
          workspaceIdentity: this.input.workspaceIdentity,
        });
      } catch {
        // 插件没实现握手：不重试、不降级成更宽的能力，只是这个连接没有动态能力。
        this.detachers.push(() => undefined);
      }
    }
  }

  /** 用户发起新一轮：续跑预算重算。 */
  resetTurn(): void {
    this.continuationBudget.clear();
  }

  dispose(reason = "session closed"): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const detach of this.detachers.splice(0)) detach();
    this.statusKeys.clear();
    this.progressKeys.clear();
    this.continuationBudget.clear();
    void reason;
  }

  /**
   * 工具门禁：只收紧。返回 deny 时由 Pi 的 `tool_call` 闸阻断，
   * 不替换工具实现，也不放宽既有授权。
   */
  async checkToolPolicy(toolName: string, args: unknown): Promise<void> {
    const policies = this.activePolicies();
    if (policies.length === 0) return;
    const baseName = toolName.includes("__") ? toolName.split("__").pop()! : toolName;
    for (const { binding, policy } of policies) {
      // denyShell 独立于 tools 名单：声明了就覆盖所有 shell 入口。
      if (policy.denyShell && SHELL_TOOLS.has(baseName)) {
        throw Object.assign(new Error(`${binding.pluginId} denies shell tools`), {
          code: "plugin_capability_tool_policy",
        });
      }
      if (!policy.tools.includes(baseName) && !policy.tools.includes(toolName)) continue;
      if (policy.pathPatterns.length === 0) continue;
      const candidates = readPathArgs(args);
      if (candidates.length === 0) {
        // 这条工具按策略只允许写白名单路径；没有路径就无法证明，拒绝。
        throw Object.assign(new Error(`${binding.pluginId} requires a whitelisted path`), {
          code: "plugin_capability_tool_policy",
        });
      }
      const patterns = policy.pathPatterns.map(compilePathPattern);
      for (const candidate of candidates) {
        const normalized = normalizeCandidatePath(candidate);
        const absolute = candidate.replaceAll("\\", "/");
        const relativeToWorkspace = absolute.startsWith(
          `${this.input.workspacePath.replaceAll("\\", "/")}/`,
        )
          ? absolute.slice(this.input.workspacePath.replaceAll("\\", "/").length + 1)
          : absolute;
        const matches = patterns.some(
          (pattern) =>
            pattern.test(relativeToWorkspace) || (normalized ? pattern.test(normalized) : false),
        );
        if (!matches) {
          throw Object.assign(new Error(`${binding.pluginId} rejects path ${candidate}`), {
            code: "plugin_capability_tool_policy",
          });
        }
      }
    }
    if (NESTED_TOOL_ENTRIES.has(baseName) && policies.length > 0) {
      // 嵌套入口（codemode 等）不受工具名约束，无法证明策略适用：直接拒绝。
      throw Object.assign(new Error("Nested tool entries are blocked while a tool policy is active"), {
        code: "plugin_capability_tool_policy",
      });
    }
  }

  /** 包成既有 permission check：与用户授权、cowork 模式共用同一个 `tool_call` 闸。 */
  wrapPermissionCheck(base: ToolPermissionCheck | undefined): ToolPermissionCheck {
    return async (request) => {
      await this.checkToolPolicy(request.toolName, request.args);
      return base ? base(request) : "allow";
    };
  }

  /** 宿主主动请求模型目录刷新；失败保留上次确认的目录（由端口决定）。 */
  async refreshModelCatalog(pluginId: string): Promise<void> {
    if (this.disposed) throw unsupported("plugin_capability_detached");
    const binding = this.bindings.find((entry) => entry.pluginId === pluginId);
    if (!binding?.capabilities.includes("modelCatalog")) {
      throw unsupported("modelCatalog is not granted");
    }
    const tap = this.input.taps.get(binding.serverName);
    if (!tap) throw unsupported("modelCatalog channel is unavailable");
    const contribution = binding.contributions.find((entry) => entry.kind === "modelCatalog");
    const result = await tap.request("picode/modelCatalog/refresh", {
      providerName: contribution && "providerName" in contribution ? contribution.providerName : "",
    });
    const entries = isRecord(result) && Array.isArray(result.entries) ? result.entries : [];
    const port = this.input.ports?.modelCatalog;
    if (!port) throw unsupported("model catalog port is unavailable");
    await port({
      entries,
      pluginId,
      providerName: contribution && "providerName" in contribution ? contribution.providerName : "",
    });
  }

  /** 停止后台工作；工作项归属由 `pluginId + workId` 决定。 */
  async stopBackgroundWork(pluginId: string, workId: string): Promise<boolean> {
    if (this.disposed) return false;
    const binding = this.bindings.find((entry) => entry.pluginId === pluginId);
    if (!binding?.capabilities.includes("backgroundWork")) return false;
    const tap = this.input.taps.get(binding.serverName);
    if (!tap) return false;
    const result = await tap.request("picode/backgroundWork/stop", { workId });
    return isRecord(result) && result.stopped === true;
  }

  private activePolicies(): Array<{
    binding: NativePluginCapabilityBinding;
    policy: Extract<PluginContribution, { kind: "toolPolicy" }>;
  }> {
    const active: Array<{
      binding: NativePluginCapabilityBinding;
      policy: Extract<PluginContribution, { kind: "toolPolicy" }>;
    }> = [];
    if (this.disposed) return active;
    for (const binding of this.bindings) {
      if (!binding.capabilities.includes("toolPolicy")) continue;
      for (const contribution of binding.contributions) {
        if (contribution.kind === "toolPolicy") active.push({ binding, policy: contribution });
      }
    }
    return active;
  }

  private register(binding: NativePluginCapabilityBinding, tap: McpConnectionTap): void {
    const detach = (): void => undefined;
    this.detachers.push(detach);
    if (binding.capabilities.includes("ask")) {
      this.detachers.push(
        tap.onRequest("picode/ask", async (params) => {
          const port = this.input.ports?.ask;
          if (!port) throw unsupported("ask port is unavailable");
          return port({ pluginId: binding.pluginId, questions: isRecord(params) ? params.questions : params });
        }),
      );
    }
    if (binding.capabilities.includes("status")) {
      this.detachers.push(
        tap.onNotification("picode/status", (params) => {
          if (!this.takeEvent()) return;
          const key = isRecord(params) && typeof params.key === "string" ? params.key : "";
          const text = isRecord(params) && typeof params.text === "string" ? params.text : "";
          if (!key || !this.trackKey(this.statusKeys, key, MAX_STATUS_ENTRIES)) return;
          this.input.ports?.status?.({ key, pluginId: binding.pluginId, text: text.slice(0, 400) });
        }),
      );
      this.detachers.push(
        tap.onNotification("picode/progress", (params) => {
          if (!this.takeEvent()) return;
          const record = isRecord(params) ? params : {};
          const id = typeof record.id === "string" ? record.id : "";
          if (!id || !this.trackKey(this.progressKeys, id, MAX_PROGRESS_ENTRIES)) return;
          this.input.ports?.progress?.({
            ...(typeof record.current === "number" ? { current: record.current } : {}),
            id,
            ...(typeof record.label === "string" ? { label: record.label.slice(0, 200) } : {}),
            pluginId: binding.pluginId,
            ...(typeof record.total === "number" ? { total: record.total } : {}),
          });
        }),
      );
    }
    if (binding.capabilities.includes("backgroundWork")) {
      this.detachers.push(
        tap.onNotification("picode/backgroundWork/changed", (params) => {
          if (!this.takeEvent()) return;
          const record = isRecord(params) ? params : {};
          const workId = typeof record.workId === "string" ? record.workId : "";
          const state = typeof record.state === "string" ? record.state : "";
          if (!workId || !state) return;
          this.input.ports?.backgroundWork?.({
            ...(typeof record.label === "string" ? { label: record.label.slice(0, 200) } : {}),
            ...(typeof record.outputTail === "string"
              ? { outputTail: record.outputTail.slice(-4000) }
              : {}),
            pluginId: binding.pluginId,
            state: state.slice(0, 40),
            workId,
          });
        }),
      );
    }
    if (binding.capabilities.includes("review")) {
      this.detachers.push(
        tap.onRequest("picode/review/open", async (params) => {
          const port = this.input.ports?.review;
          if (!port) throw unsupported("review port is unavailable");
          const record = isRecord(params) ? params : {};
          return port({
            pluginId: binding.pluginId,
            ...(typeof record.resourceUri === "string" ? { resourceUri: record.resourceUri } : {}),
            title: typeof record.title === "string" ? record.title.slice(0, 200) : "",
          });
        }),
      );
    }
    if (binding.capabilities.includes("turnSignal")) {
      this.detachers.push(
        tap.onRequest("picode/continue", async (params) => {
          const port = this.input.ports?.continuation;
          if (!port) throw unsupported("continuation port is unavailable");
          const contribution = binding.contributions.find((entry) => entry.kind === "turnSignal");
          const max = contribution && "maxContinuations" in contribution
            ? contribution.maxContinuations
            : 0;
          const used = this.continuationBudget.get(binding.pluginId) ?? 0;
          if (used >= max) return { accepted: false };
          this.continuationBudget.set(binding.pluginId, used + 1);
          const accepted = await port({
            pluginId: binding.pluginId,
            reason: isRecord(params) && typeof params.reason === "string" ? params.reason : "",
          });
          return { accepted };
        }),
      );
    }
  }

  private takeEvent(): boolean {
    if (this.disposed) return false;
    const now = Date.now();
    while (this.eventWindow.length > 0 && now - this.eventWindow[0]! > 1000) {
      this.eventWindow.shift();
    }
    if (this.eventWindow.length >= MAX_EVENTS_PER_SECOND) return false;
    this.eventWindow.push(now);
    return true;
  }

  private trackKey(set: Set<string>, key: string, max: number): boolean {
    if (set.has(key)) return true;
    if (set.size >= max) return false;
    set.add(key);
    return true;
  }
}

export async function attachNativePluginCapabilities(input: {
  sessionId: string;
  workspaceIdentity: string;
  workspacePath: string;
  bindings: readonly NativePluginCapabilityBinding[];
  taps: McpTapRegistry;
  ports?: NativePluginCapabilityPorts;
}): Promise<NativePluginCapabilityHost> {
  const host = new NativePluginCapabilityHost(input);
  await host.attach();
  return host;
}