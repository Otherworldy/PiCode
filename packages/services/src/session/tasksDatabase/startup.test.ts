import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { prepareTasksIndexStorage } from "./startup.js";

const { DatabaseSync } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");

it("preserves legacy workspace Todo records, attachments and worktree files during startup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "legacy-workspace-todos-"));
  try {
    const path = join(dir, "tasks-index.sqlite");
    const worktree = join(dir, ".worktrees", "todo-1");
    const worktreeFile = join(worktree, "notes.txt");
    const attachments = JSON.stringify([{ name: "example.png", dataBase64: "ZXhhbXBsZQ==" }]);
    await mkdir(worktree, { recursive: true });
    await writeFile(worktreeFile, "existing worktree contents");
    const legacy = new DatabaseSync(path);
    try {
      legacy.exec(`
        CREATE TABLE todos (id TEXT PRIMARY KEY, session_id TEXT, worktree_path TEXT, attachments TEXT);
        CREATE TABLE todo_seq (n INTEGER NOT NULL);
        CREATE TABLE todo_tag_catalog (name TEXT PRIMARY KEY COLLATE NOCASE);
        INSERT INTO todo_seq VALUES (1);
        INSERT INTO todo_tag_catalog VALUES ('review');
      `);
      legacy
        .prepare("INSERT INTO todos VALUES (?, ?, ?, ?)")
        .run("todo-1", "session-1", worktree, attachments);
    } finally {
      legacy.close();
    }

    await prepareTasksIndexStorage(path, () => {});

    const preserved = new DatabaseSync(path, { readOnly: true });
    try {
      expect(preserved.prepare("SELECT * FROM todos").all()).toEqual([
        { id: "todo-1", session_id: "session-1", worktree_path: worktree, attachments },
      ]);
      expect(preserved.prepare("SELECT * FROM todo_seq").all()).toEqual([{ n: 1 }]);
      expect(preserved.prepare("SELECT * FROM todo_tag_catalog").all()).toEqual([
        { name: "review" },
      ]);
    } finally {
      preserved.close();
    }
    expect(await readFile(worktreeFile, "utf8")).toBe("existing worktree contents");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
