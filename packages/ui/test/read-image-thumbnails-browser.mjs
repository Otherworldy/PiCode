import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { launchNativePluginPanelFixture } from "./native-plugin-panel-browser/harness.mjs";

const fixture = await launchNativePluginPanelFixture({
  entryPoint: fileURLToPath(new URL("./read-image-thumbnails/fixture.tsx", import.meta.url)),
  withStyles: true,
});
const { page } = fixture;
const reads = () => page.evaluate(() => window.readFixture.reads);
const chip = (name) => page.getByRole("button", { name, exact: true });
const img = (name) => chip(name).locator("img[data-read-image-thumbnail]");
const row = (id) => page.getByTestId("tool-summary-trigger-" + id);
async function assertImageSummary(id, name, visibleName) {
  const summary = row(id);
  const button = summary.getByRole("button", { name, exact: true });
  const fileIcon = button.locator('img[aria-hidden="true"]:not([data-read-image-thumbnail])');
  assert.equal(await fileIcon.count(), visibleName ? 1 : 0, `file type icon in ${id}`);
  if (visibleName) {
    assert.ok(await fileIcon.isVisible());
    assert.equal(await button.locator("[data-read-image-thumbnail]").count(), 0);
  }
  assert.equal(await button.innerText(), visibleName ? name : "");
  const text = await summary.textContent();
  assert.equal(text.includes(name), visibleName);
  assert.ok(!text.includes("assets/"), text);
  assert.ok(!(await summary.getAttribute("title"))?.includes("assets/"));
  assert.equal(await button.getAttribute("title"), null);
}
const longName = "screenshot-" + "important-detail-".repeat(12) + "end.png";
try {
  for (const width of [1024, 320]) {
    await page.setViewportSize({ width, height: 570 });
    await page.goto(fixture.fixtureUrl);
    await img(longName).waitFor();
    await img("portrait.png").waitFor();
    for (const name of [longName, "portrait.png"]) {
      const layout = await chip(name).evaluate((button) => {
        const image = button.querySelector("[data-read-image-thumbnail]");
        const rect = image.getBoundingClientRect();
        return {
          height: rect.height,
          fit: getComputedStyle(image).objectFit,
          visible: rect.width > 0 && rect.right <= innerWidth,
          images: button.querySelectorAll("img").length,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.equal(layout.height, 40);
      assert.equal(layout.fit, "contain");
      assert.ok(layout.visible && !layout.overflow, JSON.stringify(layout));
      assert.equal(layout.images, 1);
      await assertImageSummary(name === longName ? "assets/" + name : name, name, false);
    }
    await page.waitForFunction(() => window.readFixture.reads.includes("B:/repo/missing.png"));
    assert.equal(await img("missing.png").count(), 0);
    assert.equal(await img("corrupt.png").count(), 0);
    await chip("missing.png").locator("[data-read-image-unavailable]").waitFor();
    await assertImageSummary("missing.png", "missing.png", false);
    assert.ok((await row("docs/notes.txt").textContent()).includes("docs/"));
    const before = await reads();
    for (const excluded of ["offscreen.png", "assets/child.png", "docs/notes.txt", "failed.png"]) {
      assert.ok(!before.includes("B:/repo/" + excluded));
    }
    await img(longName).click();
    await chip(longName).press("Enter");
    await chip(longName).press("Space");
    const opens = await page.evaluate(() => window.readFixture.opens);
    assert.equal(opens.length, 3);
    assert.ok(
      opens.every(
        (s) =>
          s.path === "/repo/assets/" + longName && s.workspaceIdentity === "B" && s.type === "file",
      ),
    );
    const group = page.getByTestId("tool-summary-trigger-group");
    await assertImageSummary("group", "child.png", false);
    await page.getByRole("button", { name: "Hide thumbnails" }).click();
    await assertImageSummary("group", "child.png", true);
    await page.getByRole("button", { name: "Show thumbnails" }).click();
    await group.click();
    await img("child.png").waitFor();
    await assertImageSummary("child", "child.png", false);
    await img("child.png").click();
    await chip("child.png").press("Space");
    assert.ok(await img("child.png").isVisible());
    assert.equal(await page.evaluate(() => window.readFixture.opens.length), 5);
    await page.getByRole("button", { name: "Hide thumbnails" }).click();
    await assertImageSummary("assets/" + longName, longName, true);
    await assertImageSummary("child", "child.png", true);
    await group.click();
    assert.ok(!(await group.textContent()).includes("assets/"));
    await page.getByRole("button", { name: "Show thumbnails" }).click();
    await row("child").waitFor({ state: "hidden" });
    await chip("offscreen.png").scrollIntoViewIfNeeded();
    await img("offscreen.png").waitFor();
    for (const name of ["missing.png", "corrupt.png"]) {
      assert.equal(before.filter((path) => path === "B:/repo/" + name).length, 1);
    }
  }
  await page.goto(fixture.fixtureUrl + "?setting#scope");
  await page.waitForFunction(() => window.readFixture.reads.includes("A:/repo/assets/same.png"));
  await assertImageSummary("assets/same.png", "same.png", false);
  await page.getByRole("button", { name: "Hide thumbnails" }).click();
  await page.getByText("Finish A").click();
  await assertImageSummary("assets/same.png", "same.png", true);
  await chip("same.png").locator('img[aria-hidden="true"]').click();
  assert.equal(await img("same.png").count(), 0);
  assert.equal(await page.evaluate(() => window.readFixture.opens.at(-1).workspaceIdentity), "A");
  await page.getByText("Switch host").click();
  await chip("same.png").click();
  const target = await page.evaluate(() => window.readFixture.opens.at(-1));
  assert.equal(target.workspaceIdentity, "B");
  assert.equal(target.path, "/repo/assets/same.png");
  assert.deepEqual(await reads(), ["A:/repo/assets/same.png"]);
  await page.getByRole("button", { name: "Show thumbnails" }).click();
  await img("same.png").waitFor();
  assert.deepEqual(await reads(), ["A:/repo/assets/same.png", "B:/repo/assets/same.png"]);

  await page.goto(fixture.fixtureUrl + "?reload#scope");
  await page.waitForFunction(() => window.readFixture.reads.includes("A:/repo/assets/same.png"));
  await page.getByText("Switch host").click();
  await img("same.png").waitFor();
  const b = await img("same.png").getAttribute("src");
  await page.getByText("Finish A").click();
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  assert.equal(await img("same.png").getAttribute("src"), b);
  await page.getByText("Disconnect").click();
  await img("same.png").waitFor({ state: "detached" });
  assert.deepEqual(await reads(), ["A:/repo/assets/same.png", "B:/repo/assets/same.png"]);
  console.log(
    "PASS Read images: visible-only reads, scope switch, fallback, keyboard, same-row layout at 320px and 1024px",
  );
} finally {
  await fixture.dispose();
}
