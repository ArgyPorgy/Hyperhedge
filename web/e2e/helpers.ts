import type { Page } from "@playwright/test";

const PROD_RELAY = "https://hyperhedge-plum.vercel.app/relay";

/** Local `/relay` is empty without the pusher; proxy reads to production for e2e. */
export async function proxyRelayToProd(page: Page) {
  await page.route("**/relay/**", async (route) => {
    if (route.request().method() !== "GET" && route.request().method() !== "HEAD") {
      await route.continue();
      return;
    }
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/relay/, "") + url.search;
    const res = await fetch(`${PROD_RELAY}${path}`, {
      headers: { Accept: "application/json" },
    });
    const body = await res.text();
    await route.fulfill({
      status: res.status,
      contentType: res.headers.get("content-type") ?? "application/json",
      body,
    });
  });
}
