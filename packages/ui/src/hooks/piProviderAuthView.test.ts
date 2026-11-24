import { Emitter } from "@picode/rpc";
import type { IZCodeAgentService } from "@picode/services";
import type { ZCodePiProviderAuthInput, ZCodePiProviderAuthViewEvent } from "@picode/shared";
import { expect, it, vi } from "vitest";
import { createPiProviderAuthView, initialPiProviderAuthView } from "./piProviderAuthView.js";

const workspace = { workspacePath: "/fixture", workspaceKey: "/fixture" };
const operationId = "operation";
const scope = { workspace, operationId };

type Request = NonNullable<IZCodeAgentService["requestPiProviderAuth"]>;

function setup(request: Request) {
  const events = new Emitter<ZCodePiProviderAuthViewEvent>();
  let state = initialPiProviderAuthView;
  const view = createPiProviderAuthView(
    { requestPiProviderAuth: request, onPiProviderAuthEvent: events.event },
    workspace,
    (next) => {
      state = next;
    },
    vi.fn(),
  );
  return { view, events, state: () => state };
}

it("cancels delayed acceptance on the original workspace without activating it", async () => {
  const ack = Promise.withResolvers<{ status: "accepted"; operationId: string }>();
  const request = vi.fn<Request>(async (input) =>
    input.action === "start" ? ack.promise : { status: "ok" },
  );
  const { view } = setup(request);
  const start = view.start("fixture");
  view.dispose();
  ack.resolve({ status: "accepted", operationId });
  await start;
  expect(request.mock.calls.map(([input]) => input)).toEqual([
    { workspace, action: "start", providerId: "fixture" },
    { ...scope, action: "cancel" },
  ]);
});

it("handles prompt dismissal, progress, empty authentication catalog and login failure", async () => {
  const request = async (input: ZCodePiProviderAuthInput) => {
    if (input.action === "list") return { status: "ok", providers: [] } as const;
    if (input.action === "start") return { status: "accepted", operationId } as const;
    return { status: "ok" } as const;
  };
  const { view, events, state } = setup(request as Request);
  await view.load();
  expect(state().providers).toEqual([]);
  await view.start("fixture");
  const prompt = {
    ...scope,
    kind: "prompt",
    requestId: "manual",
    prompt: { type: "manual_code", message: "Code" },
  } as const;
  events.fire({
    ...prompt,
    workspace: { workspacePath: "/different", workspaceKey: "/different" },
  });
  expect(state().prompts).toEqual([]);
  events.fire(prompt);
  events.fire({
    ...scope,
    kind: "notice",
    event: { type: "device_code", userCode: "TEST", verificationUri: "https://example.invalid" },
  });
  events.fire({ ...scope, kind: "notice", event: { type: "progress", message: "Finishing" } });
  expect(state().prompts).toEqual([prompt]);
  expect(state().notice?.type).toBe("device_code");
  expect(state().progress).toBe("Finishing");
  events.fire({ ...scope, kind: "dismiss", requestId: "manual" });
  expect(state().prompts).toEqual([]);
  expect(state().busy).toBe(true);
  events.fire({ ...scope, kind: "outcome", result: { status: "error", code: "login-failed" } });
  expect(state()).toMatchObject({
    busy: false,
    notice: undefined,
    progress: undefined,
    problem: "login-failed",
  });
  view.dispose();
});
