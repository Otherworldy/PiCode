import { describe, expect, it } from "vitest";
import {
  evaluateWhen,
  resolveBindable,
  resolveBindableString,
  resolveBindPath,
  resolveButtonParams,
} from "./binding.js";

describe("native plugin ui $bind expression resolution", () => {
  it("resolves nested paths from state and list $item while blocking prototype keys", () => {
    const scope = {
      state: { runningCount: 2, summary: { status: "running" } },
      item: { id: "proc-1", title: "dev server", active: true },
      itemAs: "proc",
    };

    expect(resolveBindPath("summary.status", scope)).toBe("running");
    expect(resolveBindPath("$item.id", scope)).toBe("proc-1");
    expect(resolveBindPath("proc.title", scope)).toBe("dev server");
    expect(resolveBindPath("__proto__.polluted", scope)).toBeUndefined();
    expect(resolveBindPath("summary.constructor.name", scope)).toBeUndefined();
  });

  it("applies fallback values, when guards, and button params", () => {
    const scope = { state: { active: false }, item: { pid: 42 } };
    expect(resolveBindable({ $bind: "missing", fallback: "idle" }, scope)).toBe("idle");
    expect(resolveBindableString({ $bind: "item.missing", fallback: "0" }, scope)).toBe("0");
    expect(evaluateWhen({ $bind: "active" }, scope)).toBe(false);
    expect(evaluateWhen({ $bind: "$item.pid" } as never, scope)).toBe(true);
    expect(resolveButtonParams({ id: { $bind: "$item.pid" }, signal: "SIGTERM" }, scope)).toEqual({
      id: 42,
      signal: "SIGTERM",
    });
  });
});
