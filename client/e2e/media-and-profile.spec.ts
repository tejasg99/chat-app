import { test, expect } from "@playwright/test";
import { bubble, createUser, newSignedInUser, openChat, sendMessage, signIn } from "./support";

/** A real 2×2 PNG, so the server's magic-byte check and the browser both accept it. */
const PHOTO = {
  name: "pears.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg==",
    "base64",
  ),
};

// Journey 4: send a photo; the other person sees it render
test("a photo sent in a DM renders for both people", async ({ browser, request, baseURL }) => {
  const ned = await createUser(request, "Ned Photo");
  const mia = await newSignedInUser(browser, request, "Mia Photo");
  await mia.api.directChat(ned, baseURL!);
  const nedIn = await signIn(browser, ned);
  await openChat(mia.page, "Ned Photo");
  await openChat(nedIn.page, "Mia Photo");

  await mia.page.locator('input[type="file"][accept*="image"]').first().setInputFiles(PHOTO);
  // Pasted or picked photos wait in the composer until sent
  const send = mia.page.getByRole("button", { name: /^Send/ });
  if (await send.isVisible().catch(() => false)) await send.click();

  const image = nedIn.page.getByRole("button", { name: "Open image from Mia Photo" }).locator("img");
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);

  await Promise.all([mia.context.close(), nedIn.context.close()]);
});

// Journey 7: offline sends wait, then go out exactly once; missed messages arrive
test("messages sent offline go out once on reconnect, and missed messages arrive", async ({
  browser,
  request,
  baseURL,
}) => {
  const pia = await createUser(request, "Pia Offline");
  const ola = await newSignedInUser(browser, request, "Ola Offline");
  const chat = await ola.api.directChat(pia, baseURL!);
  const piaIn = await signIn(browser, pia);
  await openChat(ola.page, "Pia Offline");
  await openChat(piaIn.page, "Ola Offline");

  await ola.context.setOffline(true);
  await sendMessage(ola.page, "Sent from the tunnel");
  // Waits in the outbox, marked as sending
  await expect(ola.page.getByText("Sent from the tunnel")).toBeVisible();
  await expect(ola.page.getByRole("img", { name: "Sending" })).toBeVisible();
  await piaIn.api.send(chat._id, "Missed while you were away");
  await expect(bubble(piaIn.page, "Sent from the tunnel")).toHaveCount(0);

  await ola.context.setOffline(false);
  await expect(bubble(piaIn.page, "Sent from the tunnel")).toBeVisible({ timeout: 20_000 });
  await expect(bubble(ola.page, "Missed while you were away")).toBeVisible({ timeout: 20_000 });
  await expect(ola.page.getByRole("img", { name: "Sending" })).toBeHidden();

  // Exactly once on both sides, also after a reload from the server
  await piaIn.page.reload();
  await expect(bubble(piaIn.page, "Sent from the tunnel")).toBeVisible();
  await expect(
    piaIn.page.locator('[aria-label^="Message from "]', { hasText: "Sent from the tunnel" }),
  ).toHaveCount(1);
  await expect(
    ola.page.locator('[aria-label^="Message from "]', { hasText: "Sent from the tunnel" }),
  ).toHaveCount(1);

  await Promise.all([ola.context.close(), piaIn.context.close()]);
});

// Journey 8: edit profile name and photo; the other person sees the change
test("a changed name and photo show up for the other person", async ({ browser, request, baseURL }) => {
  const ria = await createUser(request, "Ria Profile");
  const quin = await newSignedInUser(browser, request, "Quin Profile");
  const chat = await quin.api.directChat(ria, baseURL!);
  await quin.api.send(chat._id, "Hello from Quin");
  const riaIn = await signIn(browser, ria);
  await expect(riaIn.page.getByRole("link", { name: /Quin Profile/ })).toBeVisible();

  await quin.page.goto("/settings");
  await quin.page.getByLabel("Display name").fill("Quinn Renamed");
  await quin.page.getByRole("button", { name: "Save", exact: true }).click();
  await quin.page.locator('input[type="file"]').first().setInputFiles(PHOTO);
  await expect(quin.page.locator('img[src*="/api/uploads/memory/"]').first()).toBeVisible();

  await riaIn.page.reload();
  const row = riaIn.page.getByRole("link", { name: /Quinn Renamed/ });
  await expect(row).toBeVisible();
  await expect(row.locator('img[src*="/api/uploads/memory/"]')).toBeVisible();

  await Promise.all([quin.context.close(), riaIn.context.close()]);
});
