import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createPluginSettingsCredentialPort,
  type PluginSettingsCredentialStore,
} from "./credential.js";

function fakeStore(): PluginSettingsCredentialStore & {
  values: Map<string, string>;
  savedMany: Array<Record<string, string>>;
  deleted: string[];
} {
  const values = new Map<string, string>([["present", "secret"]]);
  const savedMany: Array<Record<string, string>> = [];
  const deleted: string[] = [];
  return {
    deleted,
    savedMany,
    values,
    async delete(key) {
      deleted.push(key);
      values.delete(key);
    },
    async load(key) {
      return values.get(key) ?? null;
    },
    async save(key, value) {
      values.set(key, value);
    },
    async saveMany(entries) {
      savedMany.push({ ...entries });
      for (const [key, value] of Object.entries(entries)) values.set(key, value);
    },
  };
}

describe("plugin settings credential port", () => {
  it("answers existence without exposing the stored plaintext", async () => {
    const port = createPluginSettingsCredentialPort(fakeStore());
    assert.equal(await port.has("present"), true);
    assert.equal(await port.has("missing"), false);
    assert.deepEqual(Object.keys(port), ["has", "save", "saveMany", "delete"]);
  });

  it("writes a layer's pending plaintext entries in one store call", async () => {
    const store = fakeStore();
    const port = createPluginSettingsCredentialPort(store);
    await port.saveMany({ "plugin-settings:a:user:x": "one", "plugin-settings:a:user:y": "two" });
    assert.deepEqual(store.savedMany, [
      { "plugin-settings:a:user:x": "one", "plugin-settings:a:user:y": "two" },
    ]);
    assert.equal(store.values.get("plugin-settings:a:user:y"), "two");
  });

  it("deletes a stale credential key", async () => {
    const store = fakeStore();
    const port = createPluginSettingsCredentialPort(store);
    await port.delete("present");
    assert.deepEqual(store.deleted, ["present"]);
    assert.equal(await port.has("present"), false);
  });
});
