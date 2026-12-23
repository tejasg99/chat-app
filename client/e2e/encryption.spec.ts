import { test, expect, type Page } from "@playwright/test";
import {
  bubble,
  newSignedInUser,
  openChat,
  PASSWORD,
  sendMessage,
  signIn,
  type SignedIn,
} from "./support";

/*
 * Milestones 15 and 16: encrypted chats in real browsers, with the real library, its IndexedDB
 * store and the enforced Content Security Policy.
 */

/** A PNG the browser itself can read: it resizes and encrypts the photo */
const PHOTO = {
  name: "dot.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
};

const section = (page: Page) => page.getByRole("region", { name: "Encrypted chats" });

/** Reads the new phrase off the screen, answers the check, and returns it. */
async function savePhrase(page: Page): Promise<string> {
  const box = section(page);
  const items = box.getByRole("list", { name: "Recovery phrase" }).getByRole("listitem");
  await expect(items).toHaveCount(12);
  const words = await items.allInnerTexts();
  await box.getByRole("button", { name: "I've saved them" }).click();
  for (const field of await box.getByLabel(/^Word \d+$/).all()) {
    const id = await field.getAttribute("id");
    const label = await box.locator(`label[for="${id}"]`).innerText();
    await field.fill(words[Number(label.replace("Word ", "")) - 1]);
  }
  await box.getByRole("button", { name: /^(Turn on|Use this phrase)$/ }).click();
  return words.join(" ");
}

async function setUp({ page }: SignedIn): Promise<string> {
  await page.goto("/settings");
  const box = section(page);
  await box.getByRole("button", { name: "Set up encrypted chats" }).click();
  // What losing the phrase means comes before anything is turned on
  await expect(box.getByText(/your encrypted messages are gone/)).toBeVisible();
  await box.getByRole("button", { name: "Show my recovery phrase" }).click();
  const phrase = await savePhrase(page);
  await expect(box.getByText("This device can read your encrypted chats.")).toBeVisible({ timeout: 30_000 });
  return phrase;
}

async function securityNumber(page: Page): Promise<string> {
  const number = page.getByLabel("Security number");
  if (!(await number.isVisible())) await page.getByRole("button", { name: "Details" }).click();
  await expect(number).toBeVisible();
  return (await number.innerText()).replace(/\s+/g, "");
}

const photoLoaded = (page: Page, from: string) =>
  expect
    .poll(() =>
      page
        .getByRole("button", { name: `Open image from ${from}` })
        .locator("img")
        .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth),
    )
    .toBeGreaterThan(0);

test("two people turn on encryption, talk, and move to another browser", async ({ browser, request, baseURL }) => {
  test.setTimeout(150_000);
  const ana = await newSignedInUser(browser, request, "Ana Sealed");
  const ben = await newSignedInUser(browser, request, "Ben Sealed");
  const chat = await ana.api.directChat(ben.user, baseURL!);
  await ana.api.send(chat._id, "Before encryption");

  const violations: string[] = [];
  ana.page.on("console", (m) => /Content Security Policy/.test(m.text()) && violations.push(m.text()));
  const [, phrase] = [await setUp(ana), await setUp(ben)];

  // ── Turning it on in an older chat ──
  for (const { page } of [ana, ben]) await page.goto(`/chats/${chat._id}`);
  ana.page.on("dialog", (d) => void d.accept());
  await ana.page.getByRole("button", { name: "More options" }).click();
  await ana.page.getByRole("menuitem", { name: "Turn on encryption" }).click();
  for (const { page } of [ana, ben]) {
    await expect(page.getByRole("img", { name: "Encrypted chat" })).toBeVisible();
    await expect(bubble(page, "Before encryption").getByText("Not encrypted")).toBeVisible();
  }

  // ── Everything a chat does, on ciphertext ──
  const bodies: string[] = [];
  ana.page.on("request", (r) => bodies.push(r.postData() ?? ""));
  ana.page.on("websocket", (ws) => ws.on("framesent", (f) => bodies.push(String(f.payload))));
  await sendMessage(ana.page, "Lunch at one?");
  await expect(bubble(ben.page, "Lunch at one?")).toBeVisible();
  await expect(bubble(ben.page, "Lunch at one?").getByText("Not encrypted")).toHaveCount(0);

  await bubble(ben.page, "Lunch at one?").hover();
  await bubble(ben.page, "Lunch at one?").getByRole("button", { name: "Reply" }).click();
  await sendMessage(ben.page, "Yes, gladly");
  await expect(bubble(ana.page, "Yes, gladly").getByText("Lunch at one?")).toBeVisible();
  // The preview in the list is opened here too
  await expect(ana.page.getByRole("link", { name: /Ben Sealed/ }).getByText("Yes, gladly")).toBeVisible();

  await bubble(ana.page, "Lunch at one?").hover();
  await bubble(ana.page, "Lunch at one?").getByRole("button", { name: "More actions" }).click();
  await ana.page.getByRole("menuitem", { name: "Edit" }).click();
  await ana.page.getByRole("textbox", { name: "Edit message" }).fill("Lunch at two?");
  await ana.page.getByRole("button", { name: "Save edit" }).click();
  await expect(bubble(ben.page, "Lunch at two?").getByText("edited")).toBeVisible();

  await ana.page.locator('input[type="file"]').first().setInputFiles(PHOTO);
  await photoLoaded(ben.page, "Ana Sealed");
  expect(bodies.join("\n")).not.toMatch(/Lunch at/);

  // ── The number both compare ──
  const number = await securityNumber(ana.page);
  expect(number).toMatch(/^\d{60}$/);
  expect(await securityNumber(ben.page)).toBe(number);
  await ana.page.getByRole("button", { name: "They match" }).click();
  await expect(ana.page.getByText("You verified Ben Sealed")).toBeVisible();

  // ── A second tab, and a reload ──
  const tab = await ben.context.newPage();
  await tab.goto(`/chats/${chat._id}`);
  await expect(bubble(tab, "Lunch at two?")).toBeVisible();
  await sendMessage(tab, "From my other tab");
  await expect(bubble(ana.page, "From my other tab")).toBeVisible();
  await ben.page.close(); // The one that ran the engine
  await tab.reload();
  await expect(bubble(tab, "From my other tab")).toBeVisible();

  // ── Another browser: locked until the phrase is entered ──
  const laptop = await signIn(browser, ben.user);
  await openChat(laptop.page, "Ana Sealed");
  await expect(laptop.page.getByText(/Unlock encrypted chats on this device/)).toBeVisible();
  await expect(laptop.page.getByText("Lunch at two?")).toHaveCount(0);
  await expect(laptop.page.getByPlaceholder("Message")).toHaveCount(0);
  await laptop.page.getByRole("link", { name: "Unlock" }).click();
  await laptop.page.getByLabel("Recovery phrase").fill(phrase);
  await laptop.page.getByRole("button", { name: "Unlock" }).click();
  await expect(section(laptop.page).getByText("This device can read your encrypted chats.")).toBeVisible({
    timeout: 30_000,
  });
  await laptop.page.goto(`/chats/${chat._id}`);
  await expect(bubble(laptop.page, "Lunch at two?")).toBeVisible();
  await photoLoaded(laptop.page, "Ana Sealed");
  await sendMessage(laptop.page, "On my laptop now");
  for (const page of [ana.page, tab]) await expect(bubble(page, "On my laptop now")).toBeVisible();

  expect(violations).toEqual([]);
  await Promise.all([ana, ben, laptop].map((p) => p.context.close()));
});

test("starting over warns the other person, and signing out takes the keys away", async ({
  browser,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const cara = await newSignedInUser(browser, request, "Cara Sealed");
  const dan = await newSignedInUser(browser, request, "Dan Sealed");
  await setUp(cara);
  await setUp(dan);
  // Both have it set up, so a new chat starts encrypted
  const chat = await cara.api.directChat(dan.user, baseURL!);
  for (const { page } of [cara, dan]) await page.goto(`/chats/${chat._id}`);
  await expect(cara.page.getByRole("img", { name: "Encrypted chat" })).toBeVisible();
  await sendMessage(cara.page, "First number");
  await expect(bubble(dan.page, "First number")).toBeVisible();
  const before = await securityNumber(cara.page);
  await cara.page.getByRole("button", { name: "They match" }).click();
  await expect(cara.page.getByText("You verified Dan Sealed")).toBeVisible();

  await dan.page.goto("/settings");
  dan.page.on("dialog", (d) => void d.accept());
  await section(dan.page).getByRole("button", { name: "Start over" }).click();
  await savePhrase(dan.page);
  await expect(dan.page.getByText("Encrypted chats are on")).toBeVisible({ timeout: 30_000 });

  // Cara had verified Dan, so nothing goes out until she says so
  await expect(cara.page.getByText(/Dan Sealed's security number changed since you verified it/)).toBeVisible();
  await expect.poll(() => securityNumber(cara.page)).not.toBe(before);
  await sendMessage(cara.page, "Is it still you?");
  await expect(cara.page.getByText("Not sent")).toBeVisible();
  await cara.page.getByRole("button", { name: "Send anyway" }).click();
  await expect(cara.page.getByRole("button", { name: "Send anyway" })).toHaveCount(0);
  await cara.page.getByRole("button", { name: "Retry" }).click();
  await dan.page.goto(`/chats/${chat._id}`);
  await expect(bubble(dan.page, "Is it still you?")).toBeVisible();

  // Signing out: this browser starts locked next time
  const databases = () =>
    dan.page.evaluate(async () => (await indexedDB.databases()).filter((d) => d.name?.includes("::")).length);
  expect(await databases()).toBeGreaterThan(0);
  await dan.page.goto("/chats");
  await dan.page.getByRole("button", { name: /menu|account|Dan Sealed/i }).first().click();
  await dan.page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await dan.page.waitForURL("**/login");
  await expect.poll(databases).toBe(0);
  await dan.page.getByLabel("Email").fill(dan.user.email);
  await dan.page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await dan.page.getByRole("button", { name: "Sign in", exact: true }).click();
  await dan.page.waitForURL("**/chats");
  await dan.page.goto(`/chats/${chat._id}`);
  await expect(dan.page.getByText(/Unlock encrypted chats on this device/)).toBeVisible();

  await Promise.all([cara, dan].map((p) => p.context.close()));
});

test("an encrypted group: its name and photo too, and people come and go", async ({ browser, request }) => {
  test.setTimeout(180_000);
  const [eve, fay, gus, hana] = await Promise.all(
    ["Eve Sealed", "Fay Sealed", "Gus Sealed", "Hana Sealed"].map((n) =>
      newSignedInUser(browser, request, n),
    ),
  );
  const all = [eve, fay, gus, hana];
  await Promise.all(all.map((p) => p.api.setPrivacy({ groups: "everyone" })));
  await Promise.all(all.map(setUp));
  await Promise.all(all.map(({ page }) => page.goto("/chats")));

  const violations: string[] = [];
  const bodies: string[] = [];
  eve.page.on("console", (m) => /Content Security Policy/.test(m.text()) && violations.push(m.text()));
  eve.page.on("request", (r) => bodies.push(r.postData() ?? ""));
  eve.page.on("websocket", (ws) => ws.on("framesent", (f) => bodies.push(String(f.payload))));
  await eve.page.reload(); // So the socket is one we listen to
  for (const { page } of all) page.on("dialog", (d) => void d.accept());
  const pick = async (email: string) => {
    await eve.page.getByLabel("Search by name or email").fill(email);
    await eve.page.getByRole("button", { name: new RegExp(email) }).click();
  };

  // ── Starting one ──
  await eve.page.getByRole("button", { name: "New chat" }).click();
  await eve.page.getByRole("menuitem", { name: "New group" }).click();
  await eve.page.getByRole("textbox", { name: "Name" }).fill("Surprise party");
  await pick(fay.user.email);
  await pick(gus.user.email);
  await eve.page.getByRole("button", { name: "Create group" }).click();
  await expect(eve.page.getByRole("region", { name: "Surprise party" })).toBeVisible();
  await expect(eve.page.getByRole("img", { name: "Encrypted chat" })).toBeVisible();
  for (const { page } of [fay, gus]) await openChat(page, "Surprise party");
  await sendMessage(eve.page, "Cake is hidden");
  for (const { page } of [fay, gus]) await expect(bubble(page, "Cake is hidden")).toBeVisible();
  await sendMessage(gus.page, "Balloons too");
  for (const { page } of [eve, fay]) await expect(bubble(page, "Balloons too")).toBeVisible();

  // ── Name and photo ──
  await eve.page.getByRole("button", { name: "Details" }).click();
  await eve.page.getByRole("button", { name: "Rename group" }).click();
  await eve.page.getByRole("textbox", { name: "Group name" }).fill("Secret picnic");
  await eve.page.getByRole("button", { name: "Save name" }).click();
  await expect(fay.page.getByRole("region", { name: "Secret picnic" })).toBeVisible();
  await eve.page.locator('input[type="file"][accept="image/*"]').last().setInputFiles(PHOTO);
  await expect(fay.page.getByRole("img", { name: "Secret picnic" }).first()).toHaveAttribute("src", /^blob:/);

  // ── Someone joins, who shares no chat with Eve ──
  await eve.page.getByRole("button", { name: "Add members" }).click();
  await pick(hana.user.email);
  await eve.page.getByRole("dialog").getByRole("button", { name: /^Add/ }).click();
  await openChat(hana.page, "Secret picnic");
  await sendMessage(fay.page, "Welcome Hana");
  await expect(bubble(hana.page, "Welcome Hana")).toBeVisible();
  await expect(hana.page.getByText("Cake is hidden")).toHaveCount(0);

  // ── Someone is removed ──
  await eve.page.getByRole("button", { name: "Options for Gus Sealed" }).click();
  await eve.page.getByRole("menuitem", { name: "Remove from group" }).click();
  await gus.page.waitForURL("**/chats");
  await sendMessage(hana.page, "Gus was the surprise");
  for (const { page } of [eve, fay]) await expect(bubble(page, "Gus was the surprise")).toBeVisible();

  // ── The last admin leaves: the longest-standing member takes over, and can sign ──
  await eve.page.getByRole("button", { name: "Leave group" }).click();
  await eve.page.waitForURL("**/chats");
  await fay.page.getByRole("button", { name: "Details" }).click();
  await fay.page.getByRole("button", { name: "Rename group" }).click();
  await fay.page.getByRole("textbox", { name: "Group name" }).fill("Fay's picnic");
  await fay.page.getByRole("button", { name: "Save name" }).click();
  await expect(hana.page.getByRole("region", { name: "Fay's picnic" })).toBeVisible();
  await sendMessage(hana.page, "Still here");
  await expect(bubble(fay.page, "Still here")).toBeVisible();
  // A reload finds everything again
  await hana.page.reload();
  await expect(hana.page.getByRole("region", { name: "Fay's picnic" })).toBeVisible();
  await expect(bubble(hana.page, "Welcome Hana")).toBeVisible();

  expect(bodies.join("\n")).not.toMatch(/Surprise party|Secret picnic|Cake is/);
  expect(bodies.length).toBeGreaterThan(5);
  expect(violations).toEqual([]);
  await Promise.all(all.map((p) => p.context.close()));
});
