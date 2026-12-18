import { test, expect } from "@playwright/test";
import { E2E_ACCESS_TOKEN_TTL_SECONDS } from "../playwright.config";
import { PASSWORD, freshEmail, verifyEmail } from "./support";

// Journey 1: sign up → session survives reload and token expiry → sign out → sign in
test("sign up, stay signed in across reload and token expiry, sign out and back in", async ({ page }) => {
  test.slow(); // waits out one access-token lifetime
  const email = freshEmail("Journey One");

  await page.goto("/signup");
  await page.getByLabel("Name").fill("Journey One");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/chats$/);
  // Verified, so the "verify your email" note (which shows the address too) goes away
  await verifyEmail(page.request, email);
  await page.reload();
  await expect(page.getByText("Verify your email to start chats")).toHaveCount(0);
  await expect(page.getByText(email)).toBeVisible();

  // The access token lives in memory only: a reload signs in again from the refresh cookie
  await page.reload();
  await expect(page).toHaveURL(/\/chats$/);
  await expect(page.getByText(email)).toBeVisible();

  // Outlive the access token, then do something that needs the API
  await page.waitForTimeout((E2E_ACCESS_TOKEN_TTL_SECONDS + 3) * 1000);
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByLabel("Display name")).toHaveValue("Journey One");

  // Sign out from the account menu
  await page.goto("/chats");
  await page.getByText(email).click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/login/);

  // Signed out means signed out: protected pages bounce back to /login
  await page.goto("/chats");
  await expect(page).toHaveURL(/\/login/);

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/chats$/);
});

test("a wrong password is refused with a message", { tag: "@smoke" }, async ({ page, request }) => {
  const email = freshEmail("Wrong Password");
  await request.post("/api/auth/signup", { data: { name: "Wrong Password", email, password: PASSWORD } });

  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
});
