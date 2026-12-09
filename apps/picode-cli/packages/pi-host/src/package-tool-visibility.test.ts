import assert from "node:assert/strict";
import test from "node:test";
import { PackageToolVisibility } from "./package-tool-visibility.js";
import type { ToolDefinition, ToolLoadout } from "@earendil-works/pi-coding-agent";

test("respond grant guards only opening the tool page, not the existing package tool", async () => {
  const { getToolInteraction } = await import("@picode/contracts");
  const owner = new PackageToolVisibility();
  let granted = false,
    requests = 0,
    finishes = 0;
  let captured: ReturnType<typeof getToolInteraction>;
  const scope = owner.bind(
    "notes",
    () => true,
    (name, callId) => {
      if (name !== "inspect") return;
      assert.equal(callId, "original");
      return {
        handle: {
          async request() {
            requests++;
            if (!granted) throw Object.assign(new Error(), { code: "not_granted" });
            return { status: "cancelled" as const };
          },
        },
        close: () => {
          finishes++;
        },
      };
    },
  );
  const tool = scope.wrap({
    name: "inspect",
    async execute(_id: string, mode: string, _signal: unknown, _update: unknown, ctx: object) {
      captured = getToolInteraction(ctx);
      if (mode === "quiet") return "normal";
      return captured!.request({
        version: 1,
        title: "Notes",
        fields: [{ id: "note", label: "Note", accepts: ["text"] }],
      });
    },
  } as unknown as ToolDefinition);
  owner.ready((n) => (n === "inspect" ? tool : undefined));
  const original = {};
  const invoke = (mode: string) =>
    (tool.execute as Function)("original", mode, undefined, undefined, original);
  assert.equal(getToolInteraction(original), undefined);
  assert.equal(await invoke("quiet"), "normal");
  assert.equal(requests, 0);
  await assert.rejects(invoke("ask"), { code: "not_granted" });
  granted = true;
  assert.deepEqual(await invoke("ask"), { status: "cancelled" });
  await assert.rejects(captured!.request({ version: 1, title: "After return", fields: [] }), {
    code: "stale_binding",
  });
  granted = false;
  assert.equal(await invoke("quiet"), "normal");
  assert.equal(requests, 2);
  assert.equal(finishes, 4);
});

test("another callback cannot borrow a handle while its real tool execution is suspended", async () => {
  const { getToolInteraction } = await import("@picode/contracts");
  const owner = new PackageToolVisibility(),
    ready = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  const request = {
    version: 1 as const,
    title: "Note",
    fields: [{ id: "n", label: "Note", accepts: ["text" as const] }],
  };
  let saved: ReturnType<typeof getToolInteraction>,
    opens = 0;
  const own = owner.bind(
    "pkg",
    () => true,
    () => ({
      handle: {
        request: async () => {
          opens++;
          return { status: "cancelled" };
        },
      },
      close() {},
    }),
  );
  const tool = own.wrap({
    name: "review",
    async execute(_id: unknown, _p: unknown, _s: unknown, _u: unknown, ctx: object) {
      saved = getToolInteraction(ctx);
      ready.resolve();
      await resume.promise;
      return saved!.request(request);
    },
  } as unknown as ToolDefinition);
  owner.ready(() => tool);
  const turn = (tool.execute as Function)("c", {}, undefined, undefined, {});
  await ready.promise;
  try {
    await assert.rejects(saved!.request(request), { code: "stale_binding" });
  } finally {
    resume.resolve();
    await turn;
  }
  assert.equal(opens, 1);
});

test("two mode packages restrict only their own declarations after assembly, not execution", async () => {
  const owner = new PackageToolVisibility(),
    defs = new Map<string, ToolDefinition>();
  let enabled = true,
    userAllowed = true;
  const plan = owner.bind("plan", () => enabled),
    design = owner.bind("design", () => true);
  assert.equal(plan.handle.set(["progress"]).status, "pending");
  assert.equal(design.handle.set([]).status, "pending");
  const add = (scope: typeof plan, name: string) => {
    const wrapped = scope.wrap({
      name,
      async execute() {
        if (!userAllowed) throw Error("role denied");
        return "executed";
      },
    } as unknown as ToolDefinition);
    defs.set(name, wrapped);
  };
  add(plan, "submit");
  add(plan, "progress");
  add(design, "design");
  add(design, "review");
  owner.ready((n) => defs.get(n));
  const published = (names: string[]) =>
    names.filter(
      (n) =>
        !defs
          .get(n)
          ?.prepareLoadout?.({} as ToolLoadout)
          ?.hiddenDeclarations?.includes(n),
    );
  const all = ["read", "submit", "progress", "design", "review"];
  assert.deepEqual(published(all), ["read", "progress"]);
  const frozen = published(all);
  await Promise.all([
    Promise.resolve().then(() => plan.handle.set([])),
    Promise.resolve().then(() => design.handle.set(["review"])),
  ]);
  assert.deepEqual(frozen, ["read", "progress"]);
  assert.deepEqual(published(all), ["read", "review"]);
  assert.equal(plan.handle.set(["design"]).status, "invalid_tool");
  assert.equal(design.handle.set(["read"]).status, "invalid_tool");
  assert.deepEqual(published(all.slice(0, -1)), ["read"]);
  assert.equal(await (defs.get("submit")!.execute as Function)(), "executed");
  userAllowed = false;
  await assert.rejects(() => (defs.get("submit")!.execute as Function)(), /role denied/);
  design.handle.clear();
  assert.deepEqual(published(all), ["read", "design", "review"]);
  enabled = false;
  assert.equal(plan.handle.clear().status, "stale_binding");
  owner.reset();
  assert.equal(design.handle.set([]).status, "stale_binding");
  const fresh = owner.bind("design", () => true);
  owner.ready((n) => defs.get(n));
  assert.deepEqual(fresh.handle.state(), { status: "ready", desired: null });
});
