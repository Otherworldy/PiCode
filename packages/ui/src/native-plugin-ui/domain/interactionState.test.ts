import { describe, expect, it } from "vitest";
import {
  INITIAL_INTERACTION,
  reduceInteraction,
  type NativePluginUiInteraction,
} from "./interactionState.js";

describe("native plugin ui interaction state", () => {
  it("开始调用后进入在途，重复开始不会叠加", () => {
    const pending = reduceInteraction(INITIAL_INTERACTION, { actionId: "save", type: "begin" });
    expect(pending).toEqual({ actionId: "save", phase: "pending" });
    expect(reduceInteraction(pending, { actionId: "refresh", type: "begin" })).toEqual(pending);
  });

  it("成功回执回到空闲", () => {
    const pending: NativePluginUiInteraction = { actionId: "save", phase: "pending" };
    expect(
      reduceInteraction(pending, {
        actionId: "save",
        result: { status: "ok" },
        type: "settle",
      }),
    ).toEqual(INITIAL_INTERACTION);
  });

  it("失败回执保留稳定错误码，并与拒绝区分", () => {
    const pending: NativePluginUiInteraction = { actionId: "save", phase: "pending" };
    expect(
      reduceInteraction(pending, {
        actionId: "save",
        result: { code: "plugin_action_failed", retryable: true, status: "error" },
        type: "settle",
      }),
    ).toEqual({
      actionId: "save",
      code: "plugin_action_failed",
      phase: "failed",
      retryable: true,
      status: "error",
    });
    expect(
      reduceInteraction(pending, {
        actionId: "save",
        result: { code: "plugin_action_rejected", status: "rejected" },
        type: "settle",
      }),
    ).toEqual({
      actionId: "save",
      code: "plugin_action_rejected",
      phase: "failed",
      retryable: false,
      status: "rejected",
    });
  });

  it("迟到或错配回执被丢弃", () => {
    const pending: NativePluginUiInteraction = { actionId: "save", phase: "pending" };
    expect(
      reduceInteraction(pending, {
        actionId: "refresh",
        result: { status: "ok" },
        type: "settle",
      }),
    ).toEqual(pending);
    const failed: NativePluginUiInteraction = {
      actionId: "save",
      phase: "failed",
      retryable: false,
      status: "error",
    };
    expect(
      reduceInteraction(failed, { actionId: "save", result: { status: "ok" }, type: "settle" }),
    ).toEqual(failed);
  });

  it("失败后可以重新触发同一动作", () => {
    const failed: NativePluginUiInteraction = {
      actionId: "save",
      phase: "failed",
      retryable: true,
      status: "error",
    };
    expect(reduceInteraction(failed, { actionId: "save", type: "begin" })).toEqual({
      actionId: "save",
      phase: "pending",
    });
  });
});
