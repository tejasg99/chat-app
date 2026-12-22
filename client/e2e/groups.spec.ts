import { test, expect, type Page } from "@playwright/test";
import { createUser, openChat, sendMessage, signIn, bubble, type User } from "./support";

async function pickPerson(page: Page, person: User) {
  await page.getByLabel("Search by name or email").fill(person.email);
  await page.getByRole("button", { name: new RegExp(person.email) }).click();
}

async function openGroupInfo(page: Page) {
  await page.getByRole("button", { name: "More options" }).click();
  await page.getByRole("menuitem", { name: "Group info" }).click();
}

// Journey 5: create a group of three, add a member (they get it live), remove one
// (they stop receiving), rename, and the last admin leaves → someone is promoted
test("group life cycle: create, add, remove, rename, last admin leaves", async ({ browser, request }) => {
  test.slow();
  const [gia, hal, ivy, jo] = await Promise.all(
    ["Gia Group", "Hal Group", "Ivy Group", "Jo Group"].map((n) => createUser(request, n)),
  );
  const [giaIn, halIn, ivyIn, joIn] = await Promise.all(
    [gia, hal, ivy, jo].map((u) => signIn(browser, u)),
  );
  for (const s of [giaIn, halIn, ivyIn, joIn]) s.page.on("dialog", (d) => void d.accept());

  // Strangers would get an invite instead (privacy.spec.ts); these three take anyone's
  for (const s of [halIn, ivyIn, joIn]) await s.api.setPrivacy({ groups: "everyone" });

  // Gia creates "Pottery night" with Hal and Ivy
  await giaIn.page.getByRole("button", { name: "New chat" }).click();
  await giaIn.page.getByRole("menuitem", { name: "New group" }).click();
  await giaIn.page.getByRole("textbox", { name: "Name" }).fill("Pottery night");
  await pickPerson(giaIn.page, hal);
  await pickPerson(giaIn.page, ivy);
  await giaIn.page.getByRole("button", { name: "Create group" }).click();
  await expect(giaIn.page.getByRole("region", { name: "Pottery night" })).toBeVisible();

  // Members see the new group without reloading
  for (const s of [halIn, ivyIn]) await expect(s.page.getByRole("link", { name: /Pottery night/ })).toBeVisible();

  // Gia adds Jo: Jo gets the group live (chat:new)
  await giaIn.page.getByRole("button", { name: "More options" }).click();
  await giaIn.page.getByRole("menuitem", { name: "Add members" }).click();
  await pickPerson(giaIn.page, jo);
  await giaIn.page.getByRole("dialog").getByRole("button", { name: /^Add/ }).click();
  await expect(joIn.page.getByRole("link", { name: /Pottery night/ })).toBeVisible();

  // Gia removes Hal: he stops receiving the group's messages
  await openChat(halIn.page, "Pottery night");
  await openGroupInfo(giaIn.page);
  await giaIn.page.getByRole("button", { name: "Options for Hal Group" }).click();
  await giaIn.page.getByRole("menuitem", { name: "Remove from group" }).click();
  await expect(giaIn.page.getByRole("list", { name: "Members" }).getByText("Hal Group")).toBeHidden();

  await openChat(ivyIn.page, "Pottery night");
  await openChat(giaIn.page, "Pottery night");
  await sendMessage(giaIn.page, "Clay is booked for Friday");
  await expect(bubble(ivyIn.page, "Clay is booked for Friday")).toBeVisible();
  await expect(bubble(halIn.page, "Clay is booked for Friday")).toHaveCount(0);

  // Gia renames the group: everyone still in it sees the new name
  await openGroupInfo(giaIn.page);
  await giaIn.page.getByRole("button", { name: "Rename group" }).click();
  await giaIn.page.getByLabel("Group name").fill("Pottery Fridays");
  await giaIn.page.getByRole("button", { name: "Save name" }).click();
  await expect(ivyIn.page.getByRole("link", { name: /Pottery Fridays/ })).toBeVisible();
  await expect(joIn.page.getByRole("link", { name: /Pottery Fridays/ })).toBeVisible();

  // Gia, the only admin, leaves: Ivy (longest-standing member) becomes admin
  await giaIn.page.getByRole("button", { name: "Leave group" }).click();
  await expect(giaIn.page.getByRole("link", { name: /Pottery Fridays/ })).toBeHidden();

  await ivyIn.page.reload();
  await expect(ivyIn.page.getByRole("region", { name: "Pottery Fridays" })).toBeVisible();
  await ivyIn.page.getByRole("button", { name: "More options" }).click();
  await expect(ivyIn.page.getByRole("menuitem", { name: "Add members" })).toBeVisible();

  await Promise.all([giaIn, halIn, ivyIn, joIn].map((s) => s.context.close()));
});
