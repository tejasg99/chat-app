import { test, expect } from "@playwright/test";
import {
  bubble,
  createUser,
  newSignedInUser,
  openChat,
  sendMessage,
  signIn,
} from "./support";

// Journey 2: two users start a DM and talk; typing, presence, receipts and unread update live
test(
  "two users start a DM and see each other's messages, typing, presence and receipts live",
  { tag: "@smoke" },
  async ({ browser, request }) => {
    const ana = await newSignedInUser(browser, request, "Ana Live");
    const ben = await newSignedInUser(browser, request, "Ben Live");

    // Ana starts the DM from the UI
    await ana.page.getByRole("button", { name: "New chat" }).click();
    await ana.page.getByRole("menuitem", { name: "New message" }).click();
    await ana.page.getByLabel("Search by name or email").fill(ben.user.email);
    // The person row that shows the email (search result), not a suggestion
    await ana.page
      .getByRole("button", { name: new RegExp(ben.user.email) })
      .click();
    await expect(
      ana.page.getByRole("region", { name: "Ben Live" }),
    ).toBeVisible();

    // They're strangers, so it's a request (privacy.spec.ts). Presence shows once Ben accepts
    await expect(
      ana.page
        .getByRole("region", { name: "Ben Live" })
        .getByText("Request sent"),
    ).toBeVisible();
    await ben.api.accept(new URL(ana.page.url()).pathname.split("/").pop()!);
    await expect(
      ana.page.getByRole("region", { name: "Ben Live" }).getByText("Online"),
    ).toBeVisible();

    await sendMessage(ana.page, "Hi Ben, lunch at one?");
    await expect(bubble(ana.page, "Hi Ben, lunch at one?")).toBeVisible();

    // Ben wasn't in the chat: it appears in his list with an unread count
    const benRow = ben.page.getByRole("link", { name: /Ana Live/ });
    await expect(benRow).toBeVisible();
    await expect(benRow.getByLabel("1 unread")).toBeVisible();

    // Opening it reads it: the badge clears and Ana's tick turns to Seen
    await openChat(ben.page, "Ana Live");
    await expect(bubble(ben.page, "Hi Ben, lunch at one?")).toBeVisible();
    await expect(benRow.getByLabel("1 unread")).toBeHidden();
    await expect(
      bubble(ana.page, "Hi Ben, lunch at one?").getByLabel("Seen"),
    ).toBeVisible();

    // Typing shows on the other side while Ben types, then his reply arrives
    await ben.page
      .getByPlaceholder("Message")
      .pressSequentially("One works", { delay: 40 });
    await expect(ana.page.getByText("Ben Live is typing")).toBeVisible();
    await ben.page.getByPlaceholder("Message").press("Enter");
    await expect(bubble(ana.page, "One works")).toBeVisible();

    // Presence: Ben leaves, Ana sees him go offline
    await ben.context.close();
    await expect(
      ana.page.getByRole("region", { name: "Ben Live" }).getByText("Online"),
    ).toBeHidden({
      timeout: 15_000,
    });

    await ana.context.close();
  },
);

// Journey 3: reply, react, delete; a reply to a deleted message still reads correctly
test(
  "reply, react and delete, and a reply to a deleted message shows it was deleted",
  { tag: "@smoke" },
  async ({ browser, request, baseURL }) => {
    const cleo = await createUser(request, "Cleo Reply");
    const dan = await newSignedInUser(browser, request, "Dan Reply");
    const chat = await dan.api.directChat(cleo, baseURL!);
    await dan.api.send(chat._id, "Did you water the plants?");

    const cleoIn = await signIn(browser, cleo);
    await openChat(cleoIn.page, "Dan Reply");
    await openChat(dan.page, "Cleo Reply");

    // Cleo replies to Dan's message
    const original = bubble(cleoIn.page, "Did you water the plants?");
    await original.hover();
    await original.getByRole("button", { name: "Reply" }).click();
    await sendMessage(cleoIn.page, "Yes, this morning");
    const reply = bubble(dan.page, "Yes, this morning");
    await expect(reply).toContainText("Did you water the plants?");

    // Dan reacts to the reply; Cleo sees the reaction
    await reply.hover();
    await reply.getByRole("button", { name: "Add reaction" }).click();
    await dan.page
      .getByRole("tabpanel")
      .getByRole("button", { name: "👍", exact: true })
      .click();
    await expect(
      bubble(cleoIn.page, "Yes, this morning").getByLabel(/👍 1/),
    ).toBeVisible();

    // Dan deletes his original message: both sides see the tombstone, and the reply quotes it as deleted
    const mine = bubble(dan.page, "Did you water the plants?");
    await mine.hover();
    await mine.getByRole("button", { name: "More actions" }).click();
    await dan.page.getByRole("menuitem", { name: "Delete" }).click();
    await dan.page.getByRole("button", { name: "Delete for everyone" }).click();

    for (const page of [dan.page, cleoIn.page]) {
      await expect(
        page.getByText("This message was deleted").first(),
      ).toBeVisible();
      await expect(bubble(page, "Yes, this morning")).not.toContainText(
        "Did you water the plants?",
      );
    }

    await Promise.all([dan.context.close(), cleoIn.context.close()]);
  },
);
