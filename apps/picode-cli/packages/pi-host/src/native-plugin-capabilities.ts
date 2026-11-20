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
  /** 运行时 namespaced server 名（`pluginMcpServerName`）。 */
  serverName: string;
  epoch: number;
  installDigest: string;
  /** 授权时的工作区路径；仅宿主内部复核用，不下发给插件。 */
  workspacePath?: string;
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
  /** 每个请求重新核对授权（epoch/能力集合）。返回 false 视为已撤销。同步读授权文件。 */
  verify?: (binding: NativePluginCapabilityBinding) => boolean;
  /**
   * 撤销时结算该插件已提出的待答项（界面上把它们关掉）。
   * 不结算的话问答会一直挂着，既阻塞会话重载，又让用户答一个拿不到回执的问题。
   */
  settleAsks?: (pluginId: string) => void;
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
/**
 * 无法证明约束适用的入口：策略生效期间直接拒绝。
 * `js` / `node_repl` 是宿主内置的可读写文件系统工具，不能让它绕过路径白名单。
 */
const NESTED_TOOL_ENTRIES = new Set([
  "bash",
  "codemode",
  "delegate",
  "js",
  "node_repl",
  "powershell",
  "shell",
  "task",
  "terminal",
  "tool_search",
]);
const PATH_ARG_KEYS = ["file_path", "filePath", "filepath", "path", "target", "target_path"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unsupported(reason: string): Error {
  return Object.assign(new Error(reason), { code: "plugin_capability_unsupported" });
}

function notGranted(kind: PluginContributionKind): Error {
  return Object.assign(new Error(`Capability "${kind}" is not granted`), {
    code: "plugin_capability_not_granted",
  });
}

function revoked(kind: string): Error {
  return Object.assign(new Error(`Capability "${kind}" was revoked`), {
    code: "plugin_capability_revoked",
  });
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

/**
 * 归一成工作区相对路径：任何 `..` 都按路径语义折叠，然后必须仍落在工作区内。
 * 折叠后越界的（`designs/../..`、工作区外绝对路径）返回 undefined，调用方拒绝。
 */
function resolveWorkspaceRelative(workspacePath: string, value: string): string | undefined {
  const workspace = workspacePath.replaceAll("\\", "/").replace(/\/+$/, "");
  const input = value.replaceAll("\\", "/").trim();
  if (input.length === 0) return undefined;
  const absolute =
    input.startsWith("/") || /^[A-Za-z]:\//.test(input) ? input : `${workspace}/${input}`;
  const segments: string[] = [];
  for (const segment of absolute.split("/")) {
    if (segment.length === 0 || segment === ".") continue;
    if (segment === "..") {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  const normalized = segments.join("/");
  const workspaceSegments = workspace.split("/").filter((segment) => segment.length > 0);
  const normalizedWorkspace = workspaceSegments.join("/");
  const comparable = normalized.toLowerCase();
  const comparableWorkspace = normalizedWorkspace.toLowerCase();
  const relative = comparable.startsWith(`${comparableWorkspace}/`)
    ? normalized.slice(normalizedWorkspace.length + 1)
    : comparable === comparableWorkspace
      ? ""
      : undefined;
  if (!relative) return undefined;
  return relative;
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
  /** 握手协商后启用的动态能力。 */
  private readonly active = new Map<string, Set<PluginContributionKind>>();

  constructor(private readonly input: NativePluginCapabilityHostInput) {}

  get bindings(): readonly NativePluginCapabilityBinding[] {
    return this.input.bindings;
  }

  /**
   * 握手：把 Host 推导出的绑定下发给插件，只启用双方都支持的动态能力。
   * 未声明的连接能力不被启用；握手失败或版本不认识时该连接没有动态能力（静态声明不受影响）。
   */
  async attach(): Promise<void> {
    const claimed = new Set<string>();
    for (const binding of this.input.bindings) {
      const tap = this.input.taps.get(binding.serverName);
      if (!tap) continue;
      // 连接名不含来源：只有确认这条连接真的是这个插件起的，才能把授权挂上去。
      // 归属由发现阶段的 mcpServerOwners 决定，随 server 交给 Pi，再由 registry 固定在 tap 上。
      if (tap.owner !== binding.pluginId) continue;
      if (claimed.has(binding.serverName)) continue;
      claimed.add(binding.serverName);
      this.register(binding, tap);
      // 默认按授权集合启用；插件明确列出的能力才做交集，没列则视为“未额外声明”。
      let active: PluginContributionKind[] = [...binding.capabilities];
      try {
        const result = await tap.request("picode/handshake", {
          capabilities: binding.capabilities,
          epoch: binding.epoch,
          pluginId: binding.pluginId,
          sessionId: this.input.sessionId,
          version: TAP_PROTOCOL_VERSION,
          workspaceIdentity: this.input.workspaceIdentity,
        });
        const record = isRecord(result) ? result : {};
        const version = typeof record.version === "number" ? record.version : TAP_PROTOCOL_VERSION;
        const declared = Array.isArray(record.capabilities)
          ? record.capabilities.filter((kind): kind is string => typeof kind === "string")
          : undefined;
        if (version > TAP_PROTOCOL_VERSION) {
          active = [];
        } else if (declared) {
          // 只启用双方都支持的集合；应答里没提的能力一律不启用。
          active = binding.capabilities.filter((kind) => declared.includes(kind));
        }
      } catch {
        active = [];
      }
      this.active.set(binding.pluginId, new Set(active));
      if (active.length === 0) {
        // 没有动态能力：处理器保留，但一律回答 not_granted。
        // 撤掉处理器会让插件把「版本不认识」误读成「没这个方法」。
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
    this.active.clear();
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
        const relative = resolveWorkspaceRelative(this.input.workspacePath, candidate);
        if (!relative || !patterns.some((pattern) => pattern.test(relative))) {
          throw Object.assign(new Error(`${binding.pluginId} rejects path ${candidate}`), {
            code: "plugin_capability_tool_policy",
          });
        }
      }
    }
    if (NESTED_TOOL_ENTRIES.has(baseName)) {
      // 嵌套入口（codemode / node_repl / 子代理）不受工具名约束，无法证明策略适用：直接拒绝。
      throw Object.assign(new Error("Nested tool entries are blocked while a tool policy is active"), {
        code: "plugin_capability_tool_policy",
      });
    }
    // 别的 MCP server 的工具同样能读写文件：只放行本插件自己声明的工具名。
    if (toolName.startsWith("mcp__")) {
      const owned = policies.some(({ policy }) => policy.tools.includes(baseName));
      if (!owned) {
        throw Object.assign(
          new Error("MCP tools from other servers are blocked while a tool policy is active"),
          { code: "plugin_capability_tool_policy" },
        );
      }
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

  /**
   * 登记插件声明的反向请求/通知。处理器按“声明”注册，权限在每次调用时核对：
   * 未授权返回 `plugin_capability_not_granted`，撤销后返回 `plugin_capability_revoked`，
   * 而不是让插件把“没授权”误读成“没这个方法”。
   */
  private register(binding: NativePluginCapabilityBinding, tap: McpConnectionTap): () => void {
    const declared = new Set(binding.contributions.map((contribution) => contribution.kind));
    const unsubscribers: Array<() => void> = [];
    const gate = async <T>(kind: PluginContributionKind, run: () => Promise<T> | T): Promise<T> => {
      if (this.disposed) throw revoked("session closed");
      const active = this.active.get(binding.pluginId);
      if (!binding.capabilities.includes(kind) || (active && !active.has(kind))) {
        throw notGranted(kind);
      }
      assertAuthorized(binding, kind);
      const result = await run();
      // 等待期间可能被撤销：结果回给插件前再核对一次，旧代次拿不到成功回执。
      assertAuthorized(binding, kind);
      return result;
    };
    const gateNotification = (kind: PluginContributionKind): boolean => {
      if (this.disposed) return false;
      const active = this.active.get(binding.pluginId);
      if (!binding.capabilities.includes(kind) || (active && !active.has(kind))) return false;
      // 通知同样按当前授权复核：撤销后不再投影，不等会话重开。
      const verify = this.input.ports?.verify;
      if (verify && !verify(binding)) {
        this.revoke(binding.pluginId);
        return false;
      }
      return true;
    };
    const assertAuthorized = (target: NativePluginCapabilityBinding, kind: PluginContributionKind) => {
      const verify = this.input.ports?.verify;
      if (!verify || verify(target)) return;
      this.revoke(target.pluginId);
      throw revoked(kind);
    };
    if (declared.has("ask")) {
      unsubscribers.push(
        tap.onRequest("picode/ask", async (params) =>
          gate("ask", async () => {
            const port = this.input.ports?.ask;
            if (!port) throw unsupported("ask port is unavailable");
            return port({
              pluginId: binding.pluginId,
              questions: isRecord(params) ? params.questions : params,
            });
          }),
        ),
      );
    }
    if (declared.has("status")) {
      unsubscribers.push(
        tap.onNotification("picode/status", (params) => {
          if (!this.takeEvent() || !gateNotification("status")) return;
          const key = isRecord(params) && typeof params.key === "string" ? params.key : "";
          const text = isRecord(params) && typeof params.text === "string" ? params.text : "";
          if (!key || !this.trackKey(this.statusKeys, key, MAX_STATUS_ENTRIES)) return;
          this.input.ports?.status?.({ key, pluginId: binding.pluginId, text: text.slice(0, 400) });
        }),
      );
      unsubscribers.push(
        tap.onNotification("picode/progress", (params) => {
          if (!this.takeEvent() || !gateNotification("status")) return;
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
    if (declared.has("backgroundWork")) {
      unsubscribers.push(
        tap.onNotification("picode/backgroundWork/changed", (params) => {
          if (!this.takeEvent() || !gateNotification("backgroundWork")) return;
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
    if (declared.has("review")) {
      unsubscribers.push(
        tap.onRequest("picode/review/open", async (params) =>
          gate("review", async () => {
            const port = this.input.ports?.review;
            if (!port) throw unsupported("review port is unavailable");
            const record = isRecord(params) ? params : {};
            return port({
              pluginId: binding.pluginId,
              ...(typeof record.resourceUri === "string" ? { resourceUri: record.resourceUri } : {}),
              title: typeof record.title === "string" ? record.title.slice(0, 200) : "",
            });
          }),
        ),
      );
    }
    if (declared.has("turnSignal")) {
      unsubscribers.push(
        tap.onRequest("picode/continue", async (params) =>
          gate("turnSignal", async () => {
            const port = this.input.ports?.continuation;
            if (!port) throw unsupported("continuation port is unavailable");
            const contribution = binding.contributions.find((entry) => entry.kind === "turnSignal");
            const max =
              contribution && "maxContinuations" in contribution ? contribution.maxContinuations : 0;
            const used = this.continuationBudget.get(binding.pluginId) ?? 0;
            if (used >= max) return { accepted: false };
            // 只在宿主真的接受后续跑时记账；端口拒绝不消耗预算。
            const accepted = await port({
              pluginId: binding.pluginId,
              reason: isRecord(params) && typeof params.reason === "string" ? params.reason : "",
            });
            if (accepted) this.continuationBudget.set(binding.pluginId, used + 1);
            return { accepted };
          }),
        ),
      );
    }
    let detached = false;
    const detach = (): void => {
      if (detached) return;
      detached = true;
      for (const off of unsubscribers.splice(0)) off();
    };
    this.detachers.push(detach);
    return detach;
  }

  /** 撤销一个插件的动态能力：清掉已登记的预算/状态。
   *
   * 处理器刻意保留：摘掉它们，插件下一个请求就只能拿到 `Method not found`，
   * 与「撤销后回答 `plugin_capability_revoked`」的契约相反。保留后 `gate()` 的
   * `assertAuthorized` 每请求都会拦住，同时把该连接标记为已撤销，重连也照样回答 revoked。
   */
  private revoke(pluginId: string): void {
    this.active.delete(pluginId);
    this.continuationBudget.delete(pluginId);
    this.input.taps.revoke(pluginId);
    this.input.ports?.settleAsks?.(pluginId);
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