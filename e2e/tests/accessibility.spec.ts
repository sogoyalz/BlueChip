import { test, expect, Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { URLS } from "../support/stack";

/**
 * Automated WCAG scanning of every signed-in surface.
 *
 * This is not a substitute for driving the app with a real screen reader —
 * axe cannot tell you whether a description makes sense, only whether one
 * exists. It does catch the whole class of defect this project had before:
 * missing landmarks, unlabelled controls, contrast below AA, tables without
 * header association.
 */

const unique = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

async function signIn(page: Page) {
  await page.goto("/signup");
  await page.fill('input[name="email"]', `a11y-${unique()}@example.com`);
  await page.fill('input[name="username"]', `a11y${unique()}`);
  await page.fill('input[name="password"]', "e2e-password-123");
  await page.click('button[type="submit"]');
  await page.waitForURL(`${URLS.dashboard}/**`, { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

// best-practice is included deliberately alongside the WCAG tags. The rules
// that catch a page with no <h1>, or headings that skip a level, live only in
// that tag — filtering it out is how the market page kept an <h2> as its own
// heading while every other route used <h1>, with the scan reporting clean.
const scan = async (page: Page) => {
  // Measure the colours people read, not a blend caught halfway through a fade.
  // A fade can start a moment after the click that caused it, so wait for quiet.
  await page.evaluate(async () => {
    const fading = () =>
      document
        .getAnimations()
        .some((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity);
    // Give a slow machine time, but never scan mid-fade: that reports false contrast.
    const deadline = performance.now() + 20_000;
    for (let quiet = 0; quiet < 6; ) {
      if (performance.now() > deadline) throw new Error("The page was still fading after 20 seconds");
      quiet = fading() ? 0 : quiet + 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });
  return new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"])
    .analyze();
};

/**
 * Readable failure output — axe's raw JSON is unusable in a test report. For
 * contrast failures it also prints the measured ratio and the two colours,
 * which is what you need to pick the replacement.
 */
const describeViolations = (
  violations: Awaited<ReturnType<typeof scan>>["violations"],
) =>
  violations
    .map((v) => {
      const nodes = v.nodes.map((n) => {
        const data = n.any?.[0]?.data as
          | { contrastRatio?: number; fgColor?: string; bgColor?: string; expectedContrastRatio?: string }
          | undefined;
        const detail = data?.contrastRatio
          ? ` — ${data.contrastRatio}:1 (${data.fgColor} on ${data.bgColor}, needs ${data.expectedContrastRatio})`
          : "";
        return `      ${n.target.join(" ")}${detail}`;
      });
      return `${v.id} (${v.impact}): ${v.help}\n${nodes.join("\n")}`;
    })
    .join("\n");

test.describe("accessibility", () => {
  // Every public route, not one of them. This used to scan /login alone and
  // report "the landing page" clean — six of the other seven routes had no
  // <main> at all, and /pricing used brand red as text at 3.73:1.
  for (const route of ["/", "/about", "/product", "/pricing", "/support", "/login", "/signup", "/reset-password", "/nope"]) {
    test(`the landing route ${route} has no violations`, async ({ page }) => {
      await page.goto(route);
      const { violations } = await scan(page);
      expect(describeViolations(violations)).toBe("");
    });
  }

  test("the signed-in dashboard has no violations", async ({ page }) => {
    await signIn(page);
    const { violations } = await scan(page);
    expect(describeViolations(violations)).toBe("");
  });

  test("My watchlist has no violations, empty or with a coin", async ({ page }) => {
    await signIn(page);
    await page.getByRole("radio", { name: "My watchlist" }).check();
    await expect(page.getByText(/no coins saved yet/i)).toBeVisible();
    expect(describeViolations((await scan(page)).violations)).toBe("");
    await page.getByRole("radio", { name: "All coins" }).check();
    await page.getByRole("button", { name: "Save BTC to my watchlist" }).click();
    await page.getByRole("radio", { name: "My watchlist" }).check();
    await page.mouse.move(0, 0);
    expect(describeViolations((await scan(page)).violations)).toBe("");
  });

  for (const route of ["orders", "holdings", "funds"]) {
    test(`the ${route} page has no violations`, async ({ page }) => {
      await signIn(page);
      await page.getByRole("link", { name: new RegExp(route, "i") }).click();
      await expect(page).toHaveURL(new RegExp(route));
      const { violations } = await scan(page);
      expect(describeViolations(violations)).toBe("");
    });
  }

  test("the market page has no violations", async ({ page }) => {
    // The richest route in the app — candlestick chart, depth panel, timeframe
    // tabs — and the one the watchlist's Chart button lands on. It was not
    // covered until an h2-as-page-heading slipped through here.
    await signIn(page);

    const chart = page.getByRole("button", { name: /BTC chart/i });
    await expect(chart).toBeVisible({ timeout: 20_000 });
    const box = (await chart.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await chart.click();

    await expect(page).toHaveURL(/\/market\/BTCUSD/);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // Park the pointer somewhere neutral first. Navigating by clicking leaves
    // the mouse on the trigger, so MUI keeps its tooltip mounted in a
    // body-level portal — outside every landmark, which the region rule then
    // reports. That is a transient hover affordance, not page content, and
    // scanning around it measures the page a reader actually gets.
    await page.mouse.move(0, 0);
    await expect(page.locator('[role="tooltip"]')).toHaveCount(0);

    const { violations } = await scan(page);
    expect(describeViolations(violations)).toBe("");
  });

  test("the logo never covers the Live / Delayed indicator", async ({ page }) => {
    await signIn(page);
    for (const width of [1025, 1100, 1280, 1281, 1366, 1440, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      const pill = (await page.locator(".live-pill").boundingBox())!;
      const logo = (await page.getByRole("img", { name: "BlueChip" }).boundingBox())!;
      expect(logo.x, `at ${width}px`).toBeGreaterThanOrEqual(pill.x + pill.width);
      await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toBeInViewport();
    }
  });

  // Every scan above runs at the desktop viewport. The app's worst defect ever
  // found was mobile-only — the trade actions rendered on hover, which a tap
  // never fires — so the narrow viewport deserves its own pass rather than an
  // assumption that it behaves the same.
  test.describe("at a phone viewport", () => {
    test.use({ viewport: { width: 375, height: 812 } });

    test("the dashboard has no violations", async ({ page }) => {
      await signIn(page);
      const { violations } = await scan(page);
      expect(describeViolations(violations)).toBe("");
    });

    test("the landing page has no violations", async ({ page }) => {
      await page.goto("/");
      const { violations } = await scan(page);
      expect(describeViolations(violations)).toBe("");
    });

    test("nothing overflows the viewport horizontally", async ({ page }) => {
      // A page wider than the screen means side-scrolling to read it, which is
      // WCAG 1.4.10 reflow and is invisible at desktop width.
      await signIn(page);
      const overflow = await page.evaluate(() => ({
        docWidth: document.documentElement.scrollWidth,
        viewport: window.innerWidth,
      }));
      expect(overflow.docWidth).toBeLessThanOrEqual(overflow.viewport + 1);
      const header = await page.locator("header").boundingBox();
      const trade = await page.getByRole("link", { name: /trade: browse markets/i }).boundingBox();
      expect(trade!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
      for (const label of ["Dashboard", "Orders", "Holdings", "Funds"]) {
        await expect(page.getByRole("link", { name: label, exact: true })).toBeInViewport();
      }
    });

    test("no signed-in page scrolls sideways", async ({ page }) => {
      await signIn(page);
      for (const route of ["/", "/orders", "/holdings", "/funds", "/market/BTCUSD"]) {
        await page.goto(`${URLS.dashboard}${route}`);
        await expect(page.locator("h1").first()).toBeVisible();
        await page.waitForTimeout(500);
        const extra = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(extra, `${route} is wider than the screen`).toBeLessThanOrEqual(1);
      }
    });

    test("the trade actions are reachable without hovering", async ({ page }) => {
      // The original critical bug, pinned at the viewport it broke on.
      await signIn(page);
      await expect(page.getByRole("button", { name: /^Buy BTC$/ })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByRole("button", { name: /^Sell BTC$/ })).toBeVisible();
    });
  });

  test("the order ticket has no violations while open", async ({ page }) => {
    await signIn(page);

    const buy = page.getByRole("button", { name: /^Buy BTC$/ });
    await expect(buy).toBeVisible({ timeout: 20_000 });
    const box = (await buy.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await buy.click();

    await expect(page.getByRole("dialog", { name: /buy btcusd/i })).toBeVisible();
    const { violations } = await scan(page);
    expect(describeViolations(violations)).toBe("");
  });

  test("the ticket warns about unfillable orders and fits small screens", async ({ page }) => {
    await page.route("**/api/sandbox-quote/*", (route) => route.fulfill({
      status: 200,
      headers: { "access-control-allow-origin": URLS.dashboard, "access-control-allow-credentials": "true" },
      contentType: "application/json",
      body: JSON.stringify({ symbol: "BTCUSD", bid: null, ask: 64590.92 }),
    }));
    await signIn(page);
    await page.goto(`${URLS.dashboard}/market/BTCUSD`);
    for (const [width, height] of [[1280, 720], [375, 667], [320, 568], [667, 375]]) {
      await page.setViewportSize({ width, height });
      await page.getByRole("main").getByRole("button", { name: "Buy", exact: true }).click({ timeout: 10_000 });
      const ticket = page.getByRole("dialog");
      await expect(ticket.getByRole("status")).toContainText("more than 1% above");
      await expect(ticket.getByText("No buyers")).toBeVisible();
      const box = (await ticket.boundingBox())!;
      expect(box.y, `top at ${width}x${height}`).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, `bottom at ${width}x${height}`).toBeLessThanOrEqual(height);
      const { violations } = await scan(page);
      expect(describeViolations(violations)).toBe("");
      const cancel = ticket.getByRole("button", { name: "Cancel" });
      await cancel.scrollIntoViewIfNeeded();
      await expect(cancel).toBeInViewport();
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${width}x${height}.png` });
      await cancel.click();
      await expect(ticket).toBeHidden();
    }
  });

  test("delayed prices retain readable contrast", async ({ page }) => {
    const old = () => JSON.stringify({
      updatedAt: Date.now(),
      prices: { BTCUSD: { price: 50000, changePct24h: 0, updatedAt: Date.now() - 60_000, source: "rest" } },
    });
    await page.route("**/api/stream", route => route.fulfill({
      contentType: "text/event-stream",
      body: `event: prices\ndata: ${old()}\n\n`,
    }));
    // The faked stream ends at once, and the page then polls this instead.
    await page.route("**/api/prices", route => route.fulfill({
      contentType: "application/json",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: old(),
    }));
    await signIn(page);
    await expect(page.getByText("Delayed", { exact: true })).toBeVisible();
    const { violations } = await scan(page);
    expect(describeViolations(violations)).toBe("");
    // The pill is hidden on small screens, so the warning must show another way.
    for (const width of [375, 768, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.getByText(/prices are delayed/i)).toBeVisible();
    }
    const small = await scan(page);
    expect(describeViolations(small.violations)).toBe("");
  });
});
