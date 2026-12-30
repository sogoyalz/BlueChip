import { test, expect, Page } from "@playwright/test";

import { URLS } from "../support/stack";

/** What happens to a dashboard that is already open when its session changes. */
async function signUp(page: Page) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  await page.goto(`${URLS.landing}/signup`);
  await page.fill('input[name="email"]', `session-${id}@example.com`);
  await page.fill('input[name="username"]', `session${id}`);
  await page.fill('input[name="password"]', "e2e-password-123");
  await page.click('button[type="submit"]');
  await page.waitForURL(`${URLS.dashboard}/**`, { timeout: 30_000 });
  await expect(page.locator("h1").first()).toBeVisible();
}

test("a session that ended elsewhere sends the open dashboard to login", async ({ page, context }) => {
  await signUp(page);
  const atLogin = page.waitForURL(/\/login/, { timeout: 15_000 });
  await context.clearCookies();
  // A background refresh can notice the ended session and redirect before the click lands.
  await Promise.race([page.getByRole("link", { name: "Orders", exact: true }).click(), atLogin]);
  await atLogin;
});

test("an unreachable server offers a retry rather than a login form", async ({ page }) => {
  await signUp(page);
  await page.route(`${URLS.api}/`, (route) => route.abort());
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("haven't been signed out");
  await page.unroute(`${URLS.api}/`);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("link", { name: "Orders", exact: true })).toBeVisible();
});

test("one user's orders never appear in another user's list", async ({ browser }) => {
  const [alice, bob] = await Promise.all(
    [0, 1].map(async () => (await browser.newContext()).newPage()),
  );
  await signUp(alice);
  await signUp(bob);
  const status = await alice.evaluate(async (api) => (await fetch(`${api}/api/orders`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", "X-Requested-With": "XMLHttpRequest" },
    body: JSON.stringify({ symbol: "BTCUSD", side: "BUY", type: "MARKET", qty: "0.01" }),
  })).status, URLS.api);
  expect(status).toBe(201);
  await alice.goto(`${URLS.dashboard}/orders`);
  await expect(alice.getByRole("heading", { name: /orders \(1\)/i })).toBeVisible();
  await bob.goto(`${URLS.dashboard}/orders`);
  await expect(bob.getByRole("heading", { name: /orders \(0\)/i })).toBeVisible();
  await alice.context().close();
  await bob.context().close();
});
