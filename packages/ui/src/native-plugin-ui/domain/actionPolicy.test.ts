import { describe, expect, it } from "vitest";
import type { NativePluginUiNode } from "../contract.js";
import { collectViewActions, resolveActionAvailability } from "./actionPolicy.js";
import { INITIAL_INTERACTION, type NativePluginUiInteraction } from "./interactionState.js";

const pending: NativePluginUiInteraction = { actionId: "refresh", phase: "pending" };

describe("native plugin ui action policy", () => {
  it("收集按钮与表单动作，嵌套列表逐层遍历", () => {
    const view: NativePluginUiNode = {
      items: [
        { action: "refresh", title: "Refresh", type: "button" },
        { type: "text", text: "no action" },
        {
          items: [
            {
              fields: [{ id: "name", title: "Name" }],
              submitAction: "save",
              type: "form",
            },
          ],
          type: "list",
        },
      ],
      type: "list",
    };
    expect(collectViewActions(view)).toEqual(["refresh", "save"]);
  });

  it("未授权动作保留文案但不可触发，原因可区分", () => {
    expect(
      resolveActionAvailability({
        actionId: "save",
        allowedActions: ["refresh"],
        interaction: INITIAL_INTERACTION,
      }),
    ).toEqual({
      available: false,
      reason: "not-authorized",
    });
    expect(
      resolveActionAvailability({
        actionId: "refresh",
        allowedActions: ["refresh"],
        interaction: INITIAL_INTERACTION,
      }),
    ).toEqual({
      available: true,
    });
    expect(
      resolveActionAvailability({
        actionId: "refresh",
        allowedActions: [],
        interaction: INITIAL_INTERACTION,
      }),
    ).toEqual({
      available: false,
      reason: "not-authorized",
    });
  });

  it("在途调用阻止视图内任何第二次触发", () => {
    expect(
      resolveActionAvailability({
        actionId: "refresh",
        allowedActions: ["refresh"],
        interaction: pending,
      }),
    ).toEqual({
      available: false,
      reason: "pending",
    });
    expect(
      resolveActionAvailability({
        actionId: "save",
        allowedActions: ["save"],
        interaction: pending,
      }),
    ).toEqual({
      available: false,
      reason: "pending",
    });
  });
});
