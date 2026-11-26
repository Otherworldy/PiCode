import { describe, expect, it } from "vitest";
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
});
