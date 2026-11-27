import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readWorkspacePackageVersion, resolveDesktopProductVersion } from "./productVersion.js";

describe("desktop product version", () => {
  it("does not use the Electron runtime version as the app version", () => {
    expect(
      resolveDesktopProductVersion({
        injectedVersion: "0.0.0-dev",
        electronAppVersion: "41.0.3",
        electronRuntimeVersion: "41.0.3",
        packageVersion: "3.14.3",
      }),
    ).toBe("3.14.3");
  });

  it("prefers the injected product version over Electron", () => {
    expect(
      resolveDesktopProductVersion({
        injectedVersion: "3.14.3",
        electronAppVersion: "41.0.3",
        electronRuntimeVersion: "41.0.3",
      }),
    ).toBe("3.14.3");
  });

  it("reads root package.json version for both picode and legacy zcode package names", () => {
    const root = mkdtempSync(join(tmpdir(), "picode-ver-"));
    try {
      const nested = join(root, "packages", "desktop", "dist");
      mkdirSync(nested, { recursive: true });
      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ name: "picode", version: "5.0.0-beta.1" }),
      );
      expect(readWorkspacePackageVersion(nested)).toBe("5.0.0-beta.1");

      writeFileSync(
        join(root, "package.json"),
        JSON.stringify({ name: "zcode", version: "4.0.0" }),
      );
      expect(readWorkspacePackageVersion(nested)).toBe("4.0.0");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
