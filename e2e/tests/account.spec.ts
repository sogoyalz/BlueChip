import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { URLS } from "../support/stack";

const unique = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

test("a forgotten password is reset with a recovery code", async ({ page }) => {
  const email = `recover-${unique()}@example.com`;
  await page.goto("/signup");
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="username"]', "recover");
  await page.fill('input[name="password"]', "first-password-1");
  await page.click('button[type="submit"]');
  await page.waitForURL(`${URLS.dashboard}/**`, { timeout: 30_000 });

  await page.locator("button.profile").click();
  await page.getByRole("link", { name: "Account" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Account" })).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill("first-password-1");
  await page.getByRole("button", { name: "Create recovery code" }).click();
  const code = (await page.locator(".recovery-code").textContent())!;
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(" ")}`)).toEqual([]);

  await page.goto(`${URLS.landing}/login`);
  await page.getByRole("link", { name: "Forgot password?" }).click();
  // The login page has an Email field too, so be sure it is gone.
  await expect(page.getByRole("heading", { name: "Reset password" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Recovery code").fill(code.toLowerCase());
  await page.getByLabel("New password").fill("second-password-2");
  await page.getByRole("button", { name: "Set new password" }).click();
  await page.getByRole("button", { name: "Go to login" }).click();

  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', "second-password-2");
  await page.click('button[type="submit"]');
  await page.waitForURL(`${URLS.dashboard}/**`, { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("order history downloads as a CSV file", async ({ page }) => {
  await page.goto("/signup");
  await page.fill('input[name="email"]', `export-${unique()}@example.com`);
  await page.fill('input[name="username"]', "export");
  await page.fill('input[name="password"]', "first-password-1");
  await page.click('button[type="submit"]');
  await page.waitForURL(`${URLS.dashboard}/**`, { timeout: 30_000 });
  await page.getByRole("link", { name: "Orders" }).click();
  await expect(page.getByRole("button", { name: "Export CSV" })).toBeDisabled(); // nothing to export yet

  const placed = await page.request.post(`${URLS.api}/api/orders`, {
    headers: { "X-Requested-With": "XMLHttpRequest" },
    data: { symbol: "BTCUSD", side: "BUY", type: "LIMIT", qty: "0.001", limitPrice: "1000" },
  });
  expect(placed.ok(), await placed.text()).toBe(true);
  await page.reload();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("bluechip-orders.csv");
  const lines = (await readFile(await file.path(), "utf8")).trimEnd().split("\r\n");
  expect(lines).toHaveLength(2);
  expect(lines[1]).toContain('"BTCUSD","BUY","LIMIT"');
});
