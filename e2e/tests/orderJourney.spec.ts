import AxeBuilder from "@axe-core/playwright";
import { test, expect, Page } from "@playwright/test";

import { URLS } from "../support/stack";

/**
 * The one path that spans all three apps: sign up on the landing site, land on
 * the dashboard as a logged-in user, place an order, and see it in the list.
 *
 * Everything here is covered somewhere by a unit or integration test. What is
 * not covered anywhere else is that the pieces line up in a real browser —
 * that the auth cookie set by the API is actually sent back from a different
 * origin, that CORS and the CSRF header agree, and that the dashboard's own
 * build knows where login lives. Those are exactly the failures that look
 * fine in every isolated test and 401 in production.
 *
 * One limitation worth stating plainly: every service here runs on 127.0.0.1,
 * so the browser treats them as SAME-site regardless of port. That models the
 * recommended deployment — all three under one registrable domain — and it
 * does NOT reproduce the cross-site case where the API and the frontends sit
 * on unrelated domains and the cookie needs COOKIE_SAMESITE=none. Reproducing
 * that needs two real domains and HTTPS, because SameSite=None requires
 * Secure. See render.yaml for both deployment options.
 */

const unique = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

async function signUp(page: Page) {
  const email = `trader-${unique()}@example.com`;
  const username = `trader${unique()}`;
  const password = "e2e-password-123";

  await page.goto("/signup");
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="username"]', username);
  await page.fill('input[name="password"]', password);
  await page.click('button[type="submit"]');

  // Success hands off to the dashboard, which is a different origin.
  await page.waitForURL(`${URLS.dashboard}/**`, { timeout: 30_000 });
  return { email, username, password };
}

/**
 * Move the real mouse onto a control before clicking it.
 *
 * The watchlist actions are pointer-events:none until their row is hovered —
 * a deliberate desktop refinement, and the row content sits above them until
 * then. Playwright runs its hit-target check before it moves the mouse, so it
 * sees the pre-hover state and reports the price label as intercepting. A
 * mouse move first is what a person's hand does anyway.
 */
async function hoverThenClick(page: Page, locator: ReturnType<Page["getByRole"]>) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("control has no box to click");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await locator.click();
}

test.describe("the order journey, end to end", () => {
  test("sign up, place an order, and see it in the list", async ({ page }, testInfo) => {
    await signUp(page);

    // Landed on the dashboard as a real session, not bounced back to login.
    await expect(page).toHaveURL(new RegExp(`^${URLS.dashboard}`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Prices arrive from the API, which proves the cross-origin GET works.
    await expect(page.getByRole("button", { name: /^Buy BTC$/ })).toBeVisible({
      timeout: 20_000,
    });

    await hoverThenClick(page, page.getByRole("button", { name: /^Buy BTC$/ }));

    const ticket = page.getByRole("dialog", { name: /buy btcusd/i });
    await expect(ticket).toBeVisible();

    // The stub's sandbox book, read through the real endpoint.
    await expect(ticket.getByText("$50,010.00")).toBeVisible();
    await expect(ticket.getByText("$49,990.00")).toBeVisible();
    await expect(ticket.getByRole("status")).toBeEmpty();

    await ticket.locator("#qty").fill("0.25");
    await ticket.getByRole("button", { name: /^buy$/i }).click();

    // The ticket closes on a fill.
    await expect(ticket).toBeHidden({ timeout: 20_000 });

    // And the order is in the list without waiting for the 10s poll —
    // placement triggers an immediate refetch.
    await page.getByRole("link", { name: /orders/i }).click();
    const orders = page.getByRole("table", { name: /your orders/i });
    await expect(orders).toBeVisible();

    // Assert against ONE row rather than "0.25 appears somewhere in the
    // table" — a loose match would pass on a price that happens to contain
    // the digits, and would not notice a BUY placed as a SELL.
    const row = orders.getByRole("row").filter({ hasText: "BTCUSD" }).first();
    await expect(row).toBeVisible({ timeout: 8_000 });
    await expect(row).toContainText(/buy/i);
    await expect(row).toContainText("0.25");
    await expect(row).toContainText(/filled/i);
    await row.getByRole("link", { name: /View BTCUSD order/ }).click();
    await expect(page.getByRole("heading", { name: "Order details" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Recent activity" })).toBeVisible();
    await expect(page.getByText(/intent recorded/)).toBeVisible();
    await expect(page.getByText(/exchange observed/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Schedule status lookup" })).toHaveCount(0);
    const denied = await page.request.get(`${URLS.api}/api/operations/orders`);
    expect(denied.status()).toBe(403);
    const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"]).analyze();
    expect(accessibility.violations).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("order-details-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("heading", { name: "Order details" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("order-details-mobile.png"), fullPage: true });
  });

  test("the session survives a reload, and logout actually ends it", async ({ page }) => {
    const { username } = await signUp(page);

    // A reload re-reads the cookie from a different origin than set it. If
    // sameSite were wrong this is where it would 401 and bounce to login.
    await page.reload();
    await expect(page).toHaveURL(new RegExp(`^${URLS.dashboard}`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // The profile button is named after the signed-in user, which also proves
    // the dashboard loaded this account rather than a cached one.
    await page.getByRole("button", { name: new RegExp(username, "i") }).click();
    await page.getByRole("button", { name: /log ?out/i }).click();

    await page.waitForURL(/\/login/, { timeout: 20_000 });

    // The token is revoked server-side, not just cleared locally: going back
    // to the dashboard must not restore the session.
    await page.goto(URLS.dashboard);
    await page.waitForURL(/\/login/, { timeout: 20_000 });
  });
});

test.describe("the account menu", () => {
  test("opens below the trigger without moving the page, and dismisses", async ({ page }) => {
    // The dropdown was an in-flow flex child of the top bar, so opening it
    // rendered the menu BESIDE the avatar and changed the bar's layout. It
    // also had no way to close other than clicking the trigger again — no
    // Escape, no outside click — which is a trap for a keyboard user.
    const { username } = await signUp(page);

    const bar = page.locator(".topbar-container");
    const heightClosed = (await bar.boundingBox())!.height;

    const trigger = page.getByRole("button", { name: new RegExp(username, "i") });
    await trigger.click();
    const menu = page.locator(".profile-dropdown");
    await expect(menu).toBeVisible();

    const heightOpen = (await bar.boundingBox())!.height;
    expect(Math.round(heightOpen)).toBe(Math.round(heightClosed));

    const tb = (await trigger.boundingBox())!;
    const mb = (await menu.boundingBox())!;
    expect(mb.y).toBeGreaterThan(tb.y + tb.height - 1);

    // Escape closes it and hands focus back, rather than dropping the user at
    // the top of the page.
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();

    await trigger.click();
    await expect(menu).toBeVisible();
    await page.locator("main").click({ position: { x: 5, y: 5 } });
    await expect(menu).toBeHidden();
  });
});

test("the paper-trading notice can't be scrolled out of view on a desktop", async ({ page }) => {
  await signUp(page);
  await expect(page.getByText(/not real money/)).toBeInViewport();
  const excess = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  expect(excess).toBe(0);
});

test("an error message never covers the navigation", async ({ page }) => {
  await signUp(page);
  await page.route("**/api/account", (route) =>
    route.fulfill({ status: 500, json: { message: "Test failure" }, headers: {
      "access-control-allow-origin": URLS.dashboard, "access-control-allow-credentials": "true" } }));
  await page.reload();
  const toast = page.locator(".Toastify__toast").first();
  await expect(toast).toBeVisible();
  // Rest the pointer on it, which holds it open.
  await toast.hover();
  await page.getByRole("link", { name: "Funds", exact: true }).click({ timeout: 2_000 });
  await expect(page).toHaveURL(/\/funds$/);
});

test.describe("guards hold in a real browser", () => {
  test("the dashboard is not reachable without a session", async ({ page }) => {
    await page.goto(URLS.dashboard);
    await page.waitForURL(/\/login/, { timeout: 20_000 });
  });
});
