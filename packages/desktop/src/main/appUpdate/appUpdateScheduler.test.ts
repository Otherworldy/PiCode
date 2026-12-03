import { describe, expect, it, vi } from "vitest";
import type { AppUpdateSnapshot } from "@picode/shared";
import { pollAppUpdate, startAppUpdateScheduler } from "./appUpdateScheduler.js";

function snapshot(phase: AppUpdateSnapshot["phase"]): AppUpdateSnapshot {
  return { phase, currentVersion: "3.14.6" };
}

describe("app update scheduler", () => {
  it("downloads an available update without installing", async () => {
    let current = snapshot("idle");
    const check = vi.fn(async () => (current = snapshot("available")));
    const download = vi.fn(async () => snapshot("downloaded"));
    await pollAppUpdate({ snapshot: () => current, check, download });
    expect(check).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledOnce();
  });

  it("checks again after a download but does not interrupt one that is running", async () => {
    const check = vi.fn(async () => snapshot("downloaded"));
    const download = vi.fn(async () => snapshot("downloaded"));
    await pollAppUpdate({ snapshot: () => snapshot("downloaded"), check, download });
    await pollAppUpdate({ snapshot: () => snapshot("downloading"), check, download });
    expect(check).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();
  });

  it("skips check and download when auto-check is disabled", async () => {
    const check = vi.fn(async () => snapshot("available"));
    const download = vi.fn(async () => snapshot("downloaded"));
    await pollAppUpdate(
      { snapshot: () => snapshot("idle"), check, download },
      { shouldAutoCheck: () => false },
    );
    expect(check).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it("skips automatic download if auto-check is turned off while checking", async () => {
    let enabled = true;
    const check = vi.fn(async () => {
      enabled = false;
      return snapshot("available");
    });
    const download = vi.fn(async () => snapshot("downloaded"));
    await pollAppUpdate(
      { snapshot: () => snapshot("idle"), check, download },
      { shouldAutoCheck: () => enabled },
    );
    expect(check).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();
  });

  it("skips downloading a selection changed while re-reading the auto-check setting", async () => {
    let current = snapshot("idle");
    const checkingPermission = Promise.withResolvers<void>();
    const allowDownload = Promise.withResolvers<boolean>();
    const check = vi.fn(async () => (current = snapshot("available")));
    const download = vi.fn(async () => snapshot("downloaded"));
    const polling = pollAppUpdate(
      { snapshot: () => current, check, download },
      {
        shouldAutoCheck: vi
          .fn<() => boolean | Promise<boolean>>(() => true)
          .mockImplementationOnce(() => true)
          .mockImplementationOnce(() => {
            checkingPermission.resolve();
            return allowDownload.promise;
          }),
      },
    );
    await checkingPermission.promise;
    current = { ...snapshot("available"), latestVersion: "3.14.8" };
    allowDownload.resolve(true);
    await polling;
    expect(download).not.toHaveBeenCalled();
  });

  it("prevents download when startAppUpdateScheduler is disposed during an in-flight check", async () => {
    let resolveCheck: ((snap: AppUpdateSnapshot) => void) | undefined;
    let triggerTimeout: (() => void) | undefined;
    const check = vi.fn(
      () =>
        new Promise<AppUpdateSnapshot>((resolve) => {
          resolveCheck = resolve;
        }),
    );
    const download = vi.fn(async () => snapshot("downloaded"));

    const stop = startAppUpdateScheduler(
      { snapshot: () => snapshot("idle"), check, download },
      {
        scheduleTimeout: (cb) => {
          triggerTimeout = cb;
          return () => {};
        },
        scheduleInterval: () => () => {},
      },
    );

    triggerTimeout?.();
    await Promise.resolve();
    expect(check).toHaveBeenCalledOnce();

    stop();
    resolveCheck?.(snapshot("available"));
    await new Promise((r) => setTimeout(r, 10));
    expect(download).not.toHaveBeenCalled();
  });
});
