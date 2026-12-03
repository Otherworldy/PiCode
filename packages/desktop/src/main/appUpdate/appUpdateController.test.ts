import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AppUpdateSnapshot } from "@picode/shared";
import { createAppUpdateController } from "./appUpdateController.js";
import { pollAppUpdate } from "./appUpdateScheduler.js";

function releaseResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

const latest = {
  tag_name: "v3.14.4",
  body: "fix",
  assets: [
    {
      id: 100,
      name: "PiCode-3.14.4-win-x64.exe",
      browser_download_url: "https://example.com/PiCode.exe",
      size: 20,
    },
  ],
};

const unusedCacheDir = join(tmpdir(), `picode-app-update-unused-${randomUUID()}`);

describe("app update controller", () => {
  it.each(["complete", "truncated", "missing", "interrupted", "different asset", "older version"])(
    "checks the %s cached package after restarting the app",
    async (scenario) => {
      const cacheDir = await mkdtemp(join(tmpdir(), "picode-app-update-"));
      const asset = latest.assets[0]!;
      let release = latest;
      const fetchAsset = vi.fn(() => new Response(new Uint8Array(asset.size)));
      const installImpl = vi.fn(async (_path: string) => "quit-for-installer" as const);
      const createController = (currentVersion = "3.14.3") =>
        createAppUpdateController({
          currentVersion,
          runtime: { platform: "win32", arch: "x64" },
          isPackaged: true,
          cacheDir,
          fetchImpl: async (input) =>
            String(input).startsWith("https://example.com/")
              ? fetchAsset()
              : releaseResponse(release),
          installImpl,
        });
      try {
        const first = createController();
        await pollAppUpdate(first);
        expect(first.snapshot().phase).toBe("downloaded");
        expect(installImpl).not.toHaveBeenCalled();
        await first.downloadAndInstall();
        const path = installImpl.mock.calls[0]![0];
        installImpl.mockClear();
        if (scenario === "truncated") await truncate(path, asset.size - 1);
        if (scenario === "missing") await rm(path);
        const abandonedPath = `${path}.${randomUUID()}.part`;
        if (scenario === "interrupted") {
          await copyFile(path, abandonedPath);
          await rm(path);
        }
        if (scenario === "different asset") {
          release = {
            ...latest,
            assets: [{ ...asset, id: asset.id + 1 }],
          };
        }

        const restarted = createController(scenario === "older version" ? "3.14.4" : undefined);
        expect(restarted.snapshot().phase).toBe("idle");
        const checked = await restarted.check();
        expect(fetchAsset).toHaveBeenCalledTimes(1);
        expect(checked.phase).toBe(
          scenario === "complete"
            ? "downloaded"
            : scenario === "older version"
              ? "upToDate"
              : "available",
        );
        if (scenario === "older version" || scenario === "interrupted") {
          expect(await readdir(cacheDir)).toEqual([]);
        }
        await pollAppUpdate(restarted);
        expect(fetchAsset).toHaveBeenCalledTimes(
          scenario === "complete" || scenario === "older version" ? 1 : 2,
        );
        if (scenario === "complete") {
          expect(installImpl).not.toHaveBeenCalled();
          const installing = restarted.downloadAndInstall();
          await pollAppUpdate(restarted);
          await installing;
          expect(installImpl).toHaveBeenCalledExactlyOnceWith(path);
          expect(fetchAsset).toHaveBeenCalledTimes(1);
        }
      } finally {
        await rm(cacheDir, { recursive: true, force: true });
      }
    },
  );
  it("does not cache a short transfer even when Content-Length matches its body", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "picode-app-update-"));
    const installImpl = vi.fn(async () => "quit-for-installer" as const);
    const controller = createAppUpdateController({
      currentVersion: "3.14.3",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir,
      fetchImpl: async (input) =>
        String(input).startsWith("https://example.com/")
          ? new Response(new Uint8Array(5), { headers: { "content-length": "5" } })
          : releaseResponse(latest),
      installImpl,
    });
    try {
      await controller.check();
      expect((await controller.downloadAndInstall()).errorCode).toBe("download-failed");
      expect(await readdir(cacheDir)).toEqual([]);
      expect(installImpl).not.toHaveBeenCalled();
      expect((await controller.check()).phase).toBe("available");
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it("cancels an incomplete transfer without discarding a new download of the same package", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "picode-app-update-"));
    const started = Promise.withResolvers<void>();
    const fetchAsset = vi
      .fn(() => new Response(new Uint8Array(20)))
      .mockImplementationOnce(
        () =>
          new Response(
            new ReadableStream({
              start(stream) {
                stream.enqueue(new Uint8Array(5));
              },
            }),
          ),
      );
    const controller = createAppUpdateController({
      currentVersion: "3.14.3",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir,
      fetchImpl: async (input) =>
        String(input).startsWith("https://example.com/") ? fetchAsset() : releaseResponse(latest),
      installImpl: vi.fn(async () => "quit-for-installer" as const),
      broadcast: ({ receivedBytes }) => {
        if (receivedBytes === 5) started.resolve();
      },
    });
    try {
      await controller.check();
      const interrupted = controller.download();
      await started.promise;
      expect((await controller.check()).phase).toBe("available");
      expect((await controller.download()).phase).toBe("downloaded");
      await interrupted;
      expect(await readdir(cacheDir)).toEqual([expect.stringMatching(/\.exe$/)]);
      expect((await controller.check()).phase).toBe("downloaded");
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  it.each([200, 404])(
    "does not install a cached package superseded during a check (%s)",
    async (status) => {
      const pendingResponse = Promise.withResolvers<Response>();
      const fetchImpl = vi
        .fn(() => pendingResponse.promise)
        .mockResolvedValueOnce(releaseResponse(latest));
      const installImpl = vi.fn(async () => "quit-for-installer" as const);
      const controller = createAppUpdateController({
        currentVersion: "3.14.3",
        runtime: { platform: "win32", arch: "x64" },
        isPackaged: true,
        cacheDir: unusedCacheDir,
        fetchImpl,
        downloadImpl: vi.fn(async () => undefined),
        fileExists: () => true,
        installImpl,
      });
      await controller.check();
      await controller.download();
      const check = controller.check();
      const installing = controller.downloadAndInstall();
      pendingResponse.resolve(releaseResponse({ ...latest, tag_name: "v3.14.5" }, status));
      expect((await check).phase).toBe(status === 200 ? "available" : "error");
      await installing;
      expect(installImpl).not.toHaveBeenCalled();
    },
  );

  it("reports an available installer when the release is newer", async () => {
    const controller = createAppUpdateController({
      currentVersion: "3.14.3",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir: unusedCacheDir,
      fetchImpl: vi.fn(async () => releaseResponse(latest)),
      installImpl: vi.fn(async () => "quit-for-installer" as const),
    });

    const snapshot = await controller.check();
    expect(snapshot.phase).toBe("available");
    expect(snapshot.assetName).toBe("PiCode-3.14.4-win-x64.exe");
  });

  it("does not install a download that a newer check has already replaced", async () => {
    let tag = "v3.14.4";
    let releaseDownload: (() => void) | undefined;
    const installImpl = vi.fn(async () => "quit-for-installer" as const);
    const controller = createAppUpdateController({
      currentVersion: "3.14.3",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir: unusedCacheDir,
      fetchImpl: vi.fn(async () => releaseResponse({ ...latest, tag_name: tag })),
      downloadImpl: () =>
        new Promise((resolve) => {
          releaseDownload = () => resolve();
        }),
      installImpl,
    });
    await controller.check();
    const downloading = controller.downloadAndInstall();
    tag = "v3.14.3";
    const checked = await controller.check();
    releaseDownload?.();
    const finished = await downloading;
    expect(installImpl).not.toHaveBeenCalled();
    expect(checked.phase).toBe("upToDate");
    expect(finished.phase).toBe("upToDate");
  });

  it("downloads an update without installing until asked", async () => {
    const installImpl = vi.fn(async () => "quit-for-installer" as const);
    const controller = createAppUpdateController({
      currentVersion: "3.14.3",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir: unusedCacheDir,
      fetchImpl: vi.fn(async () => releaseResponse(latest)),
      downloadImpl: vi.fn(async () => undefined),
      installImpl,
      fileExists: () => true,
    });
    await controller.check();
    const downloaded = await controller.download();
    expect(downloaded.phase).toBe("downloaded");
    expect(installImpl).not.toHaveBeenCalled();
    const installed = await controller.downloadAndInstall();
    expect(installed.installKind).toBe("quit-for-installer");
    expect(installImpl).toHaveBeenCalledOnce();
  });

  it("refuses to download when the app is not packaged", async () => {
    const downloadImpl = vi.fn(async () => undefined);
    const controller = createAppUpdateController({
      currentVersion: "3.14.3",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: false,
      cacheDir: unusedCacheDir,
      fetchImpl: vi.fn(async () => releaseResponse(latest)),
      downloadImpl,
      installImpl: vi.fn(async () => "quit-for-installer" as const),
    });
    await controller.check();
    const snapshot: AppUpdateSnapshot = await controller.downloadAndInstall();
    expect(snapshot.errorCode).toBe("unpackaged");
    expect(downloadImpl).not.toHaveBeenCalled();
  });

  it("checks /releases for prereleases only when includePrereleaseUpdates is enabled", async () => {
    let includePrereleaseUpdates = false;
    const requestedUrls: string[] = [];
    const fetchImpl = vi.fn(async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/releases/latest")) {
        return releaseResponse({
          tag_name: "v4.0.0",
          prerelease: false,
          body: "stable",
          assets: [
            {
              name: "PiCode-4.0.0-win-x64.exe",
              browser_download_url: "https://example.com/PiCode-4.0.0.exe",
              size: 20,
            },
          ],
        });
      }
      return releaseResponse([
        {
          tag_name: "v5.0.0-beta.1",
          prerelease: true,
          draft: false,
          body: "beta",
          assets: [
            {
              name: "PiCode-5.0.0-beta.1-win-x64.exe",
              browser_download_url: "https://example.com/PiCode-5.0.0-beta.1.exe",
              size: 25,
            },
          ],
        },
        {
          tag_name: "v4.0.0",
          prerelease: false,
          draft: false,
          body: "stable",
          assets: [],
        },
      ]);
    });

    const controller = createAppUpdateController({
      currentVersion: "4.0.0",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir: unusedCacheDir,
      fetchImpl,
      readUpdatePreferences: async () => ({ includePrereleaseUpdates }),
      installImpl: vi.fn(async () => "quit-for-installer" as const),
    });

    const stableSnap = await controller.check();
    expect(stableSnap.phase).toBe("upToDate");
    expect(requestedUrls.at(-1)).toContain("/releases/latest");

    includePrereleaseUpdates = true;
    controller.syncChannel(true);
    expect(controller.snapshot().phase).toBe("idle");

    const betaSnap = await controller.check();
    expect(betaSnap.phase).toBe("available");
    expect(betaSnap.latestVersion).toBe("v5.0.0-beta.1");
    expect(betaSnap.isPrerelease).toBe(true);
    expect(requestedUrls.at(-1)).toContain("/releases?per_page=20");
  });

  it("does not downgrade a prerelease build when prerelease channel is disabled, and upgrades to GA", async () => {
    let stableTag = "v4.0.0";
    const controller = createAppUpdateController({
      currentVersion: "5.0.0-beta.1",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir: unusedCacheDir,
      fetchImpl: vi.fn(async () =>
        releaseResponse({
          tag_name: stableTag,
          prerelease: false,
          body: "ga",
          assets: [
            {
              name: "PiCode-5.0.0-win-x64.exe",
              browser_download_url: "https://example.com/PiCode-5.0.0.exe",
              size: 30,
            },
          ],
        }),
      ),
      readUpdatePreferences: async () => ({ includePrereleaseUpdates: false }),
      installImpl: vi.fn(async () => "quit-for-installer" as const),
    });

    expect((await controller.check()).phase).toBe("upToDate");

    stableTag = "v5.0.0";
    const ga = await controller.check();
    expect(ga.phase).toBe("available");
    expect(ga.latestVersion).toBe("v5.0.0");
    expect(ga.isPrerelease).toBe(false);
  });

  it("clears cached downloaded prerelease when switching channel back to stable", async () => {
    const controller = createAppUpdateController({
      currentVersion: "4.0.0",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir: unusedCacheDir,
      fetchImpl: vi.fn(async () =>
        releaseResponse([
          {
            tag_name: "v5.0.0-beta.1",
            prerelease: true,
            draft: false,
            body: "beta",
            assets: [
              {
                name: "PiCode-5.0.0-beta.1-win-x64.exe",
                browser_download_url: "https://example.com/PiCode-5.0.0-beta.1.exe",
                size: 25,
              },
            ],
          },
        ]),
      ),
      downloadImpl: vi.fn(async () => undefined),
      readUpdatePreferences: async () => ({ includePrereleaseUpdates: true }),
      fileExists: () => true,
      installImpl: vi.fn(async () => "quit-for-installer" as const),
    });

    await controller.check();
    expect((await controller.download()).phase).toBe("downloaded");

    controller.syncChannel(false);
    expect(controller.snapshot()).toEqual({ phase: "idle", currentVersion: "4.0.0" });
  });

  it("allows starting a new-channel download immediately after syncChannel aborts an in-flight download", async () => {
    let includePrereleaseUpdates = true;
    let releaseOldDownload: (() => void) | undefined;
    let downloadCalls = 0;
    const installImpl = vi.fn(async () => "quit-for-installer" as const);
    const controller = createAppUpdateController({
      currentVersion: "4.0.0",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir: unusedCacheDir,
      fetchImpl: vi.fn(async (input: Parameters<typeof fetch>[0]) => {
        if (String(input).endsWith("/releases/latest")) {
          return releaseResponse({
            tag_name: "v4.1.0",
            prerelease: false,
            body: "stable",
            assets: [
              {
                name: "PiCode-4.1.0-win-x64.exe",
                browser_download_url: "https://example.com/PiCode-4.1.0.exe",
                size: 20,
              },
            ],
          });
        }
        return releaseResponse([
          {
            tag_name: "v5.0.0-beta.1",
            prerelease: true,
            draft: false,
            body: "beta",
            assets: [
              {
                name: "PiCode-5.0.0-beta.1-win-x64.exe",
                browser_download_url: "https://example.com/PiCode-5.0.0-beta.1.exe",
                size: 25,
              },
            ],
          },
        ]);
      }),
      downloadImpl: () => {
        downloadCalls += 1;
        if (downloadCalls === 1) {
          return new Promise((resolve) => {
            releaseOldDownload = () => resolve();
          });
        }
        return Promise.resolve();
      },
      readUpdatePreferences: async () => ({ includePrereleaseUpdates }),
      fileExists: () => true,
      installImpl,
    });

    await controller.check();
    const oldDownload = controller.download();
    expect(controller.snapshot().phase).toBe("downloading");

    includePrereleaseUpdates = false;
    controller.syncChannel(false);
    expect(controller.snapshot().phase).toBe("idle");

    const checked = await controller.check();
    expect(checked.phase).toBe("available");
    expect(checked.latestVersion).toBe("v4.1.0");

    const installed = await controller.downloadAndInstall();
    expect(downloadCalls).toBe(2);
    expect(installed.installKind).toBe("quit-for-installer");
    expect(installImpl).toHaveBeenCalledOnce();

    releaseOldDownload?.();
    await oldDownload;
  });

  it("does not interrupt installation or start a second installer during handoff", async () => {
    const installStarted = Promise.withResolvers<void>();
    const finishInstall = Promise.withResolvers<"quit-for-installer">();
    const installImpl = vi.fn(() => {
      installStarted.resolve();
      return finishInstall.promise;
    });
    const controller = createAppUpdateController({
      currentVersion: "4.0.0",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir: unusedCacheDir,
      fetchImpl: vi.fn(async () => releaseResponse({ ...latest, tag_name: "v4.1.0" })),
      downloadImpl: vi.fn(async () => undefined),
      installImpl,
      fileExists: () => true,
    });

    await controller.check();
    const installing = controller.downloadAndInstall();
    const secondRequest = controller.downloadAndInstall();
    await installStarted.promise;
    expect(controller.snapshot().phase).toBe("installing");

    controller.syncChannel(true);
    expect((await controller.check()).phase).toBe("installing");

    finishInstall.resolve("quit-for-installer");
    expect((await installing).installKind).toBe("quit-for-installer");
    expect((await secondRequest).installKind).toBe("quit-for-installer");
    expect((await controller.check()).installKind).toBe("quit-for-installer");
    expect((await controller.downloadAndInstall()).installKind).toBe("quit-for-installer");
    expect(installImpl).toHaveBeenCalledOnce();
  });

  it("reports no-release when prerelease channel returns an empty release list", async () => {
    const controller = createAppUpdateController({
      currentVersion: "4.0.0",
      runtime: { platform: "win32", arch: "x64" },
      isPackaged: true,
      cacheDir: unusedCacheDir,
      fetchImpl: vi.fn(async () => releaseResponse([])),
      readUpdatePreferences: async () => ({ includePrereleaseUpdates: true }),
      installImpl: vi.fn(async () => "quit-for-installer" as const),
    });

    const result = await controller.check();
    expect(result.phase).toBe("error");
    expect(result.errorCode).toBe("no-release");
  });
});
