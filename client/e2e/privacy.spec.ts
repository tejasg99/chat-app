import { test, expect } from "@playwright/test";
import { bubble, createUser, newSignedInUser, openChat, sendMessage, signIn } from "./support";

/** A real 2×2 PNG */
const PHOTO = {
  name: "pears.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg==",
    "base64",
  ),
};

// Milestone 13: a stranger's first message waits in Requests until it's accepted (S27)
test("a message request shows no photo or receipt until it's accepted", async ({
  browser,
  request,
}) => {
  const vera = await createUser(request, "Vera Request");
  const finn = await newSignedInUser(browser, request, "Finn Request");
  const veraIn = await signIn(browser, vera);

  // Finn finds Vera by her full address and writes
  await finn.page.getByRole("button", { name: "New chat" }).click();
  await finn.page.getByRole("menuitem", { name: "New message" }).click();
  await finn.page.getByRole("searchbox", { name: "Search by name or email" }).fill(vera.email);
  await finn.page.getByRole("dialog").getByRole("button", { name: /Vera Request/ }).click();
  await expect(finn.page.getByText(/You can send 3 messages until they accept/)).toBeVisible();
  await sendMessage(finn.page, "Is the bike still for sale?");
  await finn.page.locator('input[type="file"][accept*="image"]').first().setInputFiles(PHOTO);
  await expect(finn.page.getByText(/You can send 1 message until they accept/)).toBeVisible();

  // Vera: not among her chats, and not counted in the title
  await expect(veraIn.page.getByRole("button", { name: /^Requests/ })).toBeVisible();
  await expect(veraIn.page.getByRole("link", { name: /Finn Request/ })).toHaveCount(0);
  await expect(veraIn.page).toHaveTitle(/^Chat2vent/);
  await veraIn.page.getByRole("button", { name: /^Requests/ }).click();
  await openChat(veraIn.page, "Finn Request");
  await expect(bubble(veraIn.page, "Is the bike still for sale?")).toBeVisible();
  await expect(veraIn.page.getByText("Photo. Accept the request to see it")).toBeVisible();
  await expect(veraIn.page.getByPlaceholder("Message")).toHaveCount(0);

  // She has read it. Finn's last message uses up the request, and he can't tell
  await sendMessage(finn.page, "I can pick it up today");
  await expect(finn.page.getByText("You can send more once Vera Request accepts your request")).toBeVisible();
  await expect(finn.page.getByRole("img", { name: /^(Seen|Delivered)/ })).toHaveCount(0);
  await expect(finn.page.getByText(/Last seen|^Online$/)).toHaveCount(0);

  await veraIn.page.getByRole("button", { name: "Accept" }).click();
  const image = veraIn.page.getByRole("button", { name: "Open image from Finn Request" }).locator("img");
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);
  await sendMessage(veraIn.page, "Yes, come by at six");
  await expect(bubble(finn.page, "Yes, come by at six")).toBeVisible();
  await expect(finn.page.getByRole("region", { name: "Vera Request" }).getByText("Online", { exact: true })).toBeVisible();

  // The photo's address is Vera's alone and dies with the message
  const src = (await image.getAttribute("src"))!;
  expect(src).toContain("/api/photos/");
  expect((await request.get(src)).status()).toBe(200);
  expect((await request.get(src.replace(/s=[^&]{4}/, "s=AAAA"))).status()).toBe(404);

  await Promise.all([finn.context.close(), veraIn.context.close()]);
});

test("a group invite is joined from Requests, without the earlier messages", async ({
  browser,
  request,
  baseURL,
}) => {
  const [kit, lea] = [await createUser(request, "Kit Invite"), await createUser(request, "Lea Invite")];
  const host = await newSignedInUser(browser, request, "Mo Invite");
  await host.api.directChat(kit, baseURL!);
  const group = await host.api.groupChat("Sunday walk", [kit, lea]);
  await host.api.send(group._id, "Before Lea joined");

  const leaIn = await signIn(browser, lea);
  await leaIn.page.getByRole("button", { name: /^Requests/ }).click();
  await expect(leaIn.page.getByText("Mo Invite invited you")).toBeVisible();
  await leaIn.page.getByRole("button", { name: "Join Sunday walk" }).click();
  await expect(leaIn.page.getByText("You joined")).toBeVisible();
  await expect(leaIn.page.getByText("Before Lea joined")).toHaveCount(0);
  await expect(leaIn.page.getByText("You were added to Sunday walk")).toHaveCount(0);

  await host.api.send(group._id, "Welcome, Lea");
  await expect(bubble(leaIn.page, "Welcome, Lea")).toBeVisible();
  await Promise.all([host.context.close(), leaIn.context.close()]);
});

test("privacy settings are saved and hide you from others", async ({ browser, request, baseURL }) => {
  const oda = await createUser(request, "Oda Private");
  const per = await newSignedInUser(browser, request, "Per Private");
  await per.api.directChat(oda, baseURL!);
  const odaIn = await signIn(browser, oda);
  await openChat(per.page, "Oda Private");
  await expect(per.page.getByRole("region", { name: "Oda Private" }).getByText("Online", { exact: true })).toBeVisible();

  await odaIn.page.goto("/settings");
  const lastSeen = odaIn.page.getByRole("radiogroup", { name: "Last seen and online" });
  await lastSeen.getByRole("radio", { name: "Nobody" }).click();
  await expect(per.page.getByRole("region", { name: "Oda Private" }).getByText(/^(Online|Offline|Last seen.*)$/)).toHaveCount(0);

  await odaIn.page.reload();
  await expect(lastSeen.getByRole("radio", { name: "Nobody" })).toBeChecked();
  await Promise.all([per.context.close(), odaIn.context.close()]);
});
