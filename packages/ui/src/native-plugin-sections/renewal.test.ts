import { describe, expect, it } from "vitest";
import { sectionRenewalRequired } from "./renewal.js";

/**
 * 额度用尽的信号只对签发它的实例生效：重开拿到新实例 ID 后，
 * 旧实例的快照与回执都不得让新实例进入只读态，也不触发自动重试。
 */
describe("native plugin section renewal", () => {
  it("reports renewal from the opened snapshot of the exhausted instance", () => {
    expect(
      sectionRenewalRequired({ instanceId: "section-1", renewRequired: true, receiptInstanceId: undefined }),
    ).toBe(true);
  });

  it("reports renewal from a receipt addressed to the same instance", () => {
    expect(
      sectionRenewalRequired({ instanceId: "section-1", renewRequired: undefined, receiptInstanceId: "section-1" }),
    ).toBe(true);
  });

  it("ignores the receipt of an instance replaced by an explicit reopen", () => {
    expect(
      sectionRenewalRequired({ instanceId: "section-2", renewRequired: undefined, receiptInstanceId: "section-1" }),
    ).toBe(false);
  });

  it("stays usable while neither the snapshot nor a receipt requires renewal", () => {
    expect(
      sectionRenewalRequired({ instanceId: "section-1", renewRequired: undefined, receiptInstanceId: undefined }),
    ).toBe(false);
  });
});
