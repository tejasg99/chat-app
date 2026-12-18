/**
 * Shared setup for the journeys. Setup that isn't what a test is about (making
 * users, a DM, a group) goes through the API, so each test drives the UI only
 * for the behaviour it checks.
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import {
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";

export const PASSWORD = "e2e-pass-2026";

export interface User {
  _id: string;
  name: string;
  email: string;
  password: string;
}

export interface SignedIn {
  user: User;
  context: BrowserContext;
  page: Page;
  /** Calls the API as this user (shares the page's cookies) */
  api: Api;
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A fresh email, so journeys never collide with each other or with earlier runs. */
export const freshEmail = (label: string) => `${label.toLowerCase().replace(/\W+/g, "")}-${unique()}@e2e.test`;

/**
 * The link in the newest email to `email` whose subject matches, read from the API's
 * console mail driver (GET /api/test/mail, mounted only with NODE_ENV=test).
 * Emails go out in the background, so this waits for one to arrive.
 */
export async function mailedLink(request: APIRequestContext, email: string, subject: RegExp): Promise<string> {
  let link = "";
  await expect
    .poll(async () => {
      const res = await request.get(`/api/test/mail?to=${encodeURIComponent(email)}`);
      if (!res.ok()) return "";
      const mail: { subject: string; text: string } = await res.json();
      link = subject.test(mail.subject) ? (mail.text.match(/https?:\/\/\S+#token=[\w-]+/)?.[0] ?? "") : "";
      return link;
    })
    .not.toBe("");
  return link;
}

/** Follows the verification link emailed to this address, through the API. */
export async function verifyEmail(request: APIRequestContext, email: string): Promise<void> {
  const link = await mailedLink(request, email, /verify/i);
  const token = new URL(link).hash.replace("#token=", "");
  const res = await request.post("/api/auth/verify-email", { data: { token } });
  expect(res.status(), await res.text()).toBe(200);
}

/**
 * Signs up a user through the API. Their email is verified too, unless
 * `verified: false`: unverified accounts can't start chats or find anyone.
 */
export async function createUser(
  request: APIRequestContext,
  name: string,
  { verified = true }: { verified?: boolean } = {},
): Promise<User> {
  const email = freshEmail(name);
  const res = await request.post("/api/auth/signup", { data: { name, email, password: PASSWORD } });
  expect(res.status(), await res.text()).toBe(201);
  const body = await res.json();
  if (verified) await verifyEmail(request, email);
  return { _id: body.data.user._id, name, email, password: PASSWORD };
}

/** A browser context signed in as `user`, opened on /chats. */
export async function signIn(browser: Browser, user: User): Promise<SignedIn> {
  const context = await browser.newContext();
  const res = await context.request.post("/api/auth/login", {
    data: { email: user.email, password: user.password },
  });
  expect(res.status(), await res.text()).toBe(200);
  const page = await context.newPage();
  await page.goto("/chats");
  await expect(page.getByRole("button", { name: "New chat" })).toBeVisible();
  return { user, context, page, api: new Api(context.request, (await res.json()).data.accessToken) };
}

/** Signs up and signs in, in one go. */
export async function newSignedInUser(browser: Browser, request: APIRequestContext, name: string) {
  return signIn(browser, await createUser(request, name));
}

/** Thin REST client, authenticated as one user. */
export class Api {
  constructor(
    private request: APIRequestContext,
    private token: string,
  ) {}

  private async call<T>(method: "get" | "post" | "patch" | "delete", path: string, data?: unknown): Promise<T> {
    let res = await this.request[method](`/api${path}`, {
      data,
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (res.status() === 401) {
      // Access tokens are short-lived in E2E: refresh with the context's cookie and retry once
      const refreshed = await this.request.post("/api/auth/refresh-token");
      expect(refreshed.ok(), "refresh").toBe(true);
      this.token = (await refreshed.json()).data.accessToken;
      res = await this.request[method](`/api${path}`, {
        data,
        headers: { Authorization: `Bearer ${this.token}` },
      });
    }
    expect(res.ok(), `${method.toUpperCase()} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
    return (await res.json()).data as T;
  }

  directChat(with_: User) {
    return this.call<{ _id: string }>("post", "/chats/direct", { targetUserId: with_._id });
  }

  groupChat(name: string, members: User[]) {
    return this.call<{ _id: string }>("post", "/chats/group", {
      name,
      members: members.map((m) => m._id),
    });
  }

  send(chatId: string, content: string) {
    return this.call<{ _id: string }>("post", `/chats/${chatId}/messages`, { content });
  }
}

/** Opens a chat from the sidebar by its visible name. */
export async function openChat(page: Page, name: string) {
  await page.getByRole("link", { name: new RegExp(name) }).first().click();
  await expect(page.getByRole("region", { name })).toBeVisible();
}

/** The composer: types and sends with Enter. */
export async function sendMessage(page: Page, text: string) {
  const box = page.getByPlaceholder("Message");
  await box.fill(text);
  await box.press("Enter");
}

/**
 * One message row (bubble, actions, reactions, receipt) by the text of its own bubble.
 * A reply quoting that text doesn't match: the quote sits outside the bubble.
 */
export const bubble = (page: Page, text: string) =>
  page
    .locator("[data-message-id]")
    .filter({ has: page.locator('[aria-label^="Message from "]', { hasText: text }) })
    .last();

/** Promotes a user to admin, straight in the E2E database. */
export function makeAdmin(email: string) {
  // Node with the server's tsx loader: no shell, so the same call works on every OS
  execFileSync(process.execPath, ["--import", "tsx", "scripts/e2e-db.ts", "make-admin", email], {
    cwd: resolve(__dirname, "../../server"),
    env: {
      ...process.env,
      MONGODB_URI: process.env.E2E_MONGODB_URI ?? "mongodb://localhost:27017/chatapp_e2e",
    },
    stdio: "pipe",
  });
}
