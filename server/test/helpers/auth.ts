import request from "supertest";
import app from "../../app.ts";
import { User } from "../../models/user.model.ts";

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
 * Signs up a fresh user through the real API and returns its tokens. The email is
 * marked verified unless `verified: false`, since most tests aren't about that.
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

  const res = await request(app).post("/api/auth/signup").send(body);
  if (res.status !== 201) {
    throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  const refreshToken = getSetCookie(res, "refreshToken")!.value;
  if (overrides.verified !== false) {
    await User.updateOne({ _id: res.body.data.user._id }, { emailVerified: true });
  }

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
