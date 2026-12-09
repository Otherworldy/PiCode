// Run after building the desktop Agent, host and renderer. --openssh provisions a disposable
// Linux SSH container on an already-running Docker engine; default uses a private filesystem double.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { launchDesktop } from "./ssh-chat-fixture/desktop.mjs";
import { openSshContainer } from "./ssh-chat-fixture/container.mjs";

const base = process.platform === "win32" ? "D:/tmp" : tmpdir(),
  root = await mkdtemp(join(base, "picode-ssh-e2e-"));
const mode = process.argv.includes("--openssh") ? "openssh" : "fixture",
  alias = "picode-test-attachment.invalid";
const project = "/home/fixture/ssh-chat-project",
  remoteRoot = join(root, "remote"),
  src = join(root, "selected");
const sha = (b) => createHash("sha256").update(b).digest("hex");
async function waitForEvidence(file, predicate) {
  const signal = AbortSignal.timeout(15000);
  for (;;) {
    const value = await readFile(join(root, file), "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (value !== null && predicate(value)) return;
    await delay(40, undefined, { signal });
  }
}
let fixture,
  remote,
  phase = "setup";
try {
  await Promise.all([mkdir(src), mkdir(join(remoteRoot, project), { recursive: true })]);
  if (mode === "fixture") await writeFile(join(root, "hold-prewarm"), "");
  const options = { mode, alias, root, remoteRoot, project };
  remote =
    mode === "openssh"
      ? await openSshContainer(options)
      : {
          port: 39497,
          disconnect: () => writeFile(join(root, "disconnect"), "1"),
          reconnect: () => rm(join(root, "disconnect")),
          projectFiles: async () => (await readdir(join(remoteRoot, project))).join("\n"),
          close: async () => {},
          hash: async (paths) =>
            (
              await promisify(execFile)(
                process.execPath,
                [
                  fileURLToPath(new URL("./ssh-chat-fixture/virtual-remote.cjs", import.meta.url)),
                  fixture.config,
                  "ssh",
                  alias,
                  "sha256sum -- " + paths.map((p) => "'" + p + "'").join(" "),
                ],
                { timeout: 10000 },
              )
            ).stdout,
        };
  fixture = await launchDesktop({ ...options, port: remote.port, sshConfig: remote.sshConfig });
  const { app, page, requests } = fixture;
  const editor = page.locator('[contenteditable="true"][role="textbox"]:visible').first();
  const cards = page.locator("[data-upload-status]");
  const pick = async (paths) => {
    await app.evaluate(({ dialog }, filePaths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
    }, paths);
    await page.getByTestId("chat-attachment-button").click();
    await page.getByTestId("chat-attachment-menu-item").click();
  };
  const send = async (marker) => {
    await editor.fill(marker);
    if (!(await page.getByTestId("v4-model-config").getAttribute("data-thought"))) {
      await page.getByTestId("chat-model-select-trigger").click();
      const panel = page
        .getByRole("dialog")
        .filter({ has: page.locator('[data-slot="effort-model"]') });
      await panel.waitFor();
      if (await panel.getByRole("slider").count()) {
        await panel.getByRole("button", { expanded: false }).click();
      }
      await panel.getByTestId("chat-thought-level-select-item-off").click();
    }
    await page.getByTestId("v4-composer-send").click();
    await page
      .getByText("Received " + marker, { exact: true })
      .last()
      .waitFor({ timeout: 60000 });
    assert.equal(requests.filter((r) => r.label === marker).length, 1);
    return requests.find((r) => r.label === marker).last;
  };
  const pngData = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 24;
    c.height = 16;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#075bd9";
    ctx.fillRect(0, 0, 24, 16);
    return c.toDataURL().split(",")[1];
  });
  const pic = join(src, "blue.png"),
    small = join(src, "短 文本.txt"),
    log = join(src, "long.log"),
    archive = join(src, "original.zip");
  const logData = Buffer.from("START:" + "x".repeat(65536 - 6) + "Z"),
    zipData = Buffer.concat([Buffer.from([80, 75, 5, 6]), Buffer.alloc(18)]);
  await Promise.all([
    writeFile(pic, Buffer.from(pngData, "base64")),
    writeFile(small, "small:first\nsmall:last"),
    writeFile(log, logData),
    writeFile(archive, zipData),
  ]);
  phase = "remote project";
  const reconnect = page.getByRole("button", { name: /^(重新连接|重连|Reconnect)$/i }).first();
  const workspace = page.getByTestId("workspace-item-" + project);
  await workspace.hover({ timeout: 45000 });
  await reconnect.click();
  await workspace.hover();
  await workspace
    .getByRole("button", { name: /新建任务|New (task|thread)/i })
    .click({ timeout: 45000 });
  await editor.waitFor();
  phase = "first message / native picker";
  await pick([pic, small, log, archive]);
  if (mode === "fixture") {
    await page.locator('[data-upload-status="waitingSession"]').nth(3).waitFor();
    assert.equal(await page.getByTestId("v4-composer-send").isDisabled(), true);
    await rm(join(root, "hold-prewarm"));
  }
  await page.locator('[data-upload-status="ready"]').nth(3).waitFor({ timeout: 60000 });
  const content = await send("SSH-CHAT-MIXED");
  const text = content
    .filter((x) => x.type === "text")
    .map((x) => x.text)
    .join("\n");
  const image = content.find((x) => x.type === "image");
  assert.ok(image?.source?.data);
  const pixel = await page.evaluate(async (source) => {
    const img = new Image();
    img.src = "data:" + source.media_type + ";base64," + source.data;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    return [...ctx.getImageData(5, 5, 1, 1).data];
  }, image.source);
  assert.ok(pixel[2] > 160 && pixel[0] < 70);
  assert.ok(text.includes("small:first\nsmall:last"));
  assert.ok(text.includes("START:") && text.includes("[truncated, full file:"));
  assert.ok(!text.includes(src));
  const paths = [...text.matchAll(/\/tmp\/picode-ssh-\d+\/[a-f0-9]{64}\/file\.(log|zip)/gu)].map(
    (m) => m[0],
  );
  assert.equal(paths.length, 2);
  const hashes = await remote.hash(paths);
  for (const path of paths)
    assert.ok(hashes.includes(sha(path.endsWith(".zip") ? zipData : logData) + "  " + path));
  if (mode === "fixture")
    assert.equal(
      (await readFile(join(root, "transfers"), "utf8")).split("\n").filter((x) => x === "published")
        .length,
      2,
    );
  else assert.equal(await remote.countFiles(), 2);
  assert.equal(await remote.projectFiles(), "");
  console.log(
    "PASS " +
      mode +
      ": one mixed request, blue pixel, full short text, two remote writes; SHA-256 " +
      sha(zipData) +
      " (ZIP), " +
      sha(logData) +
      " (log)",
  );
  phase = "existing session / clipboard screenshot + external drop";
  if (mode === "fixture") {
    await writeFile(join(root, "hold-copy"), "");
    await pick([archive]);
    await waitForEvidence("copy-started", () => true);
  }
  await editor.evaluate((el, data) => {
    const dt = new DataTransfer();
    dt.items.add(
      new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "clip.png", {
        type: "image/png",
      }),
    );
    el.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }),
    );
  }, pngData);
  // Obtain a disk-backed Electron File, just like dropping a file from the OS.
  const input = await page.evaluateHandle(() => {
    const i = document.createElement("input");
    i.type = "file";
    i.hidden = true;
    document.body.append(i);
    return i;
  });
  await input.asElement().setInputFiles(small);
  await editor.evaluate((el, i) => {
    const dt = new DataTransfer();
    dt.items.add(i.files[0]);
    el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    i.remove();
  }, input);
  if (mode === "fixture") {
    const pending = cards.filter({ hasText: "original.zip" });
    await pending.locator("[data-composer-attachment-remove]").click();
    await pending.waitFor({ state: "detached" });
    // 删除导致的原端口取消必须真正清掉 partial，而且不能动同一草稿中新加的两个文件。
    await waitForEvidence("transfers", (value) => value.includes("discarded-partial"));
    await rm(join(root, "hold-copy"));
    assert.equal(
      (await readFile(join(root, "transfers"), "utf8"))
        .split("\n")
        .filter((line) => line === "published").length,
      2,
    );
  }
  await page.locator('[data-upload-status="ready"]').nth(1).waitFor({ timeout: 60000 });
  const again = await send("SSH-CHAT-FOLLOWUP");
  assert.ok(again.some((b) => b.type === "image" && b.source?.data));
  assert.ok(again.some((b) => b.type === "text" && b.text.includes("small:last")));
  phase = "disconnected upload / user retry";
  await remote.disconnect();
  await pick([archive]);
  await page.locator('[data-upload-status="failed"]').first().waitFor({ timeout: 60000 });
  assert.equal(await page.getByTestId("v4-composer-send").isDisabled(), true);
  await remote.reconnect();
  await cards.locator('[data-testid*="retry"]').first().click();
  await page.locator('[data-upload-status="ready"]').first().waitFor({ timeout: 60000 });
  const retry = await send("SSH-CHAT-RETRY");
  assert.ok(retry.some((b) => b.type === "text" && b.text.includes("original.zip")));
  assert.equal(await remote.projectFiles(), "");
  assert.deepEqual(
    requests.map((request) => request.label),
    ["SSH-CHAT-MIXED", "SSH-CHAT-FOLLOWUP", "SSH-CHAT-RETRY"],
  );
  console.log(
    "PASS " +
      mode +
      ": existing-session drop/paste and disconnected retry; exactly three submitted messages",
  );
  if (mode === "fixture")
    console.log(
      "PASS fixture: selected while prewarming; canceled in-flight partial without publishing or removing next attachments",
    );
} catch (error) {
  console.error("FAIL " + mode + " at " + phase);
  if (fixture)
    console.error(
      await fixture.page
        .locator("body")
        .innerText({ timeout: 3000 })
        .then((s) => s.slice(0, 1400))
        .catch(() => "(no window)"),
    );
  if (fixture) console.error("Fixture at " + root);
  throw error;
} finally {
  try {
    await fixture?.close();
  } finally {
    await remote?.close();
    if (!process.env.PICODE_KEEP_SSH_FIXTURE)
      await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
  }
}
