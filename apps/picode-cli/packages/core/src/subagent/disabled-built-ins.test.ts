import { BUILT_IN_SUBAGENTS } from "@picode/shared";
import { describe, expect, it } from "vitest";
import { initializeRuntimeTooling } from "../runtime/helpers/runtime-tools.js";
import type { AgentRuntimeInternal } from "../runtime/internal.js";
import { refreshBranchAwareBuiltInTools } from "../runtime/methods/embedded-search-branch.js";
import { createDefaultSubagentPort } from "../runtime/methods/subagent.js";
import type { AgentRuntimeDeps } from "../runtime/types.js";
import { ToolRegistryImpl } from "../tool/registry.js";
import {
  formatAgentProfilesForPrompt,
  normalizeAgentProfiles,
  type AgentProfile,
} from "./profile.js";

const custom: AgentProfile = {
  name: "worker",
  source: "project",
  description: "Project worker",
  systemPrompt: "Project instructions",
};

describe("disabled built-in subagents", () => {
  it("filters only built-ins, including pre-normalized profiles", () => {
    const options = { disabledBuiltInNames: BUILT_IN_SUBAGENTS.map((agent) => agent.name) };
    expect(normalizeAgentProfiles(normalizeAgentProfiles([]), options)).toEqual([]);
    expect(formatAgentProfilesForPrompt([], options)).toBeNull();
    expect(normalizeAgentProfiles([custom], options)).toEqual([custom]);
    expect(formatAgentProfilesForPrompt([custom], options)).toContain("- worker: Project worker");
    expect(formatAgentProfilesForPrompt([])).toContain("- delegate:");
  });

  it("keeps Agent and Task descriptions filtered across branch refresh", () => {
    const registry = new ToolRegistryImpl();
    const runtime = {
      sessionId: "test-session",
      config: { subagents: { disabledBuiltInNames: ["delegate", "worker"], profiles: [custom] } },
      registry,
      subagentPort: {},
    } as unknown as AgentRuntimeInternal;
    initializeRuntimeTooling(runtime, { toolExecutor: {} } as AgentRuntimeDeps, runtime.sessionId);
    function checkDescriptions() {
      for (const name of ["Agent", "Task"]) {
        const description = registry.getMetadata(name)?.description;
        expect(description).toContain("- worker: Project worker");
        expect(description).not.toContain("- delegate:");
        expect(description).not.toContain("If omitted, the delegate agent is used");
      }
    }
    checkDescriptions();
    refreshBranchAwareBuiltInTools(runtime);
    checkDescriptions();
  });

  it.each([false, true])("rejects disabled dispatch (background=%s)", async (runInBackground) => {
    const runtime = {
      sessionId: "test-session",
      rootTraceContext: { traceId: "test-trace" },
      config: { subagents: { disabledBuiltInNames: ["delegate"] } },
    } as unknown as AgentRuntimeInternal;
    const port = createDefaultSubagentPort.call(runtime, {} as AgentRuntimeDeps)!;
    await expect(
      port.launch({
        agentType: "delegate",
        runInBackground,
        sessionId: runtime.sessionId,
        parentToolCallId: "call",
        description: "Check dispatch",
        prompt: "Check dispatch",
        workingDirectory: ".",
        workspaceRoot: ".",
        trace: runtime.rootTraceContext,
      }),
    ).rejects.toThrow("Agent type 'delegate' not found");
  });
});
