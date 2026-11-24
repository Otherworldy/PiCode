import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectCatalogSnapshot } from "../contract.js";
import { createProjectCatalogFileStore } from "./jsonStore.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function createStore() {
  const dir = await mkdtemp(join(tmpdir(), "project-catalog-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, "v2", "project-catalog.json");
  await mkdir(dirname(filePath), { recursive: true });
  return { filePath, store: createProjectCatalogFileStore({ filePath }) };
}

describe("项目目录持久化", () => {
  it("没有记录时返回 null，落盘后可原样读回", async () => {
    const { store, filePath } = await createStore();
    expect(await store.load()).toBeNull();

    const snapshot: ProjectCatalogSnapshot = {
      revision: 3,
      members: [
        {
          id: "member-1",
          kind: "local",
          workspacePath: "/w/demo",
          workspaceKey: "/w/demo",
          alias: "演示",
        },
      ],
    };
    await store.save(snapshot);

    expect(await store.load()).toEqual(snapshot);
    const raw = JSON.parse(await readFile(filePath, "utf8")) as { version: number };
    expect(raw.version).toBe(1);
  });

  it("空成员目录也会落盘，作为「不再用恢复记录初始化」的记录", async () => {
    const { store } = await createStore();
    await store.save({ revision: 2, members: [] });
    expect(await store.load()).toEqual({ revision: 2, members: [] });
  });

  it("身份键在读取时按 workspaceIdentity?.trim() || workspacePath 重算", async () => {
    const { store, filePath } = await createStore();
    await writeFile(
      filePath,
      JSON.stringify({
        version: 1,
        revision: 4,
        members: [
          {
            id: "member-1",
            kind: "remote",
            workspacePath: "/srv/app",
            workspaceIdentity: " ssh://host:/srv/app ",
          },
        ],
      }),
      "utf8",
    );

    const loaded = await store.load();
    expect(loaded?.members[0]?.workspaceKey).toBe("ssh://host:/srv/app");
    expect(loaded?.members[0]?.workspaceIdentity).toBe("ssh://host:/srv/app");
  });

  it("损坏或未知版本的记录当作没有记录，交由初始化重新建立", async () => {
    const { store, filePath } = await createStore();
    await writeFile(filePath, "{ not json", "utf8");
    expect(await store.load()).toBeNull();

    await writeFile(filePath, JSON.stringify({ version: 99, revision: 1, members: [] }), "utf8");
    expect(await store.load()).toBeNull();
  });
});
