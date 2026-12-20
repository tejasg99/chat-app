import request from "supertest";
import app from "../../app.ts";
import { User } from "../../models/user.model.ts";
import { currentStep, totpCode } from "../../utils/totp.ts";

let counter = 0;

export interface TestUser {
  _id: string;
  name: string;
  email: string;
  password: string;
  accessToken: string;
  /** "refreshToken=<value>" ready for a Cookie header */
  refreshCookie: string;
  /** Raw refresh token value */
  refreshToken: string;
}

/** Pulls one cookie's value out of a supertest response's Set-Cookie headers. */
export const getSetCookie = (
  res: { headers: Record<string, unknown> },
  name: string,
): { value: string; raw: string } | undefined => {
  const header = res.headers["set-cookie"];
  const list = Array.isArray(header) ? (header as string[]) : header ? [String(header)] : [];
  // Skip clearing cookies (empty value) so a legacy-cookie clear doesn't hide the real one
  const raw = list.find((c) => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`));
  if (!raw) return undefined;
  return { value: decodeURIComponent(raw.split(";")[0].slice(name.length + 1)), raw };
};

/**
 * Signs up a fresh user through the real API, then signs in and returns its
 * tokens. Sign-up signs nobody in and new accounts wait for their verification
 * link, so the email is marked verified here, unless `verified: false`: then
 * the account is like one from before verification existed (it can sign in but
 * not start chats), which is what tests of unverified accounts are about.
 */
export const createTestUser = async (
  overrides: Partial<{ name: string; email: string; password: string; verified: boolean }> = {},
): Promise<TestUser> => {
  counter += 1;
  const body = {
    name: overrides.name ?? `Test User ${counter}`,
    email: overrides.email ?? `user${counter}_${Date.now()}@example.com`,
    password: overrides.password ?? "password123",
  };

  const signup = await request(app).post("/api/auth/signup").send(body);
  if (signup.status !== 202) {
    throw new Error(`signup failed: ${signup.status} ${JSON.stringify(signup.body)}`);
  }
  await User.updateOne(
    { email: body.email },
    { $set: { emailVerified: overrides.verified !== false }, $unset: { pendingSignup: 1 } },
  );

  const res = await request(app)
    .post("/api/auth/login")
    .send({ email: body.email, password: body.password });
  if (res.status !== 200) {
    throw new Error(`login after signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  const refreshToken = getSetCookie(res, "refreshToken")!.value;

  return {
    _id: String(res.body.data.user._id),
    name: body.name,
    email: body.email,
    password: body.password,
    accessToken: res.body.data.accessToken,
    refreshToken,
    refreshCookie: `refreshToken=${refreshToken}`,
  };
};

/** Logs an existing user in again, as a second device would. */
export const loginAgain = async (
  user: Pick<TestUser, "email" | "password">,
  userAgent = "second-device",
): Promise<{ accessToken: string; refreshToken: string; refreshCookie: string }> => {
  const res = await request(app)
    .post("/api/auth/login")
    .set("User-Agent", userAgent)
    .send({ email: user.email, password: user.password });
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
  const refreshToken = getSetCookie(res, "refreshToken")!.value;
  return {
    accessToken: res.body.data.accessToken,
    refreshToken,
    refreshCookie: `refreshToken=${refreshToken}`,
  };
};

/**
 * Turns on two-step sign-in through the real API and returns the TOTP secret.
 * The user's current session counts as having passed it (it just proved the code).
 */
export const enableTwoFactorFor = async (user: TestUser): Promise<string> => {
  const auth = { Authorization: `Bearer ${user.accessToken}` };
  const setup = await request(app).post("/api/auth/2fa/setup").set(auth).send();
  if (setup.status !== 200) throw new Error(`2fa setup failed: ${setup.status}`);
  const secret: string = setup.body.data.secret;
  const enable = await request(app)
    .post("/api/auth/2fa/enable")
    .set(auth)
    .send({ code: totpCode(secret, currentStep()) });
  if (enable.status !== 200) throw new Error(`2fa enable failed: ${enable.status}`);
  return secret;
};

/** Makes the user an admin, with the two-step sign-in admin tools require. */
export const makeAdmin = async (user: TestUser): Promise<string> => {
  await User.updateOne({ _id: user._id }, { role: "admin" });
  return enableTwoFactorFor(user);
};
