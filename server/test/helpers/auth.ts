import request from "supertest";
import app from "../../app.ts";

let counter = 0;

export interface TestUser {
  _id: string;
  name: string;
  email: string;
  password: string;
  accessToken: string;
}

/** Signs up a fresh user through the real API and returns its access token. */
export const createTestUser = async (
  overrides: Partial<{ name: string; email: string; password: string }> = {},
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

  return {
    _id: String(res.body.data.user._id),
    name: body.name,
    email: body.email,
    password: body.password,
    accessToken: res.body.data.accessToken,
  };
};
