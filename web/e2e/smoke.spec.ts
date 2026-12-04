import { expect, test } from "@playwright/test";
import { proxyRelayToProd } from "./helpers";

test.describe("smoke", () => {
  test.beforeEach(async ({ page }) => {
    await proxyRelayToProd(page);
  });

  test("overview loads", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    await expect(page.locator("main .label", { hasText: "Net delta" }).first()).toBeVisible({ timeout: 30_000 });
  });

  test("loops health activity new", async ({ page }) => {
    for (const [path, title] of [
      ["/loops", "Loops"],
      ["/health", "Health"],
      ["/activity", "Activity"],
      ["/new", "New strategy"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: title })).toBeVisible();
    }
  });

  test("strategy detail from table", async ({ page }) => {
    await page.goto("/");
    const row = page.locator("main button:visible").filter({ hasText: "WETH/USDC" }).first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    await Promise.all([page.waitForURL(/\/s\/0x/), row.click()]);
    await expect(page.locator("main .label", { hasText: "Net delta" }).first()).toBeVisible();
  });
});
