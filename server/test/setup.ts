import { vi, beforeEach } from "vitest";

// Every ioredis client in the app becomes an in-memory mock.
vi.mock("ioredis", async () => {
  const { default: RedisMock } = await import("ioredis-mock");
  return { default: RedisMock, Redis: RedisMock };
});

// Real bcrypt at its lowest strength. At the app's (12 rounds) each hash or check takes
// a quarter of a second, and every test user needs three: most of the suite's time.
vi.mock("bcrypt", async (importOriginal) => {
  const { default: bcrypt } = await importOriginal<{ default: typeof import("bcrypt") }>();
  return { default: { ...bcrypt, hash: (data: string | Buffer) => bcrypt.hash(data, 4) } };
});

beforeEach(async () => {
  // ioredis-mock shares data between instances; start every test empty
  const { redisClient } = await import("../config/redis.ts");
  await redisClient.flushall();
});
