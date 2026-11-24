import { describe, expect, it } from "vitest";
import {
  hostIncomingMessageSchema,
  hostResponseMessageSchema,
  hostWorkspaceTaskChangeDeliverMessageSchema,
  hostWorkspaceTaskChangePublishMessageSchema,
  schedulerWorkspaceTaskChangeDeliverMessageSchema,
  schedulerWorkspaceTaskChangePublishMessageSchema,
} from "./validation.js";
import { workspaceTaskChangeFrameSchema } from "./workspace-task-change.js";

/**
 * 跨进程失效帧的运行时边界：只接受 domain + workspaceKey，任何多余字段整帧无效。
 * 这类帧是 Host/scheduler 私有通道，不是通用广播的 payload。
 */
describe("workspace task change frames", () => {
  it("accepts the two opaque domains with a normalized workspace key", () => {
    expect(
      workspaceTaskChangeFrameSchema.parse({ domain: "todos", workspaceKey: "/projects/alpha" }),
    ).toEqual({ domain: "todos", workspaceKey: "/projects/alpha" });
    expect(
      workspaceTaskChangeFrameSchema.parse({
        domain: "automations",
        workspaceKey: "identity-alpha",
      }),
    ).toEqual({ domain: "automations", workspaceKey: "identity-alpha" });
  });

  it("trims the workspace key and rejects an empty key", () => {
    expect(
      workspaceTaskChangeFrameSchema.parse({
        domain: "todos",
        workspaceKey: "  /projects/alpha  ",
      }),
    ).toEqual({ domain: "todos", workspaceKey: "/projects/alpha" });
    expect(() =>
      workspaceTaskChangeFrameSchema.parse({ domain: "todos", workspaceKey: "   " }),
    ).toThrow();
    expect(() =>
      workspaceTaskChangeFrameSchema.parse({ domain: "todos", workspaceKey: "" }),
    ).toThrow();
  });

  it("rejects unknown domains, extra fields and overlong keys", () => {
    expect(() =>
      workspaceTaskChangeFrameSchema.parse({ domain: "sessions", workspaceKey: "/projects/alpha" }),
    ).toThrow();
    expect(() =>
      workspaceTaskChangeFrameSchema.parse({
        domain: "todos",
        workspaceKey: "/projects/alpha",
        title: "leak",
      }),
    ).toThrow();
    expect(() =>
      workspaceTaskChangeFrameSchema.parse({
        domain: "todos",
        workspaceKey: "x".repeat(4_097),
      }),
    ).toThrow();
  });

  it("keeps host publish/deliver envelopes strict", () => {
    expect(
      hostWorkspaceTaskChangePublishMessageSchema.parse({
        type: "workspace-task-change-publish",
        domain: "todos",
        workspaceKey: "/projects/alpha",
      }),
    ).toEqual({
      type: "workspace-task-change-publish",
      domain: "todos",
      workspaceKey: "/projects/alpha",
    });
    expect(
      hostWorkspaceTaskChangeDeliverMessageSchema.parse({
        type: "workspace-task-change-deliver",
        domain: "automations",
        workspaceKey: "identity-alpha",
      }),
    ).toEqual({
      type: "workspace-task-change-deliver",
      domain: "automations",
      workspaceKey: "identity-alpha",
    });
    expect(() =>
      hostWorkspaceTaskChangeDeliverMessageSchema.parse({
        type: "workspace-task-change-deliver",
        domain: "automations",
        workspaceKey: "identity-alpha",
        revision: 3,
      }),
    ).toThrow();
  });

  it("keeps scheduler private envelopes strict", () => {
    expect(
      schedulerWorkspaceTaskChangePublishMessageSchema.parse({
        type: "workspace-task-change-publish",
        domain: "automations",
        workspaceKey: "identity-alpha",
      }),
    ).toEqual({
      type: "workspace-task-change-publish",
      domain: "automations",
      workspaceKey: "identity-alpha",
    });
    expect(
      schedulerWorkspaceTaskChangeDeliverMessageSchema.parse({
        type: "workspace-task-change-deliver",
        domain: "todos",
        workspaceKey: "/projects/alpha",
      }),
    ).toEqual({
      type: "workspace-task-change-deliver",
      domain: "todos",
      workspaceKey: "/projects/alpha",
    });
    expect(() =>
      schedulerWorkspaceTaskChangePublishMessageSchema.parse({
        type: "workspace-task-change-publish",
        domain: "todos",
        workspaceKey: "/projects/alpha",
        row: { id: "todo-1" },
      }),
    ).toThrow();
  });

  it("participates in the host private message unions", () => {
    expect(
      hostIncomingMessageSchema.safeParse({
        type: "workspace-task-change-deliver",
        domain: "todos",
        workspaceKey: "/projects/alpha",
      }).success,
    ).toBe(true);
    expect(
      hostResponseMessageSchema.safeParse({
        type: "workspace-task-change-publish",
        domain: "automations",
        workspaceKey: "identity-alpha",
      }).success,
    ).toBe(true);
  });
});
