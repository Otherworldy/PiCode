import assert from "node:assert/strict";
import test from "node:test";
import { PackageToolVisibility } from "./package-tool-visibility.js";
import type { ToolDefinition, ToolLoadout } from "@earendil-works/pi-coding-agent";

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
