import { test, expect } from "@playwright/test";
import { LAN_ADDRESS } from "../playwright.config";
import { bubble, createUser, signIn } from "./support";

// Opening the app by the machine's LAN address, as a phone on the same Wi-Fi does
test("the app works when opened by LAN address: sign-in posts, and live messages arrive", async ({
  browser,
  request,
  baseURL,
}) => {
  test.skip(!LAN_ADDRESS || !!process.env.E2E_BASE_URL, "needs a LAN address and the local E2E stack");
  const port = new URL(test.info().project.use.baseURL!).port;
  const lanURL = `http://${LAN_ADDRESS}:${port}`;

  const [phoneUser, friend] = await Promise.all([
    createUser(request, "Phone User"),
    createUser(request, "Desk Friend"),
  ]);
  const friendIn = await signIn(browser, friend);
  const chat = await friendIn.api.directChat(phoneUser, baseURL!);

  const phone = await browser.newContext({ baseURL: lanURL });
  const page = await phone.newPage();
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));

  await page.goto("/login");
  await page.getByLabel("Email").fill(phoneUser.email);
  await page.getByLabel("Password", { exact: true }).fill(phoneUser.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(`${lanURL}/chats`);

  // Credentials never travel in a URL. Look for the values themselves: page URLs such as
  // the prefetched /forgot-password contain the word "password" and are fine.
  const secrets = [phoneUser.password, phoneUser.email, encodeURIComponent(phoneUser.email)];
  expect(urls.filter((u) => secrets.some((s) => u.includes(s)) || /[?&]password=/i.test(u))).toEqual([]);

  // The socket reaches the API by the LAN address too: a new message shows up live
  await page.getByRole("link", { name: /Desk Friend/ }).click();
  await friendIn.api.send(chat._id, "Can you see this on your phone?");
  await expect(bubble(page, "Can you see this on your phone?")).toBeVisible();

  await Promise.all([phone.close(), friendIn.context.close()]);
});
