import { beforeEach, describe, expect, it } from "vitest";
import {
  claimMarketplaceAutoRefresh,
  resetMarketplaceAutoRefreshStateForTests,
} from "./officialMarketplaceAutoRefresh.js";

describe("officialMarketplaceAutoRefresh", () => {
  beforeEach(() => {
    resetMarketplaceAutoRefreshStateForTests();
  });

  it("claims once within the throttle window and allows retry after 10 minutes", () => {
    const t0 = Date.parse("2026-11-27T10:00:00.000Z");
    expect(claimMarketplaceAutoRefresh("picode-plugins-official", undefined, "local", t0)).toBe(
      true,
    );
    expect(
      claimMarketplaceAutoRefresh("picode-plugins-official", undefined, "local", t0 + 60_000),
    ).toBe(false);
    expect(
      claimMarketplaceAutoRefresh(
        "picode-plugins-official",
        undefined,
        "local",
        t0 + 10 * 60_000,
      ),
    ).toBe(true);
  });

  it("respects recent lastUpdated persisted from another session", () => {
    const now = Date.parse("2026-11-27T10:05:00.000Z");
    const lastUpdated = "2026-11-27T10:00:00.000Z";
    expect(claimMarketplaceAutoRefresh("picode-plugins-official", lastUpdated, "local", now)).toBe(
      false,
    );
    expect(
      claimMarketplaceAutoRefresh(
        "picode-plugins-official",
        lastUpdated,
        "local",
        now + 6 * 60_000,
      ),
    ).toBe(true);
  });

  it("isolates throttle buckets across local and remote Host scopes", () => {
    const t0 = Date.parse("2026-11-27T10:00:00.000Z");
    expect(claimMarketplaceAutoRefresh("picode-plugins-official", undefined, "local", t0)).toBe(
      true,
    );
    expect(
      claimMarketplaceAutoRefresh("picode-plugins-official", undefined, "remote:ssh-1", t0 + 1000),
    ).toBe(true);
    expect(
      claimMarketplaceAutoRefresh("picode-plugins-official", undefined, "remote:ssh-1", t0 + 2000),
    ).toBe(false);
  });
});
