import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PICODE_PLUGIN_MANIFEST_PATH, ZCODE_PLUGIN_MANIFEST_PATH } from "@picode/shared";
import type { IRemoteBackend, StdioStream } from "./backend.js";
import { createTarGzArchive } from "./localTarGz.js";
import { deployDevelopmentZCodeAgentRuntime } from "./picodeAgentDevDeploy.js";
import {
  REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS,
  REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIREMENTS,
  findMissingRemoteOfficialPluginAssetPaths,
} from "./picodeAgentOfficialPluginAssets.js";
import { quotePosixPathArg } from "./posixShell.js";
import { LocalUploadAssetInstaller, RemoteDownloadAssetInstaller } from "./remoteAssetInstaller.js";

const platformArch = "linux-x64";
const version = "1.2.3";
const mount = `glm/${platformArch}`;
const remoteDir = "~/.PiCode/server/agents/glm/packages";
const sourceRelativePath = `${mount}/packages`;
const loggers = { log: vi.fn(), logWarn: vi.fn() };
const legacyBrowserManifest = `browser-use-plugin/${ZCODE_PLUGIN_MANIFEST_PATH}`;
const canonicalBrowserManifest = `browser-use-plugin/${PICODE_PLUGIN_MANIFEST_PATH}`;
const legacyVisualizeManifest = `visualize-plugin/${ZCODE_PLUGIN_MANIFEST_PATH}`;
const canonicalVisualizeManifest = `visualize-plugin/${PICODE_PLUGIN_MANIFEST_PATH}`;
const canonicalPaths = [...REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS];
const legacyPaths = canonicalPaths.map((path) =>
  path.replace(PICODE_PLUGIN_MANIFEST_PATH, ZCODE_PLUGIN_MANIFEST_PATH),
);
const mixedPaths = legacyPaths.map((path) =>
  path === legacyVisualizeManifest ? canonicalVisualizeManifest : path,
);
const requiredSkill = "visualize-plugin/skills/visualize/SKILL.md";

function closedStream(code = 0): StdioStream {
  return {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    onClose: (listener) => {
      queueMicrotask(() => listener(code));
      return { dispose() {} };
    },
  };
}

function createBackend(paths: string[] = []) {
  return {
    detect: vi.fn<IRemoteBackend["detect"]>(),
    upload: vi.fn<IRemoteBackend["upload"]>().mockResolvedValue(undefined),
    exec: vi.fn<IRemoteBackend["exec"]>().mockImplementation(async () => closedStream()),
    exists: vi.fn(async (path: string) => paths.includes(path)),
    readFile: vi.fn<IRemoteBackend["readFile"]>(),
    dispose: vi.fn(),
  } satisfies IRemoteBackend;
}

async function writeFiles(root: string, paths: string[]): Promise<void> {
  await Promise.all(
    paths.map(async (path) => {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, "{}");
    }),
  );
}

function component(sha256: string) {
  return { id: "glm", version, sha256, artifactPath: "glm.tar.gz", mount };
}

function manifest(sha256: string) {
  return { schemaVersion: 1, appVersion: version, platformArch, components: [component(sha256)] };
}

function installPackages(installer: LocalUploadAssetInstaller | RemoteDownloadAssetInstaller) {
  return installer.installDirectory({
    componentId: "glm",
    sourceRelativePath,
    remoteDir,
    requiredRelativePaths: REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIREMENTS,
  });
}

describe("remote official plugin manifests", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "picode-remote-plugins-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it.each([canonicalPaths, legacyPaths, mixedPaths].map((paths) => ({ paths })))(
    "accepts canonical, legacy, or mixed manifests in an existing remote directory",
    async ({ paths }) => {
      const backend = createBackend(paths.map((path) => `${remoteDir}/${path}`));
      expect(
        await findMissingRemoteOfficialPluginAssetPaths(backend, posix.dirname(remoteDir)),
      ).toEqual([]);
    },
  );

  it("does not let one package's manifest satisfy another package or a required skill", async () => {
    const paths = mixedPaths
      .filter((path) => path !== canonicalVisualizeManifest && path !== requiredSkill)
      .map((path) => `${remoteDir}/${path}`);
    paths.push(`${remoteDir}/${canonicalBrowserManifest}`);
    const missing = await findMissingRemoteOfficialPluginAssetPaths(
      createBackend(paths),
      posix.dirname(remoteDir),
    );
    expect(missing).toHaveLength(2);
    expect(missing[0]).toContain(canonicalVisualizeManifest);
    expect(missing[1]).toContain(requiredSkill);
  });

  it("rejects a legacy-only manifest when packaging local development source", async () => {
    const backend = createBackend();
    const repoPackagesDir = join(tempDir, "apps/picode-cli/packages");
    await writeFiles(repoPackagesDir, ["cli/dist/zcode.cjs", ...legacyPaths]);
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(tempDir);
    vi.stubEnv("ZCODE_RUNTIME_ENV", "development");
    vi.stubEnv("ZCODE_REMOTE_DEV_AGENT_BUNDLE", "1");
    const remoteProviderDir = posix.dirname(remoteDir);
    try {
      await expect(
        deployDevelopmentZCodeAgentRuntime(
          backend,
          {
            runtimeVersion: version,
            runtimeResourceDir: "glm",
            remoteProviderDir,
            remoteVersionFile: `${remoteProviderDir}/.version`,
            remoteBinaryPath: `${remoteProviderDir}/zcode-agent`,
            force: false,
          },
          loggers,
        ),
      ).rejects.toThrow(join(repoPackagesDir, canonicalBrowserManifest));
    } finally {
      cwd.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(backend.exec).not.toHaveBeenCalled();
    expect(backend.upload).not.toHaveBeenCalled();
  });

  it("uploads a complete legacy release but rejects it after a required asset is removed", async () => {
    const backend = createBackend();
    const releaseDir = join(tempDir, "release");
    const packagesDir = join(releaseDir, sourceRelativePath);
    await writeFiles(packagesDir, legacyPaths);
    const installer = new LocalUploadAssetInstaller(backend, { releaseDir }, loggers);
    await installPackages(installer);
    expect(backend.upload).toHaveBeenCalledOnce();

    await rm(join(packagesDir, requiredSkill));
    await expect(installPackages(installer)).rejects.toThrow("local remote asset not found");
    expect(backend.upload).toHaveBeenCalledOnce();
  });

  it.each(["complete", "checksum mismatch", "missing manifest"])(
    "validates the legacy CDN artifact before uploading (%s)",
    async (scenario) => {
      const backend = createBackend();
      const packagesDir = join(tempDir, "packages");
      const archivePath = join(tempDir, "glm.tar.gz");
      await writeFiles(
        packagesDir,
        legacyPaths.filter(
          (path) => scenario !== "missing manifest" || path !== legacyVisualizeManifest,
        ),
      );
      await createTarGzArchive(archivePath, [{ sourcePath: packagesDir, archivePath: "packages" }]);
      const archive = await readFile(archivePath);
      const sha256 =
        scenario === "checksum mismatch"
          ? "0".repeat(64)
          : createHash("sha256").update(archive).digest("hex");
      const fetch = vi.fn<typeof globalThis.fetch>(async (url) =>
        String(url).endsWith("glm.tar.gz")
          ? new Response(new Uint8Array(archive))
          : Response.json(manifest(sha256)),
      );
      const installer = new LocalUploadAssetInstaller(
        backend,
        {
          releaseDir: join(tempDir, "incomplete-release"),
          remoteCacheDir: join(tempDir, "cache"),
          remoteCdnBaseUrl: "https://assets.example.test",
          remoteAssetNetwork: { fetch },
          platformArch,
          version,
        },
        loggers,
      );
      if (scenario !== "complete") {
        await expect(installPackages(installer)).rejects.toThrow("local remote asset not found");
        const reason =
          scenario === "checksum mismatch" ? "sha256 mismatch" : "CDN release asset incomplete";
        expect(loggers.logWarn).toHaveBeenCalledWith(expect.stringContaining(reason));
        expect(backend.upload).not.toHaveBeenCalled();
        return;
      }

      await installPackages(installer);
      const downloads = fetch.mock.calls.filter(([url]) => String(url).endsWith("glm.tar.gz"));
      expect(downloads).toHaveLength(1);
      fetch.mockClear();
      await installPackages(installer);
      expect(fetch.mock.calls.some(([url]) => String(url).endsWith("glm.tar.gz"))).toBe(false);
      expect(backend.upload).toHaveBeenCalledTimes(2);
    },
  );

  it.each([true, false])(
    "checks remote cache paths before deployment (complete=%s)",
    async (complete) => {
      const sha256 = "a".repeat(64);
      const componentDir = `~/.PiCode/server/asset-cache/components/${platformArch}/glm/${sha256}`;
      const paths = mixedPaths.filter((path) => complete || path !== canonicalVisualizeManifest);
      const backend = createBackend([
        `${componentDir}/.ready`,
        ...paths.map((path) => `${componentDir}/packages/${path}`),
      ]);
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response());
      const installer = new RemoteDownloadAssetInstaller(
        backend,
        { platformArch, version, remoteAssetNetwork: { fetch } },
        { download: "curl", tar: "tar", sha256: "sha256sum" },
        loggers,
        Promise.resolve({
          manifest: manifest(sha256),
          releaseBaseCandidatesForComponents: ["https://assets.example.test"],
        }),
      );
      if (!complete) {
        backend.exec.mockImplementation(async (command) => {
          if (command === `rm -rf ${quotePosixPathArg(componentDir)}`) {
            backend.exists.mockResolvedValue(false);
          }
          return closedStream(command.includes("curl -fL") ? 1 : 0);
        });
        await expect(installPackages(installer)).rejects.toThrow("exit code 1");
        const commands = backend.exec.mock.calls.map(([command]) => command);
        expect(
          commands.some((command) => command.includes("sha256sum") && command.includes(sha256)),
        ).toBe(true);
        expect(commands.some((command) => command.includes("cp -R"))).toBe(false);
        return;
      }

      await installPackages(installer);
      expect(fetch).not.toHaveBeenCalled();
      expect(backend.exec).toHaveBeenCalledOnce();
      const command = backend.exec.mock.calls[0]?.[0];
      expect(command).toContain(quotePosixPathArg(`${componentDir}/packages/.`));
      const manifestCheck = command?.split("\n").find((line) => line.includes(canonicalBrowserManifest));
      if (!command || !manifestCheck) throw new Error("Missing staged manifest check");
      expect(manifestCheck).toContain(`${quotePosixPathArg(remoteDir).slice(0, -1)}.new-`);
      expect(manifestCheck).toContain(`${canonicalBrowserManifest}' || test -e `);
      expect(manifestCheck).toContain(`${legacyBrowserManifest}'`);
      expect(command.indexOf(manifestCheck)).toBeLessThan(
        command.indexOf(`rm -rf ${quotePosixPathArg(remoteDir)}\n`),
      );
      expect(command).toContain(requiredSkill);
    },
  );
});
