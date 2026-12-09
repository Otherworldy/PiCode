import { AsyncLocalStorage } from "node:async_hooks";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  TOOL_INTERACTION_HANDLE, isToolInteractionResult,
  type ToolInteractionRequest,
  type PluginToolVisibility,
} from "@picode/contracts";
import type { BoundToolInteraction } from "./tool-interaction-calls.js";
import { PI_BUILTIN_NAME_SET } from "./pi-tool-names.js";

type Hook = NonNullable<ToolDefinition["prepareLoadout"]>;
type Scope = {
  hooks: Map<string, Hook>;
  desired: Set<string> | null;
  pending: Set<string> | null;
  invalid: boolean;
};
type Registry = (name: string) => Pick<ToolDefinition, "prepareLoadout"> | undefined;
const MAX_TOOLS = 256,
  MAX_TOOL_NAME = 128;

/** Only plugin preferences live here; Pi remains the sole registry, allowlist and loadout owner. */
export class PackageToolVisibility {
  private readonly scopes = new Map<string, Scope>();
  private readonly executing = new AsyncLocalStorage<symbol>();
  private registry?: Registry;
  bind(
    plugin: string,
    isCurrent: () => boolean,
    bindInteraction?: (
      name: string,
      callId: string,
      signal: AbortSignal | undefined,
    ) => BoundToolInteraction | undefined,
  ) {
    let stored = this.scopes.get(plugin);
    if (!stored) {
      stored = { hooks: new Map(), desired: null, pending: null, invalid: false };
      this.scopes.set(plugin, stored);
    }
    const scope = stored,
      current = () => this.scopes.get(plugin) === scope && isCurrent();
    const state: PluginToolVisibility["state"] = () =>
      !current()
        ? { status: "stale_binding" }
        : scope.invalid
          ? { status: "invalid_tool" }
          : {
              status: this.registry ? "ready" : "pending",
              desired:
                (this.registry ? scope.desired : scope.pending) === null
                  ? null
                  : [...(this.registry ? scope.desired! : scope.pending!)],
            };
    const handle: PluginToolVisibility = {
      state,
      set: (names) => {
        if (!current()) return { status: "stale_binding" };
        if (
          !Array.isArray(names) ||
          names.length > MAX_TOOLS ||
          new Set(names).size !== names.length ||
          names.some(
            (n) =>
              typeof n !== "string" ||
              !n.length ||
              n.length > MAX_TOOL_NAME ||
              PI_BUILTIN_NAME_SET.has(n),
          )
        )
          return { status: "invalid_tool" };
        const next = new Set(names);
        if (this.registry && !this.ownsAll(scope, next)) return { status: "invalid_tool" };
        scope.invalid = false;
        scope.pending = next;
        if (this.registry) scope.desired = next;
        return state();
      },
      clear: () => {
        if (current()) {
          scope.invalid = false;
          scope.pending = null;
          scope.desired = null;
        }
        return state();
      },
    };
    const wrap = <P extends ToolDefinition["parameters"], D, S>(
      tool: ToolDefinition<P, D, S>,
    ): ToolDefinition<P, D, S> => {
      if (!current()) throw new Error("Plugin tool binding expired");
      const name = tool.name;
      const prepareLoadout: Hook = (loadout) => {
        const prior = tool.prepareLoadout?.(loadout);
        if (
          PI_BUILTIN_NAME_SET.has(name) ||
          (current() && (scope.desired === null || scope.desired.has(name)))
        )
          return prior;
        return {
          ...prior,
          hiddenDeclarations: [...new Set([...(prior?.hiddenDeclarations ?? []), name])],
        };
      };
      scope.hooks.set(name, prepareLoadout);
      return {
        ...tool,
        prepareLoadout,
        execute: async (...args) => {
          if (!current()) throw new Error(`Plugin tool is no longer available: ${name}`);
          const owns = () =>
            !PI_BUILTIN_NAME_SET.has(name) &&
            this.registry?.(name)?.prepareLoadout === prepareLoadout;
          if (!bindInteraction || !owns()) return tool.execute(...args);
          const [id, params, signal, update, ctx] = args;
          const call = bindInteraction(name, id, signal);
          if (!call) return tool.execute(...args);
          const execution = Symbol();
          let live = true;
          const handle = Object.freeze({
            request: async (value: ToolInteractionRequest) => {
              if (
                !live ||
                this.executing.getStore() !== execution ||
                !current() ||
                !owns() ||
                signal?.aborted
              ) {
                throw Object.assign(new Error("Tool interaction: stale_binding"), {
                  code: "stale_binding",
                });
              }
              return call.handle.request(value);
            },
          });
          try {
            // 调用级能力不能放在共享的 pi.gui 上；不修改 Pi 传给其他工具的原始 ctx。
            const local = Object.create(ctx) as typeof ctx;
            Object.defineProperty(local, TOOL_INTERACTION_HANDLE, { value: handle });
            // 等待中的工具仍然存活，但独立 GUI/后台回调不在该执行链中，不能借用捕获的句柄。
            return await this.executing.run(execution, () =>
              (async()=>{
                const result=await tool.execute(id,params,signal,update,local);
                if(!call.answered || !call.finish)return result;
                const details=result.details as {toolInteractionResult?:unknown}|undefined;
                const wire=details?.toolInteractionResult;
                if(wire!==undefined && !isToolInteractionResult(wire))throw new Error("invalid_interaction_result");
                if(!wire && result.content.some(b=>b.type!=="text"))throw new Error("Expected confirmed image references");
                const content=await call.finish(wire??{type:"result",text:result.content.map(b=>b.type==="text"?b.text:"").join("\n")});
                return {...result,content,details:(wire?{}:result.details) as D};
              })(),
            );
          } finally {
            live = false;
            call.close();
          }
        },
      };
    };
    return {
      handle,
      wrap,
      configure: (api: ExtensionAPI) => {
        const register = api.registerTool.bind(api);
        api.registerTool = (tool) => register(wrap(tool));
      },
    };
  }
  ready(registry: Registry) {
    this.registry = registry;
    for (const scope of this.scopes.values()) {
      scope.invalid = !!scope.pending && !this.ownsAll(scope, scope.pending);
      if (!scope.invalid) scope.desired = scope.pending;
    }
  }
  private ownsAll(scope: Scope, names: Set<string>) {
    return [...names].every(
      (n) => scope.hooks.has(n) && this.registry?.(n)?.prepareLoadout === scope.hooks.get(n),
    );
  }
  reset() {
    this.registry = undefined;
    this.scopes.clear();
  }
}
