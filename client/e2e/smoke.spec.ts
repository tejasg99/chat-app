import { test, expect } from "@playwright/test";

test("login page renders the sign-in form", { tag: "@smoke" }, async ({ page }) => {
  await page.goto("/login");
  await expect(page.locator('input[type="email"]')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toBeVisible();
  await expect(page.locator('button[type="submit"]')).toBeVisible();
});

test("signed-out visitors are sent to /login", { tag: "@smoke" }, async ({ page }) => {
  await page.goto("/chats");
  await expect(page).toHaveURL(/\/login/);
});
