import assert from "node:assert/strict";

export async function verifyEffortAppearance({
  page,
  panel,
  slider,
  readout,
  modelName,
  thumb,
  rail,
  levels,
  patch,
  railPaint,
}) {
  const paints = new Map();
  await panel.evaluate((el) =>
    Promise.all(el.getAnimations().map((animation) => animation.finished)),
  );
  for (const theme of ["theme-zai-light", "theme-zai-dark"]) {
    await page.evaluate((name) => {
      document.documentElement.className = name;
    }, theme);
    const [box, hit, track, knob, title, model] = await Promise.all(
      [panel, slider, rail, thumb, readout, modelName].map((el) => el.boundingBox()),
    );
    assert.ok(
      track.height >= 18 && track.height <= 22 && hit.height >= 40,
      "thick rail within the full touch target",
    );
    assert.ok(
      knob.height > track.height &&
        knob.height < hit.height &&
        Math.abs(knob.height - knob.width) < 1,
    );
    assert.equal(await panel.locator('[data-slot="effort-lightning"]').count(), 0);
    assert.ok(
      Math.abs(title.x + title.width / 2 - box.x - box.width / 2) <= 1 && title.y < track.y,
      "centered readout above rail",
    );
    assert.ok(
      model.y >= hit.y + hit.height - 1 && model.width >= box.width - 4,
      "full-width model footer",
    );
    assert.ok(box.width <= 270 && box.height <= 155);
    assert.equal(
      await rail.evaluate((el) => getComputedStyle(el).backgroundImage),
      "none",
      "unfilled track has no texture",
    );
    assert.doesNotMatch(await panel.innerText(), /推理强度|Reasoning effort/);
    const colors = new Set();
    for (const [index, thought] of levels.entries()) {
      await patch({ thought });
      assert.equal(await readout.innerText(), thought);
      assert.equal(await slider.getAttribute("aria-valuenow"), String(index + 1));
      const paint = await railPaint();
      assert.match(paint.fill, /linear-gradient\(/, "level-colored gradient");
      assert.match(paint.fill, /radial-gradient\(/, "star texture on the fill");
      assert.equal(paint.track, "rgb(255, 255, 255)");
      const color = await readout.evaluate((el) => getComputedStyle(el).color);
      assert.ok(!colors.has(color), "each title has its own level color");
      colors.add(color);
      paints.set(thought, paint);
      if (process.env.PICODE_EFFORT_ARTIFACT_DIR) {
        await panel.screenshot({
          path: `${process.env.PICODE_EFFORT_ARTIFACT_DIR}/${theme}-${thought}.png`,
          animations: "disabled",
        });
      }
    }
    assert.equal(new Set([...paints.values()].map((paint) => paint.fill)).size, levels.length);
    assert.equal(await rail.locator('[data-slot="effort-stop"]').count(), levels.length);
  }
  await page.emulateMedia({ forcedColors: "active" });
  const forced = await railPaint();
  assert.equal(forced.fill, "none", "no decorative paint in forced colors");
  assert.ok(
    forced.fillColor &&
      forced.fillColor !== forced.track &&
      forced.fillColor !== "rgba(0, 0, 0, 0)",
  );
  assert.equal(await slider.getAttribute("aria-valuetext"), "xhigh");
  await page.emulateMedia({ forcedColors: "none" });
  return paints;
}
