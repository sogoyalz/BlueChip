import { test, expect, Page } from "@playwright/test";

import { URLS } from "../support/stack";

const unique = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const star = (page: Page, base: string) => page.getByRole("button", { name: `Save ${base} to my watchlist` });
const rows = (page: Page) => page.locator(".list .symbol-name");
const PASSWORD = "first-password-1";

async function signUp(page: Page) {
  const email = `watch-${unique()}@example.com`;
  await page.goto(`${URLS.landing}/signup`);
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="username"]', "watch");
  await page.fill('input[name="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForURL(`${URLS.dashboard}/**`, { timeout: 30_000 });
  await expect(star(page, "BTC")).toBeEnabled({ timeout: 20_000 });
  return email;
}

/** Presses a star and waits until the server has stored the change. */
async function press(page: Page, base: string) {
  const stored = page.waitForResponse((r) => r.url().includes("/api/watchlist/") && r.request().method() !== "OPTIONS");
  await star(page, base).click();
  expect((await stored).ok()).toBe(true);
}

test("a watchlist survives a reload and a new login, and belongs to one user", async ({ page, browser }) => {
  const email = await signUp(page);
  await press(page, "ETH");
  await page.getByRole("radio", { name: "My watchlist" }).check();
  await expect(rows(page)).toHaveText(["ETH"]);
  await page.reload();
  await expect(rows(page)).toHaveText(["ETH"]);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/saved.png` });

  // Another browser: nothing carried over but the account.
  const other = await (await browser.newContext()).newPage();
  await other.goto(`${URLS.landing}/login`);
  await other.fill('input[name="email"]', email);
  await other.fill('input[name="password"]', PASSWORD);
  await other.click('button[type="submit"]');
  await other.waitForURL(`${URLS.dashboard}/**`, { timeout: 30_000 });
  await expect(star(other, "ETH")).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  await other.context().close();

  const stranger = await (await browser.newContext()).newPage();
  await signUp(stranger);
  await expect(star(stranger, "ETH")).toHaveAttribute("aria-pressed", "false");
  await stranger.context().close();

  await press(page, "ETH");
  await expect(page.getByText(/no coins saved yet/i)).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true });

  test("stars can be pressed and rows still fit", async ({ page }) => {
    await signUp(page);
    await press(page, "BTC");
    await expect(star(page, "BTC")).toHaveAttribute("aria-pressed", "true");
    if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) {
      const box = (await star(page, "BTC").boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      const tab = (await page.getByRole("radio", { name: "My watchlist" }).boundingBox())!;
      expect(tab.height).toBeGreaterThanOrEqual(44);
    }
    const list = page.locator(".watchlist-container");
    expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/phone.png` });
  });
});
