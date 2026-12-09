import assert from "node:assert/strict";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { answer, coverPath, filenames, launchReadFixture } from "./session-read-image-fixture.mjs";

const fixture = await launchReadFixture();
const { page, project, counters } = fixture;
const chip = (p, name = "cover.png") => p.getByRole("button", { name, exact: true });
const image = (p, name) => chip(p, name).locator("img[data-read-image-thumbnail]");
const historyButton = (p) =>
  p
    .locator('[data-testid^="chat-assistant-history-trigger-"][data-history-open="false"]:visible')
    .first();
const groupButton = (p) =>
  p
    .locator('[data-testid^="tool-summary-trigger-explore:"][aria-expanded="false"]:visible')
    .first();

async function openSession(p) {
  const done = p.getByText(answer, { exact: true }).last();
  const empty = p.getByTestId("chat-empty");
  const back = p.getByRole("button", { name: /返回工作区|Back to workspace/i });
  const firstView = await Promise.any(
    [done, empty, back].map((el, i) => el.waitFor({ state: "visible" }).then(() => i)),
  );
  if (firstView === 0) return;
  if (firstView === 2) {
    await back.click();
    await Promise.any([done, empty].map((el) => el.waitFor({ state: "visible" })));
    if (await done.isVisible()) return;
  }
  // Offscreen task items stay mounted in the mobile shell. Use the drawer's public expanded
  // state and the same toggle a user would press, not a forced click on the covered list.
  const sidebar = p.locator("[data-workspace-sidebar-panel] aside").first();
  await sidebar.waitFor({ state: "attached" });
  if ((await sidebar.getAttribute("aria-hidden")) === "true") {
    await p
      .getByRole("button", { name: /toggle sidebar|切换侧边栏|显示侧边栏/i })
      .first()
      .click();
  }
  await p
    .locator('[data-workspace-sidebar-panel] aside[aria-hidden="false"] [data-task-id]')
    .first()
    .click();
  await done.waitFor();
}

async function showReads(p) {
  for (let i = 0; i < 4 && !(await chip(p).count()); i++) {
    const history = historyButton(p),
      group = groupButton(p);
    await Promise.race([chip(p), history, group].map((loc) => loc.waitFor({ state: "visible" })));
    if (await chip(p).count()) break;
    if (await group.isVisible()) await group.click();
    else await history.click();
  }
  await chip(p).scrollIntoViewIfNeeded();
}

async function assertCoverSummary(p, thumbnailOn) {
  const button = chip(p);
  const row = button.locator(
    'xpath=ancestor::*[starts-with(@data-testid, "tool-summary-trigger-")][1]',
  );
  const fileIcon = button.locator('img[src$="/material-icons/image.svg"]');
  if (thumbnailOn) {
    assert.equal(await fileIcon.count(), 0);
  } else {
    await fileIcon.waitFor();
    await fileIcon.evaluate((img) => img.decode());
  }
  assert.equal(await button.innerText(), thumbnailOn ? "" : "cover.png");
  const text = await row.textContent();
  assert.equal(text.includes("cover.png"), !thumbnailOn);
  assert.ok(!text.includes("read-assets"), text);
  assert.ok(!(await row.getAttribute("title"))?.includes("read-assets"));
  assert.equal(await button.getAttribute("title"), null);
}

async function checkFile(p, width) {
  await image(p).waitFor();
  assert.equal(await image(p).evaluate((img) => img.naturalWidth), width);
  await assertCoverSummary(p, true);
  await checkOpenPreview(p, image(p), width);
}

async function checkOpenPreview(p, target, width) {
  await target.click();
  const pane = p.getByTestId("preview-pane");
  await pane.waitFor();
  await p.waitForFunction(
    (n) =>
      [...document.querySelectorAll('[data-testid="preview-pane"] img')].some(
        (img) => img.naturalWidth === n,
      ),
    width,
  );
  await p.getByRole("button", { name: /^(?:Close|关闭) .*cover\.png$/i }).click();
  await pane.waitFor({ state: "hidden" });
}

async function changeThumbnailSetting(p, enabled) {
  const rowId = await chip(p)
    .locator('xpath=ancestor::*[starts-with(@data-testid, "tool-summary-trigger-")][1]')
    .getAttribute("data-testid");
  assert.ok(rowId, "the image read must be visible before opening Settings");
  const foldId = await chip(p)
    .locator('xpath=ancestor::*[starts-with(@data-testid, "chat-assistant-history-content-")][1]')
    .getAttribute("data-testid");
  assert.ok(foldId);
  const sidebar = p.locator("[data-workspace-sidebar-panel] aside").first();
  if ((await sidebar.getAttribute("aria-hidden")) === "true")
    await p
      .getByRole("button", { name: /toggle sidebar|切换侧边栏|显示侧边栏/i })
      .first()
      .click();
  await p.getByTestId("task-settings-button").click();
  await p.getByTestId("settings-section-nav-general").click();
  const name = /显示读取图片缩略图|Show thumbnails for image reads/i;
  const toggle = p.getByRole("switch", { name, disabled: false });
  await toggle.waitFor();
  assert.equal(await toggle.isChecked(), !enabled);
  await toggle.click();
  await p.getByRole("switch", { name, checked: enabled }).waitFor();
  await p.getByTestId("settings-back-button").click();
  await openSession(p);
  // 不调用 showReads：它会替用户重新展开工作过程，掩盖设置返回后整条记录消失的回归。
  const history = p.getByTestId(foldId.replace("-content-", "-trigger-"));
  await history.waitFor();
  assert.equal(
    await history.getAttribute("data-history-open"),
    "true",
    "Settings closed the previously open work history",
  );
  await p.getByTestId(rowId).getByRole("button", { name: "cover.png", exact: true }).waitFor();
}

function waitForVisibleThumbnail(p) {
  // 回到会话会恢复原先的滚动位置；开启开关应恢复可见行，而不是强制加载第一行。
  return p.waitForFunction(() => {
    const timeline = document.querySelector('[data-testid="v4-timeline"]');
    if (!timeline) return false;
    const viewport = timeline.getBoundingClientRect();
    return [...timeline.querySelectorAll("[data-read-image-thumbnail]")].some((img) => {
      const rect = img.getBoundingClientRect();
      return img.naturalWidth > 0 && rect.top < viewport.bottom && rect.bottom > viewport.top;
    });
  });
}

const makePng = (p, [w, h, color]) =>
  p.evaluate(
    ([w, h, color]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, w, h);
      return canvas.toDataURL("image/png");
    },
    [w, h, color],
  );
const save = (name, src) =>
  writeFile(join(project, name), Buffer.from(src.split(",")[1], "base64"));

let phase = "setup",
  inspectedPage = page;
try {
  const [a, b, other] = await Promise.all(
    [
      [23, 40, "red"],
      [83, 17, "blue"],
      [31, 21, "green"],
    ].map((v) => makePng(page, v)),
  );
  await Promise.all(filenames.map((name, i) => save(name, i ? other : a)));

  // Count completed preview reads of these known-good test rasters on replay, not unrelated images or requests.
  await page.addInitScript(
    (urls) => {
      window.fixtureReadCompletions = 0;
      const decode = HTMLImageElement.prototype.decode;
      HTMLImageElement.prototype.decode = function () {
        if (!this.isConnected && urls.includes(this.src)) window.fixtureReadCompletions++;
        return decode.call(this);
      };
    },
    [a, b, other],
  );
  phase = "desktop read";
  const editor = page.locator('[contenteditable="true"][role="textbox"]:visible').first();
  await editor.fill(fixture.marker);
  await page.getByTestId("v4-composer-send").click();
  await page.getByText(answer, { exact: true }).last().waitFor({ timeout: 60_000 });
  assert.equal(counters.reads, filenames.length);
  assert.ok(counters.results >= filenames.length, "expected successful native Read results");
  const modelCount = counters.calls;
  await showReads(page);
  await checkFile(page, 23);
  console.log("PASS desktop: native Read shows only the thumbnail and opens the current file");

  phase = "desktop replay";
  await save(coverPath, b);
  await page.reload({ waitUntil: "domcontentloaded" });
  await openSession(page);
  await showReads(page);
  await image(page).waitFor();
  assert.equal(await image(page).evaluate((img) => img.naturalWidth), 83);
  const timeline = page.getByTestId("v4-timeline").last();
  const sample = () =>
    timeline.evaluate((el) => ({
      top: el.scrollTop,
      atEnd: el.scrollTop + el.clientHeight >= el.scrollHeight - 1,
      count: window.fixtureReadCompletions,
    }));
  // Programmatic scrollIntoView does not relinquish the timeline's follow-bottom policy. A real
  // wheel gesture does: test that later thumbnail layout cannot pull a detached reader back.
  await timeline.hover();
  await page.mouse.wheel(0, -4000);
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-testid="v4-timeline"]');
    return (
      el && el.dataset.following === "false" && el.scrollTop + el.clientHeight < el.scrollHeight - 1
    );
  });
  const before = await sample();
  assert.ok(before.count > 0 && before.count < filenames.length, JSON.stringify(before));
  assert.equal(before.atEnd, false);
  await chip(page, "history-12.png").scrollIntoViewIfNeeded();
  await image(page, "history-12.png").waitFor();
  const after = await sample();
  assert.ok(after.top > before.top && !after.atEnd, JSON.stringify({ before, after }));
  console.log(
    "PASS desktop replay: replacement, bounded visible preview completions, scroll position",
    { before, after },
  );

  phase = "general thumbnail setting";
  await changeThumbnailSetting(page, false);
  assert.equal(await image(page).count(), 0);
  await assertCoverSummary(page, false);
  await checkOpenPreview(page, chip(page), 83);
  await page.reload({ waitUntil: "domcontentloaded" });
  await openSession(page);
  await showReads(page);
  await chip(page, "history-12.png").scrollIntoViewIfNeeded();
  assert.equal(await page.locator("[data-read-image-thumbnail]").count(), 0);
  assert.equal(await page.evaluate(() => window.fixtureReadCompletions), 0);
  await changeThumbnailSetting(page, true);
  await waitForVisibleThumbnail(page);
  assert.equal(counters.calls, modelCount);
  console.log(
    "PASS General setting: default on, off survives reload with no automatic previews, manual preview works, on restores images",
  );

  phase = "desktop missing file";
  inspectedPage = page;
  await unlink(join(project, coverPath));
  await page.reload({ waitUntil: "domcontentloaded" });
  await openSession(page);
  await showReads(page);
  await image(page, "history-1.png").waitFor();
  assert.equal(await image(page).count(), 0);
  await chip(page).locator("[data-read-image-unavailable]").waitFor();
  assert.equal(await chip(page).innerText(), "");
  assert.equal(counters.calls, modelCount);
  console.log(
    "PASS deleted file: preview action retained without path, filename, broken thumbnail or model rerun",
  );
  await save(coverPath, b);

  phase = "paired web";
  const { phone } = await fixture.pair();
  inspectedPage = phone;
  await phone.setViewportSize({ width: 320, height: 680 });
  await openSession(phone);
  await showReads(phone);
  await checkFile(phone, 83);
  await changeThumbnailSetting(phone, false);
  assert.equal(await phone.locator("[data-read-image-thumbnail]").count(), 0);
  phase = "paired reconnect";
  await phone.goto("about:blank");
  await save(coverPath, a);
  await phone.goBack({ waitUntil: "domcontentloaded" });
  await openSession(phone);
  await showReads(phone);
  assert.equal(await phone.locator("[data-read-image-thumbnail]").count(), 0);
  await assertCoverSummary(phone, false);
  await checkOpenPreview(phone, chip(phone), 23);
  await changeThumbnailSetting(phone, true);
  await waitForVisibleThumbnail(phone);
  console.log(
    "PASS paired Web: 320px General switch persists across reconnect, current file opens while off, visible images return when on",
  );
  assert.equal(counters.calls, modelCount);
} catch (error) {
  // Only print fixture phases, counters and known UI identifiers; never log pairing URLs or RPC payloads.
  const controls = await inspectedPage
    .locator("[data-testid]:visible")
    .evaluateAll((els) =>
      els
        .map((e) => e.dataset.testid)
        .filter((id) =>
          /^(?:v4-timeline|preview-pane|chat-assistant-history-trigger|tool-summary-trigger|task-item|v4-composer|chat-model|sidebar-toggle|workspace-switch)/.test(
            id,
          ),
        )
        .slice(0, 35),
    )
    .catch(() => []);
  console.error("Read thumbnail E2E failed in", phase, { counters, controls });
  throw error;
} finally {
  await fixture.close();
}
