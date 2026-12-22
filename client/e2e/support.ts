/**
 * Shared setup for the journeys. Setup that isn't what a test is about (making
 * users, a DM, a group) goes through the API, so each test drives the UI only
 * for the behaviour it checks.
 */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { resolve } from "node:path";
import {
  expect,
  request as playwrightRequest,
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
  /** Base32 TOTP secret, once two-step sign-in is on (enableTwoStep) */
  totpSecret?: string;
}

// ─── Two-step codes (RFC 6238), as an authenticator app makes them ────────────
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/**
 * The code for the next 30-second step. The server accepts one step of drift and
 * refuses a step it has already seen, so "next" never collides with a code just used.
 */
export function totpCode(secret: string, stepOffset = 1): string {
  const step = Math.floor(Date.now() / 30_000) + stepOffset;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hmac = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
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
      // The server narrows by a plain word from the pattern; other emails (sign-in alerts) don't get in the way
      const word = subject.source.replace(/[^a-z ]/gi, "").trim();
      const res = await request.get(
        `/api/test/mail?to=${encodeURIComponent(email)}&subject=${encodeURIComponent(word)}`,
      );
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

/** Runs a chore on the E2E database (server/scripts/e2e-db.ts) and returns what it printed */
function e2eDb(command: string, email: string): string {
  // Node with the server's tsx loader: no shell, so the same call works on every OS
  return execFileSync(process.execPath, ["--import", "tsx", "scripts/e2e-db.ts", command, email], {
    cwd: resolve(__dirname, "../../server"),
    env: {
      ...process.env,
      MONGODB_URI: process.env.E2E_MONGODB_URI ?? "mongodb://localhost:27017/chatapp_e2e",
    },
    stdio: "pipe",
    encoding: "utf8",
  }).trim();
}

/**
 * Signs up a user through the API and follows their verification link (new
 * accounts can't sign in before that). With `verified: false` the account is
 * left like one from before verification existed instead: it signs in, but
 * can't start chats or find anyone.
 */
export async function createUser(
  request: APIRequestContext,
  name: string,
  { verified = true }: { verified?: boolean } = {},
): Promise<User> {
  const email = freshEmail(name);
  const res = await request.post("/api/auth/signup", { data: { name, email, password: PASSWORD } });
  expect(res.status(), await res.text()).toBe(202);
  // Unverified: read the id from the database, since signing in would email another link
  if (!verified) return { _id: e2eDb("legacy-unverified", email), name, email, password: PASSWORD };
  await verifyEmail(request, email);

  // Sign-up says nothing about the account (S25): sign in once for its id
  const login = await request.post("/api/auth/login", { data: { email, password: PASSWORD } });
  expect(login.status(), await login.text()).toBe(200);
  return { _id: (await login.json()).data.user._id, name, email, password: PASSWORD };
}

/** A browser context signed in as `user` (with a code, if two-step is on), opened on /chats. */
export async function signIn(browser: Browser, user: User): Promise<SignedIn> {
  const context = await browser.newContext();
  let res = await context.request.post("/api/auth/login", {
    data: { email: user.email, password: user.password },
  });
  expect(res.status(), await res.text()).toBe(200);
  const first = (await res.json()).data;
  if (first.twoFactorRequired) {
    expect(user.totpSecret, "two-step is on but the test has no secret").toBeTruthy();
    res = await context.request.post("/api/auth/2fa/verify", {
      data: { challengeToken: first.challengeToken, code: totpCode(user.totpSecret!) },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
  const page = await context.newPage();
  await page.goto("/chats");
  await expect(page.getByRole("button", { name: "New chat" })).toBeVisible();
  return { user, context, page, api: new Api(context.request, (await res.json()).data.accessToken) };
}

/** Turns two-step sign-in on through the API; `user.totpSecret` holds the secret after. */
export async function enableTwoStep(request: APIRequestContext, user: User): Promise<User> {
  const login = await request.post("/api/auth/login", {
    data: { email: user.email, password: user.password },
  });
  const headers = { Authorization: `Bearer ${(await login.json()).data.accessToken}` };
  const setup = await request.post("/api/auth/2fa/setup", { headers });
  expect(setup.status(), await setup.text()).toBe(200);
  const secret: string = (await setup.json()).data.secret;
  const enable = await request.post("/api/auth/2fa/enable", {
    headers,
    data: { code: totpCode(secret, 0) },
  });
  expect(enable.status(), await enable.text()).toBe(200);
  user.totpSecret = secret;
  return user;
}

/** Signs up and signs in, in one go. */
export async function newSignedInUser(browser: Browser, request: APIRequestContext, name: string) {
  return signIn(browser, await createUser(request, name));
}

/** Runs API calls as someone who isn't signed in to a browser, without touching other sessions. */
export async function asUser<T>(user: User, baseURL: string, run: (api: Api) => Promise<T>): Promise<T> {
  const context = await playwrightRequest.newContext({ baseURL });
  try {
    const res = await context.post("/api/auth/login", {
      data: { email: user.email, password: user.password },
    });
    expect(res.status(), await res.text()).toBe(200);
    return await run(new Api(context, (await res.json()).data.accessToken));
  } finally {
    await context.dispose();
  }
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

  requestChat(with_: User) {
    return this.call<{ _id: string; request: string | null }>("post", "/chats/direct", {
      targetUserId: with_._id,
    });
  }

  /** A direct chat both are in: strangers' chats start as a request, so the other one accepts. */
  async directChat(with_: User, baseURL: string) {
    const chat = await this.requestChat(with_);
    if (chat.request) await asUser(with_, baseURL, (them) => them.accept(chat._id));
    return chat;
  }

  accept(chatId: string) {
    return this.call<{ _id: string }>("post", `/chats/${chatId}/accept`);
  }

  setPrivacy(settings: Record<string, unknown>) {
    return this.call("patch", "/users/me/privacy", settings);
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

/**
 * Promotes a user to admin, straight in the E2E database, with the two-step
 * sign-in that admin tools require turned on first.
 */
export async function makeAdmin(request: APIRequestContext, user: User): Promise<User> {
  await enableTwoStep(request, user);
  e2eDb("make-admin", user.email);
  return user;
}
