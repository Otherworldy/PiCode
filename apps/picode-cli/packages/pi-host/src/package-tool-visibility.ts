import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { PluginToolVisibility } from "@picode/contracts";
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
  private registry?: Registry;
  bind(plugin: string, isCurrent: () => boolean) {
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
          return tool.execute(...args);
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
