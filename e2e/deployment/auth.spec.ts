import { test, expect } from "@playwright/test";

test("production cookie auth works across landing, dashboard subpaths, and proxied API over local HTTPS", async ({ page, context }, testInfo) => {
  const brokenAssets: string[] = [];
  page.on("response", response => {
    if (response.status() === 404 && ["script", "stylesheet", "image"].includes(response.request().resourceType())) brokenAssets.push(response.url());
  });
  await page.goto("/signup");
  const suffix = Date.now().toString(36);
  await page.locator('input[name="email"]').fill(`deployment-${suffix}@example.com`);
  await page.locator('input[name="username"]').fill(`deploy${suffix}`);
  await page.locator('input[name="password"]').fill("deployment-test-password");
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL("https://localhost:4343/app/");
  await expect(page.getByRole("link", { name: "Orders", exact: true })).toBeVisible();
  const cookie = (await context.cookies()).find(cookie => cookie.name === "token");
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  const session = await page.request.post("/backend/", { headers: { "X-Requested-With": "XMLHttpRequest" }, data: {} });
  expect((await session.json()).status).toBe(true);
  const missingApi = await page.request.get("/backend/not-a-route");
  expect(missingApi.status()).toBe(404);
  expect(await missingApi.json()).toEqual({ message: "API route not found" });
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  await expect(page).toHaveURL("https://localhost:4343/app/orders");
  await page.reload();
  await expect(page.getByRole("heading", { name: /Orders/ })).toBeVisible();
  const logo = page.getByRole("img", { name: "BlueChip", exact: true });
  await expect(logo).toHaveAttribute("src", "/app/logo.svg");
  await page.screenshot({ path: testInfo.outputPath("https-dashboard.png"), fullPage: true });
  const logout = await page.request.post("/backend/logout", { headers: { "X-Requested-With": "XMLHttpRequest" }, data: {} });
  expect(logout.ok()).toBe(true);
  expect((await page.request.get("/backend/api/orders")).status()).toBe(401);
  await page.reload();
  await expect(page).toHaveURL("https://localhost:4343/login");
  expect(brokenAssets).toEqual([]);
});

test("a tab left open during a deploy recovers, and the page policy blocks nothing the app uses", async ({ page }, testInfo) => {
  const blocked: string[] = [];
  page.on("console", message => { if (/Content.Security.Policy/i.test(message.text())) blocked.push(message.text()); });
  for (const path of ["/", "/about", "/product", "/pricing", "/support", "/login", "/reset-password", "/signup"]) {
    await page.goto(path);
    await page.waitForLoadState("load");
  }
  const suffix = Date.now().toString(36);
  await page.locator('input[name="email"]').fill(`stale-${suffix}@example.com`);
  await page.locator('input[name="username"]').fill(`stale${suffix}`);
  await page.locator('input[name="password"]').fill("deployment-test-password");
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL("https://localhost:4343/app/");
  await expect(page.getByRole("button", { name: "BTC chart" })).toBeAttached();
  for (const name of ["Orders", "Holdings", "Funds", "Dashboard"]) {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }

  await page.locator("button.profile").click();
  await page.getByRole("link", { name: "Account", exact: true }).click();
  await page.getByLabel("Password", { exact: true }).fill("deployment-test-password");
  await page.getByRole("button", { name: "Create recovery code" }).click();
  await expect(page.locator(".recovery-code")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("account.png"), fullPage: true });

  // No exchange here, so pretend there is an order. The file itself is real.
  await page.route(/\/backend\/api\/orders\?/, route =>
    route.fulfill({ headers: { "x-total-count": "1" }, json: [] }));
  await page.getByRole("link", { name: "Orders", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  expect((await download).suggestedFilename()).toBe("bluechip-orders.csv");
  await page.screenshot({ path: testInfo.outputPath("orders.png"), fullPage: true });
  await page.unrouteAll();

  // The new build no longer has this tab's code for the market page. Send its
  // request to a file that isn't there, so the server gives its real answer.
  let served = 0;
  await page.route(/\/app\/assets\/MarketDetail-.*\.js$/, async route => {
    const response = await route.fetch({ url: "https://localhost:4343/app/assets/MarketDetail-previous.js" });
    served = response.status();
    await route.fulfill({ response });
  });
  await page.getByRole("button", { name: "BTC chart" }).click({ force: true });
  await expect(page.getByRole("heading", { name: "This page couldn't load" })).toBeVisible();
  expect(served).toBe(404);
  await expect(page.getByRole("button", { name: "BTC chart" })).toBeAttached();

  await page.unrouteAll();
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(page.getByRole("heading", { name: "Bitcoin (BTC/USD)" })).toBeVisible();
  await expect(page.getByRole("img", { name: /BTC price chart/ })).toBeVisible();
  expect(blocked).toEqual([]);
});
