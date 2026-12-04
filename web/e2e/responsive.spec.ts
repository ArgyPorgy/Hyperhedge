import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { proxyRelayToProd } from "./helpers";

const PAGES = [
  { path: "/", name: "overview", heading: "Overview" },
  { path: "/loops", name: "loops", heading: "Loops" },
  { path: "/health", name: "health", heading: "Health" },
  { path: "/activity", name: "activity", heading: "Activity" },
  { path: "/new", name: "new", heading: "New strategy" },
] as const;

const ARTIFACT_DIR = process.env.HH_E2E_ARTIFACTS ?? path.join("/opt/cursor/artifacts", "mobile-web");

async function assertNoHorizontalOverflow(page: Page) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth, `document.scrollWidth (${scrollWidth}) > innerWidth (${innerWidth})`).toBeLessThanOrEqual(
    innerWidth + 1,
  );
}

async function openDemoStrategy(page: Page) {
  await page.goto("/");
  const row = page.locator("main button:visible").filter({ hasText: "WETH/USDC" }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await Promise.all([page.waitForURL(/\/s\/0x/), row.click()]);
  await expect(page.locator("main .label", { hasText: "Net delta" }).first()).toBeVisible();
}

test.describe("responsive — mobile 390x844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await proxyRelayToProd(page);
  });

  for (const p of PAGES) {
    test(`${p.name} no horizontal overflow + screenshot`, async ({ page }, testInfo) => {
      await page.goto(p.path);
      await expect(page.getByRole("heading", { name: p.heading })).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(400);
      await assertNoHorizontalOverflow(page);
      const file = path.join(ARTIFACT_DIR, `mobile-390-${p.name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      await testInfo.attach(`mobile-390-${p.name}`, { path: file, contentType: "image/png" });
    });
  }

  test("strategy detail no horizontal overflow + screenshot", async ({ page }, testInfo) => {
    await openDemoStrategy(page);
    await page.waitForTimeout(500);
    await assertNoHorizontalOverflow(page);
    const file = path.join(ARTIFACT_DIR, "mobile-390-strategy.png");
    await page.screenshot({ path: file, fullPage: true });
    await testInfo.attach("mobile-390-strategy", { path: file, contentType: "image/png" });
  });

  for (const width of [360, 414, 768] as const) {
    test(`overview no overflow at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(300);
      await assertNoHorizontalOverflow(page);
    });
  }
});

test.describe("responsive — desktop 1280x800", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test.beforeEach(async ({ page }) => {
    await proxyRelayToProd(page);
  });

  for (const p of PAGES) {
    test(`${p.name} screenshot`, async ({ page }, testInfo) => {
      await page.goto(p.path);
      await expect(page.getByRole("heading", { name: p.heading })).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(400);
      const file = path.join(ARTIFACT_DIR, `desktop-1280-${p.name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      await testInfo.attach(`desktop-1280-${p.name}`, { path: file, contentType: "image/png" });
    });
  }

  test("strategy detail screenshot", async ({ page }, testInfo) => {
    await openDemoStrategy(page);
    await page.waitForTimeout(500);
    const file = path.join(ARTIFACT_DIR, "desktop-1280-strategy.png");
    await page.screenshot({ path: file, fullPage: true });
    await testInfo.attach("desktop-1280-strategy", { path: file, contentType: "image/png" });
  });
});
