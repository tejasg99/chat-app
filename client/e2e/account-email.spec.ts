import { test, expect } from "@playwright/test";
import { PASSWORD, createUser, mailedLink, signIn } from "./support";

// Milestone 11: an account belongs to whoever controls its email. Links come from
// the API's console mail driver (see mailedLink in support.ts).

test("a new account verifies its email from the link, which lifts the limits", async ({ browser, request }) => {
  const user = await createUser(request, "Vera Unverified", { verified: false });
  const { page } = await signIn(browser, user);

  const note = page.getByRole("status").filter({ hasText: "Verify your email to start chats" });
  await expect(note).toBeVisible();
  await expect(note).toContainText(user.email);

  // Finding people waits until then
  await page.getByRole("button", { name: "New chat" }).click();
  await page.getByRole("menuitem", { name: "New message" }).click();
  await expect(page.getByRole("dialog").getByText("Verify your email address first")).toBeVisible();
  await page.keyboard.press("Escape");

  // Ask for a fresh link and follow it
  await note.getByRole("button", { name: "Resend link" }).click();
  await expect(page.getByText(`Sent. Check ${user.email}`)).toBeVisible();
  const link = await mailedLink(request, user.email, /verify/i);
  expect(new URL(link).pathname).toBe("/verify-email");

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Email verified" })).toBeVisible();
  // The token doesn't stay in the address bar
  expect(page.url()).not.toContain("token");

  await page.getByRole("link", { name: "Go to your chats" }).click();
  await expect(page).toHaveURL(/\/chats$/);
  await expect(note).toHaveCount(0);

  // A link works once
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "We couldn't verify your email" })).toBeVisible();
});

test("forgot password: reset from the emailed link signs out everywhere", async ({ browser, request }) => {
  const user = await createUser(request, "Rhea Reset");
  const other = await signIn(browser, user); // another device, signed in

  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/login");
  await expect(page.getByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/forgot-password");
  await page.goto("/forgot-password"); // a full load, so typing can't race the page's start-up
  await page.getByLabel("Email").fill(user.email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  await page.goto(await mailedLink(request, user.email, /reset/i));
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  const newPassword = `${PASSWORD}-new`;
  await page.getByLabel("New password", { exact: true }).fill(newPassword);
  await page.getByLabel("Confirm new password").fill(newPassword);
  await page.getByRole("button", { name: "Set new password" }).click();
  await expect(page).toHaveURL(/\/login/);

  // The other device's session is over
  const refreshed = await other.context.request.post("/api/auth/refresh-token");
  expect(refreshed.status()).toBe(401);

  // Old password refused, new one works
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(newPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/chats$/);
});
