import { test, expect } from "@playwright/test";
import { bubble, createUser, makeAdmin, newSignedInUser, openChat, sendMessage, signIn } from "./support";

// Journey 6: a blocked user can't message; unblocking restores it
test("blocking stops messages both ways and unblocking restores them", async ({
  browser,
  request,
  baseURL,
}) => {
  const lou = await createUser(request, "Lou Block");
  const kai = await newSignedInUser(browser, request, "Kai Block");
  const chat = await kai.api.directChat(lou, baseURL!);
  await kai.api.send(chat._id, "See you at the market");
  const louIn = await signIn(browser, lou);

  await openChat(kai.page, "Lou Block");
  await openChat(louIn.page, "Kai Block");

  kai.page.on("dialog", (d) => void d.accept());
  await kai.page.getByRole("button", { name: "More options" }).click();
  await kai.page.getByRole("menuitem", { name: "Block Lou Block" }).click();

  await expect(kai.page.getByRole("status").filter({ hasText: "You blocked Lou Block" })).toBeVisible();
  await expect(kai.page.getByPlaceholder("Message")).toBeHidden();

  // Lou's side: the composer is gone, and the API refuses a message anyway
  await louIn.page.reload();
  await expect(louIn.page.getByText("You can't reply to this conversation")).toBeVisible();
  await expect(louIn.page.getByPlaceholder("Message")).toBeHidden();
  const refused = await louIn.context.request.post(`/api/chats/${chat._id}/messages`, {
    data: { content: "Can you hear me?" },
    headers: { Authorization: `Bearer ${await accessToken(louIn.context.request)}` },
  });
  expect(refused.status()).toBe(403);

  // Kai unblocks: both can talk again
  await kai.page.getByRole("button", { name: "Unblock" }).click();
  await expect(kai.page.getByPlaceholder("Message")).toBeVisible();
  await louIn.page.reload();
  await sendMessage(louIn.page, "Back on speaking terms");
  await expect(bubble(kai.page, "Back on speaking terms")).toBeVisible();

  await Promise.all([kai.context.close(), louIn.context.close()]);
});

async function accessToken(request: import("@playwright/test").APIRequestContext) {
  const res = await request.post("/api/auth/refresh-token");
  return (await res.json()).data.accessToken as string;
}

// Journey 9: report a message; an admin sees the report and resolves it
test("a reported message reaches the moderation queue and an admin resolves it", async ({
  browser,
  request,
  baseURL,
}) => {
  const tia = await createUser(request, "Tia Spam");
  const sam = await newSignedInUser(browser, request, "Sam Report");
  const admin = await createUser(request, "Uma Admin");
  await makeAdmin(request, admin);

  const chat = await sam.api.directChat(tia, baseURL!);
  const tiaIn = await signIn(browser, tia);
  await tiaIn.api.send(chat._id, "Buy cheap watches at totally-real.example");
  await openChat(sam.page, "Tia Spam");

  const spam = bubble(sam.page, "Buy cheap watches");
  await spam.hover();
  await spam.getByRole("button", { name: "More actions" }).click();
  await sam.page.getByRole("menuitem", { name: "Report" }).click();
  const dialog = sam.page.getByRole("dialog");
  await dialog.getByText("Spam", { exact: true }).click();
  await dialog.getByRole("button", { name: "Send report" }).click();
  await expect(dialog).toBeHidden();

  const umaIn = await signIn(browser, admin);
  await umaIn.page.goto("/admin/reports");
  // Scoped to this run's users: the E2E database keeps reports from earlier runs
  const reportRow = () =>
    umaIn.page.getByRole("listitem").filter({ hasText: "Buy cheap watches" }).filter({ hasText: tia.email });
  const row = reportRow();
  await expect(row).toBeVisible();
  await expect(row).toContainText("Sam Report");
  await row.getByRole("button", { name: "Mark resolved" }).click();
  await expect(row).toBeHidden();

  await umaIn.page.getByRole("tab", { name: "Resolved" }).click();
  await expect(reportRow()).toBeVisible();

  await Promise.all([sam.context.close(), tiaIn.context.close(), umaIn.context.close()]);
});
