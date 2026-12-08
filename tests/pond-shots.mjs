// Screenshots of the pond demo: light and dark, desktop and phone.
// Usage: node tests/pond-shots.mjs OUT_DIR [extra query, for example "seed=3"]
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, serve } from "./pond-browser.mjs";

const out = process.argv[2] ?? "pond-shots";
const extra = process.argv[3] ? `&${process.argv[3]}` : "";
mkdirSync(out, { recursive: true });
const server = await serve(fileURLToPath(new URL("../web/", import.meta.url)));
const browser = await launch();
const errors = [];
try {
  for (const [device, viewport, scale] of [
    ["desktop", { width: 1280, height: 800 }, 1],
    ["phone", { width: 390, height: 844 }, 3],
  ]) {
    for (const mode of ["light", "dark"]) {
      const page = await browser.newPage({
        viewport,
        deviceScaleFactor: scale,
      });
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(`${server.url}/pond.html?mode=${mode}&path=7${extra}`);
      await page.locator("#pond").scrollIntoViewIfNeeded();
      await page.waitForFunction(() => window.pond, null, { timeout: 20000 });
      await page.waitForTimeout(2500);
      await page
        .locator("figure")
        .screenshot({ path: `${out}/${device}-${mode}.png` });
      await page.screenshot({ path: `${out}/${device}-${mode}-page.png` });
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`shots in ${out}`);
