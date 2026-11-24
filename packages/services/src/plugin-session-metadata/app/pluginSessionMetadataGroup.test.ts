import { describe, expect, it } from "vitest";
import { createPluginSessionMetadataBridge } from "./pluginSessionMetadataBridge.js";
import { FIXTURE_WORKSPACE, createFakeOwner, createPluginTaskMetadataFakes } from "./fixture.js";

describe("插件分组动作作用域", () => {
  it.each([
    { op: "create", title: "新组" },
    { op: "rename", groupId: "group-1", title: "改名" },
    { op: "color", groupId: "group-1", color: "red" },
    { op: "delete", groupId: "group-1" },
    { op: "move", order: { groups: [], topLevelNodes: [] } },
  ])("不调用会修改 Host 全局分组的领域入口（$op）", async (input) => {
    const fakes = createPluginTaskMetadataFakes();
    const { owner, calls } = createFakeOwner();
    const bridge = createPluginSessionMetadataBridge({ owner, tasks: fakes.port });
    const result = await bridge.run(
      { bindingId: "binding-1" },
      {
        action: "session.group",
        commandId: "group-command",
        consumeUserGesture: () => true,
        input,
        target: FIXTURE_WORKSPACE,
      },
    );
    expect(result).toMatchObject({ code: "plugin_capability_unsupported", status: "rejected" });
    expect(calls.commit).toBe(0);
    expect(fakes.calls).toEqual({});
  });
});
