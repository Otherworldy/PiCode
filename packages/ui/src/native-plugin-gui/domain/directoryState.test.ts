import { describe, expect, it } from "vitest";
import { buildOpenSurfaceRequestFromEvent } from "./localizeContribution.js";
import {
  guiSurfaceKeyOf,
  reduceGuiDirectoryEvent,
  reduceGuiSurfaceSnapshot,
  type GuiDirectoryState,
} from "./directoryState.js";

describe("PluginGuiDirectory state reducer", () => {
  it("applies surface snapshots, live state revisions, stream slices, and pending interactions", () => {
    const key = guiSurfaceKeyOf("picode-process", "capsule", "sess-1");
    const subscribed = new Map([[key, { pluginId: "picode-process", surfaceId: "capsule", sessionId: "sess-1" }]]);

    let state: GuiDirectoryState = { contributions: [], surfaces: {}, loading: false };
    state = reduceGuiSurfaceSnapshot(state, key, {
      status: "surfaceState",
      pluginId: "picode-process",
      surfaceId: "capsule",
      sessionId: "sess-1",
      stateRevision: 2,
      state: { runningCount: 1 },
      streams: [{ streamId: "p1", watermark: "10", reset: true, text: "line-1\n" }],
      pendingInteractions: [],
    });

    // 乱序旧版本号不得倒退状态
    state = reduceGuiDirectoryEvent(
      state,
      {
        type: "state",
        pluginId: "picode-process",
        surfaceId: "capsule",
        sessionId: "sess-1",
        stateRevision: 1,
        state: { runningCount: 99 },
      },
      subscribed,
    );
    expect(state.surfaces[key]!.state).toEqual({ runningCount: 1 });

    // 增量流式日志追加
    state = reduceGuiDirectoryEvent(
      state,
      {
        type: "stream",
        pluginId: "picode-process",
        sessionId: "sess-1",
        streamId: "p1",
        watermark: "11",
        reset: false,
        chunk: "line-2\n",
      },
      subscribed,
    );
    expect(state.surfaces[key]!.streams.p1).toBe("line-1\nline-2\n");

    // 挂起与结算交互
    state = reduceGuiDirectoryEvent(
      state,
      {
        type: "interaction",
        pluginId: "picode-process",
        sessionId: "sess-1",
        interactionId: "int-1",
        interaction: {
          pluginId: "picode-process",
          sessionId: "sess-1",
          interactionId: "int-1",
          title: "Approve",
          createdAt: 1000,
        },
      },
      subscribed,
    );
    expect(state.surfaces[key]!.pendingInteractions).toHaveLength(1);
    state = reduceGuiDirectoryEvent(
      state,
      {
        type: "interaction",
        pluginId: "picode-process",
        sessionId: "sess-1",
        interactionId: "int-1",
        interaction: null,
      },
      subscribed,
    );
    expect(state.surfaces[key]!.pendingInteractions).toHaveLength(0);
  });

  it("buildOpenSurfaceRequestFromEvent prefers panel/section target over earlier action triggers", () => {
    const req = buildOpenSurfaceRequestFromEvent(
      [
        {
          pluginId: "picode-plan@picode-local",
          contributionId: "plan-review-trigger",
          surfaceId: "plan-review",
          slot: "session.composer.toolbar",
          container: "action",
          scope: "session",
          renderer: "native",
          title: "Plan",
          targetSurfaceId: "plan-review",
          actionIds: [],
          hasBackend: true,
        },
        {
          pluginId: "picode-plan@picode-local",
          contributionId: "plan-review",
          surfaceId: "plan-review",
          slot: "workspace.sidePane.tab",
          container: "panel",
          scope: "session",
          renderer: "page",
          title: "Plan Review",
          titleI18n: { "en-US": "Plan Review", "zh-CN": "计划审阅" },
          icon: "lightbulb",
          pageEntry: "ui/index.html",
          actionIds: ["approve"],
          hasBackend: true,
        },
      ],
      {
        pluginId: "picode-plan@picode-local",
        surfaceId: "plan-review",
        sessionId: "sess-1",
      },
    );
    expect(req.slot).toBe("workspace.sidePane.tab");
    expect(req.title).toBe("Plan Review");
    expect(req.titleI18n?.["zh-CN"]).toBe("计划审阅");
    expect(req.icon).toBe("lightbulb");
    expect(req.sessionId).toBe("sess-1");
  });
});
